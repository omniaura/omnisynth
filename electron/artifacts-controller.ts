import type { PendingSignIn } from "@heyditto/sdk/artifacts";
import { LOOP, PROJECT, loopSchema, measureJsonBounds, privateProjectData } from "../shared/loops.ts";
import { EDITION_HANDLE_RE, MAX_EDITION_TITLE_CHARS, maxBytes as MAX_EDITION_BYTES } from "../shared/project.ts";
import type { ArtifactRequest, PageKept } from "../shared/ipc.ts";

export const DITTO_FILES_ORIGIN = "https://share.omnisynth.music";
const AUTH_ORIGIN = "https://api.heyditto.ai";
const AUTH_PATHNAME = "/authorize";
const ARTIFACT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const OMNISYNTH_CLIENT_ID = "omnisynth-15ab81";
const MAX_TITLE_CHARS = 80;
const MAX_ARTIFACT_LIST_BYTES = 2 * 1024 * 1024;
const MAX_CALLBACK_CHARS = 4096;

export interface ArtifactDialogOptions {
  type: "question";
  buttons: string[];
  cancelId: number;
  defaultId: number;
  message: string;
  detail: string;
}

export type ArtifactUpdate = (shareId: string, input: { format: string; title: string; data: unknown; ifRevision?: number }) => Promise<unknown>;

export interface ArtifactClient {
  readonly signedIn: boolean;
  beginSignIn(): Promise<PendingSignIn>;
  finishSignIn(pending: PendingSignIn, callbackURL: string): Promise<void>;
  signOut(): void;
  myHandle?(): Promise<string | null>;
  list(): Promise<unknown>;
  open(id: string): Promise<unknown>;
  save(input: { format: string; title: string; data: unknown }): Promise<unknown>;
  share(input: { format: string; title: string; data: unknown }): Promise<unknown>;
  updateShare?: ArtifactUpdate;
  readEdition?(id: string): Promise<unknown>;
  revoke(shareId: string): Promise<void>;
}

export interface ArtifactControllerDeps<W = unknown> {
  files: ArtifactClient;
  clipboard: { readText(): string; clear(): void };
  openExternal(url: string): Promise<void>;
  showMessageBox(options: ArtifactDialogOptions, parentWindow?: W): Promise<{ response: number }>;
}

export function validateArtifactSignInUrl(raw: unknown): string {
  if (typeof raw !== "string") throw Error("Invalid Ditto sign-in URL.");
  const u = URL.parse(raw);
  if (!u || u.protocol !== "https:" || u.origin !== AUTH_ORIGIN || u.pathname !== AUTH_PATHNAME || u.username || u.password) {
    throw Error("Invalid Ditto sign-in URL.");
  }
  return u.href;
}

export function validateArtifactId(raw: unknown): string {
  if (typeof raw !== "string" || !ARTIFACT_ID_RE.test(raw)) {
    throw Error("Invalid Ditto Files identifier.");
  }
  return raw;
}

export function validateArtifactTitle(raw: unknown): string {
  if (typeof raw !== "string") throw Error("Title is required.");
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim();
  if (!cleaned || cleaned.length > MAX_TITLE_CHARS) {
    throw Error(`Title must be between 1 and ${MAX_TITLE_CHARS} characters.`);
  }
  return cleaned;
}

function validateArtifactUpdate(raw: unknown): { shareId: string; revision?: number } {
  const update = raw as { shareId?: unknown; revision?: unknown } | null;
  const shareId = validateArtifactId(update?.shareId);
  const revision = update?.revision;
  if (revision === undefined) return { shareId };
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) throw Error("Invalid Ditto Files revision.");
  return { shareId, revision };
}

function parseAuthorizedArtifactCallback(
  raw: string,
  expectedPrefix: string,
  expectedState: string,
): string | null {
  if (raw.length > MAX_CALLBACK_CHARS || !raw.startsWith(expectedPrefix) || raw.includes("#")) return null;
  const parsed = URL.parse(raw);
  if (!parsed) return null;
  const params = parsed.searchParams;
  if (
    params.getAll("state").length !== 1 ||
    params.get("state") !== expectedState ||
    params.getAll("code").length !== 1 ||
    !params.get("code") ||
    params.has("error") ||
    params.getAll("iss").length > 1 ||
    (params.has("iss") && params.get("iss") !== AUTH_ORIGIN)
  ) {
    return null;
  }
  const clean = new URLSearchParams();
  clean.set("code", params.get("code")!);
  clean.set("state", expectedState);
  if (params.has("iss")) clean.set("iss", AUTH_ORIGIN);
  return `${DITTO_FILES_ORIGIN}/desktop?${clean.toString()}`;
}

// Only the main process holds the verifier and tokens. Public-client PKCE
// uses the system browser and a single-use response from the verified domain.
export function createArtifactController<W = unknown>(deps: ArtifactControllerDeps<W>) {
  let pending: PendingSignIn | undefined;
  let exchanging = false;
  let sessionGeneration = 0;
  let dialogOpen = false;
  const pruneExpiredPending = () => {
    if (pending && (!Number.isFinite(pending.createdAt) || Date.now() - pending.createdAt > 600_000)) {
      pending = undefined;
    }
  };

  async function confirmWithSessionGuard(
    options: ArtifactDialogOptions,
    parentWindow: W | undefined,
  ): Promise<boolean> {
    if (!deps.files.signedIn) throw Error("Sign in to Ditto Files first.");
    if (dialogOpen) throw Error("Another Ditto Files confirmation is already open.");
    const gen = sessionGeneration;
    dialogOpen = true;
    let response: number;
    try {
      ({ response } = await deps.showMessageBox(options, parentWindow));
    } finally {
      dialogOpen = false;
    }
    if (response !== 1) return false;
    if (gen !== sessionGeneration || !deps.files.signedIn) {
      throw Error("Ditto Files session changed while awaiting confirmation. Please try again.");
    }
    return true;
  }

  return async function runRequest(req: unknown, opts: { parentWindow?: W; desktopReturn?: string } = {}) {
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      throw Error("Invalid Ditto Files request.");
    }
    const r = req as Partial<ArtifactRequest> & Record<string, unknown>;
    switch (r.action) {
      case "progress":
        pruneExpiredPending();
        return exchanging ? "waiting" : deps.files.signedIn ? "connected" : pending ? "waiting" : "idle";
      case "begin": {
        if (exchanging) throw Error("Finishing sign-in. Please wait.");
        const gen = ++sessionGeneration;
        pending = undefined;
        const nextPending = await deps.files.beginSignIn();
        if (gen !== sessionGeneration) return;
        const safeUrl = validateArtifactSignInUrl(nextPending?.url);
        pending = nextPending;
        try { await deps.openExternal(safeUrl); }
        catch {
          if (pending === nextPending) pending = undefined;
          throw Error("Could not open your browser. Try signing in again.");
        }
        return;
      }
      case "connect": {
        pruneExpiredPending();
        if (!pending) throw Error("Copy the response from the Ditto sign-in page first.");
        const raw = opts.desktopReturn;
        let response: string;
        let rawClipboard: string | undefined;
        if (raw !== undefined) {
          // Only the OS protocol handler can supply this option. Never accept a
          // callback from renderer IPC or consume the pending login on a mismatch.
          const validated = parseAuthorizedArtifactCallback(raw, "omnisynth://files/return?", pending.state);
          if (!validated) return false;
          response = validated;
        } else {
          rawClipboard = deps.clipboard.readText().trim();
          const validated = parseAuthorizedArtifactCallback(rawClipboard, `${DITTO_FILES_ORIGIN}/desktop?`, pending.state);
          if (!validated) {
            throw Error("Copy the response from the Ditto sign-in page first.");
          }
          response = validated;
        }
        const request = pending;
        pending = undefined;
        const gen = sessionGeneration;
        exchanging = true;
        let cancelled = false;
        try {
          await deps.files.finishSignIn(request, response);
          if (gen !== sessionGeneration) {
            cancelled = true;
            try {
              deps.files.signOut();
            } catch {
              /* ignore signOut cleanup error */
            }
          } else {
            sessionGeneration++;
          }
        } catch {
          throw Error("Sign-in expired or was declined. Please start again.");
        } finally {
          exchanging = false;
          if (raw === undefined && rawClipboard !== undefined && deps.clipboard.readText().trim() === rawClipboard) {
            deps.clipboard.clear();
          }
        }
        if (raw !== undefined) return !cancelled;
        if (cancelled) {
          throw Error("Sign-in was cancelled. Please start again.");
        }
        return;
      }
      case "logout":
        pending = undefined;
        sessionGeneration++;
        deps.files.signOut();
        return;
      case "status":
        return deps.files.signedIn;
      case "handle":
        return deps.files.myHandle?.() ?? null;
      case "list": {
        const listed = await deps.files.list();
        const measured = measureJsonBounds(listed, MAX_ARTIFACT_LIST_BYTES);
        if (measured === "too-large") throw Error("Ditto Files list exceeds 2 MB.");
        if (measured === "too-complex") throw Error("Ditto Files list exceeds maximum JSON complexity.");
        if (measured === "unsupported") throw Error("Unexpected Ditto Files list response.");
        return listed;
      }
      case "open": {
        const id = validateArtifactId(r.id);
        const opened = await deps.files.open(id);
        const measured = measureJsonBounds(opened, MAX_EDITION_BYTES);
        if (measured === "too-large") throw Error("Ditto file exceeds 16 MB.");
        if (measured === "too-complex") throw Error("Ditto file exceeds maximum JSON complexity.");
        if (measured === "unsupported") throw Error("Unexpected Ditto file response.");
        return opened;
      }
      case "edition": {
        if (!deps.files.readEdition) throw Error("Update Ditto Files to open editions.");
        const doc = await deps.files.readEdition(validateArtifactId(r.id));
        const item = doc as { clientId?: unknown; format?: unknown; title?: unknown; handle?: unknown } | null;
        if (
          !item ||
          typeof item !== "object" ||
          Array.isArray(item) ||
          item.clientId !== OMNISYNTH_CLIENT_ID ||
          item.format !== PROJECT ||
          typeof item.title !== "string" ||
          item.title.length === 0 ||
          item.title.length > MAX_EDITION_TITLE_CHARS ||
          typeof item.handle !== "string" ||
          !EDITION_HANDLE_RE.test(item.handle)
        ) {
          throw Error("Expected an OmniSynth project edition.");
        }
        const measured = measureJsonBounds(doc, MAX_EDITION_BYTES);
        if (measured === "too-large") throw Error("Project edition exceeds 16 MB.");
        if (measured === "too-complex") throw Error("Project edition exceeds maximum JSON complexity.");
        if (measured === "unsupported") throw Error("Expected an OmniSynth project edition.");
        return doc;
      }
      case "publish":
      case "save": {
        const publish = r.action === "publish";
        if (publish && !deps.files.signedIn) throw Error("Connect Ditto Files before publishing.");
        const title = validateArtifactTitle(r.title);
        const parsedData = privateProjectData(r.data) as Record<string, unknown>;
        // Local voice recordings live only in local IndexedDB; never upload local track names or take UUIDs.
        const { audioTracks: _recorded, ...data } = parsedData;
        const update = publish && r.update !== undefined ? validateArtifactUpdate(r.update) : undefined;
        if (update && !deps.files.updateShare) throw Error("This version of OmniSynth can’t update a published page yet.");
        const approved = await confirmWithSessionGuard(
          {
            type: "question",
            buttons: ["Cancel", update ? "Update page" : publish ? "Publish project" : "Save privately"],
            cancelId: 0,
            defaultId: 0,
            message: update ? `Replace what your published page shows with "${title}"?` : publish ? `Share "${title}" under your Ditto handle?` : `Save "${title}" in Ditto Files?`,
            detail: update
              ? `The page keeps its link, ending in ${update.shareId}. Everyone who opens it from now on gets this version, and can play and copy the whole project, including both engines, inactive tracks, samples, Strudel and visuals code. Copies people already made remain.`
              : publish
              ? "Anyone with the link can play and copy the whole project, including both engines, inactive tracks, samples, Strudel and visuals code. Your Ditto username will be visible. Revoke in Ditto Files to stop future reads. Copies remain."
              : "Includes your tracks, settings, Strudel and visuals code. Producer chats and API keys stay on this computer.",
          },
          opts.parentWindow,
        );
        if (!approved) return;
        if (update) {
          const { shareId, revision } = update;
          try {
            return await deps.files.updateShare!(shareId, { format: PROJECT, title, data, ...(revision === undefined ? {} : { ifRevision: revision }) });
          } catch (error) {
            // Errors lose their status on the way to the window, and these two have a next step there.
            const status = (error as { status?: unknown } | null)?.status;
            if (status === 409) return { kept: "changed" } satisfies PageKept;
            if (status === 404) return { kept: "gone" } satisfies PageKept;
            throw error;
          }
        }
        if (publish) return deps.files.share({ format: PROJECT, title, data });
        return deps.files.save({ format: PROJECT, title, data });
      }
      case "share": {
        const title = validateArtifactTitle(r.title);
        const data = loopSchema.parse(r.data);
        const approved = await confirmWithSessionGuard(
          {
            type: "question",
            buttons: ["Cancel", "Create link"],
            cancelId: 0,
            defaultId: 0,
            message: `Share "${title}" with anyone who has the link?`,
            detail:
              "Anyone can play and keep a remix of the title, tempo and four patterns. Revocation stops future access. Saved copies remain.",
          },
          opts.parentWindow,
        );
        if (!approved) return;
        return deps.files.share({ format: LOOP, title, data });
      }
      case "revoke": {
        const id = validateArtifactId(r.id);
        const approved = await confirmWithSessionGuard(
          {
            type: "question",
            buttons: ["Cancel", "Revoke"],
            cancelId: 0,
            defaultId: 0,
            message: `Stop access to shared link "${id}"?`,
            detail: "Existing saved copies will remain.",
          },
          opts.parentWindow,
        );
        if (!approved) return false;
        await deps.files.revoke(id);
        return true;
      }
      default:
        throw Error("Unsupported Ditto Files action.");
    }
  };
}
