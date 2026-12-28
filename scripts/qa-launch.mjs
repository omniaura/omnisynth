import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { chromium } from "playwright-core";

/** What a Windows program needs to start at all; none of it is a credential. */
export const WINDOWS_ENV = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData"];

/** Ask the app to quit the way a person would. Node's kill() on Windows ends it with no cleanup. */
export function requestQuit(child) {
  if (process.platform === "win32") execFile("taskkill", ["/PID", String(child.pid)], () => {});
  else child.kill("SIGTERM");
}

export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate an ephemeral loopback port.")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * Launch OmniSynth with a disposable QA profile over CDP (`OMNISYNTH_QA_PORT`)
 * without relying on Electron's Node Inspector (`--inspect=0`), so packaged QA
 * exercises the exact hardened fuse set (`enableNodeCliInspectArguments: false`).
 */
export async function launchOverCdp({ executablePath, args = [], env = {}, timeout = 60000 }) {
  // The app refuses a used profile and would fall back to the person's own one.
  if (env.OMNISYNTH_QA_USER_DATA_DIR && existsSync(join(env.OMNISYNTH_QA_USER_DATA_DIR, "secrets.json"))) {
    throw new Error("This QA profile was already used. Give every launch a new, empty folder.");
  }
  const cdpPort = await findFreePort();
  const childEnv = { ...env, OMNISYNTH_QA_PORT: String(cdpPort) };
  const child = spawn(executablePath, args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  let stderrTail = "";
  let stdoutTail = "";
  child.stderr?.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
  });
  child.stdout?.on("data", (chunk) => {
    stdoutTail = (stdoutTail + chunk.toString("utf8")).slice(-4000);
  });
  let exited = false;
  let exitInfo = "";
  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      exited = true;
      exitInfo = `code=${code} signal=${signal}`;
      resolve();
    });
  });

  const cdpBase = `http://127.0.0.1:${cdpPort}`;
  let browser;
  const waitExit = (ms) => new Promise((resolve) => {
    if (exited) { resolve(true); return; }
    const timer = setTimeout(() => resolve(false), ms);
    exitPromise.then(() => { clearTimeout(timer); resolve(true); });
  });
  const close = async () => {
    if (browser) {
      await Promise.race([
        browser.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      browser = undefined;
    }
    if (!exited) {
      try { requestQuit(child); } catch { /* already exited */ }
      const termed = await waitExit(6000);
      if (!termed && !exited) {
        try { child.kill("SIGKILL"); } catch { /* already exited */ }
        await waitExit(3000);
      }
    }
  };

  try {
    const deadline = Date.now() + timeout;
    const qaProfile = env.OMNISYNTH_QA_USER_DATA_DIR;
    const activePortFile = qaProfile ? join(qaProfile, "DevToolsActivePort") : null;
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error(`OmniSynth exited before CDP became ready (${exitInfo}).\nstdout: ${stdoutTail}\nstderr: ${stderrTail}`);
      }
      // When a disposable QA profile is provided, wait for Chromium's DevToolsActivePort file to
      // confirm this specific process bound the requested port before connecting over CDP.
      let portOwned = !activePortFile;
      if (activePortFile) {
        try {
          const firstLine = readFileSync(activePortFile, "utf8").split(/\r?\n/, 1)[0]?.trim();
          portOwned = firstLine === String(cdpPort);
        } catch {
          portOwned = false;
        }
      }
      if (portOwned) {
        try {
          const res = await fetch(`${cdpBase}/json/version`, { signal: AbortSignal.timeout(1000) });
          if (res.ok) break;
        } catch {
          /* still starting */
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for OmniSynth CDP on ${cdpBase}.\nstdout: ${stdoutTail}\nstderr: ${stderrTail}`);
    }

    browser = await chromium.connectOverCDP(cdpBase);
    let page;
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error(`OmniSynth exited while waiting for the studio window (${exitInfo}).`);
      }
      const pages = browser.contexts().flatMap((context) => context.pages());
      page = pages.find((p) => p.url().includes("index.html")) ?? pages.find((p) => p.url() && !p.url().startsWith("devtools://"));
      if (page) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!page) {
      throw new Error(`Timed out waiting for OmniSynth studio window on ${cdpBase}.`);
    }
    return { child, browser, page, cdpPort, close };
  } catch (err) {
    await close();
    throw err;
  }
}
