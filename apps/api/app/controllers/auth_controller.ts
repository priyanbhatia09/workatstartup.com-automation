import type { HttpContext } from "@adonisjs/core/http";
import prisma from "#services/prisma";
import env from "#start/env";

let currentUser: {
  id: string;
  googleId: string;
  email: string;
  name: string | null;
  picture: string | null;
} | null = null;
let loggedOut = false;
let authPending = false;
let lastAuthError: string | null = null;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderAuthPage(opts: {
  title: string;
  heading: string;
  message: string;
  isError?: boolean;
  user?: { name: string | null; email: string; picture: string | null };
}): string {
  const borderColor = opts.isError ? "#ef4444" : "#1f2937";
  const headingColor = opts.isError ? "#ef4444" : "#f8fafc";

  return `<!DOCTYPE html>
<html>
<head>
  <title>${escapeHtml(opts.title)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #090d16; color: #f8fafc; margin: 0;">
  <div style="background: #111827; padding: 36px; border-radius: 16px; text-align: center; max-width: 440px; box-shadow: 0 20px 40px rgba(0,0,0,0.6); border: 1px solid ${borderColor};">
    ${opts.user?.picture ? `<img src="${escapeHtml(opts.user.picture)}" style="width: 72px; height: 72px; border-radius: 50%; margin-bottom: 16px; border: 2px solid #3b82f6;" />` : ""}
    <h2 style="margin: 0 0 8px; font-size: 22px; color: ${headingColor};">${escapeHtml(opts.heading)}</h2>
    ${opts.user?.email ? `<p style="color: #9ca3af; font-size: 14px; margin: 0 0 18px;">${escapeHtml(opts.user.email)}</p>` : ""}
    ${
      opts.isError
        ? `<p style="color: #cbd5e1; font-size: 14px; line-height: 1.5; margin: 0 0 20px; word-break: break-word;">${escapeHtml(opts.message)}</p>`
        : `<div style="background: #064e3b; color: #34d399; font-size: 13px; font-weight: 600; padding: 8px 16px; border-radius: 8px; display: inline-block; margin-bottom: 20px;">✓ ${escapeHtml(opts.message)}</div>`
    }
    <p style="color: #6b7280; font-size: 12px; margin: 0 0 16px;">You can close this tab and return to the Elip AI desktop app.</p>
    <button onclick="window.close()" style="background: #1f2937; color: #f8fafc; border: 1px solid #374151; padding: 8px 16px; border-radius: 8px; cursor: pointer; font-size: 13px;">Close Tab</button>
  </div>
  ${opts.isError ? "" : "<script>setTimeout(() => { window.close(); }, 3500);</script>"}
</body>
</html>`;
}

export default class AuthController {
  private getClientId(): string {
    return env.get("GOOGLE_CLIENT_ID") || process.env.GOOGLE_CLIENT_ID || "";
  }

  private getClientSecret(): string {
    return (
      env.get("GOOGLE_CLIENT_SECRET") || process.env.GOOGLE_CLIENT_SECRET || ""
    );
  }

  private getCallbackUrl(): string {
    return (
      env.get("GOOGLE_CALLBACK_URL") ||
      process.env.GOOGLE_CALLBACK_URL ||
      "http://localhost:3333/api/auth/google/callback"
    );
  }

  /**
   * Return Google OAuth URL
   */
  async getGoogleUrl({ response }: HttpContext) {
    const clientId = this.getClientId();
    if (!clientId) {
      return response.badRequest({
        error: "GOOGLE_CLIENT_ID is not configured in apps/api/.env",
      });
    }

    lastAuthError = null;
    authPending = true;

    const callbackUrl = this.getCallbackUrl();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: "code",
      scope: "openid email profile",
      access_type: "offline",
      prompt: "select_account",
    });

    const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    return response.json({ url });
  }

  /**
   * Handle Google OAuth Callback
   */
  async googleCallback({ request, response }: HttpContext) {
    const code = request.input("code");
    const errorParam = request.input("error");

    if (errorParam || !code) {
      const msg = errorParam || "No authorization code returned from Google.";
      authPending = false;
      lastAuthError = msg;
      return response.send(
        renderAuthPage({
          title: "Authentication Failed",
          heading: "Authentication Failed",
          message: msg,
          isError: true,
        }),
      );
    }

    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    const callbackUrl = this.getCallbackUrl();

    try {
      // Exchange code for tokens
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: callbackUrl,
          grant_type: "authorization_code",
        }),
      });

      if (!tokenRes.ok) {
        const errText = await tokenRes.text();
        throw new Error(`Token exchange failed: ${errText}`);
      }

      const tokenData = (await tokenRes.json()) as { access_token: string };

      // Fetch user profile
      const userRes = await fetch(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        },
      );

      if (!userRes.ok) {
        throw new Error("Failed to fetch user profile from Google");
      }

      const profile = (await userRes.json()) as {
        sub: string;
        email: string;
        name?: string;
        picture?: string;
      };

      // Find by googleId or email so switching/reconnecting accounts never hits unique conflicts
      const existing = await prisma.user.findFirst({
        where: {
          OR: [{ googleId: profile.sub }, { email: profile.email }],
        },
      });

      const user = existing
        ? await prisma.user.update({
            where: { id: existing.id },
            data: {
              googleId: profile.sub,
              email: profile.email,
              name: profile.name || null,
              picture: profile.picture || null,
            },
          })
        : await prisma.user.create({
            data: {
              googleId: profile.sub,
              email: profile.email,
              name: profile.name || null,
              picture: profile.picture || null,
            },
          });

      currentUser = user;
      loggedOut = false;
      authPending = false;
      lastAuthError = null;

      return response.send(
        renderAuthPage({
          title: "Connected to Elip AI",
          heading: `Welcome, ${user.name || "User"}!`,
          message: "Connected with Elip AI",
          user,
        }),
      );
    } catch (error: any) {
      console.error("Google OAuth callback error:", error);
      const rawMessage = error?.message || "Google authentication failed";
      const friendlyMessage =
        rawMessage.includes("ECONNREFUSED") ||
        rawMessage.includes("prisma.") ||
        rawMessage.includes("Prisma")
          ? "Database connection error. Please verify PostgreSQL (Docker dockpost) is running."
          : rawMessage;

      authPending = false;
      lastAuthError = friendlyMessage;

      return response.status(500).send(
        renderAuthPage({
          title: "Authentication Error",
          heading: "Login Error",
          message: friendlyMessage,
          isError: true,
        }),
      );
    }
  }

  /**
   * Return current authenticated user
   */
  async me({ response }: HttpContext) {
    if (!currentUser && !loggedOut) {
      try {
        const firstUser = await prisma.user.findFirst({
          orderBy: { updatedAt: "desc" },
        });
        if (firstUser) {
          currentUser = firstUser;
        }
      } catch (err) {
        console.error("Failed to fetch user in /auth/me:", err);
      }
    }
    return response.json({
      user: currentUser,
      pending: authPending,
      error: lastAuthError,
    });
  }

  /**
   * Logout user
   */
  async logout({ response }: HttpContext) {
    currentUser = null;
    loggedOut = true;
    authPending = false;
    lastAuthError = null;
    return response.json({ success: true });
  }
}
