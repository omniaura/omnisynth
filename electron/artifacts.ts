import { clipboard, dialog, shell, type BrowserWindow } from "electron";
import { DittoArtifacts } from "@heyditto/sdk/artifacts";
import type { ArtifactUpdate } from "./artifacts-controller";
import type { ArtifactRequest } from "../shared/ipc";
import { readPublicEdition } from "../shared/project";
import { createArtifactController, DITTO_FILES_ORIGIN } from "./artifacts-controller";

const sdkFiles = new DittoArtifacts("omnisynth-15ab81", DITTO_FILES_ORIGIN + "/desktop", { profile: true });

// Arrives with @heyditto/sdk 0.6.0. Until that is installed, updating a page says it is unavailable.
const { updateShare } = sdkFiles as { updateShare?: ArtifactUpdate };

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
    updateShare: updateShare?.bind(sdkFiles),
    readEdition: (id) => readPublicEdition(id),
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
