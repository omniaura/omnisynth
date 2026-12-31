import { clipboard, dialog, shell, type BrowserWindow } from "electron";
import { DittoArtifacts } from "@heyditto/sdk/artifacts";
import type { ArtifactRequest } from "../shared/ipc";
import { requestPinnedJson } from "../shared/pinned-http";
import { readPublicEdition, type PublicFetchResponse } from "../shared/project";
import { createArtifactController, DITTO_FILES_ORIGIN } from "./artifacts-controller";

const sdkFiles = new DittoArtifacts("omnisynth-15ab81", DITTO_FILES_ORIGIN + "/desktop", { profile: true });

let blockedLoopbackPortsProvider: () => ReadonlyArray<number | null | undefined> = () => [];

export function setArtifactBlockedLoopbackPorts(provider: () => ReadonlyArray<number | null | undefined>): void {
  blockedLoopbackPortsProvider = provider;
}

const pinnedArtifactsFetch: PublicFetchResponse = async (url, { maxBytes, timeoutMs }) => {
  const res = await requestPinnedJson({
    url,
    label: "Ditto edition URL",
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": "omnisynth-desktop" },
    maxBytes,
    timeoutMs,
    blockedLoopbackPorts: blockedLoopbackPortsProvider(),
  });
  return new Response(res.text, { status: res.status });
};

const defaultController = createArtifactController<BrowserWindow>({
  files: {
    get signedIn() {
      return sdkFiles.signedIn;
    },
    beginSignIn: () => sdkFiles.beginSignIn(),
    finishSignIn: (pending, callbackURL) => sdkFiles.finishSignIn(pending, callbackURL),
    signOut: () => sdkFiles.signOut(),
    myHandle: () => sdkFiles.myHandle(),
    list: () => sdkFiles.list(),
    open: (id) => sdkFiles.open(id),
    save: (input) => sdkFiles.save(input),
    share: (input) => sdkFiles.share(input),
    updateShare: (shareId, input) => sdkFiles.updateShare(shareId, input),
    readEdition: (id) => readPublicEdition(id, { fetchResponse: pinnedArtifactsFetch }),
    revoke: (shareId) => sdkFiles.revoke(shareId),
  },
  clipboard,
  openExternal: (url) => shell.openExternal(url),
  showMessageBox: (options, parentWindow) =>
    parentWindow && !parentWindow.isDestroyed()
      ? dialog.showMessageBox(parentWindow, options)
      : dialog.showMessageBox(options),
});

export function runArtifactRequest(req: ArtifactRequest, opts: { parentWindow?: BrowserWindow } = {}) {
  return defaultController(req, opts);
}

export function acceptFilesReturn(desktopReturn: string) {
  return defaultController({ action: "connect" }, { desktopReturn }).catch(() => false);
}
