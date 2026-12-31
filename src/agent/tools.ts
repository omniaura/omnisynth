import { instruments as studioParts, patches, defaults } from "../../shared/voices";
import { shapeStudio } from "../engine/strudel";
import { parts, sections, styles, studioCode, readStudio, fromBrief } from "../../shared/studio";
import { editTone } from "../lib/tone-history";
import type { ChatToolDefinition } from "../../shared/ipc";
import { inspectTuning, parseTuning, requireKey, requireScale, scaleCatalog, TUNING_NAMES, tuningLabel } from "../../shared/tuning";
import { AudioEngine, engine, MAX_TOTAL_SECTION_STEPS, type SongState } from "../engine/engine";
import { FX_ACTIONS, FX_TYPES, describeChain, type FxEdit } from "../engine/fx";
import { BUILTIN_INSTRUMENTS, INSTRUMENT_PRESETS, OSCILLATOR_TYPES, SCALE_NAMES, SYNTH_TYPES, type EffectConfig, type Patch, type SynthType } from "../engine/presets";
import { MAX_STEPS, Mutators, STEPS_PER_BAR, describeSteps, expandToBars, normalizeNote, parseSteps, type Step, type Subdivision } from "../engine/patterns";
import { EVOLVE_OP_DOC, cellular as caStep, lsystem as lsys, parseRules } from "../engine/evolution";
import { MOD_SOURCE_DOC, parseModSource, type Modulation } from "../engine/modulation";
import { buildStarter, chooseStarter, STARTERS } from "../library/starters";
import { offeredInstruments } from "../library/palette";
import { PATCH_BY_ID } from "../library/patches";
import { applyTemplate, listLibrary, usePatch, usePattern, useProgression } from "../library";
import { KNOWLEDGE } from "../library/knowledge";
import { listInputs } from "../engine/recorder";
import { MixCheck } from "./mix-check";

import { DEFAULT_STRUDEL, mixStudio, strudel } from "../engine/strudel";
import { conversation } from "../lib/conversation";
import { findSavedSongKeyByName } from "../lib/songs";
import { hasUnreviewedImportedCode } from "../lib/play-guard";
import { mastering } from "../lib/mastering";
import { titleSong } from "../lib/song-title";
import { store } from "../stores/app";
import { maxLink, parseProjectLink } from "../../shared/project";
import { errorMessage } from "../../shared/errors";
import { formatPlace } from "../../shared/transport";
import { stopPlayback } from "../lib/transport";

/** Key roots in the spelling normalizeNote produces. */
const KEY_ROOTS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/**
 * The DAW tool surface the orchestrator agent calls. Definitions are
 * OpenAI-compatible; `executeTool` applies each call to the engine (and the
 * visuals store) and returns a short result string the model reads back.
 */

export interface ToolContext {
  setVisuals(code: string): void;
  getVisuals(): string;
  setView(view: "studio" | "visualizer"): void;
  saveSong(name: string): string;
  listSongs(): Array<{ name: string; key: string; bpm: number; tracks: number }>;
  loadSong(key: string, fromProducer?: boolean): Promise<string>;
  /** Optional confirmation override for destructive/external project tool actions (defaults to browser `window.confirm`, failing closed). */
  confirmProjectTool?: (message: string) => boolean;
  /** Caller label shown in the confirmation prompt (e.g. "Producer" or "An external bridge client"). */
  projectToolActor?: string;
  /** The current run's mix check, which also knows what was asked for and who can listen. */
  mixCheck?: MixCheck;
}

const PROJECT_FILE_TOOLS = new Set(["project_status", "save_project", "list_projects", "open_project", "list_project_versions", "restore_project_version"]);

const CONFIRM_CONTROL_AND_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** Build a user-facing confirmation prompt for destructive/external project actions, or null if not applicable. */
export function formatProjectToolConfirm(
  name: string,
  args: Record<string, unknown>,
  actor = "Producer",
  target?: string,
): string | null {
  const cleanTarget = (raw: string) => raw.slice(0, 256).replace(CONFIRM_CONTROL_AND_BIDI_RE, "");
  // The full id or version stands in when there is no better name for it.
  const chosen = (key: string) => {
    if (typeof target === "string" && target.trim()) return cleanTarget(target.trim());
    const raw = typeof args[key] === "string" ? args[key].trim() : "";
    return `"${cleanTarget(raw)}"`;
  };
  if (name === "new_project" && args.confirm === true) {
    return `${actor} wants to start a new empty project and replace the current project. Continue? You can undo to return to it.`;
  }
  if (name === "open_project" && args.confirm === true) {
    if (typeof args.id !== "string" || !args.id.trim()) {
      throw new Error("open_project requires a non-empty id.");
    }
    return `${actor} wants to open ${chosen("id")} in place of the current project. Continue? You can undo to return to it.`;
  }
  if (name === "restore_project_version" && args.confirm === true) {
    if (typeof args.version !== "string" || !args.version.trim()) {
      throw new Error("restore_project_version requires a non-empty version.");
    }
    return `${actor} wants to replace the current song with ${chosen("version")}. Continue? You can undo to return to it.`;
  }
  if (name === "load_song" && args.confirm === true) {
    const rawKey = typeof args.key === "string" ? args.key.trim() : "";
    if (!rawKey) return null;
    const displayKey = rawKey.slice(0, 256).replace(CONFIRM_CONTROL_AND_BIDI_RE, "");
    return `${actor} wants to load saved song "${displayKey}" and replace the current project. Continue? You can undo to return to it.`;
  }
  if (name === "save_song" && args.overwrite === true && args.confirm === true) {
    const rawName = typeof args.name === "string" ? args.name.trim() : "";
    if (!rawName) return null;
    const displayName = rawName.slice(0, 200).replace(CONFIRM_CONTROL_AND_BIDI_RE, "");
    return `${actor} wants to overwrite the existing saved song "${displayName}". This cannot be undone. Continue?`;
  }
  if (name === "project_link" && args.managed === true && args.confirm === true) {
    const page = typeof args.page === "string" ? args.page.trim() : "";
    const hasUnreviewed = hasUnreviewedImportedCode({
      visualsDraft: store.visualsDraft(),
      isUntrustedStrudelDraft: strudel.isUntrustedDraft(),
    });
    return (
      `${actor} wants to publish the current project publicly under your Ditto handle. ` +
      (page === "new" ? "It gets a new page and link. " : page
        ? `It replaces what the published page "${page.slice(0, 128).replace(CONFIRM_CONTROL_AND_BIDI_RE, "")}" shows, and that page keeps its link. ` : "If it is already published, its page is replaced and keeps its link. ") +
      (hasUnreviewed ? "Warning: this song includes unreviewed imported visuals or Strudel code. " : "") +
      "Anyone with the link can play and copy the whole project (including both engines, inactive tracks, samples, Strudel and visuals code). Continue?"
    );
  }
  if (name === "import_project_link" && args.confirm === true) {
    const rawLink = typeof args.link === "string" ? args.link.trim() : "";
    if (!rawLink) return null;
    const bounded = rawLink.length > maxLink ? `${rawLink.slice(0, maxLink)}…` : rawLink;
    const display = bounded.replace(CONFIRM_CONTROL_AND_BIDI_RE, "");
    let parsed: ReturnType<typeof parseProjectLink> | null = null;
    try {
      parsed = parseProjectLink(rawLink);
    } catch {
      parsed = null;
    }
    const networkNotice =
      parsed?.kind === "edition"
        ? `Edition links fetch share ID "${parsed.id}" from api.heyditto.ai (URL @handle and title labels are unverified until fetched).`
        : parsed?.kind === "encoded"
          ? "Encoded links decode locally without fetching remote data."
          : "Hosted links fetch data from share.omnisynth.music.";
    return (
      `${actor} wants to open an OmniSynth project link and replace the current project. ` +
      `${networkNotice} Only approve links you trust. Playback and visuals will stay stopped until you run them.\n\n${display}`
    );
  }
  if (name === "record_audio") {
    const rawTrack = typeof args.track_id === "string" ? args.track_id.trim().slice(0, 80).replace(CONFIRM_CONTROL_AND_BIDI_RE, "") : "";
    const rawMic = typeof args.microphone === "string" ? args.microphone.trim().slice(0, 120).replace(CONFIRM_CONTROL_AND_BIDI_RE, "") : "";
    const target = rawTrack ? `track "${rawTrack}"` : "a recorded track";
    const mic = rawMic ? ` using "${rawMic}"` : "";
    return `${actor} wants to turn on your microphone and record onto ${target}${mic}. The recording stays on this computer. Allow it?`;
  }
  if (name === "list_microphones") {
    return `${actor} wants to see which microphones you have connected. Allow it?`;
  }
  return null;
}

export function confirmProjectTool(
  name: string,
  args: Record<string, unknown>,
  confirmFn?: (message: string) => boolean,
  actor = "Producer",
  target?: string,
): boolean {
  const prompt = formatProjectToolConfirm(name, args, actor, target);
  if (!prompt) return true;
  if (confirmFn) return confirmFn(prompt) === true;
  if (typeof window !== "undefined" && typeof window.confirm === "function") return window.confirm(prompt) === true;
  return false;
}

const NOTES_DOC =
  'JSON array of steps. Melodic: [{"note":"C4","duration":"8n","velocity":0.8},{"rest":true},{"note":["C4","Eb4","G4"],"duration":"4n"}]. Drums: [{"hit":true,"velocity":0.9},{"rest":true}]. Shorthand: "C4" note, null or "-" rest, 1/0 drum hit/rest. Optional per step: prob 0-1 (chance to fire), ratchet 2-4 (retriggers), nudge ms (-50..50 swing/laid-back), cond "1:4" (only pass 1 of 4) or "!1:2", slide seconds (mono glide), lock true (evolution never touches it).';

const FX_DOC = `JSON array applied in order. Types: ${AudioEngine.EFFECT_TYPES.join(", ")}. Examples: {"type":"filter","frequency":900,"Q":2,"filterType":"lowpass"} {"type":"distortion","distortion":0.3,"wet":0.5} {"type":"saturation","order":3,"wet":0.3} {"type":"delay","delayTime":"8n.","feedback":0.35,"wet":0.25} {"type":"pingpong","delayTime":"16n","feedback":0.4,"wet":0.2} {"type":"reverb","decay":4,"wet":0.3} {"type":"chorus","frequency":1.2,"depth":0.6,"wet":0.4} {"type":"phaser","frequency":0.4,"octaves":3,"baseFrequency":300,"wet":0.5} {"type":"bitcrusher","bits":6,"wet":0.4} {"type":"autofilter","frequency":"2n","baseFrequency":150,"octaves":4,"wet":0.8} {"type":"autopanner","frequency":"1m","depth":0.6} {"type":"eq","low":-3,"mid":0,"high":2} {"type":"compressor","threshold":-18,"ratio":4,"attack":0.005,"release":0.15} {"type":"stereowidener","width":0.8} {"type":"pitchshift","pitch":12,"wet":0.3} {"type":"limiter","threshold":-1}`;

const TUNING_ARGS = {
  system: { type: "string", enum: TUNING_NAMES, description: "Named tuning system" },
  edo: { type: "integer", minimum: 2, maximum: 96, description: "Custom equal division of the octave, instead of system" },
  cents: { type: "array", minItems: 2, maxItems: 128, items: { type: "number" }, description: "Custom pitches in cents above the key, rising from 0 to below 1200, instead of system. Up to 12 pitches each get their own note name" },
  a4Hz: { type: "number", minimum: 415, maximum: 466, description: "Reference pitch, default 440" },
};

/** Only the tuning fields of a tool call; parseTuning checks and bounds the values. */
function tuningArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(TUNING_ARGS).filter((key) => Object.hasOwn(args, key)).map((key) => [key, args[key]]));
}

/** Settings and ranges, from the same table that validates them. */
const FX_SETTINGS_DOC = Object.entries(FX_TYPES).map(([type, { settings, choices }]) => `${type}(${[
  ...Object.entries(settings).map(([name, { min, max }]) => `${name} ${min}..${max}`),
  ...Object.entries(choices ?? {}).map(([name, options]) => `${name} ${options.join("|")}`),
].join(", ")})`).join("; ");

function jsonArg(value: unknown, name: string): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { throw new Error(`${name} is not valid JSON`); }
}

function fxEdit(args: Record<string, unknown>): FxEdit {
  const index = argNum(args, "index");
  return { action: args.action, index, to: argNum(args, "to"), bypass: args.bypass, effect: jsonArg(args.effect, "effect"), settings: jsonArg(args.settings, "settings") } as FxEdit;
}

/** What Producer picks from. Older sounds still play, and are accepted by name, but are not suggested. */
export function instrumentEnum(): string[] {
  return offeredInstruments();
}

export function toolDefinitions(): ChatToolDefinition[] {
  const instruments = instrumentEnum();
  const def = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ChatToolDefinition => ({
    type: "function",
    function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
  });
  return [
    def("search_conversation_history", "Search this local conversation for an earlier idea or constraint. Returns matches and nextBefore; if more history remains, pass nextBefore as before to continue. Each call scans at most 200 turns.", { query: { type: "string", maxLength: 200 }, before: { type: "number", minimum: 0 } }, ["query"]),
    def("read_conversation_turn", "Read a previous local conversation turn by id. Long turns return nextOffset; pass it as offset to continue reading.", { id: { type: "string" }, offset: { type: "integer", minimum: 0 } }, ["id"]),
    def("get_audio_status", "Inspect Tone audio-context state and measured per-track output, mute/solo, actual volume and last playback error. Use this to diagnose missing instruments; track presence alone does not prove audible output.", {}),
    def("check_mix", "Hear your own work: renders the fullest section out of earshot, measures loudness, top end, width, mud and every part, and lists what to fix. Use it after the parts are in, when asked to improve the sound, and again after fixing. Takes about 10 seconds; does not change the song or playback.", {}),
    def("mix_studio", "Change the active studio mix without restarting. Omit fields to retain them. Returns the mix and transport.", {
      levels: { type: "array", description: parts.join(", ") + " percentages 0–150", items: { type: "number" } },
      mute: { type: "array", items: { type: "string", enum: parts } },
      solo: { type: "array", items: { type: "string", enum: parts } },
    }),
    def("shape_studio", "Change a Studio voice, preserving the score and mix. Restarts active playback. Bass uses weight, bite and pulse (8 sweeps/bar), keys width, bloom and drift (2 bars), hook strike, sweep (3/bar), echo and reply (octave answer in the drop loop or second song drop). Use original alone to reset a voice.", {
      part: { type: "string", enum: studioParts },
      patch: { type: "string", enum: ["original", ...Object.values(patches).flat()] },
      ...Object.fromEntries(Object.keys(defaults).map(k => [k, { type: "number", minimum: 0, maximum: 100 }])),
    }, ["part"]),
    def("studio_brief", "Play an offline sketch from keywords like warm, 7/8, lofi, 120 bpm, full song, no hats.", { text: { type: "string" } }, ["text"]),
    def("play_studio", "Replace the Strudel draft with an editable six-part sketch and play. Gallop is 7/8. Song is 48 bars. Supply full settings on each call. Read them in the first line of strudel_status code.", {
      ...Object.fromEntries(studioParts.map(k => [k, { type: "string", enum: patches[k] }])),
      ...Object.fromEntries(Object.keys(defaults).map(k => [k, { type: "number", minimum: 0, maximum: 100 }])),
      clips: { type: "array", description: "Eight song masks for 4,8,4,8,8,4,8,4 bars. Kick 1, snap 2, hats 4, bass 8, keys 16, hook 32.", items: { type: "integer", minimum: 0, maximum: 63 } },
      drums: { type: "array", description: "Kick, snap, hats strings, x or -, 16 steps (14 for gallop)", items: { type: "string" } },
      style: { type: "string", enum: styles }, section: { type: "string", enum: sections },
      bpm: { type: "number", minimum: 40, maximum: 300 },
      brightness: { type: "number", minimum: 0, maximum: 100 }, variation: { type: "integer", minimum: 0, maximum: 3 },
      levels: { type: "array", description: parts.join(", ") + " in percent", items: { type: "number", minimum: 0, maximum: 150 } },
      mute: { type: "array", items: { type: "string", enum: parts } },
      solo: { type: "array", items: { type: "string", enum: parts } },
    }, ["style"]),
    def("evaluate_strudel", "Write and play upstream Strudel live code. Supports mini notation, stack, patterns, synths, effects and samples(). Selects Strudel and stops Tone playback without deleting Tone tracks. Returns evaluation errors for correction; use strudel_status to verify audio energy. No external samples are preloaded: start with sbd, sine, sawtooth, white. Example: setcpm(30); stack(s('sbd*4').gain(0.5), note('c3 eb3 g3 bb3').s('sine').gain(0.2))", { code: { type: "string", maxLength: 32000 } }, ["code"]),
    def("strudel_status", "Read the Strudel draft, evaluation/scheduler error, playing state, events per cycle, audio-context state, measured RMS and four frequency bands.", {}),
    def("select_music_engine", "Stop playback and choose Strudel live code or the existing Tone DAW. Switching preserves Tone tracks and the Strudel draft.", { engine: { type: "string", enum: ["tone", "strudel"] } }, ["engine"]),
    // --- Transport / song ---
    def("set_song_title", "Title the song. Works only while it is untitled; pass replace=true only when the artist asks to rename it. get_state returns the current title.", { title: { type: "string", maxLength: 80 }, replace: { type: "boolean" } }, ["title"]),
    def("set_bpm", "Set the tempo of the selected music engine.", { bpm: { type: "number", description: "40-300" } }, ["bpm"]),
    def(
      "set_key",
      "Set the song key and scale; generators and evolution stay in it.",
      { key: { type: "string", description: "Root: C, C#, D, Eb, E, F, F#, G, Ab, A, Bb, B" }, scale: { type: "string", enum: SCALE_NAMES } },
      ["key", "scale"],
    ),
    def("list_scales", "List every scale (12-TET intervals, plus exact cents for microtonal ones) and tuning system as JSON.", { filter: { type: "string", maxLength: 64, description: "e.g. maqam, japan, jazz, edo" } }),
    def("set_tuning", "Tune the Tone song. Keep writing ordinary note names: the tuning changes how they sound, measured from the key. Microtonal scales such as maqam_bayati or pelog bring their own exact cents, so set_key is enough for those. Omitted fields keep their value; system 12-tet with a4Hz 440 is standard. In Strudel code use n(\"0 1 2\").microscale(\"D4:maqam_bayati\") or note(\"d4 e4\").retune(\"D:dorian:19-edo:432\") instead.", TUNING_ARGS),
    def("inspect_tuning", "Show the cents and Hz of each scale degree and note name, for the song's current key, scale and tuning or for a preview of other values. Changes nothing.", {
      key: { type: "string", maxLength: 32 }, scale: { type: "string", enum: SCALE_NAMES }, ...TUNING_ARGS,
    }),
    def("set_time_signature", "Set the song's default time signature (sections may override).", { beats: { type: "integer" }, unit: { type: "integer", description: "4 = quarter note, 8 = eighth" } }, ["beats", "unit"]),

    // --- Tracks ---
    def(
      "add_track",
      "Add a step-sequenced track. One instrument per track; separate tracks for kick, snare, hats, bass, lead, pad. Patterns loop; 16 steps of 16n = one bar in 4/4 (14 steps of 16n = one bar of 7/8).",
      {
        id: { type: "string", description: "slug like kick, hats, acid-bass, lead" },
        name: { type: "string" },
        instrument: { type: "string", enum: instruments, description: "Preset or a patch created with create_patch" },
        volume: { type: "number", description: "dB. -6 drums, -8 bass, -12 pads, -10 leads" },
        pan: { type: "number", description: "-1 left .. 1 right" },
        subdivision: { type: "string", enum: ["4n", "8n", "16n", "32n"], description: "Grid. 16n drums/acid, 8n bass/melody, 4n chords, 32n glitch" },
        notes: { type: "string", description: NOTES_DOC },
        fx: { type: "string", description: `Optional track FX chain. ${FX_DOC}` },
      },
      ["id", "name", "instrument", "subdivision", "notes"],
    ),
    def(
      "update_track",
      "Change a track's instrument, pattern, volume, pan or FX chain.",
      {
        id: { type: "string" },
        instrument: { type: "string", enum: instruments },
        volume: { type: "number" },
        pan: { type: "number" },
        subdivision: { type: "string", enum: ["4n", "8n", "16n", "32n"] },
        notes: { type: "string", description: NOTES_DOC },
        name: { type: "string" },
        fx: { type: "string", description: FX_DOC },
      },
      ["id"],
    ),
    def("remove_track", "Remove a track.", { id: { type: "string" } }, ["id"]),
    def("duplicate_track", "Copy a track with its sound, effects, rules and what it plays in every section. The copy goes right below it.", { id: { type: "string" } }, ["id"]),
    def("mute_track", "Mute or unmute a track.", { id: { type: "string" }, muted: { type: "boolean" } }, ["id", "muted"]),

    // --- Sound design ---
    def(
      "create_patch",
      "Design a synth patch (oscillator, envelope, FM/AM, filter, effects chain). Then use its id as an instrument in add_track/update_track. Re-creating an existing id edits that instrument live.",
      {
        id: { type: "string", description: "slug like hoover-lead, rubber-bass, airy-pad" },
        type: {
          type: "string",
          enum: SYNTH_TYPES,
          description: "Synth (poly, any oscillator), FMSynth, AMSynth, MonoSynth (filter + filter env, glides), DuoSynth, MetalSynth/MembraneSynth/NoiseSynth (percussion), PluckSynth",
        },
        oscillator_type: { type: "string", enum: [...OSCILLATOR_TYPES] },
        oscillator_count: { type: "integer", description: "fat* oscillators: voices 2-8" },
        oscillator_spread: { type: "number", description: "fat* oscillators: detune cents 1-100" },
        attack: { type: "number" },
        decay: { type: "number" },
        sustain: { type: "number" },
        release: { type: "number" },
        harmonicity: { type: "number", description: "FM/AM carrier:modulator ratio" },
        modulation_index: { type: "number", description: "FM depth 0-100" },
        modulation_type: { type: "string", description: "sine|square|triangle|sawtooth" },
        filter_frequency: { type: "number", description: "MonoSynth/DuoSynth filter env base Hz" },
        filter_q: { type: "number" },
        filter_envelope_octaves: { type: "number", description: "MonoSynth filter env sweep in octaves" },
        filter_envelope_decay: { type: "number" },
        portamento: { type: "number" },
        effects: { type: "string", description: FX_DOC },
      },
      ["id", "type"],
    ),
    def(
      "set_track_fx",
      "Replace a track's own FX chain (after the patch's own effects; state reports it as trackFx, while fx lists the full addressable chain). Each effect's params become addressable as <track>.fx.<index>.<param>, indexed after the patch's effects.",
      { id: { type: "string" }, fx: { type: "string", description: FX_DOC } },
      ["id", "fx"],
    ),
    def("set_master_fx", "Set the master bus chain (glue compressor, eq, saturation, reverb, limiter). Params addressable as master.fx.<index>.<param>.", { fx: { type: "string", description: FX_DOC } }, ["fx"]),

    def("master_song", "Master the finished song for release, and open it on the export screen where the artist can listen and save it. The standard master needs no arguments. request changes it in plain words and builds on earlier requests: \"vocals should dominate\", \"quiet the vocals, drums snap brighter\", \"warmer and a bit louder\". settings sets it exactly instead. The song's own mix is not changed. It takes up to a few minutes; read mastering_status for the result.", {
      request: { type: "string", maxLength: 500 },
      settings: { type: "string", description: 'JSON: lufs (-24..-8, standard -14), low and high (dB, -6..6), width (0..1.6, 1 = unchanged), dynamics (balanced|open), parts [{"part":"vocals|drums|bass|music or a track id","gain":dB,"bright":dB,"punch":0..1}]. {} is the standard master.' },
    }),
    def("mastering_status", "Read the master: whether it is ready, its loudness and peak, what was changed, the settings in use and the parts that can be named.", {}),

    def("get_fx", "Read an effects chain: every effect in order with its index, settings, ranges, whether it is bypassed, whether it came with the instrument, and which modulations move it.", { target: { type: "string", description: "track id or master" } }, ["target"]),
    def(
      "edit_fx",
      `Change one thing in a track's or the master's effects chain while it plays. Prefer this to set_track_fx/set_master_fx: nothing restarts, and modulations and automations follow their effect when it moves. Works on every effect, including the ones that came with the instrument (changed for this track only). A bypassed effect uses no CPU and keeps its settings. Actions: add (effect, optional index), remove (index), move (index, to), bypass (index, bypass true/false), set (index, settings), replace (index, effect), clear, reset (back to the instrument's own effects). Returns the new chain; indexes shift after add, remove and move. Settings: ${FX_SETTINGS_DOC}. delayTime and the autofilter/autopanner frequency also take note lengths like "8n.".`,
      {
        target: { type: "string", description: "track id or master" },
        action: { type: "string", enum: [...FX_ACTIONS] },
        index: { type: "integer", minimum: 0 },
        to: { type: "integer", minimum: 0, description: "move: the effect's new index" },
        bypass: { type: "boolean", description: "bypass: true turns it off, false turns it on; omit to toggle" },
        effect: { type: "string", description: 'add/replace: JSON object, e.g. {"type":"delay","delayTime":"8n.","wet":0.25}' },
        settings: { type: "string", description: 'set: JSON object, e.g. {"wet":0.4,"feedback":0.5}' },
      },
      ["target", "action"],
    ),

    // --- Parameter graph ---
    def(
      "list_params",
      "List addressable parameter paths with current values and ranges, e.g. acid.synth.filterEnvelope.baseFrequency, acid.fx.0.frequency, pad.volume, master.fx.1.wet, bpm. Use before set_param/add_modulation/automate_param.",
      { track_id: { type: "string", description: "Limit to one track (omit for everything)" } },
    ),
    def("set_param", "Set any parameter by path, immediately or ramped.", { path: { type: "string" }, value: { type: "number" }, ramp_seconds: { type: "number" } }, ["path", "value"]),
    def(
      "automate_param",
      "Ramp a parameter over N bars starting at the next bar (filter opens over the build, reverb swells into the break).",
      { id: { type: "string" }, path: { type: "string" }, from: { type: "number" }, to: { type: "number" }, bars: { type: "integer" }, curve: { type: "string", enum: ["linear", "exponential"] } },
      ["path", "from", "to", "bars"],
    ),

    // --- Modulation ---
    def(
      "add_modulation",
      `Wire a modulation source to a parameter path (Max/MSP-style patching). ${MOD_SOURCE_DOC}`,
      {
        id: { type: "string", description: "slug like wobble, duck-bass, hat-shimmer" },
        source: { type: "string", description: "JSON source object" },
        target: { type: "string", description: "parameter path (see list_params)" },
        depth: { type: "number", description: "amount added at source=1 (can be negative)" },
        offset: { type: "number", description: "value at source=0" },
        curve: { type: "number" },
        bipolar: { type: "boolean" },
      },
      ["id", "source", "target", "depth", "offset"],
    ),
    def("remove_modulation", "Remove a modulation or automation by id.", { id: { type: "string" } }, ["id"]),
    def("set_macro", 'Set a 0..1 macro knob that modulations with {"type":"macro","name":...} read.', { name: { type: "string" }, value: { type: "number" } }, ["name", "value"]),

    // --- Structure ---
    def(
      "create_section",
      "Create a song section (intro, build, drop, break, outro). Starts as copies of current track patterns stretched to `bars`. Optional per-section time signature and tempo (e.g. a 7/8 break, a half-time drop).",
      {
        id: { type: "string" },
        name: { type: "string" },
        bars: { type: "integer", description: "4, 8, 16 or 32" },
        beats: { type: "integer", description: "time signature numerator for this section" },
        unit: { type: "integer", description: "time signature denominator (4 or 8)" },
        bpm: { type: "number", description: "tempo for this section" },
      },
      ["id", "name", "bars"],
    ),
    def(
      "update_section",
      "Change a section's bars, time signature or tempo.",
      {
        id: { type: "string" },
        name: { type: "string" },
        bars: { type: "integer" },
        beats: { type: "integer" },
        unit: { type: "integer" },
        bpm: { type: "number" },
        clear_overrides: { type: "boolean", description: "drop the section's own meter/tempo" },
      },
      ["id"],
    ),
    def(
      "set_section_pattern",
      "Give one track a different pattern inside one section (drop drums hit harder than the intro).",
      { section_id: { type: "string" }, track_id: { type: "string" }, notes: { type: "string", description: NOTES_DOC } },
      ["section_id", "track_id", "notes"],
    ),
    def(
      "arrange_parts",
      "Say which parts play in each section, all in one call. Every part you leave out rests there; every part you name plays its main pattern, or the one set_section_pattern gave it. Use it right after the parts exist, then set_section_pattern only where a part should change.",
      { sections: { type: "string", description: 'JSON object of section id to track ids, e.g. {"intro":["chords","hats"],"drop":["kick","clap","hats","bass","chords","hook"],"bare":["bass","hook"]}' } },
      ["sections"],
    ),
    def("set_arrangement", 'Order sections into the song; it loops. e.g. ["intro","build","drop","break","drop","outro"]', { sections: { type: "string", description: "JSON array of section ids" } }, ["sections"]),
    def("jump_to_section", "Jump playback to a section now.", { section_id: { type: "string" } }, ["section_id"]),

    // --- Generative / evolution ---
    def(
      "mutate_pattern",
      "Transform a track's current pattern once: dropout, humanize, reverse, rotate, euclidean, density, markov, cellular, lsystem, genetic, transpose, stutter, probability, reset.",
      {
        track_id: { type: "string" },
        mutation: { type: "string", enum: ["dropout", "humanize", "reverse", "rotate", "euclidean", "density", "markov", "cellular", "lsystem", "genetic", "transpose", "stutter", "probability", "reset"] },
        probability: { type: "number" },
        amount: { type: "number" },
        timing: { type: "number" },
        steps: { type: "integer" },
        hits: { type: "integer" },
        rotation: { type: "integer" },
        density: { type: "number" },
        length: { type: "integer" },
        order: { type: "integer" },
        temperature: { type: "number" },
        rule: { type: "integer" },
        depth: { type: "integer" },
        octave: { type: "integer" },
        degrees: { type: "integer" },
        syncopation: { type: "number" },
        similarity: { type: "number" },
        max_ratchet: { type: "integer" },
        prob: { type: "number" },
        delta: { type: "number" },
      },
      ["track_id", "mutation"],
    ),
    def(
      "generate_pattern",
      "Generate a pattern algorithmically and return it (then pass it to add_track/update_track/set_section_pattern). euclidean rhythms, scale_sequence melodies in the song key, lsystem motifs, cellular drum masks, polyrhythm (hits over an odd length).",
      {
        type: { type: "string", enum: ["euclidean", "scale_sequence", "lsystem", "cellular", "polyrhythm"] },
        hits: { type: "integer" },
        steps: { type: "integer" },
        rotation: { type: "integer" },
        velocity: { type: "number" },
        note: { type: "string" },
        key: { type: "string" },
        scale: { type: "string", enum: SCALE_NAMES },
        octave: { type: "integer" },
        length: { type: "integer" },
        direction: { type: "string", enum: ["up", "down", "random", "pendulum"] },
        rest_probability: { type: "number" },
        duration: { type: "string", enum: ["4n", "8n", "16n", "32n"] },
        axiom: { type: "string" },
        rules: { type: "string", description: "JSON object of L-system rewrite rules" },
        depth: { type: "integer" },
        rule: { type: "integer", description: "cellular automaton rule 0-255" },
      },
      ["type"],
    ),
    def(
      "set_evolution",
      `Attach evolution rules to a track: while playing, every N bars the ops run on its pattern (and param_walk on parameters). This is how the song keeps changing — Markov drift, cellular automata, genetic pressure, probability erosion — without collapsing (min/max density constraints, lock steps you must keep). Rules: [{"id":"drift","every":4,"prob":0.8,"ops":[...],"min_density":0.2,"max_density":0.6,"max_generations":16}]. ${EVOLVE_OP_DOC}`,
      { track_id: { type: "string" }, rules: { type: "string", description: "JSON array of rules (replaces existing rules on the track)" } },
      ["track_id", "rules"],
    ),
    def(
      "evolve_now",
      "Run a track's evolution rules once immediately (or a one-off rule passed inline).",
      { track_id: { type: "string" }, rule: { type: "string", description: "optional JSON rule to run instead of the attached ones" } },
      ["track_id"],
    ),
    def("clear_evolution", "Remove evolution rules from a track (or all tracks).", { track_id: { type: "string" } }),

    // --- Visuals / view ---
    def(
      "set_visuals",
      "Set the Hydra sketch rendered behind the DAW. Hydra JS: osc(), noise(), voronoi(), shape(), gradient(), src(o0) chains with .color().rotate().modulate().kaleid().out(). Live values: a.fft[0..3] audio bands 0..1 (bass..treble), level(), time, bpm. e.g. osc(10,0.1,()=>a.fft[0]*2).rotate(()=>time*0.1).out(). Finish with .out().",
      { code: { type: "string" }, note: { type: "string", description: "One line on the visual idea" } },
      ["code"],
    ),
    def("set_view", "Switch between the studio UI and the full-screen visualizer (hides mixer/composer).", { view: { type: "string", enum: ["studio", "visualizer"] } }, ["view"]),

    // --- Transport / persistence ---
    def("play", "Play from the playhead.", {}),
    def("pause", "Stop playback and keep the playhead where it is, so play carries on from there. Tone songs only.", {}),
    def("stop", "Stop playback, finish any take, and return to the start of the song (or of the loop when it is on).", {}),
    def("seek", "Move the playhead of a Tone song, playing or not: to a bar, or by a number of bars.", { bar: { type: "number", description: "bar number counted from 1" }, beat: { type: "number", description: "quarter-note beat inside that bar, counted from 1 (default 1)" }, by_bars: { type: "integer", description: "instead of bar: bars to move, e.g. -1 or 4" } }),
    def("set_loop", "Repeat a range of bars while a Tone song plays. It does not change the song or exports. Without bars it uses the last range, or the current section.", { on: { type: "boolean" }, start_bar: { type: "integer", description: "first bar, counted from 1" }, end_bar: { type: "integer", description: "last bar, included" } }, ["on"]),
    def("set_master_volume", "Set the level of the whole song in dB: 0 is normal, -60 to 5.4. Saved with the song and used in exports.", { db: { type: "number" } }, ["db"]),
    def("new_project", "Start an empty project. The current one stays saved in its own file. Pass confirm=true; requires user approval in the desktop window.", { confirm: { type: "boolean" } }, ["confirm"]),
    def("get_project", "Return the editable .omnisynth project JSON.", {}),
    def("project_link", "Make an editable snapshot URL. Default is offline. Set managed=true and confirm=true only on explicit request to publish under the user’s Ditto handle; requires user approval in the desktop window. Publishing a song again updates its page and keeps the link.", { managed: { type: "boolean" }, confirm: { type: "boolean" }, page: { type: "string", maxLength: 128, description: "Only when a previous call asked for it: the id of the page to replace, or \"new\" for a new page and link" } }),
    def("import_project_link", "Open a trusted OmniSynth link with playback stopped. Confirm replacement first; requires user approval in the desktop window.", { link: { type: "string" }, confirm: { type: "boolean" } }, ["link", "confirm"]),
    def("project_status", "Which project is open: title, file, whether every edit is saved, and its published link. Edits save to the project's own file automatically.", {}),
    def("save_project", "Write any waiting edit to the open project's file now. Rarely needed, because edits save automatically.", {}),
    def("list_projects", "List project files on this computer, newest first, with the id open_project takes.", {}),
    def("open_project", "Open a saved project by id from list_projects, with playback stopped. The current one stays saved. Pass confirm=true; requires user approval in the desktop window.", { id: { type: "string" }, confirm: { type: "boolean" } }, ["id", "confirm"]),
    def("list_project_versions", "List earlier versions of the open project that OmniSynth kept while saving, newest first.", {}),
    def("restore_project_version", "Bring back an earlier version from list_project_versions. Undoable. Pass confirm=true; requires user approval in the desktop window.", { version: { type: "string" }, confirm: { type: "boolean" } }, ["version", "confirm"]),
    def("save_song", "Keep a named copy of the current song in the library, apart from its project file. Pass confirm=true if overwriting an existing saved song; overwriting requires user approval in the desktop window.", { name: { type: "string" }, confirm: { type: "boolean" } }, ["name"]),
    def("list_songs", "List saved songs.", {}),
    def("load_song", "Load a saved song by key, replacing the current project. Pass confirm=true; requires user approval in the desktop window.", { key: { type: "string" }, confirm: { type: "boolean" } }, ["key", "confirm"]),
    // --- Library / knowledge ---
    def("get_knowledge", "Re-read the producer knowledge pack (harmony, melody, bass, grooves, arrangement, mix, patch ids). It is also in your first message.", {}),
    def(
      "list_library",
      "Browse the production library: SOTA patches (909/808 drums, 303, Moog, Juno, Reese, wobble, M1 piano, supersaw, FM bells…), genre rhythm grids, chord progressions, arrangement templates. Filter by kind and a free-text query (genre, role, mood).",
      { kind: { type: "string", enum: ["patch", "pattern", "progression", "arrangement", "all"] }, query: { type: "string", description: "e.g. 'techno kick', 'dnb bass', 'brooding', 'garage'" } },
      ["kind"],
    ),
    def("use_patch", "Register a library patch as an instrument (optionally under a new id) so add_track can use it. Returns its mix guidance (volume, octave, grid).", { id: { type: "string", description: "library patch id, e.g. bass-303" }, as: { type: "string", description: "instrument id to register as (default: the patch id)" } }, ["id"]),
    def(
      "use_pattern",
      "Resolve a library rhythm/bass/arp grid into concrete steps (JSON) you can pass to add_track / update_track / set_section_pattern. Melodic patterns are pitched into the song key; chord-role rhythms are voiced as the tonic triad (replace with use_progression chords for changes).",
      { id: { type: "string" }, bars: { type: "integer", description: "repeat for N bars (default 1)" }, octave: { type: "integer", description: "melodic roles: octave for degree 1 (default 2; chord rhythms default 3)" }, key: { type: "string" }, scale: { type: "string", enum: SCALE_NAMES }, swing_ms: { type: "number", description: "override swing nudge on offbeat 16ths" } },
      ["id"],
    ),
    def(
      "use_progression",
      "Resolve a chord progression in the song key to voiced chord notes per bar plus a bass root line. Returns JSON with chords, chordSteps (4n grid) and bassSteps (4n grid).",
      { id: { type: "string" }, key: { type: "string" }, mode: { type: "string", enum: SCALE_NAMES }, voicing: { type: "string", enum: ["root", "spread", "rootless", "drop2", "stab"], description: "spread (default) for pads, stab/rootless over a sub, root for leads" }, octave: { type: "integer" }, bass_octave: { type: "integer" } },
      ["id"],
    ),
    def("apply_template", "Create sections + arrangement from a genre arrangement template (bars, per-section meter/tempo, and a recipe describing what to do in each section). Until told otherwise every part plays in every section, so call arrange_parts once the parts exist.", { id: { type: "string" }, scale: { type: "number", description: "shrink/stretch all section lengths (0.5 = half)" } }, ["id"]),
    def("play_starter", "Start a complete, editable groove instantly, offline, from a mood in plain words. Use it for an empty project; it refuses to touch existing tracks.", { prompt: { type: "string", description: `Describe the mood, or name one: ${STARTERS.map((starter) => starter.id).join(", ")}` } }, ["prompt"]),
    def("add_audio_track", "Add a track for recording a voice or instrument from the microphone.", { name: { type: "string" }, id: { type: "string" } }, []),
    def("update_audio_track", "Mix a recorded track: volume in dB (-60..6), pan (-1..1), mute, solo, name.", { id: { type: "string" }, name: { type: "string" }, volume: { type: "number" }, pan: { type: "number" }, muted: { type: "boolean" }, solo: { type: "boolean" } }, ["id"]),
    def("remove_audio_track", "Remove a recorded track. Undo brings it back.", { id: { type: "string" } }, ["id"]),
    def("record_audio", "Start recording the artist's microphone onto a recorded track, after a count-in, while the song plays. Only when they ask to record. Call stop to finish the take.", { track_id: { type: "string", description: "Existing recorded track; omit to use or create the first one" }, count_in_bars: { type: "number", description: "0..4, default 1" }, microphone: { type: "string", description: "Name from list_microphones; omit for the current one" } }, []),
    def("list_microphones", "List connected microphones and audio interfaces.", {}),
    def("set_metronome", "Turn the click on or off. It is never part of the song.", { on: { type: "boolean" } }, ["on"]),
    def("get_state", "Return the current song state (title, tracks, patterns, sections, arrangement, modulations, rules).", {}),
    def("done", "Call when all changes are made. Summarize what you built for the artist in 1-3 sentences.", { summary: { type: "string" } }, ["summary"]),
  ];
}

function argNum(args: Record<string, unknown>, k: string): number | undefined {
  if (!Object.hasOwn(args, k)) return undefined;
  const v = args[k];
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function parseFx(input: unknown): EffectConfig[] {
  if (input === undefined || input === null || input === "") return [];
  const raw = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
  if (!Array.isArray(raw)) throw new Error("fx must be a JSON array of effect objects");
  if (raw.length > 32) throw new Error("fx chain exceeds maximum of 32 effects");
  const bad = raw.filter((e) => !e || typeof e !== "object" || Array.isArray(e) || typeof (e as Record<string, unknown>).type !== "string");
  if (bad.length) throw new Error(`fx entries missing string "type": ${JSON.stringify(bad).slice(0, 120)}`);
  return raw as EffectConfig[];
}

function patchFromArgs(args: Record<string, unknown>): Patch {
  const type = (args.type as SynthType) ?? "Synth";
  const options: Record<string, unknown> = {};
  if (args.oscillator_type) {
    const osc: Record<string, unknown> = { type: args.oscillator_type };
    if (argNum(args, "oscillator_count")) osc.count = argNum(args, "oscillator_count");
    if (argNum(args, "oscillator_spread")) osc.spread = argNum(args, "oscillator_spread");
    options.oscillator = osc;
  }
  const env: Record<string, number> = {};
  for (const k of ["attack", "decay", "sustain", "release"]) {
    const v = argNum(args, k);
    if (v !== undefined) env[k] = v;
  }
  if (Object.keys(env).length) options.envelope = env;
  if (argNum(args, "harmonicity") !== undefined) options.harmonicity = argNum(args, "harmonicity");
  if (argNum(args, "modulation_index") !== undefined) options.modulationIndex = argNum(args, "modulation_index");
  if (args.modulation_type) options.modulation = { type: args.modulation_type };
  if (argNum(args, "portamento") !== undefined) options.portamento = argNum(args, "portamento");
  if (type === "MonoSynth" || type === "DuoSynth") {
    if (argNum(args, "filter_frequency") !== undefined || argNum(args, "filter_q") !== undefined) {
      options.filter = { type: "lowpass", rolloff: -24, Q: argNum(args, "filter_q") ?? 2 };
      options.filterEnvelope = {
        baseFrequency: argNum(args, "filter_frequency") ?? 400,
        octaves: argNum(args, "filter_envelope_octaves") ?? 3,
        attack: 0.02,
        decay: argNum(args, "filter_envelope_decay") ?? 0.3,
        sustain: 0.3,
        release: 0.4,
      };
    }
  }
  const effects = parseFx(args.effects);
  return { type, options, effects, custom: true, name: (args.name as string) ?? (args.id as string) };
}

function ts(args: Record<string, unknown>): [number, number] | undefined {
  const b = argNum(args, "beats");
  const u = argNum(args, "unit");
  return b ? [b, u ?? 4] : undefined;
}

function isSubdivision(value: unknown): value is Subdivision {
  return typeof value === "string" && Object.hasOwn(STEPS_PER_BAR, value);
}

/** Start a master and answer at once: rendering a song takes longer than a tool call may. */
async function masterFromTool(args: Record<string, unknown>): Promise<string> {
  if (mastering.busy()) return "Error: a master is being made. Read mastering_status until it is ready.";
  let settings: unknown;
  if (args.settings != null) {
    try { settings = typeof args.settings === "string" ? JSON.parse(args.settings) : args.settings; } catch { return "Error: settings is not valid JSON."; }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return "Error: settings must be a JSON object.";
  }
  if (args.request != null && typeof args.request !== "string") return "Error: request must be text.";
  const now = Date.now();
  while (masterToolTimestamps.length && now - masterToolTimestamps[0] >= MASTER_TOOL_WINDOW_MS) {
    masterToolTimestamps.shift();
  }
  if (masterToolTimestamps.length >= MASTER_TOOL_MAX_CALLS) {
    return "Error: Too many master_song calls in a short time. Wait a few minutes before mastering again.";
  }
  masterToolTimestamps.push(now);
  const words = args.request ?? "";
  const run = mastering.start({ words, settings, local: true });
  // Words that make no sense and songs that cannot be exported fail before the render starts.
  const early = await Promise.race([run.then(() => `Mastered. ${JSON.stringify(mastering.status())}`, (error: unknown) => `Error: ${errorMessage(error)}`), new Promise<null>((done) => setTimeout(() => done(null), 1500))]);
  void run.catch(() => undefined);
  if (early?.startsWith("Error")) return early;
  mastering.setOpen(true);
  if (early) return early;
  const { plan } = mastering.status();
  return `Mastering now${plan.length ? ` with ${plan.join("; ")}` : ", the standard way"}. Read mastering_status for the result. The artist can listen and save it on the export screen.`;
}

/** The open song as the mix check renders it. */
export const checkableSong = () => ({ ...engine.exportSong(store.songName()), strudel: strudel.captureProject() });

export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  if (name === "search_conversation_history") {
    const before = args.before == null ? Infinity : Number(args.before);
    if (args.before != null && (!Number.isFinite(before) || before < 0)) return "Error: before must be a finite non-negative number.";
    return conversation.search(String(args.query ?? "").slice(0, 200), before);
  }
  if (name === "read_conversation_turn") {
    const offset = Number(args.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return "Error: offset must be a non-negative integer.";
    return conversation.read(String(args.id ?? ""), offset);
  }
  if (name === "mix_studio") {
    if (strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be run or modified automatically. Ask the artist to review and click Play in OmniSynth.";
    }
    await mixStudio(args);
    return JSON.stringify({ mix: readStudio(strudel.code()), transport: strudel.status() });
  }
  if (name === "shape_studio") {
    if (strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be run or modified automatically. Ask the artist to review and click Play in OmniSynth.";
    }
    return JSON.stringify(await shapeStudio(args));
  }
  if (name === "studio_brief") {
    if (strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be run or replaced automatically. Ask the artist to review and click Play in OmniSynth.";
    }
    return strudel.evaluate(studioCode(fromBrief(String(args.text ?? ""))));
  }
  if (name === "play_studio") {
    if (strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be run or replaced automatically. Ask the artist to review and click Play in OmniSynth.";
    }
    try { return await strudel.evaluate(studioCode(args)); } catch (error) { return `Error: ${errorMessage(error)}`; }
  }
  if (name === "evaluate_strudel") {
    if (typeof args.code !== "string") return "Error: Strudel code is required.";
    if (strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be run or replaced automatically. Ask the artist to review and click Play in OmniSynth.";
    }
    try { return await strudel.evaluate(args.code); } catch (error) { return `Error: ${errorMessage(error)}`; }
  }
  if (name === "set_song_title") return titleSong(args);
  if (name === "strudel_status") return JSON.stringify({ engine: strudel.selected(), code: strudel.code(), ...strudel.status() });
  if (name === "select_music_engine") {
    if (args.engine !== "tone" && args.engine !== "strudel") return "Error: choose tone or strudel.";
    if (args.engine === "strudel" && strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be selected or run automatically. Ask the artist to review and select Strudel in OmniSynth.";
    }
    await strudel.select(args.engine);
    return `Selected ${args.engine}; playback stopped, both projects preserved.`;
  }
  if (name === "check_mix") {
    if (!ctx.mixCheck) {
      const now = Date.now();
      while (directMixCheckTimestamps.length && now - directMixCheckTimestamps[0] >= DIRECT_MIX_CHECK_WINDOW_MS) {
        directMixCheckTimestamps.shift();
      }
      if (directMixCheckInFlight) return "Error: A mix check is already running.";
      if (directMixCheckTimestamps.length >= DIRECT_MIX_CHECK_MAX_CALLS) {
        return "Error: Too many mix checks in a short time. Wait a few minutes before checking again.";
      }
      directMixCheckInFlight = true;
      directMixCheckTimestamps.push(now);
      try {
        return (await new MixCheck({ song: checkableSong, newSong: false, prompt: "" }).run()).text;
      } catch (error) {
        return `Error: ${errorMessage(error)}`;
      } finally {
        directMixCheckInFlight = false;
      }
    }
    try {
      return (await ctx.mixCheck.run()).text;
    } catch (error) {
      return `Error: ${errorMessage(error)}`;
    }
  }
  if (name === "get_audio_status") return JSON.stringify({ selectedEngine: strudel.selected(), tone: engine.audioStatus(), strudel: strudel.status() });
  if (name === "set_bpm" && strudel.selected() === "strudel") {
    const bpm = argNum(args, "bpm");
    if (bpm === undefined || bpm < 40 || bpm > 300) return "Error: BPM must be between 40 and 300.";
    await strudel.setTempo(bpm);
    return `Strudel BPM ${Math.round(strudel.getTempo() * 100) / 100}.`;
  }
  if (name === "mastering_status") return JSON.stringify(mastering.status());
  if (name === "master_song") return masterFromTool(args);
  await engine.init();
  if (name === "play") {
    if (strudel.selected() === "strudel" && strudel.isUntrustedDraft()) {
      return "Error: Imported Strudel code cannot be played automatically. Ask the artist to review and click Play in OmniSynth.";
    }
    await strudel.play();
    return "Playing.";
  }
  if (name === "stop") {
    await stopPlayback();
    return "Stopped.";
  }
  if (name === "pause" || name === "seek" || name === "set_loop") {
    if (strudel.selected() === "strudel") return `Error: ${name} works on Tone songs. Strudel code always plays from its start; use play and stop.`;
    return moveTransport(name, args);
  }
  if (["get_project", "new_project", "project_link", "import_project_link"].includes(name)) {
    const projects = await import("../lib/projects");
    if (name === "get_project") return JSON.stringify(projects.snapshot());
    if (name === "project_link") {
      if (args.managed === true) {
        if (args.confirm !== true) return "Error: confirm=true required to publish a managed Ditto edition";
        if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor)) {
          return "Error: Declined in OmniSynth: the user did not approve this project action.";
        }
        return projects.publishTool(typeof args.page === "string" && args.page.trim() ? args.page.trim() : undefined);
      }
      return projects.share();
    }
    if (name === "new_project") {
      if (args.confirm !== true) return "Error: confirm=true required";
      if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor)) {
        return "Error: Declined in OmniSynth: the user did not approve this project action.";
      }
      return projects.fresh(ctx.projectToolActor === "Producer");
    }
    if (args.confirm !== true) return "Error: confirm=true required to replace the current project";
    if (typeof args.link !== "string" || !args.link.trim()) return "Error: project link required";
    try {
      parseProjectLink(args.link);
    } catch (err) {
      return `Error: ${errorMessage(err)}`;
    }
    if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor)) {
      return "Error: Declined in OmniSynth: the user did not approve this project action.";
    }
    return projects.paste(args.link, ctx.projectToolActor === "Producer");
  }
  if (PROJECT_FILE_TOOLS.has(name)) {
    const files = await import("../lib/project-files");
    const needs = name === "open_project" ? "id" : name === "restore_project_version" ? "version" : null;
    if (needs) {
      if (typeof args[needs] !== "string" || !args[needs].trim()) return `Error: ${needs} required`;
      if (args.confirm !== true) return "Error: confirm=true required to replace the current song";
      const target = await files.describeTarget(name, args[needs]);
      if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor, target)) {
        return "Error: Declined in OmniSynth: the user did not approve this project action.";
      }
    }
    return files.runProjectFileTool(name, args, ctx.projectToolActor === "Producer");
  }
  if (name === "load_song") {
    if (typeof args.key !== "string" || !args.key.trim()) return "Error: song key required";
    if (args.confirm !== true) return "Error: confirm=true required to replace the current project";
    if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor)) {
      return "Error: Declined in OmniSynth: the user did not approve this project action.";
    }
    return ctx.loadSong(args.key, ctx.projectToolActor === "Producer");
  }
  if (name === "record_audio") {
    if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor)) {
      return "Error: the artist did not allow the microphone.";
    }
    return recordAudio(args);
  }
  if (name === "list_microphones") {
    if (!confirmProjectTool(name, args, ctx.confirmProjectTool, ctx.projectToolActor)) {
      return "Error: the artist did not share the microphone list.";
    }
    const inputs = await listInputs();
    return inputs.length ? inputs.map((input) => input.label).join("\n") : "No microphone found.";
  }
  if (name === "play_starter") return playStarter(typeof args.prompt === "string" ? args.prompt : "", ctx.setVisuals);
  const apply = () => applyTool(name, args, ctx);
  return TONE_EDITS.has(name) ? editTone(apply) : apply();
}

async function moveTransport(name: "pause" | "seek" | "set_loop", args: Record<string, unknown>): Promise<string> {
  const total = engine.totalSongBars();
  if (name === "pause") {
    await strudel.pause();
    return `Paused at bar ${formatPlace(engine.place())}.`;
  }
  if (name === "seek") {
    const [bar, beat, by] = [argNum(args, "bar"), argNum(args, "beat") ?? 1, argNum(args, "by_bars")];
    if ((bar === undefined) === (by === undefined)) return "Error: give bar or by_bars.";
    if (by !== undefined) {
      if (!Number.isInteger(by)) return "Error: by_bars must be a whole number.";
      engine.locateBar(engine.place().bar + by);
    } else {
      if (!Number.isInteger(bar) || bar! < 1 || bar! > total) return `Error: bar must be a whole number from 1 to ${total}.`;
      const { start, beats } = engine.barSpan(bar! - 1);
      if (!(beat >= 1 && beat < beats + 1)) return `Error: beat must be at least 1 and less than ${beats + 1} in that bar.`;
      engine.locate(start + beat - 1);
    }
    return `Playhead at bar ${formatPlace(engine.place())} of ${total}.`;
  }
  if (typeof args.on !== "boolean") return "Error: on must be true or false.";
  const start = argNum(args, "start_bar"), end = argNum(args, "end_bar");
  const loop = engine.setLoop(args.on, start === undefined ? undefined : start - 1, end);
  return loop.on ? `Looping bars ${loop.start + 1} to ${loop.end}.` : "Loop off.";
}

async function recordAudio(args: Record<string, unknown>): Promise<string> {
  const wanted = typeof args.microphone === "string" ? args.microphone.trim().toLowerCase() : "";
  const inputs = wanted ? await listInputs() : [];
  const exact = inputs.find((input) => input.label.toLowerCase() === wanted);
  const matches = exact ? [exact] : inputs.filter((input) => input.label.toLowerCase().includes(wanted));
  const device = exact ?? (matches.length === 1 ? matches[0] : undefined);
  if (wanted && !device) return "Error: no microphone with that name. Call list_microphones.";
  const requested = typeof args.track_id === "string" && args.track_id ? args.track_id : undefined;
  if (requested && !engine.deck.tracks.some((track) => track.id === requested)) return `Error: no recorded track "${requested}"`;
  if (strudel.selected() !== "tone") await strudel.select("tone");
  const id = requested ?? engine.deck.tracks[0]?.id ?? editTone(() => engine.deck.add()).id;
  const bars = Math.max(0, Math.min(4, argNum(args, "count_in_bars") ?? 1));
  await engine.init();
  await engine.deck.record(id, { device: device?.id, countIn: bars });
  return `Recording onto "${id}"${bars ? ` after a ${bars}-bar count-in` : ""}. Call stop to finish the take.`;
}

const DIRECT_MIX_CHECK_WINDOW_MS = 5 * 60_000;
const DIRECT_MIX_CHECK_MAX_CALLS = 3;
let directMixCheckInFlight = false;
const directMixCheckTimestamps: number[] = [];

/** Test-only reset for direct bridge/MCP `check_mix` throttling state. */
export function resetDirectMixCheckRateLimitForTest(): void {
  directMixCheckInFlight = false;
  directMixCheckTimestamps.length = 0;
}

const MASTER_TOOL_WINDOW_MS = 5 * 60_000;
const MASTER_TOOL_MAX_CALLS = 3;
const masterToolTimestamps: number[] = [];

/** Test-only reset for `master_song` throttling state. */
export function resetMasterToolRateLimitForTest(): void {
  masterToolTimestamps.length = 0;
}

/**
 * Whether someone has already made something here. A new project carries a
 * Strudel demo, and a starter leaves Strudel code alone, so code only counts
 * when it is what they are working in. Untrusted imported drafts also count as
 * existing content so `play_starter` cannot clear staged visuals or Strudel code.
 */
export const hasMusic = (): boolean => engine.tracks.size > 0
  || engine.deck.tracks.length > 0
  || store.visualsDraft() !== null
  || strudel.isUntrustedDraft()
  || (strudel.selected() === "strudel" && Boolean(strudel.code().trim()) && strudel.code().trim() !== DEFAULT_STRUDEL.trim());

/** Shared by the first message, the mood buttons, the producer and `omnisynth call play_starter`. */
export async function playStarter(prompt: string, setVisuals: (code: string) => void, arrange = true): Promise<string> {
  if (store.visualsDraft() !== null) {
    return "Error: Imported visuals are paused until the artist runs or replaces them in OmniSynth.";
  }
  if (strudel.isUntrustedDraft()) {
    return "Error: Imported Strudel code cannot be replaced automatically. Ask the artist to review and click Play in OmniSynth.";
  }
  if (hasMusic()) return "Error: this project already has content. Start a new project first.";
  const { starter, bpm } = chooseStarter(prompt);
  await strudel.select("tone");
  const ids = editTone(() => buildStarter(starter, bpm, arrange));
  setVisuals(starter.visuals);
  await engine.play();
  return `Playing ${starter.mood} at ${bpm} BPM. Parts: ${ids.join(", ")}.`;
}

const TONE_EDITS = new Set([
  "set_bpm", "set_key", "set_tuning", "set_time_signature", "add_track", "update_track", "remove_track",
  "mute_track", "create_patch", "set_track_fx", "set_master_fx", "edit_fx", "set_param",
  "automate_param", "add_modulation", "remove_modulation", "set_macro", "create_section",
  "update_section", "set_section_pattern", "arrange_parts", "set_arrangement", "mutate_pattern", "set_evolution",
  "evolve_now", "clear_evolution", "use_patch", "apply_template",
  "add_audio_track", "update_audio_track", "remove_audio_track", "duplicate_track", "set_master_volume",
]);

/** Check the whole plan before touching anything, so a typo cannot leave a song half arranged. */
function arrangeParts(plan: Record<string, unknown>): string {
  const entries = Object.entries(plan);
  const tracks = [...engine.tracks.keys()];
  for (const [id, parts] of entries) {
    if (!engine.sections.has(id)) return `Error: no section "${id.slice(0, 64)}". Sections: ${[...engine.sections.keys()].join(", ")}`;
    if (!Array.isArray(parts)) return `Error: "${id}" needs an array of track ids`;
    const unknown = parts.find((part) => !engine.tracks.has(String(part)));
    if (unknown !== undefined) return `Error: no track "${String(unknown).slice(0, 64)}" for "${id}". Tracks: ${tracks.join(", ")}`;
  }
  const changes: Array<[section: string, track: string, steps: Step[], added: number]> = [];
  let total = 0;
  for (const section of engine.sections.values()) for (const steps of Object.values(section.trackPatterns)) total += steps.length;
  for (const [id, parts] of entries) {
    const section = engine.sections.get(id)!;
    const playing = new Set((parts as unknown[]).map(String));
    for (const track of tracks) {
      const own = section.trackPatterns[track];
      const silent = own?.every((step) => step.rest || step.prob === 0 || (!step.hit && !step.note));
      let steps: Step[];
      if (!playing.has(track)) {
        if (silent) continue;
        steps = [{ rest: true }];
      } else {
        if (own && !silent) continue;
        const { notes, subdivision } = engine.tracks.get(track)!.config.pattern;
        const [beats, unit] = section.timeSignature ?? engine.timeSignature;
        steps = expandToBars(notes, subdivision, section.bars, beats, unit);
      }
      const added = steps.length - (own?.length ?? 0);
      total += added;
      changes.push([id, track, steps, added]);
    }
  }
  if (total > MAX_TOTAL_SECTION_STEPS) return `Error: this plan needs ${total} steps across all sections; the limit is ${MAX_TOTAL_SECTION_STEPS}. Nothing changed. Use shorter sections or fewer parts.`;
  // Reductions first, so the engine's own running total never passes the limit on the way.
  changes.sort((a, b) => a[3] - b[3]);
  for (const [id, track, steps] of changes) engine.setSectionPattern(id, track, steps);
  return `Parts per section: ${entries.map(([id, parts]) => `${id} ${(parts as unknown[]).length}`).join(", ")}.`;
}

function applyTool(name: string, args: Record<string, unknown>, ctx: ToolContext): string {
  switch (name) {
    case "set_bpm": {
      const bpm = argNum(args, "bpm");
      if (bpm === undefined) return "Error: bpm required";
      engine.setBPM(bpm);
      return `BPM ${engine.bpm}.`;
    }
    case "set_key": {
      const scale = validatePatternToken(args.scale, "scale", 32) ?? "minor";
      if (!SCALE_NAMES.includes(scale)) return `Error: scale must be one of ${SCALE_NAMES.join(", ")}`;
      const rawKey = validatePatternToken(args.key, "key", 32) ?? "C";
      const key = normalizeNote(rawKey);
      if (!KEY_ROOTS.includes(key)) return `Error: key must be one of ${KEY_ROOTS.join(", ")}`;
      engine.setKey(key, scale);
      return `Key ${engine.key} ${engine.scale}.`;
    }
    case "list_scales":
      return JSON.stringify(scaleCatalog(validatePatternToken(args.filter, "filter", 64)));
    case "set_tuning": {
      const change = tuningArgs(args);
      if (!Object.values(change).some((value) => value !== undefined && value !== null)) return "Error: give system, edo, cents or a4Hz";
      return `Tuning ${tuningLabel(engine.setTuning(change))}.`;
    }
    case "inspect_tuning": {
      const key = args.key == null ? engine.key : requireKey(args.key);
      const scale = args.scale == null ? engine.scale : requireScale(args.scale);
      return JSON.stringify(inspectTuning(key, scale, parseTuning(tuningArgs(args), engine.tuning)));
    }
    case "set_time_signature":
      engine.setTimeSignature(argNum(args, "beats") ?? 4, argNum(args, "unit") ?? 4);
      return `Time signature ${engine.timeSignature.join("/")}.`;

    case "add_track": {
      if (args.subdivision !== undefined && !isSubdivision(args.subdivision)) return `Error: subdivision must be one of ${Object.keys(STEPS_PER_BAR).join(", ")}`;
      const notes = parseSteps(args.notes);
      const instrument = String(args.instrument);
      if (!Object.hasOwn(INSTRUMENT_PRESETS, instrument)) return `Error: unknown instrument "${instrument}". Available: ${instrumentEnum().join(", ")}`;
      const id = typeof args.id === "string" ? args.id.trim() : typeof args.id === "number" ? String(args.id) : "";
      if (!id) return "Error: track id required";
      const state = engine.addTrack({
        id,
        name: String(args.name ?? id),
        instrument,
        volume: argNum(args, "volume") ?? PATCH_BY_ID[instrument]?.mix.volume ?? -8,
        pan: argNum(args, "pan") ?? 0,
        pattern: { subdivision: (args.subdivision as Subdivision) ?? "16n", notes },
        fx: parseFx(args.fx),
      });
      return `Track "${state.id}" (${state.instrument}) added, ${state.stepCount} steps @ ${state.pattern.subdivision}${state.fx.length ? `, fx: ${state.fx.map((f) => f.type).join(">")}` : ""}.`;
    }
    case "update_track": {
      const id = String(args.id);
      const updates: Parameters<typeof engine.updateTrack>[1] = {};
      if (args.instrument) {
        if (!Object.hasOwn(INSTRUMENT_PRESETS, String(args.instrument))) return `Error: unknown instrument "${args.instrument}"`;
        updates.instrument = String(args.instrument);
      }
      if (argNum(args, "volume") !== undefined) updates.volume = argNum(args, "volume");
      if (argNum(args, "pan") !== undefined) updates.pan = argNum(args, "pan");
      if (args.name) updates.name = String(args.name);
      if (args.subdivision) {
        if (!isSubdivision(args.subdivision)) return `Error: subdivision must be one of ${Object.keys(STEPS_PER_BAR).join(", ")}`;
        updates.pattern = { subdivision: args.subdivision } as never;
      }
      if (args.notes) updates.notes = parseSteps(args.notes);
      if (args.fx !== undefined) updates.fx = parseFx(args.fx);
      const state = engine.updateTrack(id, updates);
      return `Track "${id}" updated (${state.instrument}, ${state.stepCount} steps).`;
    }
    case "remove_track": {
      const id = String(args.id);
      if (!engine.getState().tracks.some((t) => t.id === id)) return `Error: no track "${id}"`;
      engine.removeTrack(id);
      return `Track "${id}" removed.`;
    }
    case "mute_track": {
      if (typeof args.muted !== "boolean") return "Error: muted must be true or false";
      engine.setMute(String(args.id), args.muted);
      return `Track "${args.id}" ${args.muted ? "muted" : "unmuted"}.`;
    }

    case "create_patch": {
      const id = String(args.id ?? args.name ?? "").trim();
      if (!id) return "Error: patch id required";
      const patch = engine.createPatch(id, patchFromArgs(args));
      return `Patch "${id}" (${patch.type}${patch.effects?.length ? `, fx: ${patch.effects.map((e) => e.type).join(">")}` : ""}) ready. Use instrument "${id}".`;
    }
    case "set_track_fx": {
      const state = engine.setTrackFx(String(args.id), parseFx(args.fx));
      return `FX on "${args.id}": ${state.fx.map((f, i) => `${i}:${f.type}`).join(" > ") || "none"}. Params: ${engine
        .listParams(String(args.id))
        .filter((p) => p.path.includes(".fx."))
        .map((p) => p.path.replace(`${args.id}.`, ""))
        .slice(0, 24)
        .join(", ")}`;
    }
    case "set_master_fx": {
      const chain = parseFx(args.fx);
      engine.setMasterFx(chain);
      return `Master chain: ${chain.map((f, i) => `${i}:${f.type}`).join(" > ") || "none"}.`;
    }

    case "get_fx":
      return JSON.stringify(engine.getFx(String(args.target)));
    case "edit_fx": {
      const target = String(args.target);
      const dropped = engine.editFx(target, fxEdit(args));
      return `FX on "${target}": ${describeChain(engine.getFx(target).map(({ type, bypassed }) => ({ type, bypass: bypassed })))}.${dropped.length ? ` Removed ${dropped.join(", ")}, which moved an effect that is gone.` : ""}`;
    }

    case "list_params": {
      const list = engine.listParams(args.track_id ? String(args.track_id) : undefined);
      if (!list.length) return "No parameters (add tracks first).";
      return list.map((p) => `${p.path}=${p.value} [${p.min}..${p.max}]`).join("\n");
    }
    case "set_param": {
        const value = argNum(args, "value");
        if (value === undefined) return "Error: numeric value required";
        const v = engine.setParam(String(args.path), value, argNum(args, "ramp_seconds") ?? 0.02);
      return `${args.path} = ${Math.round(v * 1000) / 1000}.`;
    }
    case "automate_param": {
      const id = String(args.id ?? `auto-${String(args.path).replace(/\W+/g, "-")}`);
      const bars = Math.max(1, Math.min(256, Math.floor(argNum(args, "bars") ?? 4)));
      const curve = args.curve === "exponential" ? "exponential" : "linear";
      engine.addAutomation({
        id,
        target: String(args.path),
        from: argNum(args, "from") ?? 0,
        to: argNum(args, "to") ?? 0,
        bars,
        curve,
      });
      return `Automation "${id}": ${args.path} ${args.from} → ${args.to} over ${bars} bars starting next bar.`;
    }

    case "add_modulation": {
      const mod: Modulation = {
        id: String(args.id),
        source: parseModSource(args.source),
        target: String(args.target),
        depth: argNum(args, "depth") ?? 0,
        offset: argNum(args, "offset") ?? 0,
        curve: argNum(args, "curve"),
        bipolar: Boolean(args.bipolar),
      };
      engine.addModulation(mod);
      return `Modulation "${mod.id}": ${mod.source.type} → ${mod.target} (offset ${mod.offset}, depth ${mod.depth}).`;
    }
    case "remove_modulation": {
      const id = String(args.id);
      const ok = engine.removeModulation(id) || engine.mods.removeAutomation(id);
      return ok ? `Removed "${id}".` : `Error: no modulation or automation "${id}"`;
    }
    case "set_macro": {
      const value = argNum(args, "value");
      if (value === undefined) return "Error: numeric value required";
      engine.setMacro(String(args.name), value);
      return `Macro ${args.name} = ${value}.`;
    }

    case "create_section": {
      const s = engine.createSection(String(args.id), String(args.name ?? args.id), argNum(args, "bars") ?? 8, { timeSignature: ts(args), bpm: argNum(args, "bpm") });
      return `Section "${s.id}" (${s.bars} bars${s.timeSignature ? `, ${s.timeSignature.join("/")}` : ""}${s.bpm ? `, ${s.bpm} BPM` : ""}) created with ${Object.keys(s.trackPatterns).length} track patterns.`;
    }
    case "update_section": {
      const clear = Boolean(args.clear_overrides);
      const s = engine.updateSection(String(args.id), { name: args.name ? String(args.name) : undefined, bars: argNum(args, "bars"), timeSignature: clear ? null : ts(args), bpm: clear ? null : argNum(args, "bpm") });
      return `Section "${s.id}": ${s.bars} bars${s.timeSignature ? `, ${s.timeSignature.join("/")}` : ""}${s.bpm ? `, ${s.bpm} BPM` : ""}.`;
    }
    case "set_section_pattern":
      engine.setSectionPattern(String(args.section_id), String(args.track_id), parseSteps(args.notes));
      return `Pattern set for ${args.track_id} in ${args.section_id}.`;
    case "arrange_parts": {
      const plan = typeof args.sections === "string" ? (JSON.parse(args.sections) as unknown) : args.sections;
      if (!plan || typeof plan !== "object" || Array.isArray(plan)) return "Error: sections must be a JSON object of section id to track ids";
      return arrangeParts(plan as Record<string, unknown>);
    }
    case "set_arrangement": {
      const raw = typeof args.sections === "string" ? (JSON.parse(args.sections) as unknown) : args.sections;
      if (!Array.isArray(raw)) return "Error: sections must be a JSON array";
      if (raw.length > 512) return "Error: arrangement exceeds maximum of 512 entries";
      engine.setArrangement(raw.map(String));
      return `Arrangement: ${engine.arrangement.join(" → ")}.`;
    }
    case "duplicate_track": {
      const copy = engine.duplicateTrack(String(args.id));
      return `Copied "${args.id}" to "${copy.id}".`;
    }
    case "set_master_volume": {
      const db = argNum(args, "db");
      if (db === undefined) return "Error: db must be a number.";
      return `Master volume ${engine.setMasterVolume(db).toFixed(1)} dB.`;
    }
    case "jump_to_section":
      engine.jumpToSection(String(args.section_id));
      return `Now in ${args.section_id}.`;

    case "mutate_pattern": {
      const out = engine.mutate(String(args.track_id), String(args.mutation), args);
      return `Applied ${args.mutation} to ${args.track_id}: ${describeSteps(out, 32)}`;
    }
    case "generate_pattern": {
      const out = generatePattern(args);
      return JSON.stringify(out);
    }
    case "set_evolution": {
      const rules = parseRules(args.rules);
      engine.setEvolution(String(args.track_id), rules);
      return `Evolution on "${args.track_id}": ${rules.map((r) => `${r.id} every ${r.every} bars [${r.ops.map((o) => o.type).join(",")}]`).join("; ")}.`;
    }
    case "evolve_now": {
      const id = String(args.track_id);
      if (args.rule) {
        const [rule] = parseRules(args.rule);
        if (!rule) return `Error: could not parse rule for "${id}"`;
        const out = engine.applyRule(id, rule);
        return `Evolved ${id}: ${describeSteps(out, 32)}`;
      }
      const state = engine.getState().tracks.find((t) => t.id === id);
      if (!state) return `Error: no track "${id}"`;
      if (!state.rules.length) return `Error: "${id}" has no evolution rules`;
      const out = engine.applyAllRules(id);
      return `Evolved ${id}: ${describeSteps(out, 32)}`;
    }
    case "clear_evolution":
      engine.clearEvolution(args.track_id ? String(args.track_id) : undefined);
      return args.track_id ? `Evolution cleared on ${args.track_id}.` : "Evolution cleared on all tracks.";

    case "set_visuals":
      if (typeof args.code !== "string") return "Error: visuals code must be a string";
      if (store.visualsDraft() !== null) {
        return "Error: Imported visuals are paused until the artist reviews and runs them in OmniSynth.";
      }
      ctx.setVisuals(args.code);
      return `Visuals updated${args.note ? `: ${args.note}` : ""}.`;
    case "set_view": {
      const view = args.view === "visualizer" ? "visualizer" : "studio";
      if (view === "visualizer" && strudel.selected() === "strudel" && strudel.isUntrustedDraft()) {
        return "Error: Imported Strudel code must stay visible until the artist reviews it in Studio.";
      }
      ctx.setView(view);
      return `View: ${view}.`;
    }

    case "save_song": {
      if (typeof args.name !== "string" || !args.name.trim()) return "Error: song name required";
      const cleanName = args.name.trim().slice(0, 200);
      const existingInList =
        typeof ctx.listSongs === "function" &&
        ctx.listSongs().some((s) => typeof s?.name === "string" && s.name === cleanName);
      const existingInStorage = findSavedSongKeyByName(cleanName) !== null;
      if (existingInList || existingInStorage) {
        if (args.confirm !== true) {
          return "Error: confirm=true required to overwrite existing saved song";
        }
        if (
          !confirmProjectTool(
            name,
            { ...args, name: cleanName, overwrite: true },
            ctx.confirmProjectTool,
            ctx.projectToolActor,
          )
        ) {
          return "Error: Declined in OmniSynth: the user did not approve this project action.";
        }
      }
      return `Saved as ${ctx.saveSong(args.name)}.`;
    }
    case "list_songs": {
      const songs = ctx.listSongs();
      return songs.length ? songs.map((s) => `${s.name} [key: ${s.key}] ${s.bpm} BPM, ${s.tracks} tracks`).join("\n") : "No saved songs.";
    }
    case "get_knowledge":
      return KNOWLEDGE;
    case "list_library":
      return listLibrary((args.kind as "patch" | "pattern" | "progression" | "arrangement" | "all") ?? "all", args.query ? String(args.query) : undefined);
    case "use_patch": {
      const { instrument, patch } = usePatch(String(args.id), args.as ? String(args.as) : undefined);
      return `Instrument "${instrument}" ready (${patch.type}${patch.effects?.length ? `, fx: ${patch.effects.map((e) => e.type).join(">")}` : ""}). Mix: volume ${patch.mix.volume} dB, octaves ${patch.mix.octaveLow}-${patch.mix.octaveHigh}, grid ${patch.grid}${patch.mix.pan ? `, pan ${patch.mix.pan}` : ""}.${patch.mix.note ? ` ${patch.mix.note}.` : ""}`;
    }
    case "use_pattern": {
      const key = validatePatternToken(args.key, "key", 32);
      const scale = validatePatternToken(args.scale, "scale", 32);
      const { pattern, steps } = usePattern(String(args.id), { bars: argNum(args, "bars"), octave: argNum(args, "octave"), key, scale, swingMs: argNum(args, "swing_ms") });
      return JSON.stringify({ subdivision: pattern.subdivision, meter: pattern.meter ?? [4, 4], notes: steps, hint: pattern.notes ?? "" });
    }
    case "use_progression": {
      const key = validatePatternToken(args.key, "key", 32);
      const mode = validatePatternToken(args.mode, "mode", 32);
      const r = useProgression(String(args.id), { key, mode, voicing: args.voicing as never, octave: argNum(args, "octave"), bassOctave: argNum(args, "bass_octave") });
      return JSON.stringify(r);
    }
    case "apply_template": {
      const r = applyTemplate(String(args.id), { scale: argNum(args, "scale") });
      return `Sections ${r.sections.join(", ")}; arrangement ${r.arrangement.join(" → ")}.\nRecipes:\n${Object.values(r.recipes).join("\n")}`;
    }
    case "add_audio_track":
      return `Recorded track "${engine.deck.add(typeof args.name === "string" ? args.name : undefined, typeof args.id === "string" && args.id ? args.id : undefined).id}" added.`;
    case "update_audio_track": {
      const change: Record<string, unknown> = {};
      for (const key of ["volume", "pan"]) if (argNum(args, key) !== undefined) change[key] = argNum(args, key);
      for (const key of ["muted", "solo"]) if (typeof args[key] === "boolean") change[key] = args[key];
      if (typeof args.name === "string") change.name = args.name;
      engine.deck.update(String(args.id), change);
      return `Recorded track "${String(args.id)}" updated.`;
    }
    case "remove_audio_track":
      if (!engine.deck.tracks.some((track) => track.id === args.id)) return `Error: no recorded track "${String(args.id)}"`;
      engine.deck.remove(String(args.id));
      return `Recorded track "${String(args.id)}" removed.`;
    case "set_metronome":
      engine.deck.setMetronome(args.on === true);
      return `Metronome ${args.on === true ? "on" : "off"}.`;
    case "get_state":
      return JSON.stringify(compactState(engine.getState()));
    case "get_audio_status":
      return JSON.stringify({ selectedEngine: strudel.selected(), tone: engine.audioStatus(), strudel: strudel.status() });
    case "done":
      return String(args.summary ?? "Done.");
    default:
      return `Error: unknown tool "${name}"`;
  }
}

function validatePatternToken(value: unknown, field: string, maxLen: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  if (value.length > maxLen) throw new Error(`${field} exceeds maximum length of ${maxLen} characters`);
  return value;
}

function generatePattern(args: Record<string, unknown>): unknown {
  const num = (k: string, d: number) => argNum(args, k) ?? d;
  const note = validatePatternToken(args.note, "note", 32);
  const duration = validatePatternToken(args.duration, "duration", 16);
  if (duration !== undefined && !duration.trim()) throw new Error("duration must be a non-empty string");
  const key = validatePatternToken(args.key, "key", 32);
  const scale = validatePatternToken(args.scale, "scale", 32);
  switch (String(args.type)) {
    case "euclidean":
      return Mutators.euclidean(num("hits", 5), num("steps", 16), num("velocity", 0.8), note ?? null, duration ?? "16n", num("rotation", 0));
    case "polyrhythm":
      return Mutators.euclidean(num("hits", 3), num("steps", 7), num("velocity", 0.8), note ?? null, duration ?? "16n", num("rotation", 0));
    case "scale_sequence":
      return Mutators.scaleSequence(key ?? engine.key, scale ?? engine.scale, num("octave", 4), num("length", 16), {
        direction: args.direction as "up" | "down" | "random" | "pendulum" | undefined,
        restProbability: num("rest_probability", 0.2),
        duration: duration ?? "8n",
      });
    case "lsystem": {
      let rules: Record<string, string> | undefined;
      if (args.rules !== undefined && args.rules !== null && args.rules !== "") {
        const parsed = typeof args.rules === "string" ? (JSON.parse(args.rules) as unknown) : args.rules;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("lsystem rules must be a JSON object");
        }
        rules = Object.create(null) as Record<string, string>;
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v !== "string") throw new Error(`lsystem rule for "${k}" must be a string`);
          rules[k] = v;
        }
      }
      if (args.axiom !== undefined && typeof args.axiom !== "string") {
        throw new Error("lsystem axiom must be a string");
      }
      return lsys(
        key ?? engine.key,
        scale ?? engine.scale,
        args.axiom,
        rules,
        num("depth", 2),
        num("octave", 4),
        num("length", 32),
        duration ?? "8n",
      );
    }
    case "cellular": {
      const count = Math.max(1, Math.min(MAX_STEPS, Math.floor(num("steps", 16))));
      const steps = Array.from({ length: count }, () => ({ rest: true }));
      return caStep(steps, num("rule", 90), "random", true, { hit: true, duration: duration ?? "16n", velocity: num("velocity", 0.8) });
    }
    default:
      throw new Error(`unknown generator "${args.type}"`);
  }
}

/** Song state trimmed for the model's context: patterns as short strings. */
export function compactState(state: SongState): Record<string, unknown> {
  return {
    title: store.songName(),
    musicEngine: strudel.selected(),
    strudel: { code: strudel.code(), ...strudel.status() },
    bpm: state.bpm,
    timeSignature: state.timeSignature.join("/"),
    key: `${state.key} ${state.scale}`,
    tuning: tuningLabel(state.tuning),
    playing: state.isPlaying,
    bar: state.totalBars,
    playhead: formatPlace(engine.place()),
    loop: state.loop ? `bars ${state.loop.start + 1}-${state.loop.end} ${state.loop.on ? "on" : "off"}` : undefined,
    masterVolume: state.masterVolume || undefined,
    tracks: state.tracks.map((t) => ({
      id: t.id,
      instrument: t.instrument,
      volume: t.volume,
      muted: t.muted || undefined,
      solo: t.solo || undefined,
      grid: t.pattern.subdivision,
      steps: describeSteps(t.pattern.notes, 64),
      fx: t.fx.length ? describeChain(t.fx) : undefined,
      evolution: t.rules.length ? t.rules.map((r) => `${r.id}@${r.every}b[${r.ops.map((o) => o.type).join(",")}]`) : undefined,
    })),
    recordedTracks: state.audioTracks.length ? state.audioTracks.map((t) => ({ id: t.id, name: t.name, volume: t.volume, muted: t.muted || undefined, solo: t.solo || undefined, takes: t.clips.map((c) => `beat ${c.start.toFixed(1)}, ${c.duration.toFixed(1)}s`) })) : undefined,
    recording: state.recording ?? undefined,
    metronome: state.metronome || undefined,
    sections: state.sections.map((s) => `${s.id}(${s.bars}${s.timeSignature ? ` ${s.timeSignature.join("/")}` : ""}${s.bpm ? ` ${s.bpm}bpm` : ""})`),
    arrangement: state.arrangement,
    currentSection: state.currentSection,
    masterFx: state.masterFx.map((f, i) => `${i}:${f.type}${f.bypass ? " (bypassed)" : ""}`),
    modulations: state.modulations.map((m) => `${m.id}: ${m.source.type} → ${m.target}`),
    automations: state.automations.map((a) => `${a.id}: ${a.target} ${a.from}→${a.to} /${a.bars}b`),
    macros: state.macros,
    customPatches: state.customPatches.map((p) => p.id),
    builtinInstruments: BUILTIN_INSTRUMENTS,
    libraryPatches: "use list_library kind=patch; use_patch registers one as an instrument",
  };
}
