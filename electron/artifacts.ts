import { clipboard, dialog, shell } from "electron";
import { DittoArtifacts, type PendingSignIn } from "@heyditto/sdk/artifacts";
import { LOOP, PROJECT, loopSchema } from "../shared/loops";
import type { ArtifactRequest } from "../shared/ipc";

const origin = "https://share.omnisynth.music";
const files = new DittoArtifacts("omnisynth-15ab81", origin + "/desktop");
let pending: PendingSignIn | undefined;

// Only the main process holds the verifier and tokens. Public-client PKCE
// uses the system browser and a single-use response from the verified domain.
export async function runArtifactRequest(req: ArtifactRequest) {
  switch (req.action) {
    case "begin":
      pending = await files.beginSignIn();
      await shell.openExternal(pending.url);
      return;
    case "connect": {
      const response = clipboard.readText().trim();
      if (!pending || !response.startsWith(origin + "/desktop?") || response.length > 4096)
        throw Error("Copy the response from the Ditto sign-in page first.");
      const request = pending;
      pending = undefined;
      try {
        await files.finishSignIn(request, response);
      } catch {
        throw Error("Sign-in expired or was declined. Please start again.");
      }
      if (clipboard.readText().trim() === response) clipboard.clear();
      return;
    }
    case "logout":
      pending = undefined;
      files.signOut();
      return;
    case "status":
      return files.signedIn;
    case "list":
      return files.list();
    case "open":
      return files.open(req.id);
    case "save": {
      const data = req.data;
      if (
        !data ||
        typeof data !== "object" ||
        !("version" in data) ||
        data.version !== 3 ||
        Buffer.byteLength(JSON.stringify(data), "utf8") > 1048576
      )
        throw Error("Unsupported project or project exceeds 1 MB.");
      if (
        (
          await dialog.showMessageBox({
            type: "question",
            buttons: ["Cancel", "Save privately"],
            cancelId: 0,
            defaultId: 0,
            message: "Save a new project in Ditto Files?",
            detail:
              "Includes your tracks, settings, Strudel and visuals code. Producer chats and API keys stay on this Mac.",
          })
        ).response !== 1
      )
        return;
      return files.save({ format: PROJECT, title: req.title, data });
    }
    case "share": {
      const data = loopSchema.parse(req.data);
      if (
        (
          await dialog.showMessageBox({
            type: "question",
            buttons: ["Cancel", "Create link"],
            cancelId: 0,
            defaultId: 0,
            message: "Share this loop with anyone who has the link?",
            detail:
              "Anyone can play and keep a remix of the title, tempo and four patterns. Revocation stops future access. Saved copies remain.",
          })
        ).response !== 1
      )
        return;
      return files.share({ format: LOOP, title: req.title, data });
    }
    case "revoke":
      if (
        (
          await dialog.showMessageBox({
            type: "question",
            buttons: ["Cancel", "Revoke"],
            cancelId: 0,
            defaultId: 0,
            message: "Stop access to this link? Existing copies will remain.",
          })
        ).response !== 1
      )
        return false;
      await files.revoke(req.id);
      return true;
  }
}
