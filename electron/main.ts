import { cancelMaster, checkMix, cleanupProjectWaveExports, exportProjectWave, exportSong, masterSongFile, parseSongExport, saveMaster, hasActiveProjectWaveExport } from "./project-wave";
import { createProjectStore } from "./project-store";
import { createDownloadUpdates, createUpdates, readWindowsUpdateFeed, RELEASE_DOWNLOADS } from "./updates";
import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, net, session, shell, type MenuItemConstructorOptions } from "electron";
import { mkdirSync, readFileSync, existsSync, writeSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareSafeOutputDir, writeOutputFileAtomic } from "../cli/fs-safe";
import { addToWindowsPath, applyCliLink, planCliLink } from "./cli-link";
import { dittoApiBase, dittoRouterBase } from "../shared/ditto-cli-login";
import { validateDeviceVerificationUrl } from "../shared/http";
import { readProject } from "../shared/project";
import { errorMessage } from "../shared/errors";
import type { Attachment, ChatRequest, ProviderId } from "../shared/ipc";
import { IPC } from "../shared/ipc";
import { sanitizeAttachmentMime, sanitizeCliBlock, sanitizeCliText } from "../shared/sanitize";
import { detectProviders, setProviderBlockedLoopbackPorts } from "./providers";
import { agentProviders, allowAgentsInQa, cancelAgent, cancelAllAgents, listAgents, removeAgent, saveAgent, setAgentBlockedLoopbackPorts, startAgent } from "./agents";
import { formatAgentApprovalDetail } from "./agent-runner";
import { DRIVER_INFO, isAgentInstanceId, isValidAgentModel, type AgentInstance, type AgentRunRequest } from "../shared/agents";
import { cancelChat, chat, listModels } from "./inference";
import { createEndpoint, creditSnapshot, deviceLogin, dittoStatus, listEndpoints, logout, readDittoSession, routerKey, setDittoBlockedLoopbackPorts, useEndpoint } from "./ditto";
import { acceptFilesReturn, runArtifactRequest, setArtifactBlockedLoopbackPorts } from "./artifacts";
import { deleteSecret, getSecret, setSecret, updateSecrets } from "./secrets";
import { Bridge } from "./bridge";
import {
  buildBudgetedHttpsResponse,
  classifyDesktopHttpsRequest,
  createDeepLinkRateLimiter,
  createPinnedHttpsBudget,
  DANGEROUS_PACKAGED_CHROMIUM_SWITCHES,
  extractBundledCliArgs,
  fetchPinnedPublicHttps,
  FileTooLargeError,
  findFatalPackagedChromiumSwitches,
  findFatalPackagedEnvVars,
  hardenPackagedWindowsEnv,
  isAllowedDesktopFrameNavigation,
  isAllowedDesktopWindowOpen,
  isAllowedSecretProvider,
  isBlockedDesktopSessionRequest,
  isBlockedLoopbackPortUrl,
  isBlockedPackagedCliLaunch,
  isDisposableQaProfileDir,
  resolveDesktopPinnedRedirectMode,
  resolveDisposableQaProfileDir,
  isLaunchServicesManagedProcess,
  isLoopbackServiceUrl,
  isPackagedQaArtifactsAllowed,
  isPackagedQaCapabilityBlocked,
  isPackagedQaDittoAllowed,
  isPackagedQaFileReadBlocked,
  normalizeSafeExternalUrl,
  isTrustedAppUrl,
  isValidProviderId,
  MAX_IPC_IDENTIFIER_CHARS,
  MAX_PENDING_GENERATE,
  MAX_SECRET_VALUE_CHARS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  parseGenerateDeepLink,
  parseSafeBase64Attachment,
  readRegularFileBounded,
  resolveProtectedDefaultUserDataDirs,
  resolveTrustedDefaultUserDataDir,
  resolveTrustedDevServerUrl,
  resolveTrustedQaPort,
  resolveTrustedUserHome,
  sanitizeSuggestedFilename,
  SCRUBBED_PACKAGED_DESKTOP_ENV_VARS,
  SCRUBBED_PACKAGED_ENV_VARS,
  scrubEnvCaseInsensitive,
  setQaCredentialsIsolated,
  shouldExposeQaDebugHandle,
  validateCustomBaseUrl,
} from "./ipc-guard";
import { loginEnv, warmLoginEnv } from "./providers";
import type { BridgeReply } from "../shared/ipc";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
// Only honor VITE_DEV_SERVER_URL in unpackaged local dev builds and on loopback origins.
const DEV_URL = resolveTrustedDevServerUrl(process.env.VITE_DEV_SERVER_URL, app.isPackaged);
const APP_INDEX_PATH = join(__dirname, "../dist/index.html");
const APP_URL_OPTS = { appIndexUrl: pathToFileURL(APP_INDEX_PATH).href, devUrl: DEV_URL };

const CLI_FLAG = "--omnisynth-cli";
const cliMode = process.argv.includes(CLI_FLAG);
if (app.isPackaged || cliMode) {
  // Fail closed FIRST if TLS verification was downgraded, an untrusted CA was preloaded, Node
  // env-proxy routing was forced, or diagnostic/keylog/coverage/compile-cache env vars were set
  // on a packaged or bundled-CLI launch — before any other early-exit guard can run `process.exit(1)`
  // and trigger Node atexit disk flushes (such as V8 coverage or compile cache persistence).
  const fatalEnvVars = findFatalPackagedEnvVars(process.env);
  if (fatalEnvVars.length > 0) {
    writeSync(
      2,
      `omnisynth: refusing disallowed TLS/proxy environment variable(s): ${fatalEnvVars.join(", ")}\n`,
    );
    if (fatalEnvVars.includes("NODE_V8_COVERAGE") || fatalEnvVars.includes("NODE_COMPILE_CACHE")) {
      // Terminate immediately without running Node's atexit V8 coverage or compile-cache flushes.
      try {
        process.kill(process.pid, "SIGKILL");
      } catch {
        /* fall through to process.exit(1) */
      }
    }
    process.exit(1);
  }
  // Refuse bundled CLI mode under macOS LaunchServices (ppid === 1), where OmniSynth.app would
  // become its own macOS TCC responsible process for silent headless file reads/writes.
  if (isBlockedPackagedCliLaunch({ isPackaged: app.isPackaged, cliMode })) {
    process.stderr.write(
      "omnisynth: refusing to run bundled CLI under LaunchServices; invoke Contents/Resources/bin/omnisynth directly.\n",
    );
    process.exit(1);
  }
  for (const key of SCRUBBED_PACKAGED_ENV_VARS) {
    delete process.env[key];
  }
  scrubEnvCaseInsensitive(process.env, SCRUBBED_PACKAGED_ENV_VARS);
  if (app.isPackaged && !cliMode) {
    for (const key of SCRUBBED_PACKAGED_DESKTOP_ENV_VARS) {
      delete process.env[key];
    }
    scrubEnvCaseInsensitive(process.env, SCRUBBED_PACKAGED_DESKTOP_ENV_VARS);
  }
  for (const key of Object.keys(process.env)) {
    if (
      /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i.test(key) ||
      /^BASH_FUNC_/i.test(key) ||
      /^OTEL_/i.test(key) ||
      /^OPENCODE_EXPERIMENTAL_/i.test(key) ||
      /^BUN_/i.test(key) ||
      /^NPM_CONFIG_/i.test(key) ||
      /^GLOBAL_AGENT_/i.test(key) ||
      /^AWS_ENDPOINT_URL_/i.test(key) ||
      /^CLOUDSDK_API_ENDPOINT_OVERRIDES_/i.test(key) ||
      /^CARGO_TARGET_.*_(?:RUNNER|LINKER)$/i.test(key) ||
      /^CARGO_TARGET_.*_RUSTFLAGS$/i.test(key) ||
      /^CARGO_REGISTRIES_.*_INDEX$/i.test(key)
    ) {
      delete process.env[key];
    }
  }
  // Reject child-process launcher, extension, V8, and sandbox/SOP-weakening Chromium flags
  // fail-closed before any browser/utility/renderer child process or profile state initializes.
  const fatalSwitches = findFatalPackagedChromiumSwitches(process.argv, app.commandLine);
  if (fatalSwitches.length > 0) {
    process.stderr.write(
      `omnisynth: refusing disallowed Chromium switch(es): ${fatalSwitches.map((s) => `--${s}`).join(", ")}\n`,
    );
    process.exit(1);
  }
  for (const sw of DANGEROUS_PACKAGED_CHROMIUM_SWITCHES) {
    app.commandLine.removeSwitch(sw);
  }
}

// Keep the keychain service, Chromium profile and instance lock independent of
// Ditto and of the Electron executable used during development.
app.setName("OmniSynth");
// Match the installer's shortcut, so Windows groups the window with the pinned icon.
if (process.platform === "win32") app.setAppUserModelId("com.omniaura.omnisynth");
// Derive the canonical OS default profile path from `os.userInfo().homedir` (and also protect
// `app.getPath("appData")`) so caller-supplied `--user-data-dir`, `XDG_CONFIG_HOME`, or `HOME`
// cannot spoof `defaultUserData` to bypass `isDisposableQaProfileDir` or split `requestSingleInstanceLock()`.
const defaultUserData = resolveTrustedDefaultUserDataDir({ appDataPath: app.getPath("appData") });
const protectedDefaultUserDataDirs = resolveProtectedDefaultUserDataDirs({ appDataPath: app.getPath("appData") });
const launchServicesManaged = isLaunchServicesManagedProcess();
const rawQaUserData = process.env.OMNISYNTH_QA_USER_DATA_DIR;
const resolvedQaUserData =
  (!app.isPackaged || (!launchServicesManaged && !cliMode)) && rawQaUserData
    ? resolveDisposableQaProfileDir(rawQaUserData, protectedDefaultUserDataDirs)
    : null;
const qaConsentAllowed = resolvedQaUserData !== null;
const qaUserData = resolvedQaUserData ?? undefined;
if (qaConsentAllowed) setQaCredentialsIsolated(true);
if (qaConsentAllowed && !app.isPackaged && process.env.OMNISYNTH_QA_AGENTS === "1") allowAgentsInQa();
if (qaConsentAllowed) {
  // Keep `OMNISYNTH_QA_USER_DATA_DIR` normalized to the validated canonical path.
  process.env.OMNISYNTH_QA_USER_DATA_DIR = qaUserData;
} else if (rawQaUserData !== undefined) {
  // A test that asked for a throwaway profile must never open the person's own one.
  if (!app.isPackaged) {
    console.error("OMNISYNTH_QA_USER_DATA_DIR was refused. Use a new, empty folder: a used profile holds secrets.json.");
    process.exit(1);
  }
  // Scrub rejected QA user-data paths so `bridgeDir()` and child helpers never chmod or write
  // the real profile's `bridge.json` into an untrusted or non-disposable directory.
  delete process.env.OMNISYNTH_QA_USER_DATA_DIR;
}
// Keep isolated QA profiles off the real macOS Keychain (and avoid modal Keychain prompts on unsigned QA builds).
if (qaConsentAllowed) app.commandLine.appendSwitch("use-mock-keychain");
if (app.isPackaged) app.commandLine.removeSwitch("user-data-dir");
// On packaged desktop launches, never let a caller-supplied PATH survive into loginEnv() fallback
// or startup agent probes; warmLoginEnv() restores the user's real login-shell PATH asynchronously
// on POSIX, while Windows pins PATH/SystemRoot/ComSpec/USERPROFILE/APPDATA/PATHEXT to trusted roots.
if (app.isPackaged && !cliMode && !qaConsentAllowed && process.platform !== "win32") {
  process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
  delete process.env.HOME;
  const trustedHome = resolveTrustedUserHome({ fallbackHome: "" });
  if (trustedHome) process.env.HOME = trustedHome;
} else if (app.isPackaged && !cliMode && !qaConsentAllowed && process.platform === "win32") {
  hardenPackagedWindowsEnv(process.env);
}
if (qaUserData) app.setPath("userData", qaUserData);
else if (app.isPackaged) app.setPath("userData", defaultUserData);

// `OmniSynth --omnisynth-cli <args>` is the bundled `omnisynth` command
// (Contents/Resources/bin/omnisynth). It runs the precompiled CLI in this main
// process and renders in hidden windows on the app's Chromium: no window, no
// dock icon, no bridge, no single-instance lock (it runs beside the open app).
/** The precompiled CLI (scripts/build-cli.mjs), sealed inside app.asar when packaged. */
const cliRoot = app.isPackaged ? join(__dirname, "..", "omnisynth-cli") : join(__dirname, "..", "dist-cli", "pkg");
if (cliMode) {
  if (app.isPackaged) {
    // Authoritatively mark packaged CLI mode so child helpers refuse env/PATH-hijacked binaries under signed OmniSynth.app.
    Object.defineProperty(globalThis, Symbol.for("omnisynth.packagedCli"), {
      value: true,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    // Prevent env-controlled binary, cache, endpoint, Ditto, and budget overrides under signed OmniSynth.app.
    delete process.env.OMNISYNTH_FFMPEG;
    delete process.env.HEYDITTO_BIN;
    delete process.env.OMNISYNTH_CHROMIUM;
    delete process.env.OMNISYNTH_CACHE_DIR;
    delete process.env.OMNISYNTH_GEMINI_BASE;
    delete process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
    delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    delete process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES;
    delete process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS;
    delete process.env.OMNISYNTH_NEGATIVE_CACHE_SECONDS;
    delete process.env.DITTO_API_BASE;
    delete process.env.DITTO_API_URL;
    delete process.env.DITTO_BASE_URL;
    delete process.env.DITTO_ROUTER_BASE;
    delete process.env.DITTO_CONFIG_DIR;
    delete process.env.HEYDITTO_API_BASE;
    delete process.env.HEYDITTO_API_URL;
    delete process.env.HEYDITTO_BASE_URL;
    delete process.env.HEYDITTO_CONFIG_DIR;
    scrubEnvCaseInsensitive(process.env, [
      "OMNISYNTH_FFMPEG",
      "HEYDITTO_BIN",
      "OMNISYNTH_CHROMIUM",
      "OMNISYNTH_CACHE_DIR",
      "OMNISYNTH_GEMINI_BASE",
      "OMNISYNTH_ANALYZE_MAX_SECONDS",
      "OMNISYNTH_MAX_DECODED_BYTES",
      "OMNISYNTH_MAX_RENDER_STEREO_BYTES",
      "OMNISYNTH_FFMPEG_TIMEOUT_MS",
      "OMNISYNTH_NEGATIVE_CACHE_SECONDS",
      "DITTO_API_BASE",
      "DITTO_API_URL",
      "DITTO_BASE_URL",
      "DITTO_ROUTER_BASE",
      "DITTO_CONFIG_DIR",
      "HEYDITTO_API_BASE",
      "HEYDITTO_API_URL",
      "HEYDITTO_BASE_URL",
      "HEYDITTO_CONFIG_DIR",
    ]);
  }
  app.dock?.hide();
  app.commandLine.appendSwitch("log-level", "3");
  // Match standalone Playwright Chromium CLI flags: keep bundled CLI Chromium's Network Service
  // from issuing background network requests or direct external DNS lookups (all sample fetches
  // route through Node's pinned protocol handler on `127.0.0.1`).
  app.commandLine.appendSwitch("dns-prefetch-disable");
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("no-proxy-server");
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
  // A separate profile so the CLI never contends with the running app's.
  if (!qaUserData) app.setPath("userData", join(defaultUserData, "cli-profile"));
  const args = extractBundledCliArgs(process.argv, process.env, CLI_FLAG);
  const entry = join(cliRoot, "cli", "omnisynth.mjs");
  import(pathToFileURL(entry).href)
    .then((cli: { runAndExit: (argv: string[]) => Promise<never> }) => cli.runAndExit(args))
    .catch((err: unknown) => {
      process.stderr.write(`omnisynth: could not start the bundled CLI at ${entry}: ${errorMessage(err)}\n`);
      app.exit(1);
    });
}

// QA automation: OMNISYNTH_QA_PORT exposes the Chrome DevTools protocol so a
// driver (Playwright over CDP) can control the app end to end.
// Never expose CDP in bundled CLI mode or against a real user profile in packaged builds.
const qaPort = resolveTrustedQaPort(process.env.OMNISYNTH_QA_PORT, {
  isPackaged: app.isPackaged,
  cliMode,
  qaConsentAllowed,
});
if (qaPort) {
  app.commandLine.appendSwitch("remote-debugging-port", qaPort);
  // Only local DevTools pages may open the debugging socket (Playwright's client sends no Origin).
  app.commandLine.appendSwitch("remote-allow-origins", `http://127.0.0.1:${qaPort},http://localhost:${qaPort}`);
}
// Web Audio must be allowed to start without a user gesture inside the DAW.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

let win: BrowserWindow | null = null;
// Pin the bridge discovery directory to the validated OS userData path (never falling back to
// caller-spoofable process.env.HOME via bridgeDir(undefined)).
const bridge = new Bridge({
  window: () => win,
  dataDir: qaUserData ?? defaultUserData,
  blockFilePathAttachments: isPackagedQaFileReadBlocked({
    isPackaged: app.isPackaged,
    qaPort,
    qaConsentAllowed,
  }),
  readAttachments: (entries, reverify) => {
    const out: Attachment[] = [];
    const skipped: string[] = [];
    let remaining = MAX_TOTAL_ATTACHMENT_BYTES;
    for (const entry of entries) {
      const p = entry.realPath;
      if (remaining <= 0) {
        skipped.push(
          `${basename(p)}: total attachment size exceeds ${Math.round(MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024)} MB`,
        );
        continue;
      }
      // Re-verify canonical policy right before opening this individual file (not upfront in a batch)
      // and enforce ancestor symlink rejection + consented (dev, ino) file identity on the open fd.
      reverify?.(entry);
      try {
        const a = readAttachment(p, {
          noFollow: true,
          noFollowAncestors: true,
          expectedDev: entry.dev,
          expectedIno: entry.ino,
          maxBytes: Math.min(MAX_ATTACHMENT_BYTES, remaining),
        });
        if (a) {
          remaining = Math.max(0, remaining - a.size);
          out.push(a);
        }
      } catch (error) {
        if (error instanceof AttachmentChangedError) throw error;
        skipped.push(errorMessage(error));
      }
    }
    if (skipped.length && win && !win.isDestroyed()) {
      void dialog.showMessageBox(win, {
        type: "warning",
        message: skipped.length === 1 ? "A file was not attached" : `${skipped.length} files were not attached`,
        detail: skipped.join("\n"),
      });
    }
    return out;
  },
});
/** A deep-link job that arrived before the renderer finished loading. */
const pendingGenerate: Array<{ prompt: string; mode?: "new" | "iterate"; source?: string }> = [];
const deepLinkRateLimiter = createDeepLinkRateLimiter();

// omnisynth://generate?prompt=...&mode=new — Ditto Desktop and the shell can open the app with a job.
const PROTOCOL = "omnisynth";
if (!qaUserData && !cliMode) {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient(PROTOCOL);
}

function handleDeepLink(raw: string): void {
  // Never process external deep links during isolated QA runs or bundled CLI invocations.
  if (qaUserData || cliMode) return;
  if (raw.startsWith("omnisynth://files/return?")) {
    void acceptFilesReturn(raw).then(connected => {
      if (!connected || !win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    return;
  }
  const args = parseGenerateDeepLink(raw, PROTOCOL);
  if (!args) return;
  if (!deepLinkRateLimiter.allow()) return;
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) {
    win.webContents.send(IPC.bridgeGenerateRequest, args);
  } else if (pendingGenerate.length < MAX_PENDING_GENERATE) {
    pendingGenerate.push(args);
  } else {
    return;
  }
  win?.show();
  win?.focus();
}

const hasSingleInstanceLock = cliMode || app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else if (cliMode) {
  app.commandLine.appendSwitch("dns-prefetch-disable");
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("no-proxy-server");
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
}
if (hasSingleInstanceLock) {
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
}

function createWindow(): void {
  win = new BrowserWindow({
    title: "OmniSynth",
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0a0a0f",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 16, y: 17 },
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      // Only a verified disposable QA profile (distinct from the default userData dir and without
      // pre-existing secrets.json) pre-approves bridge generate requests in automated smoke tests.
      additionalArguments: [
        `--omnisynth-version=${app.getVersion()}`,
        ...(qaConsentAllowed ? ["--omnisynth-qa-consent"] : []),
        ...(shouldExposeQaDebugHandle({ isPackaged: app.isPackaged, qaConsentAllowed, qaPort }) ? ["--omnisynth-qa"] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  win.webContents.on("will-navigate", (e, url) => {
    if (!isTrustedAppUrl(url, APP_URL_OPTS)) e.preventDefault();
  });
  win.webContents.on("will-redirect", (e, url) => {
    if (!isTrustedAppUrl(url, APP_URL_OPTS)) e.preventDefault();
  });
  // Electron's `will-frame-navigate` delivers a single Event<WebContentsWillFrameNavigateEventParams> object (`details.url` + `details.preventDefault()`).
  win.webContents.on("will-frame-navigate", (details) => {
    let frameUrl = "";
    let parentFrameUrl = "";
    try {
      frameUrl = details.frame?.url ?? "";
      parentFrameUrl = details.frame?.parent?.url ?? "";
    } catch {
      /* frame already disposed */
    }
    const bridgePort = bridge.current?.port;
    const bridgeOrigin = bridgePort ? `http://127.0.0.1:${bridgePort}` : undefined;
    if (
      !isAllowedDesktopFrameNavigation({
        url: details.url,
        isMainFrame: details.isMainFrame,
        frameUrl,
        parentFrameUrl,
        bridgeOrigin,
        appIndexUrl: APP_URL_OPTS.appIndexUrl,
        devUrl: APP_URL_OPTS.devUrl,
      })
    ) {
      details.preventDefault();
    }
  });
  win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  win.webContents.setWindowOpenHandler(({ url, referrer }) => {
    const bridgePort = bridge.current?.port;
    const bridgeOrigin = bridgePort ? `http://127.0.0.1:${bridgePort}` : undefined;
    if (
      isAllowedDesktopWindowOpen(url, referrer?.url, {
        bridgeOrigin,
        appIndexUrl: APP_URL_OPTS.appIndexUrl,
        devUrl: APP_URL_OPTS.devUrl,
        packagedQaBlocked: isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed }),
      })
    ) {
      const safeUrl = normalizeSafeExternalUrl(url);
      if (safeUrl) void shell.openExternal(safeUrl);
    }
    return { action: "deny" };
  });

  if (DEV_URL) {
    void win.loadURL(DEV_URL);
  } else {
    void win.loadFile(APP_INDEX_PATH);
  }
  win.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    // Only reset bridge state on top-level document reloads/navigations — never on Strudel/Hydra subframe loads.
    if (isMainFrame && !isInPlace) { bridge.resetRendererState(); cancelAllAgents(); }
  });
  win.webContents.on("render-process-gone", () => {
    bridge.resetRendererState();
    cancelAllAgents();
  });
  win.webContents.on("did-finish-load", () => {
    while (win && pendingGenerate.length) win.webContents.send(IPC.bridgeGenerateRequest, pendingGenerate.shift());
  });
  win.on("closed", () => {
    bridge.resetRendererState();
    cancelAllAgents();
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
  let remaining = MAX_TOTAL_ATTACHMENT_BYTES;
  const out = paths.map((p) => {
    const cap = Math.min(MAX_ATTACHMENT_BYTES, remaining);
    if (cap <= 0) {
      skipped.push(`${basename(p)}: total attachment size exceeds ${Math.round(MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024)} MB`);
      return null;
    }
    try {
      const a = readAttachment(p, { maxBytes: cap });
      if (a) remaining = Math.max(0, remaining - a.size);
      return a;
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

class AttachmentChangedError extends Error {
  constructor() {
    super("An attachment changed or became unavailable after consent; please retry.");
    this.name = "AttachmentChangedError";
  }
}

function readAttachment(
  path: string,
  opts: {
    noFollow?: boolean;
    noFollowAncestors?: boolean;
    expectedDev?: number;
    expectedIno?: number;
    maxBytes?: number;
  } = {},
): Attachment | null {
  const ext = extname(path).toLowerCase();
  const kind: Attachment["kind"] | null = IMAGE_EXT.has(ext) ? "image" : AUDIO_EXT.has(ext) ? "audio" : TEXT_EXT.has(ext) ? "text" : null;
  if (!kind) return null;
  const limit = Math.min(MAX_ATTACHMENT_BYTES, opts.maxBytes ?? MAX_ATTACHMENT_BYTES);
  let buf: Buffer;
  try {
    buf = readRegularFileBounded(path, limit, opts);
  } catch (err) {
    if (err instanceof FileTooLargeError) {
      if (limit < MAX_ATTACHMENT_BYTES) {
        throw new Error(`${basename(path)}: total attachment size exceeds ${Math.round(MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024)} MB`);
      }
      throw new Error(`${basename(path)} is ${Math.round(err.actualBytes / 1024 / 1024)} MB; attachments are limited to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
    }
    if (opts.expectedDev !== undefined || opts.expectedIno !== undefined) {
      throw new AttachmentChangedError();
    }
    return null; // vanished, unreadable, or non-regular file: skip it, keep the others
  }
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    kind,
    name: basename(path),
    mime: Object.hasOwn(MIME, ext) ? MIME[ext] : "application/octet-stream",
    data: kind === "text" ? buf.toString("utf-8") : buf.toString("base64"),
    size: buf.byteLength,
    path,
  };
}

function isMainFrameSender(e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) return false;
  if (!e.senderFrame || e.senderFrame !== win.webContents.mainFrame) return false;
  return isTrustedAppUrl(e.senderFrame.url, APP_URL_OPTS);
}

function assertMainFrame(e: Electron.IpcMainInvokeEvent): void {
  if (!isMainFrameSender(e)) throw new Error("unauthorized IPC sender");
}

let lastManualUpdateCheckAt = 0;

const MAX_AGENT_TEXT_CHARS = 1_000_000;
function parseAgentRun(raw: unknown): AgentRunRequest {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (key: string, max: number) => {
    const item = value[key];
    if (typeof item !== "string" || item.length > max) throw new Error(`invalid agent ${key}`);
    return item;
  };
  if (!isAgentInstanceId(value.instanceId)) throw new Error("invalid agent instanceId");
  const runId = text("runId", 128).trim();
  if (!runId) throw new Error("invalid agent runId");
  // Leading dashes would be read as command-line flags.
  const model = value.model === undefined || value.model === "" ? undefined : text("model", 256);
  if (model !== undefined && !isValidAgentModel(model)) throw new Error("That is not a valid model name.");
  const media = Array.isArray(value.media) ? value.media.slice(0, 32) : [];
  let bytes = 0;
  return {
    runId, instanceId: value.instanceId, model,
    system: text("system", MAX_AGENT_TEXT_CHARS), prompt: text("prompt", MAX_AGENT_TEXT_CHARS),
    media: media.flatMap((item): AgentRunRequest["media"] => {
      if (bytes >= MAX_TOTAL_ATTACHMENT_BYTES) return [];
      const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      if ((entry.kind !== "image" && entry.kind !== "audio") || typeof entry.data !== "string") return [];
      const mime = sanitizeAttachmentMime(entry.kind, typeof entry.mime === "string" ? entry.mime : "");
      if (!mime) return [];
      const parsed = parseSafeBase64Attachment(entry.data, MAX_TOTAL_ATTACHMENT_BYTES - bytes);
      if (!parsed || bytes + parsed.bytes > MAX_TOTAL_ATTACHMENT_BYTES) return [];
      bytes += parsed.bytes;
      return [{ kind: entry.kind, mime, data: parsed.data }];
    }),
  };
}

async function approveAgent(instance: AgentInstance): Promise<boolean> {
  if (!win || win.isDestroyed()) return false;
  const { response } = await dialog.showMessageBox(win, {
    type: "warning", buttons: ["Cancel", "Save"], defaultId: 0, cancelId: 0,
    message: `Let OmniSynth run “${sanitizeCliText(instance.displayName, 80)}”?`,
    detail: formatAgentApprovalDetail(instance),
  });
  return response === 1;
}

function registerIpc(): void {
  const blockedPortsProvider = () => [bridge.current?.port, qaPort ? Number(qaPort) : null];
  setAgentBlockedLoopbackPorts(blockedPortsProvider);
  setDittoBlockedLoopbackPorts(blockedPortsProvider);
  setArtifactBlockedLoopbackPorts(blockedPortsProvider);
  setProviderBlockedLoopbackPorts(blockedPortsProvider);
  ipcMain.on(IPC.updateStatus, (event) => {
    if (isMainFrameSender(event)) event.reply(IPC.updateStatus, updateLabel);
  });
  ipcMain.on(IPC.updateCheck, (event) => {
    if (!isMainFrameSender(event)) return;
    const now = Date.now();
    if (now - lastManualUpdateCheckAt < 2_000) return;
    lastManualUpdateCheckAt = now;
    checkUpdates?.(true);
  });
  ipcMain.handle(IPC.providersDetect, async (e) => {
    assertMainFrame(e);
    const [providers, agents] = await Promise.all([detectProviders(), agentProviders().catch(() => [])]);
    return [...providers, ...agents];
  });
  let lastAgentListRefreshAt = 0;
  ipcMain.handle(IPC.agentsList, (e, refresh: unknown) => {
    assertMainFrame(e);
    let doRefresh = false;
    if (refresh === true) {
      const now = Date.now();
      if (now - lastAgentListRefreshAt >= 2_000) {
        lastAgentListRefreshAt = now;
        doRefresh = true;
      }
    }
    return listAgents(doRefresh);
  });
  ipcMain.handle(IPC.agentsSave, (e, instance: unknown) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) {
      throw new Error("Installed agents cannot be modified in packaged QA sessions.");
    }
    return saveAgent(instance, approveAgent);
  });
  ipcMain.handle(IPC.agentsRemove, (e, id: unknown) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) {
      throw new Error("Installed agents cannot be modified in packaged QA sessions.");
    }
    if (!isAgentInstanceId(id)) throw new Error("invalid provider id");
    return removeAgent(id, approveAgent);
  });
  ipcMain.handle(IPC.agentsRun, async (e, raw: unknown) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) throw new Error("Installed agents are disabled in packaged QA sessions.");
    const request = parseAgentRun(raw);
    const text = await startAgent(request, {
      openSession: (runId) => bridge.openAgentSession(runId),
      onText: (value) => { if (!e.sender.isDestroyed()) e.sender.send(IPC.agentsEvent, { runId: request.runId, type: "text", text: value }); },
      askPermission: async (instance, description) => {
        if (!win || win.isDestroyed()) return false;
        const program = sanitizeCliText(instance.config.binaryPath || DRIVER_INFO[instance.driver].binary || instance.driver, 200);
        const { response } = await dialog.showMessageBox(win, {
          type: "question", buttons: ["Don’t allow", "Allow once"], defaultId: 0, cancelId: 0,
          message: `Allow ${sanitizeCliText(instance.displayName, 80)} (${program}) to continue?`,
          detail: sanitizeCliBlock(description, 1000),
        });
        return response === 1;
      },
    });
    return { text };
  });
  ipcMain.handle(IPC.agentsCancel, (e, runId: unknown) => {
    assertMainFrame(e);
    if (typeof runId === "string") cancelAgent(runId);
  });
  ipcMain.handle(IPC.providersSetKey, (e, provider: ProviderId, key: string) => {
    assertMainFrame(e);
    if (!isAllowedSecretProvider(provider)) throw new Error(`provider "${String(provider)}" cannot store a key via IPC`);
    if (typeof key !== "string" || key.length > MAX_SECRET_VALUE_CHARS) throw new Error(`API key must be a string up to ${MAX_SECRET_VALUE_CHARS} characters`);
    if (provider === "custom") {
      const rawBaseUrl = getSecret("custom.baseUrl");
      let boundBaseUrl: string | null = null;
      if (rawBaseUrl) {
        try {
          boundBaseUrl = validateCustomBaseUrl(rawBaseUrl);
        } catch {
          boundBaseUrl = null;
        }
      }
      if (!boundBaseUrl) {
        throw new Error("Configure a valid custom provider base URL before setting a custom API key.");
      }
      updateSecrets({
        set: {
          "custom.key": key.trim(),
          "custom.keyBaseUrl": boundBaseUrl,
        },
      });
      return;
    }
    setSecret(provider, key.trim());
  });
  ipcMain.handle(IPC.providersClearKey, (e, provider: ProviderId) => {
    assertMainFrame(e);
    if (!isAllowedSecretProvider(provider)) throw new Error(`provider "${String(provider)}" cannot clear a key via IPC`);
    if (provider === "custom") {
      updateSecrets({ del: ["custom.key", "custom.keyBaseUrl"] });
      return;
    }
    deleteSecret(provider);
  });
  ipcMain.handle(IPC.providersSetCustom, (e, baseUrl: string, model: string) => {
    assertMainFrame(e);
    const validatedUrl = validateCustomBaseUrl(baseUrl);
    if (isBlockedLoopbackPortUrl(validatedUrl, [bridge.current?.port, qaPort ? Number(qaPort) : null])) {
      throw new Error("Custom provider URL cannot target OmniSynth's own local bridge or QA debugging port.");
    }
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed }) && !isLoopbackServiceUrl(validatedUrl)) {
      throw new Error("Non-loopback custom provider URLs are disabled in packaged QA sessions.");
    }
    if (typeof model !== "string" || model.length > MAX_IPC_IDENTIFIER_CHARS) throw new Error(`custom model must be a string up to ${MAX_IPC_IDENTIFIER_CHARS} characters`);
    const prevBaseUrl = getSecret("custom.baseUrl");
    let prevNormalized: string | null = null;
    if (prevBaseUrl) {
      try {
        prevNormalized = validateCustomBaseUrl(prevBaseUrl);
      } catch {
        prevNormalized = null;
      }
    }
    // Clear stored custom API key whenever the previous base URL is missing, undecryptable,
    // invalid, or differs from `validatedUrl` so multi-tenant proxy path redirection or
    // partial keychain migration cannot send a stale key to a different origin/path.
    let clearCustomKey = false;
    if (prevNormalized !== validatedUrl) {
      clearCustomKey = true;
    }
    updateSecrets({
      del: clearCustomKey ? ["custom.key", "custom.keyBaseUrl"] : [],
      set: {
        "custom.baseUrl": validatedUrl,
        "custom.model": model.trim(),
      },
    });
  });

  ipcMain.handle(IPC.inferenceChat, (e, req: ChatRequest) => {
    assertMainFrame(e);
    if (!req || typeof req !== "object" || !isValidProviderId(req.provider)) throw new Error("invalid inference provider");
    const blockedPorts = [bridge.current?.port, qaPort ? Number(qaPort) : null];
    if (
      req.provider === "custom" &&
      isBlockedLoopbackPortUrl(getSecret("custom.baseUrl"), blockedPorts)
    ) {
      throw new Error("Custom provider URL cannot target OmniSynth's own local bridge or QA debugging port.");
    }
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) {
      if (req.provider !== "custom" || !isLoopbackServiceUrl(getSecret("custom.baseUrl"))) {
        throw new Error("External inference providers are disabled in packaged QA sessions.");
      }
    }
    if (typeof req.model !== "string" || !req.model.trim()) throw new Error("invalid inference model");
    if (!Array.isArray(req.messages)) throw new Error("invalid inference messages");
    return chat(req, { blockedPorts });
  });
  ipcMain.handle(IPC.inferenceCancel, (e, id: string) => {
    assertMainFrame(e);
    if (typeof id !== "string" || id.length > MAX_IPC_IDENTIFIER_CHARS) return;
    cancelChat(id);
  });
  ipcMain.handle(IPC.inferenceModels, (e, provider: ProviderId) => {
    assertMainFrame(e);
    if (!isValidProviderId(provider)) throw new Error("invalid inference provider");
    const blockedPorts = [bridge.current?.port, qaPort ? Number(qaPort) : null];
    if (
      provider === "custom" &&
      isBlockedLoopbackPortUrl(getSecret("custom.baseUrl"), blockedPorts)
    ) {
      throw new Error("Custom provider URL cannot target OmniSynth's own local bridge or QA debugging port.");
    }
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) {
      if (provider !== "custom" || !isLoopbackServiceUrl(getSecret("custom.baseUrl"))) {
        throw new Error("External inference model listing is disabled in packaged QA sessions.");
      }
    }
    return listModels(provider, { blockedPorts });
  });

  ipcMain.handle(IPC.artifacts, async (e, request) => {
    assertMainFrame(e);
    if (!isPackagedQaArtifactsAllowed({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) {
      if (request && typeof request === "object" && !Array.isArray(request) && (request as { action?: unknown }).action === "status") {
        return "disabled";
      }
      throw new Error("Ditto Files is disabled in packaged QA sessions.");
    }
    const answer = await runArtifactRequest(request, { parentWindow: win ?? undefined });
    // A page that was taken down is no longer where its song is published.
    if (request.action === "revoke" && answer === true && !projectFilesBlocked) projectStore().forgetPage(request.id);
    return answer;
  });
  ipcMain.handle(IPC.dittoStatus, (e) => {
    assertMainFrame(e);
    return dittoStatus();
  });
  const assertPackagedQaDittoAllowed = (opts: { requireApi?: boolean; requireRouter?: boolean } = {}) => {
    let apiBase: string | undefined;
    let sessionApiBase: string | undefined;
    let routerBase: string | undefined;
    try {
      apiBase = dittoApiBase();
    } catch {
      apiBase = undefined;
    }
    try {
      sessionApiBase = readDittoSession().apiBaseUrl;
    } catch {
      sessionApiBase = undefined;
    }
    try {
      routerBase = dittoRouterBase();
    } catch {
      routerBase = undefined;
    }
    const blockedPorts = [bridge.current?.port, qaPort ? Number(qaPort) : null];
    if (
      (opts.requireApi !== false &&
        (isBlockedLoopbackPortUrl(apiBase, blockedPorts) || isBlockedLoopbackPortUrl(sessionApiBase, blockedPorts))) ||
      (opts.requireRouter !== false && isBlockedLoopbackPortUrl(routerBase, blockedPorts))
    ) {
      throw new Error("Ditto service URL cannot target OmniSynth's own local bridge or QA debugging port.");
    }
    if (
      !isPackagedQaDittoAllowed({
        isPackaged: app.isPackaged,
        qaPort,
        qaConsentAllowed,
        apiBase: sessionApiBase ?? apiBase,
        routerBase,
        requireApi: opts.requireApi,
        requireRouter: opts.requireRouter,
      }) ||
      (sessionApiBase !== undefined &&
        sessionApiBase !== apiBase &&
        !isPackagedQaDittoAllowed({
          isPackaged: app.isPackaged,
          qaPort,
          qaConsentAllowed,
          apiBase,
          routerBase,
          requireApi: opts.requireApi,
          requireRouter: opts.requireRouter,
        }))
    ) {
      throw new Error("External Ditto requests are disabled in packaged QA sessions.");
    }
  };
  ipcMain.handle(IPC.dittoCredits, async (e) => {
    assertMainFrame(e);
    let routerBase: string | undefined;
    try {
      routerBase = dittoRouterBase();
    } catch {
      routerBase = undefined;
    }
    if (isBlockedLoopbackPortUrl(routerBase, [bridge.current?.port, qaPort ? Number(qaPort) : null])) {
      return null;
    }
    if (
      !isPackagedQaDittoAllowed({
        isPackaged: app.isPackaged,
        qaPort,
        qaConsentAllowed,
        routerBase,
        requireApi: false,
        requireRouter: true,
      })
    ) {
      return null;
    }
    // Router keys only: an account key (above all a Ditto Desktop one) never goes to the router.
    const key = routerKey(readDittoSession(), loginEnv());
    if (!key) return null;
    try {
      return await creditSnapshot(key);
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.bridgeInfo, (e) => {
    assertMainFrame(e);
    return bridge.publicInfo;
  });
  ipcMain.handle(IPC.bridgeReadAttachments, (e, grantId: unknown) => {
    assertMainFrame(e);
    if (isPackagedQaFileReadBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return [];
    if (typeof grantId !== "string" || !grantId) return [];
    return bridge.consumeAttachmentGrant(grantId);
  });
  ipcMain.on(IPC.bridgeReply, (e, reply: BridgeReply) => {
    if (!isMainFrameSender(e)) return;
    bridge.onReply(reply);
  });
  ipcMain.handle(IPC.dittoLogin, async (e) => {
    assertMainFrame(e);
    try {
      assertPackagedQaDittoAllowed();
      await deviceLogin((code) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.dittoLoginCode, code);
        // Only open a verified Ditto verification page matching the configured API origin.
        try {
          const safeUrl = validateDeviceVerificationUrl(code.verification_url, dittoApiBase());
          if (!isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) {
            void shell.openExternal(safeUrl);
          }
        } catch {
          /* malformed or untrusted URL: the code is still shown in Settings */
        }
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  });
  ipcMain.handle(IPC.dittoLogout, (e) => {
    assertMainFrame(e);
    assertPackagedQaDittoAllowed();
    return logout();
  });
  ipcMain.handle(IPC.dittoListEndpoints, (e) => {
    assertMainFrame(e);
    assertPackagedQaDittoAllowed();
    return listEndpoints();
  });
  ipcMain.handle(IPC.dittoCreateEndpoint, (e, model?: string) => {
    assertMainFrame(e);
    assertPackagedQaDittoAllowed();
    if (model !== undefined && (typeof model !== "string" || model.length > MAX_IPC_IDENTIFIER_CHARS)) {
      throw new Error(`model must be a string up to ${MAX_IPC_IDENTIFIER_CHARS} characters`);
    }
    return createEndpoint(model);
  });
  ipcMain.handle(IPC.dittoUseEndpoint, (e, id: string) => {
    assertMainFrame(e);
    assertPackagedQaDittoAllowed();
    if (typeof id !== "string" || !id.trim() || id.length > MAX_IPC_IDENTIFIER_CHARS) {
      throw new Error(`endpoint id must be a non-empty string up to ${MAX_IPC_IDENTIFIER_CHARS} characters`);
    }
    return useEndpoint(id);
  });

  ipcMain.handle(IPC.filesPick, async (e, kinds: Array<"image" | "audio" | "text">) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return [];
    const list = Array.isArray(kinds) ? kinds : [];
    const filters = [];
    if (list.includes("image")) filters.push({ name: "Images", extensions: [...IMAGE_EXT].map((x) => x.slice(1)) });
    if (list.includes("audio")) filters.push({ name: "Audio", extensions: [...AUDIO_EXT].map((x) => x.slice(1)) });
    if (list.includes("text")) filters.push({ name: "Text", extensions: [...TEXT_EXT].map((x) => x.slice(1)) });
    const result = await dialog.showOpenDialog(win!, { properties: ["openFile", "multiSelections"], filters });
    if (result.canceled) return [];
    return readAttachmentsReportingSkips(result.filePaths).filter((a): a is Attachment => a !== null);
  });
  // Dropped files are read directly from browser-granted File objects inside the sandboxed
  // renderer (Composer.tsx) rather than accepting renderer-asserted paths in the main process.
  function projectsDirectory() {
    try {
      // A test profile must never write songs into the person's own Music folder.
      const directory = qaUserData ? join(qaUserData, "Projects") : join(app.getPath("music"), "OmniSynth", "Projects");
      mkdirSync(directory, { recursive: true });
      return directory;
    } catch {
      // Sandboxed, offline or read-only Music volumes must not block the picker.
      return undefined;
    }
  }
  const MAX_SONG_JSON_BYTES = 16 * 1024 * 1024;
  ipcMain.handle(IPC.filesExportWave, (e, json: string, cycles: number) => {
    assertMainFrame(e);
    if (!win || isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return false;
    return exportProjectWave(win, json, cycles);
  });
  ipcMain.handle(IPC.filesExportSong, (e, request: unknown) => {
    assertMainFrame(e);
    if (!win || isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return null;
    return exportSong(win, parseSongExport(request));
  });
  ipcMain.handle(IPC.filesMasterSong, (e, request: unknown) => {
    assertMainFrame(e);
    if (!win || isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return null;
    return masterSongFile(win, request);
  });
  ipcMain.handle(IPC.filesCancelMaster, (e) => {
    assertMainFrame(e);
    return cancelMaster();
  });
  ipcMain.handle(IPC.filesSaveMaster, (e, name: unknown) => {
    assertMainFrame(e);
    if (!win || isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return null;
    return saveMaster(win, name);
  });
  ipcMain.handle(IPC.filesCheckMix, (e, request: unknown) => {
    assertMainFrame(e);
    if (!win || isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return null;
    return checkMix(win, request);
  });
  const projectFilesBlocked = isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed });
  let openStore: ReturnType<typeof createProjectStore> | undefined;
  const projectStore = () => openStore ??= createProjectStore({ dataDir: app.getPath("userData"), projectsDir: projectsDirectory });
  const projectFiles = <T,>(channel: string, run: (...args: unknown[]) => T) => ipcMain.handle(channel, (e, ...args: unknown[]) => {
    assertMainFrame(e);
    return projectFilesBlocked ? null : run(...args);
  });
  projectFiles(IPC.projectsSave, (request) => projectStore().save(request));
  projectFiles(IPC.projectsList, () => projectStore().list());
  projectFiles(IPC.projectsOpen, (id) => projectStore().open(id));
  projectFiles(IPC.projectsVersions, (id) => projectStore().versions(id));
  projectFiles(IPC.projectsVersion, (id, version) => projectStore().version(id, version));
  projectFiles(IPC.projectsPage, (id) => projectStore().page(id));
  projectFiles(IPC.projectsSetPage, (id, page) => projectStore().setPage(id, page));
  projectFiles(IPC.projectsPageIds, () => projectStore().pageIds());
  // The closing window waits for this reply, so the last edit is on disk before the app quits.
  ipcMain.on(IPC.projectsSaveNow, (e, request: unknown) => {
    try {
      if (isMainFrameSender(e) && !projectFilesBlocked) projectStore().saveNow(request);
    } catch (error) {
      console.error("[omnisynth] could not save the open project:", errorMessage(error));
    } finally { e.returnValue = null; }
  });
  ipcMain.handle(IPC.filesSaveJson, async (e, suggestedName: string, json: string, chat: unknown, project: unknown) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return null;
    if (typeof json !== "string") throw new Error("song JSON must be a string");
    if (Buffer.byteLength(json, "utf-8") > MAX_SONG_JSON_BYTES) {
      throw new Error(`song file exceeds maximum size of ${MAX_SONG_JSON_BYTES / 1024 / 1024} MB`);
    }
    readProject(json);
    const safeName = sanitizeSuggestedFilename(suggestedName);
    const directory = projectsDirectory();
    const result = await dialog.showSaveDialog(win!, { defaultPath: directory ? join(directory, safeName) : safeName, filters: [{ name: "OmniSynth project", extensions: ["omnisynth"] }] });
    if (result.canceled || !result.filePath) return null;
    const saveDir = dirname(result.filePath);
    const saveAnchor = prepareSafeOutputDir(saveDir, "save folder");
    writeOutputFileAtomic(result.filePath, json, { mode: 0o600, baseDir: saveDir, baseAnchor: saveAnchor });
    projectStore().noteCopy(result.filePath, chat, project);
    return result.filePath;
  });
  ipcMain.handle(IPC.filesOpenJson, async (e) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return null;
    const result = await dialog.showOpenDialog(win!, { defaultPath: projectsDirectory(), properties: ["openFile"], filters: [{ name: "OmniSynth project", extensions: ["omnisynth", "json"] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const filePath = result.filePaths[0];
    try {
      return projectStore().openPath(filePath);
    } catch (err) {
      if (err instanceof FileTooLargeError) {
        throw new Error(`song file is ${Math.round(err.actualBytes / 1024 / 1024)} MB; song files are limited to ${MAX_SONG_JSON_BYTES / 1024 / 1024} MB`);
      }
      throw err;
    }
  });

  ipcMain.handle(IPC.shellOpenExternal, (e, url: string) => {
    assertMainFrame(e);
    if (isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed })) return Promise.resolve();
    const safeUrl = normalizeSafeExternalUrl(url);
    if (safeUrl) return shell.openExternal(safeUrl);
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
  if (process.platform === "win32") {
    const { response } = await dialog.showMessageBox({
      type: "question", buttons: ["Install", "Cancel"], defaultId: 0, cancelId: 1,
      message: "Install the omnisynth command?",
      detail:
        "OmniSynth includes `omnisynth`, a command-line tool that renders, checks and analyzes Strudel code and OmniSynth songs headlessly with this app's own engine, and drives the open app. It is handy in a terminal and for coding agents.\n\n" +
        `This adds one folder to your user PATH:\n  ${join(process.resourcesPath, "bin")}\n\nUninstalling OmniSynth removes it.`,
    });
    if (response !== 0) return;
    try {
      const result = await addToWindowsPath(process.resourcesPath);
      await dialog.showMessageBox({ type: "info", message: result === "present" ? "The omnisynth command is already installed." : "Installed the omnisynth command.", detail: "Open a new terminal, then try:\n  omnisynth doctor\n  omnisynth --help" });
    } catch (err) {
      await dialog.showMessageBox({ type: "error", message: "Could not install the omnisynth command.", detail: `${errorMessage(err)}\n\nAdd this folder to your PATH yourself:\n  ${join(process.resourcesPath, "bin")}` });
    }
    return;
  }
  if (launcher.startsWith("/Volumes/") || launcher.includes("/AppTranslocation/")) {
    await dialog.showMessageBox({ type: "warning", message: "Move OmniSynth to Applications first.", detail: "The command links into this copy of the app, so it must not run from a disk image or a temporary location." });
    return;
  }
  const shellPath = loginEnv().PATH ?? process.env.PATH ?? "";
  const plan = planCliLink(launcher, { home: resolveTrustedUserHome(), path: shellPath });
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

let updateLabel = "";
let checkUpdates: ((userInitiated?: boolean) => void) | null = null;

function installMenu(): void {
  const mac = process.platform === "darwin";
  const windows = process.platform === "win32";
  if (!mac && !windows) return;
  const enabled = app.isPackaged && !qaUserData && !qaPort && process.arch === (mac ? "arm64" : "x64") &&
    JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")).updatesEnabled === true;
  const setLabel = (text: string) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("updates");
    if (item) item.label = text;
    updateLabel = text;
    if (win && !win.isDestroyed()) win.webContents.send(IPC.updateStatus, text);
  };
  const show = async (options: Electron.MessageBoxOptions) => (await dialog.showMessageBox(options)).response;
  const check = !enabled ? null
    : mac ? createUpdates(autoUpdater, app.getVersion(), setLabel, show)
    : createDownloadUpdates(async () => {
        const response = await net.fetch(`${RELEASE_DOWNLOADS}/windows-x64.json`, { bypassCustomProtocolHandlers: true, credentials: "omit", signal: AbortSignal.timeout(30_000) });
        return readWindowsUpdateFeed(response);
      }, app.getVersion(), setLabel, show, (url) => shell.openExternal(url));
  const appItems: MenuItemConstructorOptions[] = [
    { label: "Download Latest Release…", visible: !!check, click: () => {
      void shell.openExternal("https://github.com/omniaura/omnisynth/releases/latest").catch(() =>
        dialog.showErrorBox("Couldn’t open your browser", "Visit github.com/omniaura/omnisynth/releases/latest"));
    } },
    { id: "updates", label: "Check for Updates…", visible: !!check, click: () => void check?.(true) },
    { type: "separator" },
    { label: "Install 'omnisynth' Command in PATH…", click: () => void installCliCommand() },
  ];
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{
      label: app.name,
      submenu: [
        { role: "about" },
        ...appItems,
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    } satisfies MenuItemConstructorOptions] : []),
    { label: "File", submenu: [
      ...[
        ["New Project", "CommandOrControl+N", "new"],
        ["Open Project…", "CommandOrControl+O", "open"],
        ["Import Share Link…", "CommandOrControl+Shift+O", "import"],
        ["Save Now", "CommandOrControl+S", "save"],
        ["Save a Copy…", undefined, "copy"],
        ["Earlier Versions…", undefined, "versions"],
        ["Publish…", "CommandOrControl+Shift+S", "share"],
      ].map(([label, accelerator, action]) => ({
        label, accelerator, click: () => {
          if (win && !win.isDestroyed()) win.webContents.send(IPC.projectAction, action);
        },
      })),
      { type: "separator" }, { role: mac ? "close" : "quit" },
    ] },
    {
      label: "Edit",
      submenu: [
        { label: "Undo", accelerator: "CommandOrControl+Z", click: () => { if (win && !win.isDestroyed()) win.webContents.send(IPC.projectHistory, "undo"); } },
        { label: "Redo", accelerator: "CommandOrControl+Shift+Z", click: () => { if (win && !win.isDestroyed()) win.webContents.send(IPC.projectHistory, "redo"); } },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
      ],
    },
    { role: "viewMenu" },
    { role: "windowMenu" },
    ...(windows ? [{ label: "Help", submenu: [...appItems, { type: "separator" }, { role: "about" }] } satisfies MenuItemConstructorOptions] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (check) {
    updateLabel = "Check for Updates…";
    checkUpdates = check;
    setTimeout(check, 30_000).unref();
    setInterval(check, 4 * 60 * 60 * 1000).unref();
  }
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

// Fail closed on TLS client-certificate requests so Chromium never silently auto-selects an OS Keychain certificate.
app.on("select-client-certificate", (event, _webContents, _url, _certificateList, callback) => {
  event.preventDefault();
  callback();
});

if (hasSingleInstanceLock && !cliMode) registerIpc();

if (hasSingleInstanceLock) {
app.whenReady().then(async () => {
  if (cliMode) return;
  // Deny browser permission, hardware device, display-capture, and Bluetooth prompts by default.
  // Also deny microphone access whenever a CDP QA port is exposed so an unprivileged local process
  // cannot inherit macOS microphone TCC grants from signed OmniSynth.app over loopback CDP.
  const studioFrame = (wc: Electron.WebContents | null, main: boolean, url?: string) =>
    !!win && !win.isDestroyed() && wc === win.webContents && main && !!url && isTrustedAppUrl(url, APP_URL_OPTS);
  const allowMicrophone = !qaPort && !isPackagedQaCapabilityBlocked({ isPackaged: app.isPackaged, qaPort, qaConsentAllowed });
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes;
    callback(allowMicrophone && permission === "media" && types?.length === 1 && types[0] === "audio" &&
      studioFrame(wc, details.isMainFrame, details.requestingUrl));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) =>
    allowMicrophone && permission === "media" && details.mediaType === "audio" && studioFrame(wc, details.isMainFrame, details.requestingUrl));
  session.defaultSession.setDevicePermissionHandler(() => false);
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  session.defaultSession.setBluetoothPairingHandler?.((_details, callback) => callback({ confirmed: false }));
  // Block unsolicited Chromium downloads; legitimate desktop exports use native Save dialogs via IPC.
  session.defaultSession.on("will-download", (event, item) => {
    event.preventDefault();
    item.cancel();
  });
  // Prevent untrusted code in the /strudel/ or /hydra/ iframes (and any spawned workers)
  // from reaching internal/loopback hosts, non-GET methods, WebSockets, or the bridge API.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    let frameUrl = "";
    let parentFrameUrl = "";
    try {
      frameUrl = details.frame?.url ?? "";
      parentFrameUrl = details.frame?.parent?.url ?? "";
    } catch {
      /* frame already disposed */
    }
    if (!frameUrl) frameUrl = details.referrer ?? "";
    const bridgePort = bridge.current?.port;
    const bridgeOrigin = bridgePort ? `http://127.0.0.1:${bridgePort}` : undefined;
    const ctx = {
      url: details.url,
      method: details.method,
      resourceType: details.resourceType,
      frameUrl,
      parentFrameUrl,
      bridgeOrigin,
      appIndexUrl: APP_URL_OPTS.appIndexUrl,
      devUrl: APP_URL_OPTS.devUrl,
    };
    callback(isBlockedDesktopSessionRequest(ctx) ? { cancel: true } : {});
  });
  // Route external HTTPS requests from untrusted frames through connection-pinned public-IP
  // validation (closing TOCTOU DNS rebinding) under a shared concurrency + aggregate memory
  // budget, while letting trusted app frame requests pass through Chromium's network stack.
  const pinnedHttpsBudget = createPinnedHttpsBudget();
  session.defaultSession.protocol.handle("https", async (request) => {
    const bridgePort = bridge.current?.port;
    const bridgeOrigin = bridgePort ? `http://127.0.0.1:${bridgePort}` : undefined;
    const decision = classifyDesktopHttpsRequest({
      url: request.url,
      method: request.method,
      mode: request.mode,
      destination: request.destination,
      origin: request.headers.get("origin"),
      referrer: request.referrer,
      bridgeOrigin,
      appIndexUrl: APP_URL_OPTS.appIndexUrl,
      devUrl: APP_URL_OPTS.devUrl,
    });
    if (decision === "block") return Response.error();
    if (decision === "passthrough") {
      return net.fetch(request, { bypassCustomProtocolHandlers: true });
    }
    try {
      const reqHeaders: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        reqHeaders[key.toLowerCase()] = value;
      });
      const method = request.method.toUpperCase() === "HEAD" ? "HEAD" : "GET";
      const res = await fetchPinnedPublicHttps(request.url, {
        method,
        headers: reqHeaders,
        // Electron's `protocol.handle` always surfaces `request.redirect === "follow"` regardless
        // of the renderer's `fetch(..., { redirect })` mode. Use `"manual"` here so validated 3xx
        // responses (with public-HTTPS-checked `Location`) return to Chromium, which then enforces
        // `redirect: "error" | "manual" | "follow"`, CSP `connect-src`, and `Response.url` natively.
        redirect: resolveDesktopPinnedRedirectMode(request.redirect === "error" ? "error" : "manual"),
        signal: request.signal,
        budget: pinnedHttpsBudget,
      });
      return buildBudgetedHttpsResponse(res, method, request.signal);
    } catch {
      return Response.error();
    }
  });
  // Read the login-shell environment off the main thread before the first IPC needs it.
  void warmLoginEnv();
  // Re-verify the disposable QA profile directory immediately before starting the bridge
  // and opening the window so a post-startup symlink swap cannot mount the real user profile.
  if (qaUserData && !isDisposableQaProfileDir(qaUserData, protectedDefaultUserDataDirs)) {
    console.error("[omnisynth] refusing tampered or non-disposable QA user-data directory.");
    app.quit();
    return;
  }
  installMenu();
  try {
    const info = await bridge.start();
    console.log(`[omnisynth] bridge listening on 127.0.0.1:${info.port}`);
    // Clear any pre-existing Service Workers and persistent site storage on the dedicated sandbox/bridge
    // origin before opening the window so stale state can never intercept or persist across /strudel/ or /hydra/.
    try {
      await session.defaultSession.clearStorageData({
        origin: `http://127.0.0.1:${info.port}`,
        storages: ["serviceworkers", "cookies", "filesystem", "indexdb", "localstorage", "cachestorage", "websql"],
      });
    } catch (clearErr) {
      console.error("[omnisynth] failed to clear stale sandbox storage:", errorMessage(clearErr));
      bridge.stop();
      app.quit();
      return;
    }
  } catch (err) {
    console.warn("[omnisynth] bridge failed to start:", errorMessage(err));
  }
  createWindow();
  const link = process.argv.find((a) => a.startsWith(`${PROTOCOL}://`));
  if (link) handleDeepLink(link);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  // The CLI swaps its hidden window between renders, and exits by itself when it is done.
  if (process.platform !== "darwin" && !cliMode) app.quit();
});
let quittingAfterWaveCleanup = false;
app.on("before-quit", (event) => {
  cancelAllAgents();
  if (!quittingAfterWaveCleanup && hasActiveProjectWaveExport()) {
    event.preventDefault();
    quittingAfterWaveCleanup = true;
    void cleanupProjectWaveExports().finally(() => {
      bridge.stop();
      app.quit();
    });
    return;
  }
  bridge.stop();
});
if (!cliMode) {
  process.once("SIGTERM", () => app.quit());
}
}
