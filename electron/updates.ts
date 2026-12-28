import type { AutoUpdater, MessageBoxOptions } from "electron";
import { readBoundedResponseJson } from "../shared/http.ts";

export const RELEASE_DOWNLOADS = "https://github.com/omniaura/omnisynth/releases/latest/download";
export const WINDOWS_INSTALLER = "OmniSynth-windows-x64.exe";
export const MAX_UPDATE_FEED_BYTES = 64 * 1024;

/** Parse a Windows update feed response with HTTPS verification and a hard byte cap. */
export async function readWindowsUpdateFeed(response: Response, maxBytes = MAX_UPDATE_FEED_BYTES): Promise<unknown> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (response.url && URL.parse(response.url)?.protocol !== "https:") {
    throw new Error("Update feed redirected to a non-HTTPS URL");
  }
  return readBoundedResponseJson(response, maxBytes);
}

/** True when `next` is a later stable version than `current`. */
export function isNewerVersion(next: unknown, current: string): next is string {
  const parse = (value: unknown) => typeof value === "string" ? /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(value)?.slice(1).map(Number) : undefined;
  const a = parse(next), b = parse(current);
  if (!a || !b) return false;
  const i = a.findIndex((part, index) => part !== b[index]);
  return i >= 0 && a[i] > b[i];
}

/**
 * Windows installers are not signed yet, so the app never installs one by itself.
 * It says when a newer version exists and opens the download in the browser.
 */
export function createDownloadUpdates(
  readFeed: () => Promise<unknown>,
  version: string,
  setLabel: (text: string) => void,
  show: (options: MessageBoxOptions) => Promise<number>,
  open: (url: string) => Promise<void>,
) {
  let busy = false;
  return async function check(userInitiated = false): Promise<void> {
    if (busy) return;
    busy = true;
    const idle = "Check for Updates…";
    let label = idle;
    try {
      setLabel("Checking for Updates…");
      const next = (await readFeed() as { version?: unknown } | null)?.version;
      const newer = isNewerVersion(next, version);
      if (newer) label = `Download OmniSynth ${next}…`;
      setLabel(label);
      if (!userInitiated) return;
      if (!newer) {
        await show({ type: "info", message: "OmniSynth is up to date", detail: `You’re running ${version}.` });
        return;
      }
      const choice = await show({
        type: "info", message: `OmniSynth ${next} is available`,
        detail: `You’re running ${version}. Your browser downloads the installer. Close OmniSynth before you run it. Your songs and settings are kept.`,
        buttons: ["Download", "Later"], defaultId: 0, cancelId: 1,
      });
      if (choice === 0) await open(`${RELEASE_DOWNLOADS}/${WINDOWS_INSTALLER}`);
    } catch {
      setLabel(label);
      if (userInitiated) {
        await show({ type: "warning", message: "Couldn’t check for updates", detail: "Check your connection and try again, or visit github.com/omniaura/omnisynth/releases/latest" }).catch(() => -1);
      }
    } finally {
      busy = false;
    }
  };
}

export function createUpdates(
  updater: AutoUpdater,
  version: string,
  setLabel: (text: string) => void,
  show: (options: MessageBoxOptions) => Promise<number>,
) {
  let state: "idle" | "checking" | "downloading" | "ready" = "idle";
  let manual = false;
  let target = "";
  let prompting = false;

  async function notify(options: MessageBoxOptions) {
    try {
      return await show(options);
    } catch {
      // A closing app can reject a dialog. Never treat that as consent.
      return -1;
    }
  }

  async function prompt() {
    if (prompting) return;
    prompting = true;
    try {
      const choice = await notify({
        type: "info", message: `OmniSynth ${target} is ready`,
        detail: `You’re running ${version}. Your open project is saved before OmniSynth restarts. If you wait, the update installs when you quit.`,
        buttons: ["Restart and Install", "Later"], defaultId: 1, cancelId: 1,
      });
      if (choice === 0 && state === "ready") updater.quitAndInstall();
    } catch {
      setLabel("Retry Restart…");
    } finally {
      prompting = false;
    }
  }

  function finish(error?: Error) {
    const shouldNotify = manual;
    manual = false;
    state = "idle";
    setLabel(error ? "Retry Update…" : "Check for Updates…");
    if (shouldNotify && !prompting) {
      prompting = true;
      void notify({
        type: error ? "warning" : "info",
        message: error ? "Couldn’t update OmniSynth" : "OmniSynth is up to date",
        detail: error ? "Check your connection and run OmniSynth from Applications. Try again or choose Download Latest Release from the OmniSynth menu." : `You’re running ${version}.`,
       }).finally(() => {
         prompting = false;
         if (state === "ready") void prompt();
       });
    }
  }

  updater.on("error", finish);
  updater.on("update-not-available", () => finish());
  updater.on("update-available", () => {
    state = "downloading";
    setLabel("Downloading Update…");
  });
  updater.on("update-downloaded", (_event, _notes, name) => {
    target = name;
    state = "ready";
    setLabel(`Restart to Install ${target}…`);
    void prompt();
  });

  return function check(userInitiated = false) {
    if (state === "ready") {
      if (userInitiated) void prompt();
      return;
    }
    if (userInitiated && prompting) return;
    manual ||= userInitiated;
    if (state !== "idle") return;
    state = "checking";
    setLabel("Checking for Updates…");
    try {
      updater.setFeedURL({
        url: "https://github.com/omniaura/omnisynth/releases/latest/download/mac-arm64.json",
        // Static JSONFILE mode consumes currentRelease + releases[].updateTo.
        // https://github.com/electron/electron/blob/v42.11.18/shell/browser/auto_updater_mac.mm#L82-L89
        serverType: "json",
      });
      updater.checkForUpdates();
    } catch (error) {
      finish(error as Error);
    }
  };
}
