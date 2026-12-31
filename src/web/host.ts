import { createArtifactController } from "../../electron/artifacts-controller";
import type { OmniSynthBridge, ProviderInfo } from "../../shared/ipc";
import { cancelChat, chat, listModels } from "../agent/client";
import { account, request, signOut } from "./account";
import { createFiles } from "./files";
import { webAddress } from "./address";
import { setStudioTakesOwner } from "../lib/site";

setStudioTakesOwner(() => account.session()?.id ?? null);

/**
 * What the desktop app gives the studio, given here by the browser and the
 * signed-in Ditto account. There are no installed agents, keys or local bridge.
 */

const leaveStudio = async () => {
  await signOut();
  location.replace("/");
};

const files = createFiles(request, localStorage);
const runArtifacts = createArtifactController({
  files: files.artifacts({
    signedIn: () => account.session() !== null,
    handle: () => account.session()?.handle ?? null,
    signOut: () => { void leaveStudio().catch(() => {}); },
  }),
  clipboard: { readText: () => "", clear() {} },
  openExternal: async () => {},
  showMessageBox: async ({ message, detail }) => ({ response: confirm(`${message}\n\n${detail}`) ? 1 : 0 }),
});

const desktopOnly = async (): Promise<never> => { throw new Error("This needs the OmniSynth desktop app."); };
const nothing = () => () => {};

function download(name: string, json: string) {
  const link = document.createElement("a"), url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    const waiting = new AbortController();
    const settle = () => { waiting.abort(); resolve(input.files?.[0] ?? null); };
    input.onchange = input.oncancel = settle;
    // Older browsers never say that the chooser was closed. Someone using the page again has closed it.
    // Focus alone is no sign of that: on a phone it can come back while they are still choosing.
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, settle, { capture: true, signal: waiting.signal });
    input.click();
  });
}
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export const host: OmniSynthBridge = {
  platform: "web",
  version: "",
  qa: false,
  qaAutoConsent: false,
  artifacts: (request) => runArtifacts(request),
  updates: { subscribe: nothing, check() {} },
  providers: {
    detect: async (): Promise<ProviderInfo[]> => [{ id: "ditto", label: "Ditto", baseUrl: "https://router.heyditto.ai/v1", authenticated: account.canSpend(), note: "your Ditto credits" }],
    setKey: desktopOnly, clearKey: desktopOnly, setCustom: desktopOnly,
  },
  inference: { chat, cancel: cancelChat, models: listModels },
  agents: { list: async () => [], save: desktopOnly, remove: desktopOnly, run: desktopOnly, cancel: desktopOnly, onEvent: nothing },
  ditto: {
    status: async () => ({ loggedIn: account.session() !== null, source: "app", cliInstalled: false, hasEndpointKey: false, dittoDesktop: { installed: false, linked: false } }),
    // An app is never told someone's balance. Ditto holds it to the daily limit they chose.
    credits: async () => null,
    login: desktopOnly, logout: leaveStudio, listEndpoints: async () => [], createEndpoint: desktopOnly, useEndpoint: desktopOnly,
  },
  files: {
    pick: desktopOnly,
    exportWave: desktopOnly,
    exportSong: desktopOnly,
    masterSong: desktopOnly,
    async cancelMaster() {},
    saveMaster: desktopOnly,
    // Null means no check: a browser cannot render the song to measure it.
    checkMix: async () => null,
    async saveJson(name, json) { download(name, json); return "your downloads"; },
    async openJson() {
      const file = await pickFile(".omnisynth,.json");
      if (!file) return null;
      if (file.size > MAX_FILE_BYTES) throw new Error("Project exceeds 16 MB.");
      // No path: this file is only read. The song gets a place in Ditto once it changes.
      return { id: "", path: "", fileName: file.name, json: await file.text() };
    },
  },
  projects: files.projects,
  shell: {
    async openExternal(url) {
      const safe = webAddress(url);
      if (safe) window.open(safe, "_blank", "noopener,noreferrer");
    },
  },
  bridge: { info: async () => null, readGenerateAttachments: async () => [], onCall: nothing, onGenerateRequest: nothing },
};
