import { contextBridge, ipcRenderer, webUtils } from "electron";
import { IPC, type Attachment, type BridgeCall, type BridgeGenerateArgs, type DittoDeviceCode, type OmniSynthBridge } from "../shared/ipc";

// Generate requests (deep links) can arrive after did-finish-load but before the
// renderer subscribes; buffer them here, from preload time, until a handler exists.
const MAX_PENDING_GENERATE = 16;
const generateHandlers = new Set<(args: BridgeGenerateArgs) => void>();
const pendingGenerate: BridgeGenerateArgs[] = [];
ipcRenderer.on(IPC.bridgeGenerateRequest, (_e: unknown, args: BridgeGenerateArgs) => {
  if (generateHandlers.size === 0) {
    if (pendingGenerate.length < MAX_PENDING_GENERATE) pendingGenerate.push(args);
  } else {
    for (const handler of generateHandlers) handler(args);
  }
});

// Dropped files: the isolated preload world sees the real drop event before the
// page does and tells the main process which paths the user dropped. Pages can't
// forge a drop of arbitrary local files (constructed File objects have no path),
// so files:readPaths serves only what arrived this way.
let pendingGrant: Promise<unknown> = Promise.resolve();
window.addEventListener(
  "drop",
  (event) => {
    if (!event.isTrusted) return;
    const paths = Array.from(event.dataTransfer?.files ?? [])
      .map((file) => webUtils.getPathForFile(file))
      .filter(Boolean);
    if (paths.length) pendingGrant = ipcRenderer.invoke(IPC.filesGrantDropped, paths);
  },
  true,
);

const bridge: OmniSynthBridge = {
  artifacts: (request) => ipcRenderer.invoke(IPC.artifacts, request),
  updates: {
    subscribe(listener) {
      const changed = (_event: unknown, label: string) => listener(label);
      ipcRenderer.on(IPC.updateStatus, changed);
      ipcRenderer.send(IPC.updateStatus);
      return () => { ipcRenderer.removeListener(IPC.updateStatus, changed); };
    },
    check: () => ipcRenderer.send(IPC.updateCheck),
  },
  platform: process.platform,
  // Passed by the main process (app.getVersion()), so Finder launches report it too.
  version: process.argv.find((a) => a.startsWith("--omnisynth-version="))?.slice("--omnisynth-version=".length) ?? "",
  qaAutoConsent: process.argv.includes("--omnisynth-qa-consent"),
  qa: process.argv.includes("--omnisynth-qa"),
  onProjectHistory: (handler) => {
    const listener = (_event: unknown, direction: "undo" | "redo") => handler(direction);
    ipcRenderer.on(IPC.projectHistory, listener);
    return () => ipcRenderer.removeListener(IPC.projectHistory, listener);
  },
  providers: {
    detect: () => ipcRenderer.invoke(IPC.providersDetect),
    setKey: (provider, key) => ipcRenderer.invoke(IPC.providersSetKey, provider, key),
    clearKey: (provider) => ipcRenderer.invoke(IPC.providersClearKey, provider),
    setCustom: (baseUrl, model) => ipcRenderer.invoke(IPC.providersSetCustom, baseUrl, model),
  },
  inference: {
    chat: (req) => ipcRenderer.invoke(IPC.inferenceChat, req),
    cancel: (requestId) => ipcRenderer.invoke(IPC.inferenceCancel, requestId),
    models: (provider) => ipcRenderer.invoke(IPC.inferenceModels, provider),
  },
  ditto: {
    status: () => ipcRenderer.invoke(IPC.dittoStatus),
    credits: () => ipcRenderer.invoke(IPC.dittoCredits),
    login: (onCode) => {
      const listener = (_e: unknown, code: DittoDeviceCode) => onCode(code);
      ipcRenderer.on(IPC.dittoLoginCode, listener);
      return ipcRenderer.invoke(IPC.dittoLogin).finally(() => {
        ipcRenderer.removeListener(IPC.dittoLoginCode, listener);
      });
    },
    logout: () => ipcRenderer.invoke(IPC.dittoLogout),
    listEndpoints: () => ipcRenderer.invoke(IPC.dittoListEndpoints),
    createEndpoint: (model) => ipcRenderer.invoke(IPC.dittoCreateEndpoint, model),
    useEndpoint: (id) => ipcRenderer.invoke(IPC.dittoUseEndpoint, id),
  },
  files: {
    pick: (kinds) => ipcRenderer.invoke(IPC.filesPick, kinds),
    readDropped: async (files) => {
      await pendingGrant.catch(() => {});
      // Results line up with `files` (null where main did not read the file).
      const paths = files.map((file) => webUtils.getPathForFile(file));
      const wanted = paths.filter(Boolean);
      const read: Array<Attachment | null> = wanted.length ? await ipcRenderer.invoke(IPC.filesReadPaths, wanted) : [];
      let next = 0;
      return paths.map((p) => (p ? (read[next++] ?? null) : null));
    },
    saveJson: (name, json) => ipcRenderer.invoke(IPC.filesSaveJson, name, json),
    openJson: () => ipcRenderer.invoke(IPC.filesOpenJson),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke(IPC.shellOpenExternal, url),
  },
  bridge: {
    info: () => ipcRenderer.invoke(IPC.bridgeInfo),
    readGenerateAttachments: (grantId) => ipcRenderer.invoke(IPC.bridgeReadAttachments, grantId),
    onCall: (handler) => {
      const listener = (_e: unknown, call: BridgeCall) => {
        handler(call)
          .then((result) => ipcRenderer.send(IPC.bridgeReply, { id: call.id, ok: true, result }))
          .catch((err: unknown) => ipcRenderer.send(IPC.bridgeReply, { id: call.id, ok: false, error: (err as Error)?.message ?? String(err) }));
      };
      ipcRenderer.on(IPC.bridgeCall, listener);
      return () => ipcRenderer.removeListener(IPC.bridgeCall, listener);
    },
    onGenerateRequest: (handler) => {
      generateHandlers.add(handler);
      for (const args of pendingGenerate.splice(0)) handler(args);
      return () => generateHandlers.delete(handler);
    },
  },
};

contextBridge.exposeInMainWorld("omnisynth", bridge);
