import { app, BrowserWindow, ipcMain, BrowserView, dialog, session, shell } from "electron";
import { join } from "path";
import { electronApp, is } from "@electron-toolkit/utils";
import icon from "../../resources/icon.png?asset";
import { chromium, Page } from "playwright-core";
// Local AI imports removed
import { PDFParse } from "pdf-parse";
import { writeFileSync, readFileSync, existsSync } from "fs";
import { api, setUserId } from "./api";

const CHROME_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";

// Playwright connects to Electron's own BrowserView via this CDP port
app.commandLine.appendSwitch("remote-debugging-port", "9222");
// Hide automation indicators from Google and anti-bot checks
app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");
app.userAgentFallback = CHROME_USER_AGENT;

let mainWindow: BrowserWindow;
let view: BrowserView;
let automationRunning = false;
let isPaused = false;

interface UserData {
  text: string;
  persona?: string;
  embedding: number[];
  hasResume: boolean;
}

const userDataPath = join(app.getPath("userData"), "user-data.json");
const resumePath = join(app.getPath("userData"), "resume.pdf");
let userProfile: UserData | null = null;

try {
  if (existsSync(userDataPath)) {
    userProfile = JSON.parse(readFileSync(userDataPath, "utf-8"));
    console.log("Loaded user profile from:", userDataPath);
  }
} catch (error) {
  console.error("Failed to load user data:", error);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      sandbox: false,
    },
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.on("focus", () => {
    if (pollAuthInterval) {
      checkAuthPollCompletion();
    }
  });

  // Layout: left 450px = React control panel, right = live WorkAtAStartup browsing
  view = new BrowserView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  mainWindow.setBrowserView(view);

  // Standard Chrome user agent so Google OAuth does not block or challenge Electron
  view.webContents.setUserAgent(CHROME_USER_AGENT);

  // Mask navigator.webdriver on page loads
  view.webContents.on("dom-ready", () => {
    view.webContents
      .executeJavaScript(
        `try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch (e) {}`,
      )
      .catch(() => {});
  });

  // Handle popups: route them within the same view
  view.webContents.setWindowOpenHandler(({ url }) => {
    view.webContents.loadURL(url);
    return { action: "deny" };
  });

  // Strip Electron/Chromium client-hints that Google flags
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    details.requestHeaders["User-Agent"] = CHROME_USER_AGENT;
    delete details.requestHeaders["sec-ch-ua"];
    delete details.requestHeaders["sec-ch-ua-mobile"];
    delete details.requestHeaders["sec-ch-ua-platform"];
    callback({ requestHeaders: details.requestHeaders });
  });

  // Handle Web Bluetooth device requests
  view.webContents.on(
    "select-bluetooth-device",
    (event, deviceList, callback) => {
      event.preventDefault();
      if (deviceList && deviceList.length > 0) {
        callback(deviceList[0].deviceId);
      } else {
        callback("");
      }
    },
  );

  const updateBounds = (): void => {
    const { width, height } = mainWindow.getBounds();
    const sidebarWidth = 450;
    view.setBounds({
      x: sidebarWidth,
      y: 0,
      width: width - sidebarWidth,
      height: height,
    });
  };

  mainWindow.on("resize", updateBounds);
  updateBounds();

  view.webContents.loadURL("https://www.workatastartup.com/companies");

  if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
    mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

function getFullUrl(partialUrl: string): string {
  if (partialUrl.startsWith("http")) return partialUrl;
  return `https://www.workatastartup.com${partialUrl}`;
}

async function scrollAndHighlight(
  page: Page,
  locator: ReturnType<Page["locator"]>,
): Promise<void> {
  await locator.evaluate((el) => {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  await page.waitForTimeout(200);
}

// const visitedCompanies = new Set<string>() // Replaced by DB

ipcMain.handle("start-automation", async () => {
  if (!userProfile) {
    throw new Error("User profile not found. Please upload a resume first.");
  }
  automationRunning = true;
  isPaused = false;
  mainWindow.webContents.send("automation-status", {
    isRunning: true,
    isPaused: false,
  });

  const log = (
    msg: string,
    opts?: {
      type?: "info" | "success" | "error" | "skip" | "match";
      jobTitle?: string;
      matchScore?: number;
    },
  ): void => {
    console.log(
      `[AUTOMATION] ${msg} ${opts?.matchScore ? `(Score: ${opts.matchScore})` : ""}`,
    );
    mainWindow.webContents.send("log", {
      message: msg,
      type: opts?.type || "info",
      jobTitle: opts?.jobTitle,
      matchScore: opts?.matchScore,
    });
  };

  log("Connecting to browser...");

  try {
    const browser = await chromium.connectOverCDP("http://localhost:9222");
    const contexts = browser.contexts();
    const defaultContext = contexts[0];

    const page = defaultContext
      .pages()
      .find((p) => p.url().includes("workatastartup.com"));
    if (!page) throw new Error("Please navigate to Work At A Startup first!");

    await page.bringToFront();

    // Attempt to extract User ID from PostHog in localStorage
    log("Checking for user session...");
    const userId = await page.evaluate(() => {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.includes("_posthog")) {
            const val = localStorage.getItem(key);
            if (val) {
              const parsed = JSON.parse(val);
              if (parsed.$user_id) return parsed.$user_id as string;
            }
          }
        }
        return null;
      } catch {
        return null;
      }
    });

    if (userId) {
      log(`User identified: ${userId}`, { type: "success" });
      setUserId(userId);
      // We also need to add setUserId to the api.ts file imports if it wasn't there,
      // but since it's the same file being edited I'll assume it's available or I'll fix imports.
      // Actually, I just edited `api.ts` to export `setUserId`, so I should import it here unless `api` is the default export object.
      // `import { api } from "./api"` is in line 9. I need to update the import to include `setUserId` or hang it off `api`.
      // The previous edit to `api.ts` exported `setUserId` separately.
      // So I'll need to update the import in this file too. I'll do that in a separate replacement chunk or step.
    } else {
      log("Could not find User ID. Automation might fail or use shared data.", {
        type: "error",
      });
      // Proceed anyway? Or stop? The requirement says "user is already logs in... extract username/id".
      // If we can't find it, we probably shouldn't proceed with multi-user data.
      // But for now let's warn.
    }

    log("Starting automation loop...");

    while (automationRunning) {
      while (isPaused && automationRunning) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (!automationRunning) break;
      }
      if (!automationRunning) break;

      const isListUrl =
        page.url().includes("/companies") &&
        !page.url().includes("/companies/");

      if (!isListUrl) {
        log("Not on list page. Navigating...");
        await page.goto("https://www.workatastartup.com/companies");
        await page.waitForTimeout(2000);
      }

      try {
        await page.waitForSelector('a[href^="/companies/"]', { timeout: 5000 });
      } catch {
        log("Page empty? Reloading list...");
        await page.reload();
        await page.waitForSelector('a[href^="/companies/"]', {
          timeout: 10000,
        });
      }

      const companiesOnScreen = await page.evaluate(() => {
        const anchors = Array.from(
          document.querySelectorAll('a[href^="/companies/"]'),
        );
        return anchors
          .map((a) => a.getAttribute("href"))
          .filter(
            (href): href is string =>
              href !== null &&
              !href.includes("/jobs/") &&
              !href.startsWith("http") &&
              !href.includes("/website") &&
              !href.includes("/twitter") &&
              !href.includes("/linkedin"),
          )
          .filter((value, index, self) => self.indexOf(value) === index);
      });

      const newCompanies: string[] = [];
      for (const c of companiesOnScreen) {
        const fullUrl = getFullUrl(c);
        const exists = await api.checkCompanyExists(fullUrl);
        if (!exists) newCompanies.push(c);
      }

      log(`Found ${newCompanies.length} new companies.`);

      if (newCompanies.length === 0) {
        log("No new companies. Scrolling...");
        await page.mouse.wheel(0, 3000);
        await page.waitForTimeout(3000);
        continue;
      }

      for (const relativeUrl of newCompanies) {
        while (isPaused && automationRunning) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        if (!automationRunning) break;

        const fullCompanyUrl = getFullUrl(relativeUrl);
        try {
          await api.createCompany({
            url: fullCompanyUrl,
            name: relativeUrl.replace("/companies/", ""),
            status: "visited",
          });
        } catch (e) {
          console.error("Failed to save company to DB:", e);
        }

        const companyUrl = getFullUrl(relativeUrl);
        log(`Checking company: ${relativeUrl.replace("/companies/", "")}`);

        const companyLink = page.locator(`a[href="${relativeUrl}"]`).first();
        try {
          await scrollAndHighlight(page, companyLink);
        } catch {
          // Element may not be visible
        }
        const listScrollY = await page.evaluate(() => window.scrollY).catch(() => 0);
        await page.goto(companyUrl);

        try {
          await page.waitForLoadState("domcontentloaded");
          await page.waitForTimeout(1500);
        } catch {
          log("Timeout loading company, skipping.", { type: "skip" });
          continue;
        }

        const allCandidateLinks = await page.locator('a[href*="/jobs/"]').all();
        const validJobItems: { link: any; fullJobUrl: string; jobTitle: string }[] = [];
        const seenCompanyJobUrls = new Set<string>();

        for (const candidateLink of allCandidateLinks) {
          const rawHref = await candidateLink.getAttribute("href");
          if (!rawHref) continue;

          // Real job postings have numeric IDs like /jobs/95720 or /jobs/124787
          // Exclude footer/category directory links like /jobs/r/..., /jobs/l/..., /jobs/san-francisco/...
          if (!/\/jobs\/\d+/.test(rawHref)) continue;

          const fullJobUrl = getFullUrl(rawHref);
          if (seenCompanyJobUrls.has(fullJobUrl)) continue;

          const title = (await candidateLink.innerText()).trim();
          if (title.length < 3 || /^(view|apply|see|open)\s*job/i.test(title)) continue;

          seenCompanyJobUrls.add(fullJobUrl);
          validJobItems.push({
            link: candidateLink,
            fullJobUrl,
            jobTitle: title,
          });
        }

        if (validJobItems.length > 0) {
          log(`Found ${validJobItems.length} job(s) at this company.`);

          for (const { link: jobLink, fullJobUrl, jobTitle } of validJobItems) {
            while (isPaused && automationRunning) {
              await new Promise((resolve) => setTimeout(resolve, 500));
            }
            if (!automationRunning) break;

            await scrollAndHighlight(page, jobLink);

            const recordSkippedJob = async (
              jobTitle: string,
              companyName: string,
              jobUrl: string,
              reason: string,
              matchScore?: number,
            ): Promise<void> => {
              try {
                // Check if it already exists to avoid unique constraint errors
                const exists = await api.checkApplicationExists(jobUrl);
                if (exists) return;

                await api.createApplication({
                  jobTitle,
                  companyName,
                  jobUrl,
                  coverLetter: reason,
                  status: "skipped",
                  matchScore,
                });
              } catch (e) {
                console.error(`Failed to record skipped job: ${jobTitle}`, e);
              }
            };

            log(`Checking title match...`, { jobTitle });
            const titleResult = await api.aiCheckJobRelevance(
              jobTitle,
              userProfile.embedding,
              "title",
            );
            if (!titleResult.relevant) {
              log(`Title not relevant, skipping.`, {
                type: "skip",
                jobTitle,
                matchScore: titleResult.score,
              });
              await recordSkippedJob(
                jobTitle,
                relativeUrl.replace("/companies/", ""),
                fullJobUrl,
                `Title mismatch (Score: ${titleResult.score})`,
                titleResult.score,
              );
              continue;
            }

            log(`Title looks relevant! (${titleResult.score}% match)`, {
              type: "match",
              jobTitle,
              matchScore: titleResult.score,
            });

            // const fullJobUrl = getFullUrl(rawJobHref) // Alrdy computed above

            const companyScrollY = await page.evaluate(() => window.scrollY);

            // Navigate instead of clicking — links on this site open in new tabs
            await page.goto(fullJobUrl);
            await page.waitForTimeout(1500);

            try {
              const appliedBtn = page.getByText("Applied", { exact: true });
              if ((await appliedBtn.count()) > 0) {
                log("Already applied, skipping.", { type: "skip", jobTitle });
                // Optional: record as 'applied' if not in DB?
                // For now, let's just record it as skipped/already-applied if we want visibility
                /*
                await recordSkippedJob(
                  jobTitle,
                  relativeUrl.replace('/companies/', ''),
                  fullJobUrl,
                  'Already applied on website'
                )
                */
              } else {
                const jobDescriptionText = await page.evaluate(() => {
                  const content =
                    document.querySelector("main") || document.body;
                  return content.innerText;
                });

                log("AI analyzing job description...", { jobTitle });
                const fitResult = await api.aiCheckJobRelevance(
                  jobDescriptionText,
                  userProfile.embedding,
                  "description",
                );

                if (!fitResult.relevant) {
                  log(`Not a good fit (${fitResult.score}% match), skipping.`, {
                    type: "skip",
                    jobTitle,
                    matchScore: fitResult.score,
                  });
                  await recordSkippedJob(
                    jobTitle,
                    relativeUrl.replace("/companies/", ""),
                    fullJobUrl,
                    `Description mismatch (Score: ${fitResult.score}%)`,
                    fitResult.score,
                  );
                } else {
                  const displayMatchScore =
                    fitResult.score >= 0 ? fitResult.score : titleResult.score;
                  log(
                    `Good fit (${displayMatchScore}% match)! Generating application...`,
                    {
                      type: "success",
                      jobTitle,
                      matchScore: displayMatchScore,
                    },
                  );

                  const applyBtn = page
                    .locator(
                      'button:has-text("Apply"), a:has-text("Apply"), [role="button"]:has-text("Apply")',
                    )
                    .first();

                  if (
                    await applyBtn
                      .isVisible({ timeout: 2000 })
                      .catch(() => false)
                  ) {
                    await scrollAndHighlight(page, applyBtn);
                    await applyBtn.click().catch(() => {});
                  }

                  const textArea = page.locator("textarea").first();
                  await textArea
                    .waitFor({ state: "visible", timeout: 6000 })
                    .catch(() => {});

                  if (await textArea.isVisible()) {
                    await scrollAndHighlight(page, textArea);

                    console.log(
                      `\n[USER DATA PASSED TO AI FOR "${jobTitle}" (${displayMatchScore}% match)]:\n--- RESUME (${userProfile.text.length} chars) ---\n${userProfile.text}\n--- GEMMA ANALYZED PERSONA ---\n${userProfile.persona || "(Not yet generated - using resume directly)"}\n`,
                    );
                    const { coverLetter } = await api.aiGenerateApplication(
                      jobDescriptionText,
                      userProfile.text,
                      userProfile.persona,
                    );
                    console.log(
                      `\n[GENERATED APPLICATION FOR "${jobTitle}" (${coverLetter.length} chars, ${displayMatchScore}% match)]:\n${coverLetter}\n`,
                    );
                    log(
                      `Filled application (${coverLetter.length} chars) — ${displayMatchScore}% match`,
                      {
                        type: "success",
                        jobTitle,
                        matchScore: displayMatchScore,
                      },
                    );

                    await textArea.fill(coverLetter, { timeout: 5000 });
                    await textArea.dispatchEvent("input");
                    await textArea.dispatchEvent("change");

                    // Save application to DB
                    try {
                      console.log("Attempting to save application:", {
                        jobTitle,
                        companyName: relativeUrl.replace("/companies/", ""),
                        jobUrl: fullJobUrl,
                        matchScore: displayMatchScore,
                      });

                      const savedApp = await api.createApplication({
                        jobTitle,
                        companyName: relativeUrl.replace("/companies/", ""),
                        jobUrl: fullJobUrl,
                        coverLetter,
                        status: "submitted",
                        matchScore: displayMatchScore,
                      });
                      log(
                        `Application saved to database (${displayMatchScore}% match).`,
                        {
                          type: "success",
                          jobTitle,
                          matchScore: displayMatchScore,
                        },
                      );
                      console.log("Saved app ID:", savedApp.id);
                    } catch (e) {
                      console.error("Failed to save application:", e);
                      log(
                        `Failed to save application to DB: ${(e as Error).message}`,
                        {
                          type: "error",
                          jobTitle,
                        },
                      );
                    }

                    // Auto-pause to allow user to review and hit final submit
                    isPaused = true;
                    mainWindow?.webContents.send("automation-status", {
                      isRunning: true,
                      isPaused: true,
                    });
                    log(
                      `Application filled for founders (${displayMatchScore}% match)! Review on the right and click "Send". Then click "Continue Applying" to proceed.`,
                      {
                        type: "success",
                        jobTitle,
                        matchScore: displayMatchScore,
                      },
                    );

                    // Wait while user reviews or submits
                    while (isPaused && automationRunning) {
                      await new Promise((resolve) => setTimeout(resolve, 500));
                    }

                    await page.waitForTimeout(1000);
                  }
                }
              }
            } catch (e) {
              log(`Error: ${(e as Error).message}`, {
                type: "error",
                jobTitle,
              });
            }

            await page.goBack();
            await page.waitForTimeout(1000);
            await page.evaluate((y) => window.scrollTo(0, y), companyScrollY);
          }
        }

        log("Returning to list...");
        await page.goBack();

        try {
          await page.waitForSelector('a[href^="/companies/"]', {
            timeout: 3000,
          });
          await page.evaluate((y) => window.scrollTo(0, y), listScrollY);
        } catch {
          log("List failed to render. Forcing reload...");
          await page.goto("https://www.workatastartup.com/companies");
          await page.waitForLoadState("networkidle");
        }

        await page.waitForTimeout(1000);
      }
    }

    log("Automation stopped.");
    try {
      await browser.close();
    } catch {
      // CDP disconnection errors are expected
    }
  } catch (error) {
    console.error(error);
    mainWindow.webContents.send("log", {
      message: (error as Error).message,
      type: "error",
    });
  } finally {
    automationRunning = false;
    isPaused = false;
    mainWindow?.webContents.send("automation-status", {
      isRunning: false,
      isPaused: false,
    });
  }
});

ipcMain.on("stop-automation", () => {
  automationRunning = false;
  isPaused = false;
  mainWindow?.webContents.send("automation-status", {
    isRunning: false,
    isPaused: false,
  });
  mainWindow.webContents.send("log", {
    message: "Stopping automation and closing app...",
    type: "info",
  });
  setTimeout(() => {
    app.quit();
  }, 1000);
});

ipcMain.on("pause-automation", () => {
  if (automationRunning) {
    isPaused = true;
    mainWindow?.webContents.send("automation-status", {
      isRunning: true,
      isPaused: true,
    });
    mainWindow.webContents.send("log", {
      message: 'Automation PAUSED. Click "Continue" to resume.',
      type: "info",
    });
  }
});

ipcMain.on("resume-automation", () => {
  if (automationRunning && isPaused) {
    isPaused = false;
    mainWindow?.webContents.send("automation-status", {
      isRunning: true,
      isPaused: false,
    });
    mainWindow.webContents.send("log", {
      message: "Automation RESUMED.",
      type: "info",
    });
  }
});

async function processAndSaveResume(buffer: Buffer): Promise<boolean> {
  writeFileSync(resumePath, buffer);

  const parser = new PDFParse({ data: buffer });
  const result = await parser.getText();
  await parser.destroy();
  const text = (result.text || "").trim();

  // If text is virtually empty (scanned image or flattened PDF)
  if (text.length < 50) {
    throw new Error(
      "The selected PDF contains no selectable text (it appears to be a scanned image or flattened export). Please upload a text-based PDF (e.g. exported from Word, Google Docs, or Canva with 'PDF Standard / Text') so the AI can read your skills.",
    );
  }

  console.log("Generating Target Job Persona from resume...");
  let persona = "";
  try {
    const res = await api.aiGenerateJobPersona(text);
    persona = (res?.persona || "").trim();
  } catch (err) {
    console.warn("Failed to generate persona from AI, fallback to resume text:", err);
  }

  // Ensure persona is never empty (prevents 400 Bad Request on empty embedding input)
  if (!persona || persona.length < 10) {
    persona = text.slice(0, 2000);
  }
  console.log(
    `\n[DESKTOP GEMMA PERSONA ANALYZED (${persona.length} chars)]:\n${persona}\n`,
  );

  console.log("Generating embedding from Gemma persona...");
  const { embedding } = await api.aiGetEmbedding(persona);
  console.log(`Embedding generated (${embedding.length} dimensions).`);

  // text = original resume, persona = Gemma-analyzed embedding persona, embedding = vector
  userProfile = { text, persona, embedding, hasResume: true };
  writeFileSync(userDataPath, JSON.stringify(userProfile));

  return true;
}

ipcMain.handle("select-resume", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: "Select PDF Resume",
    filters: [{ name: "PDF Files", extensions: ["pdf"] }],
    properties: ["openFile"],
  });

  if (canceled || filePaths.length === 0) {
    return { canceled: true };
  }

  const fileBuffer = readFileSync(filePaths[0]);
  await processAndSaveResume(fileBuffer);
  return { canceled: false, success: true };
});

// Pipeline: PDF → text → LLM generates a "target job persona" → embedding for matching
ipcMain.handle("save-resume", async (_event, buffer: ArrayBuffer) => {
  try {
    return await processAndSaveResume(Buffer.from(buffer));
  } catch (error) {
    console.error("Error saving resume:", error);
    throw new Error("Failed to save resume");
  }
});

ipcMain.handle("download-resume", async () => {
  if (!existsSync(resumePath)) {
    throw new Error("No resume found to download");
  }

  const { filePath } = await dialog.showSaveDialog({
    title: "Download Resume",
    defaultPath: "resume.pdf",
    filters: [{ name: "PDF Files", extensions: ["pdf"] }],
  });

  if (filePath) {
    writeFileSync(filePath, readFileSync(resumePath));
  }
});

ipcMain.handle("get-user-profile", async () => {
  return userProfile ? { hasResume: userProfile.hasResume } : null;
});

ipcMain.handle("get-applications", async () => {
  try {
    return await api.getApplications();
  } catch (error) {
    console.error("Failed to fetch applications:", error);
    return [];
  }
});

ipcMain.handle("get-auth-user", async () => {
  try {
    const res = await api.getAuthUser();
    if (res.user) {
      setUserId(res.user.id);
    }
    return res.user;
  } catch {
    return null;
  }
});

let pollAuthInterval: NodeJS.Timeout | null = null;

async function checkAuthPollCompletion(): Promise<boolean> {
  try {
    const { user, pending, error } = await api.getAuthUser();
    if (user) {
      setUserId(user.id);
      mainWindow?.webContents.send("auth-changed", user);
      if (pollAuthInterval) {
        clearInterval(pollAuthInterval);
        pollAuthInterval = null;
      }
      return true;
    }
    if (error || pending === false) {
      mainWindow?.webContents.send(
        "auth-error",
        error || "Google authentication did not complete.",
      );
      if (pollAuthInterval) {
        clearInterval(pollAuthInterval);
        pollAuthInterval = null;
      }
      return true;
    }
  } catch {
    // Keep polling on transient connection errors
  }
  return false;
}

ipcMain.handle("connect-google-oauth", async () => {
  try {
    const { url } = await api.getGoogleAuthUrl();
    await shell.openExternal(url);

    // Poll for authentication completion or failure
    if (pollAuthInterval) {
      clearInterval(pollAuthInterval);
      pollAuthInterval = null;
    }
    let attempts = 0;
    pollAuthInterval = setInterval(async () => {
      attempts++;
      if (attempts > 60) {
        if (pollAuthInterval) {
          clearInterval(pollAuthInterval);
          pollAuthInterval = null;
        }
        mainWindow?.webContents.send(
          "auth-error",
          "Google login timed out. Click to try again.",
        );
        return;
      }
      await checkAuthPollCompletion();
    }, 1500);

    return { success: true };
  } catch (error: any) {
    console.error("Failed to connect Google OAuth:", error);
    throw error;
  }
});

ipcMain.handle("logout-google-oauth", async () => {
  try {
    if (pollAuthInterval) {
      clearInterval(pollAuthInterval);
      pollAuthInterval = null;
    }
    await api.logout();
    mainWindow?.webContents.send("auth-changed", null);
    return { success: true };
  } catch (error: any) {
    console.error("Failed to logout:", error);
    return { success: false };
  }
});

ipcMain.on("direct-google-login", () => {
  if (view) {
    view.webContents.stop();
    view.webContents.loadURL(
      "https://account.ycombinator.com/google/start?continue=https%3A%2F%2Fwww.workatastartup.com%2Fcompanies",
    );
  }
});

ipcMain.on("browser-email-login", () => {
  if (view) {
    view.webContents.stop();
    view.webContents.loadURL(
      "https://account.ycombinator.com/?continue=https%3A%2F%2Fwww.workatastartup.com%2Fcompanies",
    );
  }
});

ipcMain.on("browser-go-home", () => {
  if (view) {
    view.webContents.stop();
    view.webContents.loadURL("https://www.workatastartup.com/");
  }
});

ipcMain.on("browser-go-back", () => {
  if (view && view.webContents.navigationHistory.canGoBack()) {
    view.webContents.navigationHistory.goBack();
  }
});

ipcMain.on("browser-reload", () => {
  if (view) {
    view.webContents.reload();
  }
});

app.whenReady().then(() => {
  electronApp.setAppUserModelId("com.elip-ai");
  createWindow();
});
