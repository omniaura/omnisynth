import { clipboard, dialog, shell, type BrowserWindow } from "electron";
import { DittoArtifacts } from "@heyditto/sdk/artifacts";
import type { ArtifactRequest } from "../shared/ipc";
import { createArtifactController, DITTO_FILES_ORIGIN } from "./artifacts-controller";

const defaultController = createArtifactController<BrowserWindow>({
  files: new DittoArtifacts("omnisynth-15ab81", DITTO_FILES_ORIGIN + "/desktop", { profile: true }),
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
