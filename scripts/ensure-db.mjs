import net from "node:net";
import { execSync } from "node:child_process";

const DB_HOST = "127.0.0.1";
const DB_PORT = 5432;
const CONTAINER_NAME = "dockpost";

function isPortOpen(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ensurePostgres() {
  if (await isPortOpen(DB_HOST, DB_PORT)) {
    console.log("[DB] PostgreSQL is already running on port 5432.");
    return;
  }

  console.log("[DB] PostgreSQL is not running. Attempting to start Docker container...");
  try {
    execSync(`docker start ${CONTAINER_NAME}`, { stdio: "ignore" });
  } catch {
    // Docker daemon might not be running yet; try launching Docker Desktop on macOS
    if (process.platform === "darwin") {
      try {
        console.log("[DB] Starting Docker Desktop...");
        execSync("open -a Docker", { stdio: "ignore" });
      } catch {
        // Ignore if Docker Desktop is not installed in /Applications
      }
    }
  }

  for (let i = 0; i < 20; i++) {
    if (await isPortOpen(DB_HOST, DB_PORT)) {
      console.log("[DB] PostgreSQL is now ready on port 5432.");
      return;
    }
    try {
      execSync(`docker start ${CONTAINER_NAME}`, { stdio: "ignore" });
    } catch {
      // Wait for Docker daemon
    }
    await sleep(1500);
  }

  console.warn(
    "[DB] Warning: Could not verify PostgreSQL on port 5432. Database-dependent features may fail until Docker/Postgres is started.",
  );
}

ensurePostgres();
