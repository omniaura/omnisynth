import { createSignal } from "solid-js";
import { isAgentProviderId } from "../../shared/agents";
import { errorMessage } from "../../shared/errors";
import type { MasteredSong, ProviderId } from "../../shared/ipc";
import { defaultMaster, describeMaster, engineerMessages, masterParts, parseMaster, readEngineer, readWords, type MasterPart, type MasterSettings } from "../../shared/mastering";
import { bridge, cancelChat, chat, newRequestId } from "../agent/client";
import { engine } from "../engine/engine";
import { store } from "../stores/app";
import { prepareExport } from "./export-song";
import { projectHistory } from "./history";
import { resolveModel } from "./run";
import { exportProject, onProjectSwitch } from "./songs";
import { editTone } from "./tone-history";
import { onStudioLeave, studio } from "./site";

/**
 * Masters the open song. The export screen, the producer and `omnisynth call
 * master_song` share this one state, so what an agent masters is what the
 * artist hears and saves.
 */

export interface MasterState {
  phase: "idle" | "thinking" | "rendering" | "ready" | "failed";
  message: string;
  /** What the engineer says it changed. */
  reply: string;
  report: MasteredSong["report"] | null;
  /** Addresses for an audio player. */
  after: string;
  before: string;
}

const EMPTY: MasterState = { phase: "idle", message: "", reply: "", report: null, after: "", before: "" };
const HELP = "Say what to change and how, for example “vocals louder”, “drums snappier and brighter” or “warmer overall”.";

const [state, setState] = createSignal<MasterState>(EMPTY);
const [open, setOpen] = createSignal(false);
/** The song the current master was made from. */
let madeFrom = "";
/** Changes with every start and cancel, so an older run never writes over a newer one. */
let turn = 0;
let activeRequestId: string | undefined;

const current = (): MasterSettings => engine.mastering ?? defaultMaster();
const songParts = (): MasterPart[] => masterParts({ tracks: [...engine.tracks.values()].map((track) => track.config) }, engine.deck.tracks.filter((track) => track.clips.length).map(({ name }) => ({ name })));
const fingerprint = () => JSON.stringify({ ...exportProject(""), timestamp: 0, visuals: "" });
const busy = () => state().phase === "thinking" || state().phase === "rendering";

function keep(settings: MasterSettings): void {
  const same = JSON.stringify(settings) === JSON.stringify(current());
  if (!same) editTone(() => { engine.mastering = settings; });
}

/** Ask the connected model what the words mean. Null when there is none, "failed" when it does not answer with settings. */
async function askEngineer(words: string, parts: MasterPart[]): Promise<{ settings: MasterSettings; reply: string } | null | "failed"> {
  const { provider, model } = resolveModel("orchestrate");
  if (isAgentProviderId(provider) || !store.providers().some((item) => item.id === provider && item.authenticated)) return null;
  const { report } = state();
  const heard = report ? [`${report.lufs} LUFS`, ...(report.vocalBalanceDb === undefined ? [] : [`vocals ${report.vocalBalanceDb} dB against the music`]), ...report.changes].join("; ") : undefined;
  const requestId = newRequestId();
  activeRequestId = requestId;
  try {
    const { message } = await chat({ provider: provider as ProviderId, model, messages: engineerMessages(words, current(), parts, heard), requestId, max_tokens: 4000 });
    const text = typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => part.type === "text" ? part.text : "").join("");
    return readEngineer(text, words, current(), parts) ?? "failed";
  } catch (error) {
    console.warn("mastering request read without a model:", errorMessage(error));
    return "failed";
  } finally {
    if (activeRequestId === requestId) activeRequestId = undefined;
  }
}

function readHere(words: string, parts: MasterPart[]): { settings: MasterSettings; reply: string } {
  const read = readWords(words, current(), parts);
  if (!read.heard.length) throw new Error(`I couldn’t tell what to change. ${HELP}`);
  return { settings: read.settings, reply: read.missed.length ? `I didn’t catch “${read.missed.join("”, “")}”.` : "" };
}

export interface MasterWish {
  /** What to change, in the artist's words. Builds on what was asked before. */
  words?: string;
  settings?: unknown;
  /** Read words on this computer only. Agents phrase their own request, so they need no second model. */
  local?: boolean;
}

async function start(wish: MasterWish = {}): Promise<void> {
  projectHistory.check();
  if (busy()) throw new Error("Wait for the master that is being made.");
  const desktop = bridge();
  // Said before anything is rendered, so Producer hears it at once and opens no export screen.
  if (studio || !desktop?.files?.masterSong) throw new Error("Mastering needs the OmniSynth desktop app.");
  const mine = ++turn;
  const words = wish.words?.trim() ?? "";
  const old = state();
  const show = (change: Partial<MasterState>) => { if (mine === turn) setState({ ...state(), ...change }); };
  show({ phase: words && !wish.local ? "thinking" : "rendering", message: "", reply: "" });
  try {
    if (wish.settings !== undefined) keep(parseMaster(wish.settings));
    if (words) {
      const parts = songParts();
      const answer = wish.local ? null : await askEngineer(words, parts);
      if (mine !== turn) return;
      const read = answer && answer !== "failed" ? answer : readHere(words, parts);
      // The artist should know when it was not their AI that read the request.
      if (answer === "failed") read.reply = `Your AI didn’t answer, so OmniSynth read this itself. ${read.reply}`.trim();
      keep(read.settings);
      show({ reply: read.reply });
    }
    show({ phase: "rendering" });
    const from = fingerprint();
    const { source: _source, parts: _parts, ...request } = await prepareExport("mix");
    if (mine !== turn) return;
    const made = await desktop.files.masterSong({ ...request, settings: current(), before: true });
    if (mine !== turn) return;
    if (!made) { show({ phase: old.after ? "ready" : "idle" }); return; }
    const url = (bytes?: Uint8Array) => bytes ? URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "audio/wav" })) : "";
    show({ phase: "ready", report: made.report, after: url(made.audio), before: url(made.before) });
    for (const gone of [old.after, old.before]) if (gone) URL.revokeObjectURL(gone);
    madeFrom = from;
  } catch (error) {
    // Cancelled: whatever went wrong after that is not about the master on screen now.
    if (mine !== turn) return;
    show({ phase: "failed", message: errorMessage(error) });
    throw error;
  }
}

function cancel(): void {
  if (!busy()) return;
  turn++;
  const reqId = activeRequestId;
  activeRequestId = undefined;
  setState({ ...state(), phase: state().after ? "ready" : "idle", message: "" });
  if (reqId) void cancelChat(reqId).catch(() => {});
  void bridge()?.files?.cancelMaster();
}

/** Clear staged mastering status, reply, report, and blob URLs on project switch or sign-out. */
function reset(): void {
  const wasBusy = busy();
  turn++;
  const reqId = activeRequestId;
  activeRequestId = undefined;
  const old = state();
  madeFrom = "";
  setOpen(false);
  setState(EMPTY);
  for (const gone of [old.after, old.before]) if (gone) URL.revokeObjectURL(gone);
  if (reqId) void cancelChat(reqId).catch(() => {});
  if (wasBusy) void bridge()?.files?.cancelMaster();
}

onProjectSwitch(() => reset());
onStudioLeave(() => reset());

/** Whether the last master is still the song as it is now. */
const fresh = () => state().phase === "ready" && madeFrom === fingerprint();

async function save(): Promise<string | null> {
  const desktop = bridge();
  if (!desktop) throw new Error("Saving needs the OmniSynth desktop app.");
  if (!fresh()) throw new Error("The song changed after this master. Master it again first.");
  return desktop.files.saveMaster(store.songName());
}

/** For agents: everything about the master in one answer. */
function status() {
  const { phase, message, reply, report } = state();
  return { state: phase, ...(message ? { error: message } : {}), ...(reply ? { reply } : {}), upToDate: fresh(), settings: current(), plan: describeMaster(current(), songParts()), parts: songParts(), ...(report ? { report } : {}) };
}

export const mastering = { state, start, cancel, reset, save, fresh, status, busy, settings: current, parts: songParts, open, setOpen };
