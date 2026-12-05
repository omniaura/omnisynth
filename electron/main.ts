import { app, BrowserWindow, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions } from "electron";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyCliLink, planCliLink } from "./cli-link";
import { errorMessage } from "../shared/errors";
import type { Attachment, ChatRequest, ProviderId } from "../shared/ipc";
import { IPC } from "../shared/ipc";
import { detectProviders } from "./providers";
import { cancelChat, chat, listModels } from "./inference";
import { createEndpoint, creditSnapshot, deviceLogin, dittoStatus, listEndpoints, logout, readDittoSession, routerKey, useEndpoint } from "./ditto";
import { deleteSecret, setSecret } from "./secrets";
import { Bridge } from "./bridge";
import { loginEnv, warmLoginEnv } from "./providers";
import type { BridgeReply } from "../shared/ipc";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const DEV_URL = process.env.VITE_DEV_SERVER_URL;

// Keep the keychain service, Chromium profile and instance lock independent of
// Ditto and of the Electron executable used during development.
app.setName("OmniSynth");
const qaUserData = process.env.OMNISYNTH_QA_USER_DATA_DIR;
if (qaUserData) app.setPath("userData", qaUserData);

// `OmniSynth --omnisynth-cli <args>` is the bundled `omnisynth` command
// (Contents/Resources/bin/omnisynth). It runs the precompiled CLI in this main
// process and renders in hidden windows on the app's Chromium: no window, no
// dock icon, no bridge, no single-instance lock (it runs beside the open app).
const CLI_FLAG = "--omnisynth-cli";
const cliMode = process.argv.includes(CLI_FLAG);
/** The precompiled CLI (scripts/build-cli.mjs). */
const cliRoot = app.isPackaged ? join(process.resourcesPath, "omnisynth-cli") : join(__dirname, "..", "dist-cli", "pkg");
if (cliMode) {
  app.dock?.hide();
  app.commandLine.appendSwitch("log-level", "3");
  // A separate profile so the CLI never contends with the running app's.
  if (!qaUserData) app.setPath("userData", join(app.getPath("appData"), "OmniSynth", "cli-profile"));
  const args = process.argv.slice(process.argv.indexOf(CLI_FLAG) + 1);
  const entry = join(cliRoot, "cli", "omnisynth.mjs");
  import(pathToFileURL(entry).href)
    .then((cli: { runAndExit: (argv: string[]) => Promise<never> }) => cli.runAndExit(args))
    .catch((err: unknown) => {
      process.stderr.write(`omnisynth: could not start the bundled CLI at ${entry}: ${errorMessage(err)}\n`);
      app.exit(1);
    });
}

// QA automation: OMNISYNTH_QA_PORT exposes the Chrome DevTools protocol so a
// driver (Playwright over CDP) can control the packaged app end to end.
if (process.env.OMNISYNTH_QA_PORT) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.OMNISYNTH_QA_PORT);
  // Only local DevTools pages may open the debugging socket (Playwright's client sends no Origin).
  const qaPort = process.env.OMNISYNTH_QA_PORT;
  app.commandLine.appendSwitch("remote-allow-origins", `http://127.0.0.1:${qaPort},http://localhost:${qaPort}`);
}
// Web Audio must be allowed to start without a user gesture inside the DAW.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

let win: BrowserWindow | null = null;
const bridge = new Bridge({
  window: () => win,
  readAttachments: (paths) =>
    paths
      .map((p) => {
        try {
          return readAttachment(p);
        } catch {
          return null;
        }
      })
      .filter((a): a is Attachment => a !== null),
});
/** A deep-link job that arrived before the renderer finished loading. */
const pendingGenerate: Array<{ prompt: string; mode?: "new" | "iterate"; source?: string }> = [];

// omnisynth://generate?prompt=...&mode=new — Ditto Desktop and the shell can open the app with a job.
const PROTOCOL = "omnisynth";
if (!qaUserData && !cliMode) {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient(PROTOCOL);
}

function handleDeepLink(raw: string): void {
  try {
    const url = new URL(raw);
    if (url.protocol !== `${PROTOCOL}:`) return;
    const action = url.hostname || url.pathname.replace(/^\/+/, "");
    if (action === "generate") {
      const args = {
        prompt: url.searchParams.get("prompt") ?? "",
        mode: url.searchParams.get("mode") === "iterate" ? ("iterate" as const) : url.searchParams.get("mode") === "new" ? ("new" as const) : undefined,
        source: url.searchParams.get("source") ?? "deep-link",
      };
      if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send(IPC.bridgeGenerateRequest, args);
      else pendingGenerate.push(args);
      win?.show();
      win?.focus();
    }
  } catch {
    /* ignore malformed links */
  }
}

if (!cliMode && !app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", (_e, argv) => {
  const link = argv.find((a) => a.startsWith(`${PROTOCOL}://`));
  if (link) handleDeepLink(link);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
app.on("open-url", (e, url) => {
  e.preventDefault();
  handleDeepLink(url);
});

function createWindow(): void {
  win = new BrowserWindow({
    title: "OmniSynth",
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0a0a0f",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      // Only a disposable QA profile pre-approves external generate requests (smoke tests have nobody to click).
      additionalArguments: [
        `--omnisynth-version=${app.getVersion()}`,
        ...(qaUserData ? ["--omnisynth-qa-consent"] : []),
        ...(qaUserData || process.env.OMNISYNTH_QA_PORT ? ["--omnisynth-qa"] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  if (DEV_URL) {
    void win.loadURL(DEV_URL);
  } else {
    void win.loadFile(join(__dirname, "../dist/index.html"));
  }
  win.webContents.on("did-finish-load", () => {
    while (win && pendingGenerate.length) win.webContents.send(IPC.bridgeGenerateRequest, pendingGenerate.shift());
  });
  win.on("closed", () => {
    win = null;
  });
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const AUDIO_EXT = new Set([".wav", ".mp3", ".m4a", ".aac", ".ogg", ".flac", ".aif", ".aiff"]);
const TEXT_EXT = new Set([".txt", ".md", ".json", ".lrc"]);

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".lrc": "text/plain",
};

/** Larger files would block the main process (sync read + base64) and exceed every model's attachment limit. */
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

/**
 * Read picked or dropped files. A file over the size limit is skipped so the rest
 * still attach, and the user is told which files were skipped and why.
 */
function readAttachmentsReportingSkips(paths: string[]): Array<Attachment | null> {
  const skipped: string[] = [];
  const out = paths.map((p) => {
    try {
      return readAttachment(p);
    } catch (error) {
      skipped.push(errorMessage(error));
      return null;
    }
  });
  if (skipped.length && win && !win.isDestroyed()) {
    void dialog.showMessageBox(win, {
      type: "warning",
      message: skipped.length === 1 ? "A file was not attached" : `${skipped.length} files were not attached`,
      detail: skipped.join("\n"),
    });
  }
  return out;
}

function readAttachment(path: string): Attachment | null {
  const ext = extname(path).toLowerCase();
  const kind: Attachment["kind"] | null = IMAGE_EXT.has(ext) ? "image" : AUDIO_EXT.has(ext) ? "audio" : TEXT_EXT.has(ext) ? "text" : null;
  if (!kind) return null;
  let size: number;
  let buf: Buffer;
  try {
    size = statSync(path).size;
  } catch {
    return null; // vanished or unreadable: skip it, keep the others
  }
  if (size > MAX_ATTACHMENT_BYTES) throw new Error(`${basename(path)} is ${Math.round(size / 1024 / 1024)} MB; attachments are limited to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  try {
    buf = readFileSync(path);
  } catch {
    return null;
  }
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    kind,
    name: basename(path),
    mime: MIME[ext] ?? "application/octet-stream",
    data: kind === "text" ? buf.toString("utf-8") : buf.toString("base64"),
    size: buf.byteLength,
    path,
  };
}

function registerIpc(): void {
  ipcMain.handle(IPC.providersDetect, () => detectProviders());
  ipcMain.handle(IPC.providersSetKey, (_e, provider: ProviderId, key: string) => {
    setSecret(provider === "custom" ? "custom.key" : provider, key.trim());
  });
  ipcMain.handle(IPC.providersClearKey, (_e, provider: ProviderId) => {
    deleteSecret(provider === "custom" ? "custom.key" : provider);
  });
  ipcMain.handle(IPC.providersSetCustom, (_e, baseUrl: string, model: string) => {
    setSecret("custom.baseUrl", baseUrl.replace(/\/+$/, ""));
    setSecret("custom.model", model);
  });

  ipcMain.handle(IPC.inferenceChat, (_e, req: ChatRequest) => chat(req));
  ipcMain.handle(IPC.inferenceCancel, (_e, id: string) => cancelChat(id));
  ipcMain.handle(IPC.inferenceModels, (_e, provider: ProviderId) => listModels(provider));

  ipcMain.handle(IPC.dittoStatus, () => dittoStatus());
  ipcMain.handle(IPC.dittoCredits, async () => {
    // Router keys only: an account key (above all a Ditto Desktop one) never goes to the router.
    const key = routerKey(readDittoSession(), loginEnv());
    if (!key) return null;
    try {
      return await creditSnapshot(key);
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.bridgeInfo, () => bridge.current);
  ipcMain.on(IPC.bridgeReply, (_e, reply: BridgeReply) => bridge.onReply(reply));
  ipcMain.handle(IPC.dittoLogin, async (e) => {
    try {
      await deviceLogin((code) => {
        e.sender.send(IPC.dittoLoginCode, code);
        // Only open an https verification page; never another scheme from a network response.
        try {
          if (new URL(code.verification_url).protocol === "https:") void shell.openExternal(code.verification_url);
        } catch {
          /* malformed URL: the code is still shown in Settings */
        }
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  });
  ipcMain.handle(IPC.dittoLogout, () => logout());
  ipcMain.handle(IPC.dittoListEndpoints, () => listEndpoints());
  ipcMain.handle(IPC.dittoCreateEndpoint, (_e, model?: string) => createEndpoint(model));
  ipcMain.handle(IPC.dittoUseEndpoint, (_e, id: string) => useEndpoint(id));

  ipcMain.handle(IPC.filesPick, async (_e, kinds: Array<"image" | "audio" | "text">) => {
    const filters = [];
    if (kinds.includes("image")) filters.push({ name: "Images", extensions: [...IMAGE_EXT].map((x) => x.slice(1)) });
    if (kinds.includes("audio")) filters.push({ name: "Audio", extensions: [...AUDIO_EXT].map((x) => x.slice(1)) });
    if (kinds.includes("text")) filters.push({ name: "Text", extensions: [...TEXT_EXT].map((x) => x.slice(1)) });
    const result = await dialog.showOpenDialog(win!, { properties: ["openFile", "multiSelections"], filters });
    if (result.canceled) return [];
    return readAttachmentsReportingSkips(result.filePaths).filter((a): a is Attachment => a !== null);
  });
  // Paths the user dropped onto the window, recorded by the preload's capture-phase
  // drop listener. Each grant is good for one read within a minute; anything else
  // (a path the page made up) is refused.
  const dropped = new Map<string, number>();
  const fromMainWindow = (e: Electron.IpcMainInvokeEvent) => Boolean(win && !win.isDestroyed() && e.sender === win.webContents);
  ipcMain.handle(IPC.filesGrantDropped, (e, paths: unknown) => {
    if (!fromMainWindow(e) || !Array.isArray(paths)) return;
    const now = Date.now();
    const expires = now + 60_000;
    for (const [path, until] of dropped) if (until < now) dropped.delete(path);
    for (const p of paths.slice(0, 64)) if (typeof p === "string" && p) dropped.set(p, expires);
  });
  ipcMain.handle(IPC.filesReadPaths, (e, paths: unknown) => {
    if (!fromMainWindow(e) || !Array.isArray(paths)) return [];
    const now = Date.now();
    // One entry per requested path, in order (null = not granted, skipped or unreadable), so the
    // renderer can match results to the dropped File objects by position, not by name.
    const allowed = paths.map((p) => (typeof p === "string" && (dropped.get(p) ?? 0) >= now ? p : null));
    for (const p of allowed) if (p) dropped.delete(p);
    const read = readAttachmentsReportingSkips(allowed.filter((p): p is string => p !== null));
    let next = 0;
    return allowed.map((p) => (p ? read[next++] : null));
  });
  ipcMain.handle(IPC.filesSaveJson, async (_e, suggestedName: string, json: string) => {
    const result = await dialog.showSaveDialog(win!, { defaultPath: suggestedName, filters: [{ name: "OmniSynth song", extensions: ["omnisynth.json", "json"] }] });
    if (result.canceled || !result.filePath) return null;
    writeFileSync(result.filePath, json);
    return result.filePath;
  });
  ipcMain.handle(IPC.filesOpenJson, async () => {
    const result = await dialog.showOpenDialog(win!, { properties: ["openFile"], filters: [{ name: "OmniSynth song", extensions: ["json"] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    return readFileSync(result.filePaths[0], "utf-8");
  });

  ipcMain.handle(IPC.shellOpenExternal, (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url);
    return Promise.resolve();
  });
}

/** Symlink Contents/Resources/bin/omnisynth into a PATH directory, after explaining what it does. */
async function installCliCommand(): Promise<void> {
  const launcher = join(process.resourcesPath, "bin", "omnisynth");
  if (!app.isPackaged || !existsSync(launcher)) {
    await dialog.showMessageBox({ type: "info", message: "The omnisynth command ships with the packaged app.", detail: "From a source checkout, run: bun cli/omnisynth.mjs --help" });
    return;
  }
  if (launcher.startsWith("/Volumes/") || launcher.includes("/AppTranslocation/")) {
    await dialog.showMessageBox({ type: "warning", message: "Move OmniSynth to Applications first.", detail: "The command links into this copy of the app, so it must not run from a disk image or a temporary location." });
    return;
  }
  const shellPath = loginEnv().PATH ?? process.env.PATH ?? "";
  const plan = planCliLink(launcher, { home: homedir(), path: shellPath });
  if (!plan) {
    await dialog.showMessageBox({ type: "error", message: "No writable directory for the omnisynth command.", detail: `Link it yourself:\n  ln -s "${launcher}" /usr/local/bin/omnisynth` });
    return;
  }
  const pathNote = plan.onPath ? "" : `\n\n${plan.dir} is not on your PATH yet. Add this to your shell profile:\n  export PATH="${plan.dir}:$PATH"`;
  const { response } = await dialog.showMessageBox({
    type: "question",
    buttons: [plan.action === "current" ? "OK" : "Install", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    message: plan.action === "current" ? "The omnisynth command is already installed." : "Install the omnisynth command?",
    detail:
      "OmniSynth includes `omnisynth`, a command-line tool that renders, checks and analyzes Strudel code and OmniSynth songs headlessly with this app's own engine, and drives the open app. It is handy in a terminal and for coding agents.\n\n" +
      `${plan.action === "current" ? "Linked" : plan.action === "replace" ? "This replaces an older link" : "This creates a link"}:\n  ${plan.target} → ${launcher}` +
      `${plan.skipped.length ? `\n\nSkipped: ${plan.skipped.join("; ")}` : ""}${pathNote}\n\nIf you move OmniSynth.app, install the command again.`,
  });
  if (response !== 0 || plan.action === "current") return;
  try {
    applyCliLink(plan, launcher);
    await dialog.showMessageBox({ type: "info", message: "Installed the omnisynth command.", detail: `Try:\n  omnisynth doctor\n  omnisynth --help${pathNote}` });
  } catch (err) {
    await dialog.showMessageBox({ type: "error", message: "Could not install the omnisynth command.", detail: `${(err as Error).message}\n\nLink it yourself:\n  ln -s "${launcher}" "${plan.target}"` });
  }
}

function installMenu(): void {
  if (process.platform !== "darwin") return;
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Install 'omnisynth' Command in PATH…", click: () => void installCliCommand() },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  if (cliMode) return;
  // Read the login-shell environment off the main thread before the first IPC needs it.
  void warmLoginEnv();
  installMenu();
  registerIpc();
  createWindow();
  try {
    const info = await bridge.start();
    console.log(`[omnisynth] bridge listening on 127.0.0.1:${info.port}`);
  } catch (err) {
    console.warn("[omnisynth] bridge failed to start:", (err as Error).message);
  }
  const link = process.argv.find((a) => a.startsWith(`${PROTOCOL}://`));
  if (link) handleDeepLink(link);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("before-quit", () => bridge.stop());
