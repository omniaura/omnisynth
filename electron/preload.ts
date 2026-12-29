import { contextBridge, ipcRenderer } from "electron";
import type { AgentRunEvent } from "../shared/agents";
import { IPC, type BridgeCall, type BridgeGenerateArgs, type DittoDeviceCode, type OmniSynthBridge } from "../shared/ipc";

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
  onProjectAction: (handler) => {
    const listener = (_event: unknown, action: string) => handler(action);
    ipcRenderer.on(IPC.projectAction, listener);
    return () => ipcRenderer.removeListener(IPC.projectAction, listener);
  },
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
  agents: {
    list: (refresh) => ipcRenderer.invoke(IPC.agentsList, refresh),
    save: (instance) => ipcRenderer.invoke(IPC.agentsSave, instance),
    remove: (id) => ipcRenderer.invoke(IPC.agentsRemove, id),
    run: (request) => ipcRenderer.invoke(IPC.agentsRun, request),
    cancel: (runId) => ipcRenderer.invoke(IPC.agentsCancel, runId),
    onEvent: (handler) => {
      const listener = (_event: unknown, value: AgentRunEvent) => handler(value);
      ipcRenderer.on(IPC.agentsEvent, listener);
      return () => ipcRenderer.removeListener(IPC.agentsEvent, listener);
    },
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
    exportWave: (json, cycles) => ipcRenderer.invoke(IPC.filesExportWave, json, cycles),
    exportSong: (request) => ipcRenderer.invoke(IPC.filesExportSong, request),
    masterSong: (request) => ipcRenderer.invoke(IPC.filesMasterSong, request),
    cancelMaster: () => ipcRenderer.invoke(IPC.filesCancelMaster),
    saveMaster: (name) => ipcRenderer.invoke(IPC.filesSaveMaster, name),
    checkMix: (request) => ipcRenderer.invoke(IPC.filesCheckMix, request),
    saveJson: (name, json, chat, project) => ipcRenderer.invoke(IPC.filesSaveJson, name, json, chat, project),
    openJson: () => ipcRenderer.invoke(IPC.filesOpenJson),
  },
  projects: {
    save: (request) => ipcRenderer.invoke(IPC.projectsSave, request),
    saveNow: (request) => { ipcRenderer.sendSync(IPC.projectsSaveNow, request); },
    list: () => ipcRenderer.invoke(IPC.projectsList),
    open: (id) => ipcRenderer.invoke(IPC.projectsOpen, id),
    versions: (id) => ipcRenderer.invoke(IPC.projectsVersions, id),
    version: (id, version) => ipcRenderer.invoke(IPC.projectsVersion, id, version),
    page: (id) => ipcRenderer.invoke(IPC.projectsPage, id),
    setPage: (id, page) => ipcRenderer.invoke(IPC.projectsSetPage, id, page),
    pageIds: () => ipcRenderer.invoke(IPC.projectsPageIds),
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
