import type { AutoUpdater, MessageBoxOptions } from "electron";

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
        detail: `You’re running ${version}. Save your work before restarting. If you wait, the update installs when you quit.`,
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
