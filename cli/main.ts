/**
 * omnisynth — command-line interface for OmniSynth. Headless rendering,
 * checking and analysis of Strudel code and OmniSynth songs, Producer
 * composition on Ditto Router credits, and control of the running app
 * through its local bridge. See docs/CLI.md.
 */
import { patches, defaults, instruments } from "../shared/voices.ts";
import { isRetired, PALETTE } from "../src/library/palette.ts";
import { parts, sections, styles, sketch, studioCode, fromBrief, type Sketch } from "../shared/studio.ts";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { analyzeFile, decodeAudioFile, decodedPcmBytes, formatAnalyze, maxDecodedBytes } from "./analyze.ts";
import { applyFades, clampFiniteSample, integratedLoudness, round, samplePeak, toDb } from "./dsp.ts";
import { prepareSafeOutputDir, writeOutputFileAtomic } from "./fs-safe.ts";
import { songToMidi } from "../shared/midi.ts";
import { formatMixNotes } from "./mix-notes.ts";
import { encodeWav } from "./wav.ts";
import { ArgError, bool, bpmToCps, formatHelp, list, num, parseArgs, parseMeter, str, type FlagSpecs } from "./args.ts";
import { bridgeCall, bridgeGenerate, bridgeState, bridgeStatus, bridgeTools } from "./bridge-client.ts";
import { inElectronMain, installPlaywrightChromium, invokeRender, openRenderHost, playwrightChromium } from "./browser.ts";
import { doctorReport, formatDoctor } from "./doctor.ts";
import { resolveSafeChromiumPath } from "./env.ts";
import { FX_NOTES, FX_USAGE, formatFx, formatFxTypes, fxCall } from "./fx.ts";
import { FX_TYPES } from "../src/engine/fx.ts";
import { compose } from "./compose.ts";
import { saveMemory } from "./ditto.ts";
import { checkStrudel, loadInput, renderInput, sanitizeCliText, songLength, validateSong, withSongMeter, withSongTempo, withWatchdog } from "./render.ts";
import { sanitizeCliBlock } from "../shared/sanitize.ts";
import { redactSecrets, redactSecretsDeep } from "../shared/redact.ts";
import { BANK_PRESETS, cacheDir, renderUrlPolicy, resolveBanks } from "./samples.ts";
import type { BitDepth } from "./wav.ts";
import { formatMixcheck, MAX_STEMS, mixcheck, parseLabels, parseRoles, stemPaths, type Target } from "./mixcheck.ts";
import { formatPhone, PHONE_PROFILES, phoneCommand } from "./phone.ts";
import { formatSongMaster, isSongFile, MASTER_CHAIN_FLAGS, MASTER_REQUEST_FLAGS, MASTER_SONG_FLAGS, runSongMaster } from "./master-command.ts";
import { applyPlanToStems, master, normalizeForExport, type MasterTarget } from "./master.ts";
import { parseMixConfig, type MixConfig } from "./mixchain.ts";
import { type Clip, DEFAULT_LISTEN_MODEL, encodeClip, type Focus, formatListen, listen, MAX_LISTEN_SECONDS, phoneClip } from "./listen.ts";
import { describePcm, formatDescribe } from "./describe.ts";
import { DEFAULT_A4_HZ, MAX_A4_HZ, MAX_EDO, MIN_A4_HZ, MIN_EDO, TUNING_NAMES, formatTuning, inspectTuning, parseTuning, pitchResolver, requireKey, requireScale, retuneSong, scaleCatalog, type TuningChange } from "../shared/tuning.ts";

const VERSION = (() => {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "0.0.0";
  }
})();

const common: FlagSpecs = {
  json: { type: "boolean", description: "machine-readable JSON on stdout" },
  quiet: { type: "boolean", description: "no progress on stderr" },
};
const tempo: FlagSpecs = {
  bpm: { type: "number", description: "quarter-note BPM; for Strudel overrides setcpm/setcps (cps = bpm/60/(beats*4/unit))" },
  cps: { type: "number", description: "Strudel cycles per second (overrides setcpm/setcps and --bpm)" },
  meter: { type: "string", value: "B/U", description: "meter used to turn --bpm into cps (Strudel) or the song meter (Tone), e.g. 7/8" },
};
const assets: FlagSpecs = {
  samples: { type: "string", multiple: true, value: "BANK", description: `sample bank preset or URL (${Object.keys(BANK_PRESETS).join(", ")})` },
  seed: { type: "number", description: "seed for Math.random and noise (default 0)" },
  offline: { type: "boolean", description: "never touch the network; only cached assets" },
};

const retune: FlagSpecs = {
  key: { type: "string", value: "KEY", description: "tonic, e.g. D or Eb" },
  scale: { type: "string", value: "NAME", description: "scale name, e.g. maqam_bayati or lydian_dominant (see omnisynth scales)" },
  tuning: { type: "string", value: "NAME", description: `tuning system: ${TUNING_NAMES.join(", ")}` },
  edo: { type: "number", description: `custom equal division of the octave, ${MIN_EDO} to ${MAX_EDO}` },
  cents: { type: "string", value: "LIST", description: "custom pitches in cents above the tonic, e.g. 0,150,300,500,700,800,1000" },
  a4: { type: "number", value: "HZ", description: `reference pitch, ${MIN_A4_HZ} to ${MAX_A4_HZ} (default ${DEFAULT_A4_HZ})` },
};
const SPECS: Record<string, { usage: string; summary: string; flags: FlagSpecs; notes?: string }> = {
  studio: {
    usage: "omnisynth studio [house|broken|gallop|afterglow] [flags] > song.strudel",
    summary: "make an editable six-stem track offline or play it in the open app",
    flags: {
      section: { type: "string", description: sections.join(", ") },
      brief: { type: "string", description: "offline style keywords, e.g. warm dreamy house 118 bpm, no hats" },
      clips: { type: "string", description: "eight comma-separated 6-bit masks for a song, kick=1 snap=2 hats=4 bass=8 keys=16 hook=32" },
      drums: { type: "string", description: "three comma-separated 16-step x/- rows for kick, snap, hats (14 steps for gallop)" },
      bpm: tempo.bpm,
      variation: { type: "number", description: "hook 0–3" },
      ...Object.fromEntries(instruments.map(part => [part, { type: "string" as const, description: patches[part].join(", ") }])),
      ...Object.fromEntries(Object.entries(defaults).map(([name, v]) => [name, { type: "number" as const, description: name === "reply" ? "hook octave answer 0–100 in drop loop or second song drop" : "sound 0–100 (default " + v + ")" }])),
      brightness: { type: "number", description: "tone 0–100" },
      levels: { type: "string", description: "comma-separated percentages 0–150 for " + parts.join(", ") },
      mute: { type: "string", description: "comma-separated parts" },
      solo: { type: "string", description: "comma-separated parts (mute wins)" },
      play: { type: "boolean", description: "replace the open Strudel draft and play (undoable)" },
      ...common,
    },
    notes: "Try omnisynth studio --brief 'dreamy house 120 bpm' --bass reese --keys velvet --hook prism --bite 58 --play. Modify the active sketch with omnisynth call shape_studio --args '{\"part\":\"hook\",\"reply\":60}'. Then use omnisynth call mix_studio --args '{\"solo\":[\"bass\",\"kick\"]}'.",
  },
  render: {
    usage: "omnisynth render <file.strudel|.js|.omnisynth|.omnisynth.json> --out track.wav [flags]",
    summary: "render Strudel code or an OmniSynth song to WAV, headless and faster than real time",
    flags: {
      out: { type: "string", value: "FILE", description: "output WAV (required)" },
      "embed-project": { type: "boolean", description: "include the entire editable input (including inactive code) in the mix WAV for web playback. Example: omnisynth render song.omnisynth.json --out song.omnisynth.wav --embed-project" },
      seconds: { type: "number", description: "length in seconds (Strudel default 8 cycles; Tone default one pass of the arrangement)" },
      cycles: { type: "number", description: "length in Strudel cycles (bars)" },
      ...tempo,
      "sample-rate": { type: "number", description: "Hz (default 48000)" },
      "bit-depth": { type: "number", description: "16 (default), 24 or 32 (float)" },
      "fade-in": { type: "number", value: "S", description: "fade-in seconds" },
      "fade-out": { type: "number", value: "S", description: "fade-out seconds" },
      tail: { type: "number", value: "S", description: "extra seconds after the last onset for reverb/delay tails" },
      start: { type: "number", value: "S", description: "render from this time (seconds); notes and tails from before it carry over" },
      "from-cycle": { type: "number", value: "N", description: "render from this Strudel cycle (same as --start N/cps)" },
      "max-polyphony": { type: "number", description: "Strudel voice limit (oldest voice fades out); default unlimited offline, setMaxPolyphony() in code also works" },
      timeout: { type: "number", value: "S", description: "abort a render that takes longer than this (default 300 + 6× the audio length)" },
      normalize: { type: "number", value: "LUFS", description: "normalize integrated loudness (BS.1770) to this target, e.g. -14, then peak-limit" },
      ceiling: { type: "number", value: "dBTP", description: "measured true-peak ceiling with --normalize (default -1)" },
      stems: { type: "boolean", description: "also write one WAV per Strudel orbit (track.orbitN.wav)" },
      mix: { type: "string", value: "FILE", description: "post-render mix chain JSON: per-orbit and master eq, exciter, saturate, compress, monoBelow, width (or an @mix comment in the file)" },
      "mono-below": { type: "number", value: "HZ", description: "make the mix mono below this frequency before --normalize, e.g. 150" },
      engine: { type: "string", value: "tone|strudel", description: "for song files: which engine to render (default: the song's selected engine)" },
      ...retune,
      analyze: { type: "boolean", description: "include analyze output for the rendered file" },
      "mix-notes": { type: "boolean", description: "also measure the mix and list what to fix: loudness, top end, width, mud, rumble, and each part of a Tone song" },
      strict: { type: "boolean", description: "exit 1 when any note was dropped or any sample failed to load (the WAV is still written)" },
      ...assets,
      ...common,
    },
    notes: "--key, --scale, --tuning, --edo, --cents and --a4 retune a Tone song for this render only. Example: omnisynth render song.omnisynth --key D --scale maqam_bayati --a4 442 --out bayati.wav\nStrudel code sets its own tuning: n(\"0 1 2\").microscale(\"D4:maqam_bayati\") or note(\"d4 e4\").retune(\"D:dorian:19-edo\").",
  },
  check: {
    usage: "omnisynth check <file> [flags]",
    summary: "evaluate without rendering: errors, unknown sounds, onsets per cycle (Strudel) or structure and timeline (Tone)",
    flags: { cycles: { type: "number", description: "cycles to query (default 8)" }, ...tempo, engine: { type: "string", value: "tone|strudel", description: "for song files" }, ...retune, ...assets, ...common },
  },
  scales: {
    usage: "omnisynth scales [--filter TEXT] [--json]",
    summary: "list scales and tunings: jazz fusion, world and microtonal, with intervals and cents",
    flags: { filter: { type: "string", value: "TEXT", description: "word to look for in names and groups, e.g. maqam, jazz, edo" }, ...common },
    notes: "Example: omnisynth scales --filter maqam\nIn the open app: omnisynth call set_key --args '{\"key\":\"D\",\"scale\":\"maqam_bayati\"}'",
  },
  tuning: {
    usage: "omnisynth tuning [song.omnisynth] [--key D] [--scale maqam_bayati] [--tuning 24-edo | --edo N | --cents LIST] [--a4 442] [--out retuned.omnisynth] [--json]",
    summary: "show the cents and Hz of a scale in a tuning, or retune a song file",
    flags: { ...retune, out: { type: "string", value: "FILE", description: "write the song with these changes (may equal the input)" }, ...common },
    notes: [
      "Examples:",
      "  omnisynth tuning --key D --scale maqam_bayati",
      "  omnisynth tuning --key C --scale major --tuning just_intonation --a4 432",
      "  omnisynth tuning --cents 0,150,350,500,700,850,1000 --json",
      "  omnisynth tuning song.omnisynth --scale raga_yaman_ji --out yaman.omnisynth",
      "In the open app: omnisynth call set_tuning --args '{\"system\":\"24-edo\",\"a4Hz\":442}' and omnisynth call inspect_tuning",
    ].join("\n"),
  },
  analyze: {
    usage: "omnisynth analyze <audio> [--window 2] [--json]",
    summary: "duration, peak, integrated LUFS, RMS, tempo and key estimates, energy over time (WAV, or anything ffmpeg reads)",
    flags: { window: { type: "number", value: "S", description: "energy window seconds (default 2)" }, ...common },
  },
  normalize: {
    usage: "omnisynth normalize <audio> --out out.wav [--lufs -14] [--ceiling -1] [--fade-in S] [--fade-out S] [--json]",
    summary: "loudness-normalize an existing file (any WAV, or anything ffmpeg reads) to WAV",
    flags: {
      out: { type: "string", value: "FILE", description: "output WAV (required; may equal the input to overwrite it)" },
      lufs: { type: "number", value: "LUFS", description: "integrated loudness target (default -14)" },
      ceiling: { type: "number", value: "dBTP", description: "measured true-peak ceiling (default -1)" },
      "fade-in": { type: "number", value: "S", description: "fade-in seconds before normalizing" },
      "fade-out": { type: "number", value: "S", description: "fade-out seconds before normalizing" },
      "bit-depth": { type: "number", description: "16, 24 (default) or 32 (float)" },
      ...common,
    },
  },
  sounds: {
    usage: "omnisynth sounds [--bank tidal-drum-machines] [--type tone] [--filter studio-] [--json]",
    summary: "list synths, General MIDI soundfonts, sample-bank sounds, Tone instruments and effects",
    flags: {
      bank: { type: "string", multiple: true, value: "BANK", description: "load a sample bank preset or URL and list its sounds" },
      type: { type: "string", value: "KIND", description: "synth | soundfont | sample | tone (studio-* and real-* first) | older (kept so saved songs sound the same) | effects | banks" },
      filter: { type: "string", value: "TEXT", description: "substring filter on names" },
      offline: assets.offline,
      ...common,
    },
  },
  compose: {
    usage: 'omnisynth compose "<brief>" --out song.strudel [flags]',
    summary: "the Producer writes, checks and repairs a track on Ditto Router credits",
    flags: {
      out: { type: "string", value: "FILE", description: "output .strudel (or .omnisynth.json with --engine tone)" },
      engine: { type: "string", value: "strudel|tone", description: "default strudel" },
      meter: { type: "string", value: "B/U", description: "e.g. 7/8" },
      bpm: { type: "number", description: "quarter-note BPM" },
      key: { type: "string", value: "KEY", description: 'e.g. "D dorian"' },
      seconds: { type: "number", description: "target length (default 60)" },
      taste: { type: "boolean", description: "fold music taste from your Ditto memories into the brief (heyditto search)" },
      remember: { type: "boolean", description: "save what was made to Ditto as a memory (heyditto save)" },
      render: { type: "string", value: "WAV", description: "also render the full track" },
      normalize: { type: "number", value: "LUFS", description: "loudness target for --render (default -14)" },
      model: { type: "string", value: "ID", description: "Ditto Router model (default anthropic/claude-sonnet-5.5)" },
      "keep-draft": { type: "boolean", description: "on turn limit, write the last checked draft to --out and exit with failure" },
      "max-turns": { type: "number", description: "producer turns (default 16)" },
      ...assets,
      ...common,
    },
  },
  remember: {
    usage: 'omnisynth remember <file> [--note "…"] [--json]',
    summary: "save a track you made to Ditto as a memory (heyditto save)",
    flags: { note: { type: "string", value: "TEXT", description: "what it is / what it is for" }, ...common },
  },
  mixcheck: {
    usage: "omnisynth mixcheck <mix.wav> [--stems dir|file|label=file]… [--bpm N --meter 4/4 | --cps N] [--target phone|headphones|both] [--png out.png] [--json]",
    summary: "mix analysis as text: band energy per bar, masking between stems, flams, kick/bass, loudness, stereo, phone translation, prioritized Strudel fixes",
    flags: {
      stems: { type: "string", multiple: true, value: "PATH", description: "stem files, a directory of stems, or label=file (render --stems writes track.orbitN.wav)" },
      label: { type: "string", multiple: true, value: "STEM=NAME", description: "rename stems, e.g. orbit2=rhodes (comma-separated or repeated)" },
      role: { type: "string", multiple: true, value: "STEM=ROLE", description: "set a stem's role instead of guessing: drums, bass, keys/pad, lead/high, texture (e.g. kick=drums,sub=bass)" },
      exclude: { type: "string", multiple: true, value: "STEM|FILE", description: "not music (narration, UI sounds): subtracted from the mix before analysis and left out of stem checks; a --stems name or a file" },
      voice: { type: "string", multiple: true, value: "FILE", description: "narration stem (same as --exclude)" },
      sfx: { type: "string", multiple: true, value: "FILE", description: "sound-effects stem (same as --exclude)" },
      "fail-on": { type: "number", value: "SCORE", description: "exit 1 when a reported score is below this (CI); otherwise mixcheck exits 0 whenever the analysis ran" },
      "allow-ratchets": { type: "boolean", description: "fast repeated hits are intentional (ply/rolls): skip doubled-transient checks (also // @intent ratchets in the rendered file)" },
      ...tempo,
      offset: { type: "number", value: "S", description: "seconds where bar 1 starts (default 0)" },
      window: { type: "number", value: "S", description: "window seconds when no tempo is given (default 2)" },
      target: { type: "string", value: "T", description: "phone | headphones | both (default both)" },
      profile: { type: "string", value: "DEVICE", description: `phone profile for --target phone/both (${Object.keys(PHONE_PROFILES).join(", ")}; default iphone)` },
      png: { type: "string", value: "FILE", description: "also write a labeled spectrogram PNG (for a vision model)" },
      verbose: { type: "boolean", description: "full per-window band table and more masking/flam rows" },
      ...common,
    },
  },
  phone: {
    usage: "omnisynth phone <audio> --out phone.wav [--profile iphone|android-small|laptop] [--json]",
    summary: "render what a mix sounds like on a phone or laptop speaker (mono fold-down, steep high-pass, resonance, driver compression)",
    flags: {
      out: { type: "string", value: "FILE", description: "output WAV (required)" },
      profile: { type: "string", value: "DEVICE", description: `${Object.keys(PHONE_PROFILES).join(" | ")} (default iphone)` },
      "bit-depth": { type: "number", description: "16, 24 (default) or 32 (float)" },
      ...common,
    },
  },
  master: {
    usage: 'omnisynth master <song.omnisynth|audio> --out mastered.wav [--prompt "vocals up front"] [--target balanced|phone|headphones] [--lufs -14] [--json]',
    summary: "master a song file or finished audio, optionally from a request in plain words. Measured chain: low-end mono, corrective EQ, bass exciter for phones, multiband + de-harsh, clipper, -1 dBTP limiter; reports mixcheck before/after",
    flags: {
      out: { type: "string", value: "FILE", description: "output WAV (required unless --plan)" },
      prompt: { type: "string", multiple: true, value: "TEXT", description: 'how it should sound, in plain words: "quiet the vocals and make the drums snap". Repeat it for follow-up feedback' },
      settings: { type: "string", value: "JSON|FILE", description: "exact mastering settings; --prompt builds on them. A song file's saved settings are the starting point otherwise" },
      model: { type: "string", value: "ID", description: "let a Ditto Router model read --prompt (uses your Ditto credits); without it, words are read on this computer" },
      plan: { type: "boolean", description: "show the settings a request leads to, without rendering" },
      "save-settings": { type: "boolean", description: "keep the settings in the song file, as the app does" },
      voice: { type: "string", multiple: true, value: "FILE", description: "a recording to add to a song file, starting at bar 1; the file name is its name. Repeatable" },
      before: { type: "string", value: "FILE", description: "also write the unmastered song at the same loudness, to compare with" },
      seconds: { type: "number", value: "N", description: "song files: render exactly N seconds and add no ending" },
      "fade-out": { type: "number", value: "S", description: "song files: fade the last S seconds (default 1 after an ending)" },
      offline: { type: "boolean", description: "never use the network" },
      target: { type: "string", value: "T", description: "balanced (default: phones and headphones) | phone | headphones" },
      lufs: { type: "number", value: "LUFS", description: "integrated loudness target (default -14)" },
      ceiling: { type: "number", value: "dBTP", description: "true-peak ceiling (default -1)" },
      "mono-below": { type: "number", value: "HZ", description: "mono below this frequency (default 120; 0 = off)" },
      exciter: { type: "number", value: "MIX", description: "bass exciter level 0–2 (default 0.4 balanced, 0.7 phone, 0 headphones)" },
      "preserve-dynamics": { type: "boolean", description: "no multiband, at most 2 dB of soft clipping and 1 dB of limiting (default 4 and 2): intentional drops and builds keep their size" },
      "loudness-first": { type: "boolean", description: "reach --lufs whatever the peak reduction costs" },
      "stems-in": { type: "string", value: "DIR", description: "stems of this mix (render --stems output); with --stems-out, writes them mastered so they sum to the mastered mix" },
      "stems-out": { type: "string", value: "DIR", description: "where to write mastered stems (same file names)" },
      ...tempo,
      "bit-depth": { type: "number", description: "16, 24 (default) or 32 (float)" },
      "no-check": { type: "boolean", description: "skip the mixcheck before/after comparison" },
      ...common,
    },
    notes: 'A song file is mastered from its parts, so a request can move the vocals or drums on their own:\n  omnisynth master song.omnisynth --prompt "I want the vocals to dominate" --out final.wav\n  omnisynth master song.omnisynth --prompt "quiet the vocals" --prompt "drums need to snap, really bright" --out final.wav\n  omnisynth master song.omnisynth --settings \'{"lufs":-12,"parts":[{"part":"drums","punch":0.8,"bright":4}]}\' --out final.wav\nsettings: lufs, low, high (dB), width (1 = unchanged), dynamics (balanced|open), parts [{part, gain dB, bright dB, punch 0-1}], where part is vocals, drums, bass, music or a part id.\nFinished audio has no separate parts, so only whole-song requests apply to it.',
  },
  listen: {
    usage: 'omnisynth listen <audio> [--brief "intent"] [--focus mix|arrangement|phone|all] [--compare other.wav] [--with-phone] [--model ID] [--key-file F] [--json]',
    summary: "audio to text: a listening model (Gemini) critiques the track with timestamps and scores; Ditto Router first, Gemini API fallback",
    flags: {
      brief: { type: "string", value: "TEXT", description: "what the track is meant to be (genre, tempo, key, moments)" },
      focus: { type: "string", value: "F", description: "mix | arrangement | phone | all (default all)" },
      compare: { type: "string", value: "FILE", description: "a second version to compare against" },
      "with-phone": { type: "boolean", description: "also send the phone-speaker simulation of the track" },
      profile: { type: "string", value: "DEVICE", description: `phone profile for --with-phone (${Object.keys(PHONE_PROFILES).join(", ")}; default iphone)` },
      model: { type: "string", value: "ID", description: `listening model (default ${DEFAULT_LISTEN_MODEL}; google/… on Ditto Router)` },
      via: { type: "string", value: "PATH", description: "auto (default: Ditto Router, then Gemini API) | router | gemini" },
      "key-file": { type: "string", value: "FILE", description: "file holding a Gemini API key for the fallback (else GEMINI_API_KEY); never printed" },
      "max-seconds": { type: "number", value: "S", description: "send at most this many seconds of each clip (default 600)" },
      save: { type: "string", value: "FILE", description: "also write the critique as Markdown" },
      ...common,
    },
  },
  describe: {
    usage: "omnisynth describe <audio> [--json]",
    summary: "deterministic summary: tempo, key, sections from energy and novelty, instrument families per section (no model)",
    flags: { ...common },
  },
  midi: {
    usage: "omnisynth midi <song.omnisynth|.omnisynth.json> --out song.mid [--json]",
    summary: "write a song as a MIDI file: one track per part, with tempo, meter and section names",
    flags: { out: { type: "string", value: "FILE", description: "output MIDI file (required)" }, ...common },
    notes: "Example: omnisynth midi song.omnisynth --out song.mid\nDrums go to channel 10 with General MIDI notes. Muted parts are included. Strudel code cannot be written as MIDI.",
  },
  doctor: { usage: "omnisynth doctor [--json]", summary: "which runtime and renderer the CLI uses, and whether a render can run", flags: { ...common } },
  setup: {
    usage: "omnisynth setup [--force]",
    summary: "download the headless Chromium renders use (Node/Homebrew installs; the app uses its own)",
    flags: { force: { type: "boolean", description: "download again even if installed" }, ...common },
  },
  producer: { usage: "omnisynth producer @handle [--json]", summary: "show a producer’s public profile link and list featured projects", flags: { ...common } },
  status: { usage: "omnisynth status [--json]", summary: "is the desktop app running? bridge port, version, current song", flags: { ...common } },
  tools: { usage: "omnisynth tools [--json]", summary: "list the running app's DAW tools (bridge GET /tools)", flags: { ...common } },
  call: {
    usage: "omnisynth call <tool> --args '{\"bpm\":112}' [--json]",
    summary: "run a DAW tool, e.g. omnisynth call project_link or omnisynth call get_project > song.omnisynth",
    flags: { args: { type: "string", value: "JSON", description: "tool arguments as a JSON object (default {})" }, ...common },
    notes: "Title an untitled song with omnisynth call set_song_title --args '{\"title\":\"Laminate Cathedral\"}'. Add \"replace\":true to rename one. omnisynth state shows the title. Move around a song with omnisynth call seek --args '{\"bar\":9}', omnisynth call pause and omnisynth call set_loop --args '{\"on\":true,\"start_bar\":5,\"end_bar\":8}'. Also omnisynth call set_master_volume --args '{\"db\":-3}' and omnisynth call duplicate_track --args '{\"id\":\"bass\"}'. The open project saves itself: omnisynth call project_status shows its file, list_projects and open_project --args '{\"id\":\"<id>\",\"confirm\":true}' switch projects, and list_project_versions and restore_project_version --args '{\"version\":\"<version>\",\"confirm\":true}' go back.",
  },
  fx: {
    usage: FX_USAGE,
    summary: "see and change a track's or the master's effects while the app plays",
    flags: {
      set: { type: "string", multiple: true, value: "NAME=VALUE", description: "a setting for add, set or replace" },
      at: { type: "number", description: "where to add, or which index to replace (default: the end)" },
      ...common,
    },
    notes: FX_NOTES,
  },
  state: { usage: "omnisynth state [--json]", summary: "the running app's compact song state (bridge GET /state)", flags: { ...common } },
  generate: {
    usage: 'omnisynth generate "<prompt>" [--attach file]… [--mode new|iterate] [--no-wait] [--json]',
    summary: "run the in-app Producer on a prompt (bridge POST /generate)",
    flags: {
      attach: { type: "string", multiple: true, value: "FILE", description: "attachment path (audio, image, notes)" },
      mode: { type: "string", value: "new|iterate", description: "default new" },
      wait: { type: "boolean", description: "wait for the job to finish (default); --no-wait returns once the app accepts it" },
      ...common,
    },
  },
};

const ORDER = ["studio", "render", "check", "analyze", "normalize", "mixcheck", "phone", "master", "listen", "describe", "sounds", "scales", "tuning", "compose", "remember", "doctor", "setup", "producer", "status", "tools", "call", "fx", "state", "generate"];

function mainHelp(): string {
  return [
    `omnisynth ${VERSION} — OmniSynth from the command line`,
    "",
    "Usage: omnisynth <command> [args] [--flags]",
    "",
    "Commands:",
    ...ORDER.map((c) => `  ${c.padEnd(10)} ${SPECS[c].summary}`),
    "",
    "Run `omnisynth <command> --help` for flags. Reference: docs/CLI.md",
  ].join("\n");
}

class Fail extends Error {
  readonly payload?: unknown;
  constructor(message: string, payload?: unknown) {
    super(message);
    this.payload = payload;
  }
}

/** Escape DEL, 8-bit C1 controls, Unicode BiDi overrides, and LS/PS line separators in `--json` stdout. */
export function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function out(json: boolean, value: unknown, text: () => string): void {
  process.stdout.write(
    json
      ? safeJsonStringify(redactSecretsDeep(value)) + "\n"
      : redactSecrets(sanitizeCliBlock(text())) + "\n",
  );
}

function needFile(path: string | undefined, what: string): string {
  if (!path) throw new ArgError(`missing ${what}`);
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Fail(`no such file: ${path}`);
  if (!statSync(abs).isFile()) throw new Fail(`not a regular file: ${path}`);
  return abs;
}

function needDir(path: string | undefined, what: string): string {
  if (!path) throw new ArgError(`missing ${what}`);
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Fail(`no such directory: ${path}`);
  if (!statSync(abs).isDirectory()) throw new Fail(`not a directory: ${path}`);
  return abs;
}

function engineFlag(value: string | undefined): "tone" | "strudel" | undefined {
  if (value === undefined) return undefined;
  if (value !== "tone" && value !== "strudel") throw new ArgError("--engine must be tone or strudel");
  return value;
}

/** Key, scale and tuning flags, checked; undefined when none was given. */
function retuneFlags(flags: ReturnType<typeof parseArgs>["flags"]): TuningChange | undefined {
  const given = { system: str(flags, "tuning"), edo: num(flags, "edo"), cents: str(flags, "cents"), a4Hz: num(flags, "a4") };
  const [key, scale] = [str(flags, "key"), str(flags, "scale")];
  const tuned = Object.values(given).some((value) => value !== undefined);
  if (!tuned && key === undefined && scale === undefined) return undefined;
  try {
    if (tuned) parseTuning(given);
    return { ...(key === undefined ? {} : { key: requireKey(key) }), ...(scale === undefined ? {} : { scale: requireScale(scale) }), ...(tuned ? { tuning: given } : {}) };
  } catch (error) {
    throw new ArgError((error as Error).message);
  }
}

const STRUDEL_RETUNE = 'key, scale and tuning flags apply to Tone songs; in Strudel code use .microscale("D4:maqam_bayati") or .retune("D:dorian:19-edo")';

async function run(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(mainHelp() + "\n");
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(VERSION + "\n");
    return 0;
  }
  const spec = Object.hasOwn(SPECS, command) ? SPECS[command] : undefined;
  if (!spec) throw new ArgError(`unknown command "${command}". Commands: ${ORDER.join(", ")}`);
  const { positionals, flags } = parseArgs(rest, spec.flags);
  if (flags.help) {
    process.stdout.write(formatHelp(spec.usage, spec.flags, spec.notes) + "\n");
    return 0;
  }
  const json = bool(flags, "json");
  const quiet = bool(flags, "quiet");
  const log = (m: string) => {
    if (!quiet) process.stderr.write(`omnisynth: ${sanitizeCliText(redactSecrets(m))}\n`);
  };
  const meter = str(flags, "meter") ? parseMeter(str(flags, "meter")!) : undefined;
  const seed = num(flags, "seed");

  switch (command) {
    case "producer": {
      if (positionals.length !== 1) throw new ArgError("Expected one Ditto handle.");
      const [{ producer }, { requestPinnedJson }] = await Promise.all([
        import("../shared/producer.ts"),
        import("./pinned-http.ts"),
      ]);
      const info = await producer(positionals[0], {
        fetchResponse: async (url, { maxBytes, timeoutMs }) => {
          const res = await requestPinnedJson({
            url,
            label: "Ditto profile URL",
            method: "GET",
            headers: { Accept: "application/json", "User-Agent": "omnisynth-cli" },
            maxBytes,
            timeoutMs,
          });
          return new Response(res.text, { status: res.status });
        },
      });
      if (!info) throw Error("Producer not found.");
      out(json, info, () => [info.url, typeof info.bio === "string" ? sanitizeCliText(info.bio) : "", ...info.tracks.map(t => sanitizeCliText(t.title) + " · " + t.url)].join("\n"));
      return 0;
    }
    case "studio": {
      if (positionals.length > 1) throw new ArgError("Choose one style: " + styles.join(", "));
      let config: Sketch;
      try {
        const brief = str(flags, "brief");
        const prompt = brief === undefined ? undefined : fromBrief(brief);
        if (prompt && positionals.length) throw Error("Choose a style or --brief.");
        const section = (str(flags, "section") ?? prompt?.section ?? "song") as Sketch["section"];
        if (str(flags, "clips") !== undefined && section !== "song") throw Error("--clips requires --section song.");
        config = sketch({
          ...Object.fromEntries(instruments.map(part => [part, str(flags, part) ?? prompt?.[part]])),
          ...Object.fromEntries(Object.keys(defaults).map(name => [name, num(flags, name)])),
          style: prompt?.style ?? positionals[0] as Sketch["style"], section,
          bpm: num(flags, "bpm") ?? prompt?.bpm, variation: num(flags, "variation") ?? prompt?.variation, brightness: num(flags, "brightness") ?? prompt?.brightness,
          clips: str(flags, "clips")?.split(",").map(x => x.trim() ? Number(x) : NaN),
          drums: str(flags, "drums")?.split(",").map(row => row.trim()),
          levels: str(flags, "levels")?.split(",").map(x => x.trim() ? Number(x) : NaN) ?? prompt?.levels,
          mute: str(flags, "mute")?.split(",") ?? prompt?.mute, solo: str(flags, "solo")?.split(","),
        });
      } catch (error) { throw new ArgError((error as Error).message); }
      const code = studioCode(config);
      if (bool(flags, "play")) {
        const result = await bridgeCall("evaluate_strudel", { code });
        if (!result.ok) throw new Fail(result.error || "Studio playback failed", result);
      }
      out(json, { config, code }, () => code);
      return 0;
    }
    case "render": {
      const file = needFile(positionals[0], "input file");
      const outPath = str(flags, "out");
      if (!outPath) throw new ArgError("--out is required");
      if (num(flags, "seconds") !== undefined && num(flags, "cycles") !== undefined) throw new ArgError("use --seconds or --cycles, not both");
      if (num(flags, "start") !== undefined && num(flags, "from-cycle") !== undefined) throw new ArgError("use --start or --from-cycle, not both");
      const bitDepth = (num(flags, "bit-depth") ?? 16) as BitDepth;
      if (![16, 24, 32].includes(bitDepth)) throw new ArgError("--bit-depth must be 16, 24 or 32");
      for (const k of ["start", "from-cycle", "fade-in", "fade-out", "tail"]) if (num(flags, k) !== undefined && !(num(flags, k)! >= 0)) throw new ArgError(`--${k} must be >= 0`);
      if (num(flags, "max-polyphony") !== undefined && !(Number.isInteger(num(flags, "max-polyphony")) && num(flags, "max-polyphony")! > 0)) throw new ArgError("--max-polyphony must be a positive integer");
      for (const k of ["seconds", "cycles", "bpm", "cps", "timeout"]) if (num(flags, k) !== undefined && !(num(flags, k)! > 0)) throw new ArgError(`--${k} must be positive`);
      if (num(flags, "normalize") !== undefined && !(num(flags, "normalize")! >= -70 && num(flags, "normalize")! <= 0)) throw new ArgError("--normalize must be between -70 and 0 LUFS");
      if (num(flags, "ceiling") !== undefined && !(num(flags, "ceiling")! >= -60 && num(flags, "ceiling")! <= 0)) throw new ArgError("--ceiling must be between -60 and 0 dBTP");
      if (num(flags, "mono-below") !== undefined && num(flags, "mono-below")! < 0) throw new ArgError("--mono-below must be >= 0 (0 disables)");
      let mixConfig: MixConfig | undefined;
      if (str(flags, "mix")) {
        const mixArg = str(flags, "mix")!;
        const mixFile = needFile(mixArg, "--mix file");
        let mixText: string;
        let fd: number;
        try {
          fd = openSync(mixFile, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
        } catch (error) {
          throw new ArgError(`--mix ${mixArg}: ${(error as Error).message}`);
        }
        try {
          const st = fstatSync(fd);
          if (!st.isFile()) throw new ArgError(`--mix ${mixArg}: not a regular file`);
          if (st.size > 1024 * 1024) throw new ArgError(`--mix ${mixArg}: file exceeds 1 MiB limit`);
          const chunks: Buffer[] = [];
          let total = 0;
          const buf = Buffer.allocUnsafe(65536);
          for (;;) {
            const n = readSync(fd, buf, 0, buf.length, null);
            if (n === 0) break;
            total += n;
            if (total > 1024 * 1024) throw new ArgError(`--mix ${mixArg}: file exceeds 1 MiB limit`);
            chunks.push(Buffer.from(buf.subarray(0, n)));
          }
          mixText = Buffer.concat(chunks, total).toString("utf8");
        } finally {
          closeSync(fd);
        }
        let raw: unknown;
        try {
          raw = JSON.parse(mixText);
        } catch (error) {
          throw new ArgError(`--mix ${mixArg}: invalid JSON (${(error as Error).message})`);
        }
        mixConfig = parseMixConfig(raw, basename(mixFile));
      }
      let embeddedSource: { text: string; json: boolean } | undefined;
      const input = loadInput(file, engineFlag(str(flags, "engine")), bool(flags, "embed-project")
        ? (value) => { embeddedSource = value; }
        : undefined);
      const change = retuneFlags(flags);
      if (change && input.kind === "strudel") throw new ArgError(STRUDEL_RETUNE);
      log(`rendering ${basename(file)} (${input.kind})…`);
      const report = await renderInput(input, {
        embeddedSource,
        retune: change,
        out: resolve(outPath),
        seconds: num(flags, "seconds"),
        cycles: num(flags, "cycles"),
        bpm: num(flags, "bpm"),
        cps: num(flags, "cps"),
        meter,
        sampleRate: num(flags, "sample-rate"),
        bitDepth,
        fadeIn: num(flags, "fade-in"),
        fadeOut: num(flags, "fade-out"),
        tail: num(flags, "tail"),
        start: num(flags, "start"),
        fromCycle: num(flags, "from-cycle"),
        maxPolyphony: num(flags, "max-polyphony"),
        timeoutMs: num(flags, "timeout") !== undefined ? num(flags, "timeout")! * 1000 : undefined,
        seed,
        normalize: num(flags, "normalize"),
        ceiling: num(flags, "ceiling"),
        stems: bool(flags, "stems"),
        mix: mixConfig,
        monoBelow: num(flags, "mono-below"),
        samples: list(flags, "samples"),
        offline: bool(flags, "offline"),
        mixNotes: bool(flags, "mix-notes"),
        log,
      });
      const analysis = report.ok && bool(flags, "analyze") ? analyzeFile(report.output!.path) : undefined;
      const payload = analysis ? { ...report, analyze: analysis } : report;
      if (!report.ok) throw new Fail(`render failed: ${report.error}`, payload);
      const problems = (report.skippedVoices ?? 0) + report.cache.failures.length;
      if (bool(flags, "strict") && problems) {
        out(json, { ...payload, ok: false, error: `--strict: ${report.skippedVoices ?? 0} notes dropped, ${report.cache.failures.length} samples failed` }, () => [`wrote ${sanitizeCliText(report.output!.path, 512)}, but --strict failed:`, ...(report.dropped ?? []).map((d) => `  DROPPED ${d.count} × ${sanitizeCliText(d.sound, 128)}: ${sanitizeCliText(d.reason, 256)}`), ...report.cache.failures.map((f) => `  sample failed: ${sanitizeCliText(f, 512)}`)].join("\n"));
        return 1;
      }
      out(json, payload, () => {
        const o = report.output!;
        const lines = [
          `wrote ${sanitizeCliText(o.path, 512)}`,
          `  ${o.durationSec}s @ ${o.sampleRate} Hz ${o.bitDepth}-bit · ${o.lufs} LUFS · peak ${o.peakDb} dBFS · ${report.engine}${report.cps ? ` · cps ${report.cps} (${report.secondsPerCycle} s per cycle)` : ""}${report.bpm ? ` · ${report.bpm} bpm${report.meter ? ` in ${report.meter.join("/")}` : ""}` : ""} · seed ${report.seed}`,
        ];
        if (o.embeddedSource) lines.push("  Includes full " + sanitizeCliText(o.embeddedSource, 64) + " source. Share the original file.");
        if (o.normalize) lines.push(`  normalized ${o.normalize.inputLufs} → ${o.normalize.outputLufs} LUFS (gain ${o.normalize.gainDb} dB, limiter ${o.normalize.limiterReductionDb} dB, trim ${o.normalize.truePeakTrimDb} dB, ${o.normalize.outputTruePeakDb} dBTP)`);
        if (report.events !== undefined) lines.push(`  ${report.events} events over ${report.cycles} cycles, orbits ${report.orbits?.join(",")}`);
        if (report.sections?.length) lines.push(`  sections: ${report.sections.map((s) => `${sanitizeCliText(s.id, 128)} ${s.bars}×${s.meter.join("/")}@${s.bpm}`).join(" → ")}`);
        for (const s of report.stems ?? []) lines.push(`  stem orbit ${s.orbit}: ${sanitizeCliText(s.path, 512)} (${s.events} events, ${s.lufs} LUFS${s.note ? `; ${sanitizeCliText(s.note, 256)}` : ""})`);
        if (report.mix) {
          for (const [orbit, done] of Object.entries(report.mix.orbits)) lines.push(`  mix (${sanitizeCliText(report.mix.source, 64)}) orbit ${sanitizeCliText(orbit, 32)}: ${done.map((d) => sanitizeCliText(d, 256)).join(" · ") || "nothing"}`);
          if (report.mix.master.length) lines.push(`  mix (${sanitizeCliText(report.mix.source, 64)}) master: ${report.mix.master.map((d) => sanitizeCliText(d, 256)).join(" · ")}`);
        }
        lines.push(`  assets: ${report.cache.hits} cached, ${report.cache.misses} downloaded${report.cache.failures.length ? `, ${report.cache.failures.length} failed` : ""}${report.cache.cacheWarnings?.length ? `, ${report.cache.cacheWarnings.length} not cached (cache write failed)` : ""}`);
        for (const l of (report.logs ?? []).filter((x) => !/^skipped an? /.test(x))) lines.push(`  log: ${sanitizeCliText(l, 512)}`);
        for (const d of report.dropped ?? []) lines.push(`  DROPPED ${d.count} × ${sanitizeCliText(d.sound, 128)}: ${sanitizeCliText(d.reason, 256)}`);
        for (const f of report.cache.failures) lines.push(`  sample failed: ${sanitizeCliText(f, 512)}`);
        if (report.mixNotes) lines.push(formatMixNotes(report.mixNotes));
        if (analysis) lines.push(formatAnalyze(analysis));
        return lines.join("\n");
      });
      return 0;
    }
    case "check": {
      const file = needFile(positionals[0], "input file");
      const input = loadInput(file, engineFlag(str(flags, "engine")));
      const change = retuneFlags(flags);
      if (change && input.kind === "strudel") throw new ArgError(STRUDEL_RETUNE);
      if (input.kind === "tone") {
        const host = await openRenderHost({ seed, offline: true, log });
        try {
          const instruments = (
            (await withWatchdog(invokeRender(host.page, "toneInstruments"), { out: "", timeoutMs: 60_000 }, "toneInstruments", host)) as {
              all: string[];
            }
          ).all;
          // Same overrides as `render` for Tone songs (--bpm scales section tempos, --meter sets the song meter).
          let song = input.song;
          if (num(flags, "bpm") !== undefined) song = withSongTempo(song, num(flags, "bpm")!);
          if (meter) song = withSongMeter(song, meter);
          let v = validateSong(song, instruments);
          if (v.ok && change) {
            song = retuneSong(song, change);
            v = validateSong(song, instruments);
          }
          const payload = { ...v, engine: "tone", input: file, timeline: v.ok ? songLength(song).sections : [] };
          if (!v.ok) throw new Fail(`check failed: ${v.errors[0]}`, payload);
          out(json, payload, () => [`ok: ${sanitizeCliText(basename(file), 256)} · Tone song · ${v.tracks} tracks · ${v.sections} sections · ${v.bars} bars · ${v.lengthSec}s · meters ${v.meters.join(", ")}`, ...payload.timeline.map((s) => `  ${String(s.start).padStart(8)}s  ${sanitizeCliText(s.id, 128).padEnd(12)} ${s.bars} bars of ${s.meter.join("/")} at ${s.bpm} bpm`), ...v.warnings.map((w) => `  warning: ${sanitizeCliText(w, 512)}`)].join("\n"));
        } finally {
          await host.close();
        }
        return 0;
      }
      for (const k of ["cycles", "bpm", "cps"]) if (num(flags, k) !== undefined && !(num(flags, k)! > 0)) throw new ArgError(`--${k} must be positive`);
      let cps = num(flags, "cps");
      if (cps === undefined && num(flags, "bpm") !== undefined) cps = bpmToCps(num(flags, "bpm")!, meter ?? [4, 4]);
      const report = await checkStrudel(input.code, { cps: cps ?? input.projectCps, meter, cycles: num(flags, "cycles"), samples: list(flags, "samples"), seed, offline: bool(flags, "offline"), log });
      const payload = { engine: "strudel", input: file, ...report };
      if (!report.ok) throw new Fail(`check failed: ${report.error}`, payload);
      out(json, payload, () =>
        [
          `ok: ${sanitizeCliText(basename(file), 256)} · cps ${report.cps} · ${Math.round((report.secondsPerCycle ?? 0) * 1000) / 1000} s per cycle (${report.meter ? `= ${report.bpm} bpm in ${report.meter.join("/")}` : `= ${report.bpm4} bpm if a cycle is a 4/4 bar; add // @meter 7/8 or setMeter(7, 8) for other meters`})`,
          `  events per cycle: ${report.eventsPerCycle?.join(" ")}`,
          `  sounds: ${Object.entries(report.sounds ?? {}).map(([n, s]) => `${sanitizeCliText(n, 128)}×${s.events} (${sanitizeCliText(s.type, 64)})`).join(", ")}`,
          `  orbits: ${report.orbits?.join(", ")}`,
          ...(report.warnings ?? []).map((w) => `  warning: ${sanitizeCliText(w, 512)}`),
          ...(report.logs ?? []).map((l) => `  log: ${sanitizeCliText(l, 512)}`),
        ].join("\n"),
      );
      return 0;
    }
    case "scales": {
      const catalog = scaleCatalog(str(flags, "filter"));
      out(json, catalog, () => [
        "Scales:",
        ...catalog.scales.map((s) => `  ${s.id.padEnd(22)} ${s.label.padEnd(24)} ${s.cents ? `${s.cents.join(" ")} cents` : s.intervals.join(" ")}`),
        "Tunings:",
        ...catalog.tunings.map((t) => `  ${t.id.padEnd(22)} ${t.label}`),
      ].join("\n"));
      return 0;
    }
    case "tuning": {
      const change = retuneFlags(flags) ?? {};
      const outPath = str(flags, "out");
      let song: Parameters<typeof retuneSong>[0] = { key: "C", scale: "major" };
      if (positionals[0]) {
        const input = loadInput(needFile(positionals[0], "song file"), "tone");
        if (input.kind !== "tone") throw new ArgError(STRUDEL_RETUNE);
        song = input.song;
      } else if (outPath) throw new ArgError("--out needs a song file to retune");
      const tuned = retuneSong(song, change);
      const report = inspectTuning(String(tuned.key ?? "C"), String(tuned.scale ?? "minor"), parseTuning(tuned.tuning));
      if (outPath) writeOutputFileAtomic(resolve(outPath), Buffer.from(JSON.stringify(tuned, null, 2) + "\n"));
      out(json, outPath ? { ...report, path: resolve(outPath) } : report, () => formatTuning(report) + (outPath ? `\nwrote ${sanitizeCliText(resolve(outPath), 512)}` : ""));
      return 0;
    }
    case "analyze": {
      const file = needFile(positionals[0], "audio file");
      const win = num(flags, "window");
      if (win !== undefined && !(win > 0)) throw new ArgError("--window must be positive");
      const report = analyzeFile(file, win ?? 2);
      out(json, report, () => formatAnalyze(report));
      return report.silent ? 1 : 0;
    }
    case "normalize": {
      const file = needFile(positionals[0], "audio file");
      const outPath = str(flags, "out");
      if (!outPath) throw new ArgError("--out is required (pass the input path to overwrite it)");
      const bitDepth = num(flags, "bit-depth") ?? 24;
      if (![16, 24, 32].includes(bitDepth)) throw new ArgError("--bit-depth must be 16, 24 or 32");
      const target = num(flags, "lufs") ?? -14;
      if (!(target >= -70 && target <= 0)) throw new ArgError("--lufs must be between -70 and 0 LUFS");
      const ceiling = num(flags, "ceiling") ?? -1;
      if (!(ceiling >= -60 && ceiling <= 0)) throw new ArgError("--ceiling must be between -60 and 0 dBTP");
      // Never write a prefix: refuse input longer than fits in memory instead of truncating it.
      for (const k of ["fade-in", "fade-out"]) if (num(flags, k) !== undefined && !(num(flags, k)! >= 0)) throw new ArgError(`--${k} must be >= 0`);
      const audio = decodeAudioFile(file, { mode: "normalize" });
      applyFades(audio.channels, audio.sampleRate, num(flags, "fade-in") ?? 0, num(flags, "fade-out") ?? 0);
      const report = normalizeForExport(audio.channels, audio.sampleRate, target, ceiling);
      if (report.silent) throw new Fail(`${basename(file)} is silent; nothing to normalize`, report);
      writeOutputFileAtomic(resolve(outPath), encodeWav(audio.channels, audio.sampleRate, bitDepth as BitDepth));
      const payload = { ok: true, input: file, out: resolve(outPath), decodedVia: audio.via, sampleRate: audio.sampleRate, ...report, lufs: round(integratedLoudness(audio.channels, audio.sampleRate)), peakDb: round(toDb(samplePeak(audio.channels))) };
      out(json, payload, () => `wrote ${sanitizeCliText(payload.out, 512)}: ${report.inputLufs} → ${payload.lufs} LUFS (gain ${report.gainDb} dB, limiter ${report.limiterReductionDb} dB, trim ${report.truePeakTrimDb} dB, ${report.outputTruePeakDb} dBTP, peak ${payload.peakDb} dBFS)`);
      return 0;
    }
    case "mixcheck": {
      const file = needFile(positionals[0], "mix file");
      const target = (str(flags, "target") ?? "both") as Target;
      if (!["phone", "headphones", "both"].includes(target)) throw new ArgError("--target must be phone, headphones or both");
      const profile = str(flags, "profile") ?? "iphone";
      if (!Object.hasOwn(PHONE_PROFILES, profile)) throw new ArgError(`--profile must be one of ${Object.keys(PHONE_PROFILES).join(", ")}`);
      if (num(flags, "bpm") !== undefined && num(flags, "cps") !== undefined) throw new ArgError("use --bpm or --cps, not both");
      if (num(flags, "bpm") !== undefined && !(num(flags, "bpm")! >= 1 && num(flags, "bpm")! <= 1000)) throw new ArgError("--bpm must be between 1 and 1000");
      if (num(flags, "cps") !== undefined && !(num(flags, "cps")! > 0 && num(flags, "cps")! <= 1000)) throw new ArgError("--cps must be between 0 and 1000");
      if (num(flags, "window") !== undefined && !(num(flags, "window")! > 0)) throw new ArgError("--window must be positive");
      if (num(flags, "offset") !== undefined && !(num(flags, "offset")! >= 0)) throw new ArgError("--offset must be >= 0");
      const m4 = meter ?? [4, 4];
      const bpm = num(flags, "cps") !== undefined ? num(flags, "cps")! * 60 * ((m4[0] * 4) / m4[1]) : num(flags, "bpm");
      if (bpm !== undefined && !(bpm >= 1 && bpm <= 1000)) throw new ArgError("--cps resolves to an out-of-range BPM (expected 1..1000)");
      const mixAudio = decodeAudioFile(file, { mode: "normalize" });
      let remainingBytes = Math.max(0, maxDecodedBytes() - decodedPcmBytes(mixAudio.channels));
      let labels: Record<string, string>;
      let roles: ReturnType<typeof parseRoles>;
      try {
        labels = parseLabels(list(flags, "label"));
        roles = parseRoles(list(flags, "role"));
      } catch (error) {
        throw new ArgError((error as Error).message);
      }
      const intent: string[] = [];
      const excludeArgs = [...list(flags, "exclude"), ...list(flags, "voice"), ...list(flags, "sfx")];
      if (excludeArgs.length > MAX_STEMS) throw new ArgError(`too many --exclude/--voice/--sfx arguments (maximum ${MAX_STEMS})`);
      const allStems = stemPaths(list(flags, "stems"), file, labels, intent).map((s) => {
        const a = decodeAudioFile(s.readPath, { mode: "normalize", maxBytes: remainingBytes });
        remainingBytes = Math.max(0, remainingBytes - decodedPcmBytes(a.channels));
        return { name: s.name, path: s.path, readPath: s.readPath, channels: a.channels, sampleRate: a.sampleRate };
      });
      const excludedByPath = new Map<string, (typeof allStems)[number]>();
      for (const x of excludeArgs) {
        const resolvedX = resolve(x);
        let canonicalX: string | undefined;
        try {
          if (existsSync(resolvedX)) canonicalX = realpathSync(resolvedX);
        } catch {
          /* ignore */
        }
        const named = allStems.find((st) => st.name === x || st.path === resolvedX || st.readPath === resolvedX || (canonicalX !== undefined && st.readPath === canonicalX));
        let ex: (typeof allStems)[number];
        if (named) {
          ex = named;
        } else {
          const p = needFile(x, "excluded stem");
          const rp = realpathSync(p);
          const already = excludedByPath.get(rp);
          if (already) {
            ex = already;
          } else {
            const a = decodeAudioFile(rp, { mode: "normalize", maxBytes: remainingBytes });
            remainingBytes = Math.max(0, remainingBytes - decodedPcmBytes(a.channels));
            ex = { name: basename(p), path: p, readPath: rp, channels: a.channels, sampleRate: a.sampleRate };
          }
        }
        excludedByPath.set(ex.readPath, ex);
      }
      const excluded = [...excludedByPath.values()];
      const stems = allStems.filter((st) => !excluded.includes(st));
      // Music only: the mix minus narration / UI sounds, so their transients and bands are not
      // read as music-on-music problems.
      for (const ex of excluded) {
        if (ex.sampleRate !== mixAudio.sampleRate) throw new Fail(`excluded stem ${ex.name} is ${ex.sampleRate} Hz but the mix is ${mixAudio.sampleRate} Hz`);
        mixAudio.channels.forEach((c, ch) => {
          const src = ex.channels[ch] ?? ex.channels[0];
          for (let i = 0; i < c.length && i < src.length; i++) {
            c[i] = clampFiniteSample(clampFiniteSample(c[i]) - clampFiniteSample(src[i]));
          }
        });
      }
      if (excluded.length) log(`subtracted ${excluded.map((e) => e.name).join(", ")} from the mix (analyzing the music only)`);
      log(`analyzing ${basename(file)}${stems.length ? ` with ${stems.length} stems (${stems.map((s) => s.name).join(", ")})` : ""}…`);
      const report = mixcheck({ name: basename(file), path: file, channels: mixAudio.channels, sampleRate: mixAudio.sampleRate }, { bpm, meter: bpm ? m4 : undefined, offset: num(flags, "offset"), windowSec: num(flags, "window"), target, profile, stems, roles, allowRatchets: bool(flags, "allow-ratchets") || intent.includes("ratchets") });
      let png: string | undefined;
      if (str(flags, "png")) {
        const { writeMixcheckPng } = await import("./png.ts");
        png = resolve(str(flags, "png")!);
        writeMixcheckPng(png, mixAudio.channels, mixAudio.sampleRate, report);
      }
      const payload = { ...report, ...(png ? { png } : {}), ...(excluded.length ? { excluded: excluded.map((e) => e.name) } : {}) };
      out(json, payload, () => (excluded.length ? `analyzing the music only: subtracted ${excluded.map((e) => sanitizeCliText(e.name, 128)).join(", ")} from the mix\n` : "") + formatMixcheck(report, { verbose: bool(flags, "verbose") }) + (png ? `\n\nwrote spectrogram ${sanitizeCliText(png, 512)}` : ""));
      const failOn = num(flags, "fail-on");
      return failOn !== undefined && Object.values(report.scores).some((v) => (v ?? 100) < failOn) ? 1 : 0;
    }
    case "phone": {
      const file = needFile(positionals[0], "audio file");
      const outPath = str(flags, "out");
      if (!outPath) throw new ArgError("--out is required");
      const profile = str(flags, "profile") ?? "iphone";
      if (!Object.hasOwn(PHONE_PROFILES, profile)) throw new ArgError(`--profile must be one of ${Object.keys(PHONE_PROFILES).join(", ")}`);
      const bitDepth = num(flags, "bit-depth") ?? 24;
      if (![16, 24, 32].includes(bitDepth)) throw new ArgError("--bit-depth must be 16, 24 or 32");
      const audio = decodeAudioFile(file, { mode: "normalize" });
      const { report, channels } = phoneCommand(file, audio.channels, audio.sampleRate, resolve(outPath), profile);
      writeOutputFileAtomic(resolve(outPath), encodeWav(channels, audio.sampleRate, bitDepth as BitDepth));
      out(json, report, () => formatPhone(report));
      return 0;
    }
    case "master": {
      const file = needFile(positionals[0], "song or audio file");
      const outPath = str(flags, "out");
      if (isSongFile(file) || [...MASTER_REQUEST_FLAGS, ...MASTER_SONG_FLAGS].some((name) => flags[name] !== undefined)) {
        const clash = MASTER_CHAIN_FLAGS.find((name) => flags[name] !== undefined);
        if (clash) throw new ArgError(`--${clash} is for mastering finished audio without a request. Use --settings, for example --settings '{"lufs":-12}'`);
        const result = await runSongMaster({
          file, out: outPath, prompts: list(flags, "prompt") ?? [], settings: str(flags, "settings"), model: str(flags, "model"), plan: bool(flags, "plan"),
          saveSettings: bool(flags, "save-settings"), voices: list(flags, "voice") ?? [], before: str(flags, "before"), seconds: num(flags, "seconds"), fade: num(flags, "fade-out"),
          bitDepth: num(flags, "bit-depth"), lufs: num(flags, "lufs"), offline: bool(flags, "offline"), log,
        });
        out(json, result, () => formatSongMaster(result));
        return 0;
      }
      if (!outPath) throw new ArgError("--out is required");
      const target = (str(flags, "target") ?? "balanced") as MasterTarget;
      if (!["balanced", "phone", "headphones"].includes(target)) throw new ArgError("--target must be balanced, phone or headphones");
      const bitDepth = num(flags, "bit-depth") ?? 24;
      if (![16, 24, 32].includes(bitDepth)) throw new ArgError("--bit-depth must be 16, 24 or 32");
      const audio = decodeAudioFile(file, { mode: "normalize" });
      const m4 = meter ?? [4, 4];
      if (num(flags, "bpm") !== undefined && num(flags, "cps") !== undefined) throw new ArgError("use --bpm or --cps, not both");
      if (num(flags, "bpm") !== undefined && !(num(flags, "bpm")! >= 1 && num(flags, "bpm")! <= 1000)) throw new ArgError("--bpm must be between 1 and 1000");
      if (num(flags, "cps") !== undefined && !(num(flags, "cps")! > 0 && num(flags, "cps")! <= 1000)) throw new ArgError("--cps must be between 0 and 1000");
      const mb = num(flags, "mono-below");
      if (mb !== undefined && !(mb >= 0 && mb < audio.sampleRate / 2)) throw new ArgError(`--mono-below must be >= 0 and < ${audio.sampleRate / 2} Hz (0 disables)`);
      const bpm = num(flags, "cps") !== undefined ? num(flags, "cps")! * 60 * ((m4[0] * 4) / m4[1]) : num(flags, "bpm");
      if (bpm !== undefined && !(bpm >= 1 && bpm <= 1000)) throw new ArgError("--cps resolves to an out-of-range BPM (expected 1..1000)");
      const check = (channels: Float32Array[]) => mixcheck({ name: basename(file), path: file, channels, sampleRate: audio.sampleRate }, { bpm, meter: bpm ? m4 : undefined, target: "both" });
      const before = flags["no-check"] ? undefined : check(audio.channels);
      log(`mastering ${basename(file)} for ${target}…`);
      if (!!str(flags, "stems-in") !== !!str(flags, "stems-out")) throw new ArgError("--stems-in and --stems-out go together");
      const ex = num(flags, "exciter");
      if (ex !== undefined && !(ex >= 0 && ex <= 2)) throw new ArgError("--exciter must be 0..2");
      const lufs = num(flags, "lufs");
      if (lufs !== undefined && !(lufs >= -70 && lufs <= 0)) throw new ArgError("--lufs must be between -70 and 0 LUFS");
      const ceiling = num(flags, "ceiling");
      if (ceiling !== undefined && !(ceiling >= -60 && ceiling <= 0)) throw new ArgError("--ceiling must be between -60 and 0 dBTP");
      const wantStems = Boolean(str(flags, "stems-in"));
      if (wantStems) {
        const outDirPrecheck = resolve(str(flags, "stems-out")!);
        try {
          const st = lstatSync(outDirPrecheck);
          if (st.isSymbolicLink() || !st.isDirectory()) {
            throw new Fail(`--stems-out must be a real directory, not a symlink or file: ${outDirPrecheck}`);
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }
        const mixBytes = decodedPcmBytes(audio.channels);
        const frameBytes = audio.channels[0]?.byteLength ?? 0;
        // Account for recorded plan buffers (`post`, `limEnv`, and optional exciter `harmonics`)
        // before running `master(..., { recordPlan: true })` so `--stems-in` cannot spike RAM 3.7x
        // above `maxDecodedBytes()` and write `--out` only to fail on the first stem.
        const projectedPlanBytes = mixBytes + frameBytes * (ex === 0 ? 1 : 2);
        if (mixBytes + projectedPlanBytes > maxDecodedBytes()) {
          throw new Fail(`mix and mastering plan exceed decoded-PCM budget (${mixBytes + projectedPlanBytes} > ${maxDecodedBytes()} bytes)`);
        }
      }
      const { plan, ...report } = master(audio.channels, audio.sampleRate, { target, lufs, ceilingDb: ceiling, monoBelow: num(flags, "mono-below"), exciterMix: ex, preserveDynamics: bool(flags, "preserve-dynamics"), loudnessFirst: bool(flags, "loudness-first"), recordPlan: wantStems });
      writeOutputFileAtomic(resolve(outPath), encodeWav(audio.channels, audio.sampleRate, bitDepth as BitDepth));
      let masteredStems: { dir: string; files: string[]; harmonicsTo?: string } | undefined;
      if (str(flags, "stems-in")) {
        const inDir = needDir(str(flags, "stems-in"), "--stems-in directory");
        let outAnchor: ReturnType<typeof prepareSafeOutputDir>;
        try {
          outAnchor = prepareSafeOutputDir(str(flags, "stems-out")!, "--stems-out");
        } catch (err) {
          throw new Fail(err instanceof Error ? err.message : String(err));
        }
        const planBytes = decodedPcmBytes(plan.post) + (plan.harmonics?.byteLength ?? 0);
        const initialStemBudget = Math.max(0, maxDecodedBytes() - decodedPcmBytes(audio.channels) - planBytes);
        let remainingBytes = initialStemBudget;
        const mixChannels = plan.post.length;
        const stemList = stemPaths([inDir], file).map((p) => {
          const a = decodeAudioFile(p.readPath, { mode: "normalize", maxBytes: remainingBytes });
          if (a.sampleRate !== audio.sampleRate) throw new Fail(`stem ${p.name} is ${a.sampleRate} Hz but the mix is ${audio.sampleRate} Hz`);
          if (a.channels.length > mixChannels) {
            throw new Fail(`stem "${p.name}" has ${a.channels.length} channels but the mix has ${mixChannels}; mastered stems would not sum to the mastered mix`);
          }
          if (a.channels.length < mixChannels && a.channels.length !== 1) {
            throw new Fail(`stem "${p.name}" has ${a.channels.length} channels but the mix has ${mixChannels}`);
          }
          const postUpmixBytes = Math.max(decodedPcmBytes(a.channels), mixChannels * (a.channels[0]?.byteLength ?? 0));
          if (postUpmixBytes > remainingBytes) {
            throw new Fail(`stem "${p.name}" exceeds decoded-PCM budget after upmix to ${mixChannels} channels (${postUpmixBytes} > ${remainingBytes} bytes available)`);
          }
          remainingBytes -= postUpmixBytes;
          return { ...p, audio: a };
        });
        const r = applyPlanToStems(
          stemList.map((st) => ({ name: st.name, channels: st.audio.channels })),
          audio.sampleRate,
          plan,
          { maxBytes: initialStemBudget },
        );
        // Mastered stems can exceed full scale on their own; float keeps them summing to the mix.
        const outFiles: string[] = [];
        const usedNames = new Set<string>();
        const outPrefix = outAnchor.realDir.endsWith(sep) ? outAnchor.realDir : `${outAnchor.realDir}${sep}`;
        const foldCase = process.platform === "win32" || process.platform === "darwin";
        const nameKey = (name: string) => (foldCase ? name.toLowerCase() : name);
        for (const st of stemList) {
          const rawBase = basename(st.path).replace(/\.[^.]+$/, "").replace(/^\.+/, "") || "stem";
          let candidateName = `${rawBase}.wav`;
          for (let n = 2; usedNames.has(nameKey(candidateName)); n++) candidateName = `${rawBase}-${n}.wav`;
          usedNames.add(nameKey(candidateName));
          const target = resolve(outAnchor.realDir, candidateName);
          if (!target.startsWith(outPrefix)) throw new Fail(`mastered stem path "${candidateName}" escapes --stems-out directory`);
          writeOutputFileAtomic(target, encodeWav(st.audio.channels, audio.sampleRate, 32), {
            baseDir: outAnchor.realDir,
            baseAnchor: outAnchor,
          });
          outFiles.push(candidateName);
        }
        masteredStems = { dir: outAnchor.absDir, files: outFiles, ...(r.harmonicsTo ? { harmonicsTo: r.harmonicsTo } : {}) };
      }
      const after = flags["no-check"] ? undefined : check(audio.channels);
      const summary = (r: ReturnType<typeof check>) => ({ scores: r.scores, lufs: r.loudness.integratedLufs, truePeakDb: r.loudness.truePeakDb, plr: r.loudness.plr, lra: r.loudness.lra, harshDb: r.tilt.harshDb, mudDb: r.tilt.mudDb, slope: r.tilt.slopeDbPerOct, phoneLowKept: r.phone ? round(r.phone.bands[0].kept * r.phone.bands[0].inputShare + r.phone.bands[1].kept * r.phone.bands[1].inputShare, 3) : undefined, phoneKick: r.phone?.kick?.reads, bassHarmonicsDb: r.phone?.bassHarmonics?.supportDb, findings: r.findings.map((f) => `[${f.severity}] ${f.kind}`) });
      const cmp = before && after ? { before: summary(before), after: summary(after) } : undefined;
      const worse = cmp && (cmp.after.scores.headphones ?? 0) < (cmp.before.scores.headphones ?? 0);
      const payload = { ok: true, input: file, out: resolve(outPath), ...report, ...(masteredStems ? { stems: masteredStems } : {}), ...(cmp ? { mixcheck: cmp, headphonesWorse: worse } : {}) };
      out(json, payload, () => {
        const clean = (text: string) => sanitizeCliText(text, 512);
        const lines = [`wrote ${clean(payload.out)} (${target}): ${report.inputLufs} → ${report.outputLufs} LUFS, true peak ${report.outputTruePeakDb} dBTP`, "changes:", ...report.changes.map((c) => `  - ${clean(c)}`), `dynamics: loudness range ${report.dynamics.lraBefore} → ${report.dynamics.lraAfter} LU · section contrast ${Number.isFinite(report.dynamics.contrastBefore) ? report.dynamics.contrastBefore : "n/a"} → ${Number.isFinite(report.dynamics.contrastAfter) ? report.dynamics.contrastAfter : "n/a"} dB · limiter budget ${report.peakBudgetDb === null ? "none (--loudness-first)" : `${report.peakBudgetDb} dB`}`, ...report.warnings.map((w) => `warning: ${clean(w)}`)];
        if (masteredStems) lines.push(`mastered stems (32-bit float, sum to the mastered mix) in ${clean(masteredStems.dir)}: ${masteredStems.files.map(clean).join(", ")}${masteredStems.harmonicsTo ? `; exciter harmonics added to ${clean(masteredStems.harmonicsTo)}` : ""}`);
        if (cmp) {
          lines.push("mixcheck before → after:");
          lines.push(`  scores: headphones ${cmp.before.scores.headphones} → ${cmp.after.scores.headphones}, phone ${cmp.before.scores.phone} → ${cmp.after.scores.phone}`);
          lines.push(`  harsh 2–5 kHz ${cmp.before.harshDb} → ${cmp.after.harshDb} dB · mud ${cmp.before.mudDb} → ${cmp.after.mudDb} dB · tilt ${cmp.before.slope} → ${cmp.after.slope} dB/oct · PLR ${cmp.before.plr} → ${cmp.after.plr} dB · LRA ${cmp.before.lra} → ${cmp.after.lra} LU`);
          if (cmp.before.phoneLowKept !== undefined) lines.push(`  on phone: bass harmonics ${cmp.before.bassHarmonicsDb ?? "n/a"} → ${cmp.after.bassHarmonicsDb ?? "n/a"} dB vs fundamental in the mix (≥ -6 reads) · kick ${cmp.before.phoneKick ?? "n/a"} → ${cmp.after.phoneKick ?? "n/a"}`);
          lines.push(`  findings before: ${cmp.before.findings.join(", ") || "none"}`);
          lines.push(`  findings after:  ${cmp.after.findings.join(", ") || "none"}`);
          if (worse) lines.push("  warning: the headphones score dropped; try --target headphones or a lower --exciter");
        }
        return lines.join("\n");
      });
      return 0;
    }
    case "listen": {
      const file = needFile(positionals[0], "audio file");
      const focus = (str(flags, "focus") ?? "all") as Focus;
      if (!["mix", "arrangement", "phone", "all"].includes(focus)) throw new ArgError("--focus must be mix, arrangement, phone or all");
      const via = (str(flags, "via") ?? "auto") as "auto" | "router" | "gemini";
      if (!["auto", "router", "gemini"].includes(via)) throw new ArgError("--via must be auto, router or gemini");
      const profile = str(flags, "profile") ?? "iphone";
      if (!Object.hasOwn(PHONE_PROFILES, profile)) throw new ArgError(`--profile must be one of ${Object.keys(PHONE_PROFILES).join(", ")}`);
      const keyFile = str(flags, "key-file") ? needFile(str(flags, "key-file"), "--key-file") : undefined;
      const maxSeconds = num(flags, "max-seconds") ?? 600;
      if (!(maxSeconds > 0) || maxSeconds > MAX_LISTEN_SECONDS) {
        throw new ArgError(`--max-seconds must be between 0 and ${MAX_LISTEN_SECONDS}`);
      }
      const totalPcmBudget = maxDecodedBytes();
      const clips: Clip[] = [];
      let dur: number;
      {
        const audio = decodeAudioFile(file, { maxBytes: totalPcmBudget });
        dur = audio.channels[0].length / audio.sampleRate;
        clips.push({ label: "A", description: `the track${dur > maxSeconds ? ` (first ${maxSeconds} s)` : ""}`, ...encodeClip(audio.channels, audio.sampleRate, maxSeconds) });
        if (bool(flags, "with-phone") || focus === "phone") {
          clips.push({ label: String.fromCharCode(65 + clips.length + (str(flags, "compare") ? 1 : 0)), description: `Clip A played through a simulated ${profile} speaker (mono, nothing below ~300 Hz, 2–4 kHz resonance, small-driver compression)`, ...phoneClip(audio.channels, audio.sampleRate, profile, maxSeconds) });
        }
      }
      if (str(flags, "compare")) {
        const other = needFile(str(flags, "compare"), "--compare file");
        const b = decodeAudioFile(other, { maxBytes: totalPcmBudget });
        const compareClip = { label: "B", description: `another version to compare (${basename(other)})`, ...encodeClip(b.channels, b.sampleRate, maxSeconds) };
        if (clips.length === 2) clips.splice(1, 0, compareClip);
        else clips.push(compareClip);
      }
      const report = await listen({ file, durationSec: Math.min(dur, maxSeconds), clips, brief: str(flags, "brief"), focus, model: str(flags, "model"), via, keyFile, log });
      if (str(flags, "save")) writeOutputFileAtomic(resolve(str(flags, "save")!), `# Listening notes: ${sanitizeCliText(basename(file), 256)} (${sanitizeCliText(report.model, 128)} via ${sanitizeCliText(report.via, 64)})\n\n${formatListen(report)}\n`);
      out(json, report, () => formatListen(report));
      return 0;
    }
    case "describe": {
      const file = needFile(positionals[0], "audio file");
      const audio = decodeAudioFile(file);
      if (audio.truncated) {
        throw new Error(`${file}: audio was truncated to ${audio.analyzedSeconds} s; increase OMNISYNTH_ANALYZE_MAX_SECONDS to describe the full file`);
      }
      const report = describePcm(audio.channels, audio.sampleRate, file);
      out(json, report, () => formatDescribe(report));
      return 0;
    }
    case "sounds": {
      const banks = resolveBanks(list(flags, "bank"));
      const type = str(flags, "type");
      const filter = str(flags, "filter")?.toLowerCase();
      if (type === "banks") {
        const dir = cacheDir();
        const home = (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME)?.replace(/[/\\]+$/, "");
        const displayCache = home && (dir === home || dir.startsWith(`${home}/`) || dir.startsWith(`${home}\\`)) ? `~${dir.slice(home.length)}` : dir;
        const payload = { cache: displayCache, banks: BANK_PRESETS };
        out(json, payload, () => Object.entries(BANK_PRESETS).map(([k, v]) => `${k.padEnd(20)} ${v.description}\n${"".padEnd(20)} license: ${v.license}`).join("\n"));
        return 0;
      }
      const host = await openRenderHost({ offline: bool(flags, "offline"), log, allowUrl: renderUrlPolicy(banks), userSources: banks });
      try {
        const r = (await withWatchdog(invokeRender(host.page, "listSounds", { banks }), { out: "", timeoutMs: 120_000 }, "sounds", host)) as {
          groups: Record<string, Array<{ name: string; variants?: number }>>;
          fromBanks: string[];
          tone: { all: string[] };
          effects: string[];
        };
        const match = (n: string) => !filter || n.toLowerCase().includes(filter);
        const safeSoundName = (n: unknown) => sanitizeCliText(String(n ?? ""), 128);
        const groups: Record<string, string[]> = {
          synth: r.groups.synth.map((s) => safeSoundName(s.name)).filter(match),
          soundfont: r.groups.soundfont.map((s) => safeSoundName(s.name)).filter(match),
          sample: (banks.length ? r.groups.sample.filter((s) => r.fromBanks.includes(s.name)) : r.groups.sample)
            .filter((s) => !s.name.startsWith("_") && match(s.name))
            .map((s) => {
              const safe = safeSoundName(s.name);
              return s.variants && s.variants > 1 ? `${safe}(${s.variants})` : safe;
            }),
          tone: [...new Set([...PALETTE.map((patch) => patch.id), ...r.tone.all])].filter((n) => !isRetired(n)).map(safeSoundName).filter(match),
          older: r.tone.all.filter(isRetired).map(safeSoundName).filter(match),
          effects: r.effects.map(safeSoundName).filter(match),
        };
        const pick = type ? (Object.hasOwn(groups, type) ? { [type]: groups[type] } : null) : groups;
        if (!pick) throw new ArgError("--type must be synth, soundfont, sample, tone, older, effects or banks");
        const payload = { banks: list(flags, "bank"), ...pick, cache: host.stats };
        out(json, payload, () =>
          [
            ...Object.entries(pick).map(([k, names]) => `${k} (${names.length}${k === "sample" && !banks.length ? "; pass --bank to load a sample bank" : ""}):\n  ${names.join(" ") || "(none)"}`),
            ...(type ? [] : ["", `sample bank presets: ${Object.keys(BANK_PRESETS).join(", ")} (omnisynth sounds --type banks for licenses)`]),
          ].join("\n"),
        );
      } finally {
        await host.close();
      }
      return 0;
    }
    case "compose": {
      const brief = positionals.join(" ").trim();
      if (!brief) throw new ArgError('missing brief, e.g. omnisynth compose "dusty boom bap, 86 bpm" --out beat.strudel');
      const outPath = str(flags, "out");
      if (!outPath) throw new ArgError("--out is required");
      const engine = engineFlag(str(flags, "engine")) ?? "strudel";
      const seconds = num(flags, "seconds") ?? 60;
      if (!(seconds > 0 && seconds <= 3600)) throw new ArgError("--seconds must be between 0 and 3600");
      const bpm = num(flags, "bpm");
      if (bpm !== undefined) {
        const [minBpm, maxBpm] = engine === "tone" ? [40, 300] : [20, 600];
        if (!(bpm >= minBpm && bpm <= maxBpm)) throw new ArgError(`--bpm must be between ${minBpm} and ${maxBpm}`);
      }
      const maxTurns = num(flags, "max-turns");
      if (maxTurns !== undefined && !(Number.isInteger(maxTurns) && maxTurns >= 1 && maxTurns <= 40)) {
        throw new ArgError("--max-turns must be an integer between 1 and 40");
      }
      const normalize = num(flags, "normalize");
      if (normalize !== undefined && !(normalize >= -70 && normalize <= 0)) throw new ArgError("--normalize must be between -70 and 0 LUFS");
      const samples = list(flags, "samples");
      if (samples.length) {
        try {
          resolveBanks(samples);
        } catch (error) {
          throw new ArgError((error as Error).message);
        }
      }
      log(`composing with the Producer on Ditto Router (${engine})…`);
      const report = await compose({
        brief,
        engine,
        out: resolve(outPath),
        meter,
        bpm,
        key: str(flags, "key"),
        seconds,
        taste: bool(flags, "taste"),
        remember: bool(flags, "remember"),
        render: str(flags, "render") ? resolve(str(flags, "render")!) : undefined,
        normalize,
        model: str(flags, "model"),
        maxTurns,
        keepDraft: bool(flags, "keep-draft"),
        seed,
        samples,
        offline: bool(flags, "offline"),
        log,
      });
      if (!report.ok) throw new Fail(`compose failed: ${report.error}`, report);
      out(json, report, () => {
        const lines = [`wrote ${sanitizeCliText(report.out ?? "", 512)} — "${sanitizeCliText(report.title ?? "", 160)}"`, `  ${sanitizeCliText(report.notes ?? "", 800)}`, `  ${report.turns} turns, ${report.checks} checks, ${report.repairs} repairs, ${report.previews} previews · ${sanitizeCliText(report.model, 128)} via ${sanitizeCliText(report.credential, 128)} · $${report.usage.costUsd.toFixed(4)}`];
        if (report.credits?.balance != null) lines.push(`  Ditto credits before this run: ${report.credits.balance.toFixed(2)} ${sanitizeCliText(report.credits.currency, 32)}`);
        if (report.credentialWarning) lines.push(`  warning: ${sanitizeCliText(report.credentialWarning, 512)}`);
        if (report.taste) lines.push(`  taste: ${report.taste.memories} Ditto memories${report.taste.error ? ` (error: ${sanitizeCliText(report.taste.error, 512)})` : ""}`);
        const r = report.render as { output?: { path: string; durationSec: number; lufs: number; peakDb: number } } | undefined;
        if (r?.output) lines.push(`  rendered ${sanitizeCliText(r.output.path, 512)}: ${r.output.durationSec}s, ${r.output.lufs} LUFS, peak ${r.output.peakDb} dBFS`);
        if (report.analyze) lines.push(formatAnalyze(report.analyze as ReturnType<typeof analyzeFile>));
        if (report.remembered) lines.push(report.remembered.error ? `  remember failed: ${sanitizeCliText(report.remembered.error, 512)}` : `  saved to Ditto${report.remembered.id ? ` (${sanitizeCliText(report.remembered.id, 128)})` : ""}`);
        return lines.join("\n");
      });
      return 0;
    }
    case "remember": {
      const file = needFile(positionals[0], "file");
      const note = str(flags, "note");
      let facts = "";
      if (file.endsWith(".strudel") || file.endsWith(".js") || file.endsWith(".omnisynth") || file.endsWith(".omnisynth.json")) {
        const input = loadInput(file);
        facts =
          input.kind === "tone"
            ? sanitizeCliText(
                `Tone song, ${String(input.song.bpm)} BPM, ${Array.isArray(input.song.timeSignature) ? input.song.timeSignature.join("/") : ""}, key ${String(input.song.key ?? "")} ${String(input.song.scale ?? "")}`,
                256,
              )
            : `Strudel code (${sanitizeCliText(input.code.split("\n")[0].replace(/^\/\/\s*/, ""), 80)})`;
      } else {
        const a = analyzeFile(file);
        facts = `${a.durationSec}s, ${a.bpm === null ? "tempo unavailable" : `≈${a.bpm} BPM`}, ${a.lufs} LUFS`;
      }
      const content = `Made with OmniSynth: ${basename(file)} (${facts}).${note ? ` ${note}` : ""}`;
      const saved = await saveMemory(content, { sourceContext: basename(file) });
      out(json, { ok: true, content, ...saved }, () => `saved to Ditto${saved.id ? ` (${sanitizeCliText(saved.id, 128)})` : ""}: ${sanitizeCliText(content, 1024)}`);
      return 0;
    }
    case "midi": {
      const file = needFile(positionals[0], "input file");
      const outPath = str(flags, "out");
      if (!outPath) throw new ArgError("--out is required");
      const input = loadInput(file, "tone");
      if (input.kind !== "tone") throw new ArgError("MIDI export needs an OmniSynth song; Strudel code cannot be written as MIDI");
      const { song } = input;
      // Sounds and live FX chains do not matter for MIDI; skip FX budgets while keeping structural validation.
      // Older projects also list built-in sounds as custom ones.
      const checked = validateSong(
        { ...song, customPatches: [] },
        Array.isArray(song.tracks) ? song.tracks.map((track) => track?.instrument) : [],
        { skipFxBudget: true },
      );
      if (!checked.ok || checked.lengthSec <= 0) throw new Fail(checked.errors[0] ?? "The song is empty", checked);
      const bytes = songToMidi({ ...song, sections: song.sections ?? [], arrangement: song.arrangement ?? [], timeSignature: song.timeSignature ?? [4, 4] });
      writeOutputFileAtomic(resolve(outPath), bytes);
      const warning = pitchResolver(String(song.key ?? "C"), String(song.scale ?? "minor"), parseTuning(song.tuning)).standard
        ? undefined
        : "MIDI keeps the note names only; set the same tuning in the program that opens this file";
      out(json, { ok: true, path: resolve(outPath), tracks: song.tracks.length, bytes: bytes.length, ...(warning ? { warning } : {}) }, () => `${sanitizeCliText(resolve(outPath), 512)} · ${song.tracks.length} tracks${warning ? `\n  warning: ${warning}` : ""}`);
      return 0;
    }
    case "doctor": {
      const r = doctorReport(VERSION);
      out(json, r, () => formatDoctor(r));
      return r.ok ? 0 : 1;
    }
    case "setup": {
      const customChromium = resolveSafeChromiumPath(process.env.OMNISYNTH_CHROMIUM);
      if (inElectronMain() || customChromium) {
        out(json, { ok: true, downloaded: false }, () => "nothing to set up: this install renders with " + (customChromium ? "OMNISYNTH_CHROMIUM" : "the OmniSynth app's built-in Chromium"));
        return 0;
      }
      const before = playwrightChromium();
      if (before.installed && !bool(flags, "force")) {
        out(json, { ok: true, downloaded: false, path: before.dir }, () => `headless Chromium already installed at ${before.dir}`);
        return 0;
      }
      installPlaywrightChromium(log);
      const after = playwrightChromium();
      if (!after.installed) throw new Fail("Chromium download did not complete");
      out(json, { ok: true, downloaded: true, path: after.dir }, () => `headless Chromium installed at ${after.dir}`);
      return 0;
    }
    case "status": {
      const s = await bridgeStatus();
      out(json, s, () => (s.running ? `OmniSynth ${s.version} running · bridge 127.0.0.1:${s.port} · pid ${s.pid}${s.health?.song ? ` · song ${JSON.stringify(s.health.song)}` : ""}` : `${s.error}${s.installedApp ? ` Installed at ${s.installedApp}.` : " Not installed in /Applications."}`));
      return s.running ? 0 : 1;
    }
    case "tools": {
      const tools = await bridgeTools();
      out(json, tools, () => tools.map((t) => `${t.name.padEnd(28)} ${(t.description ?? "").split("\n")[0].slice(0, 110)}`).join("\n"));
      return 0;
    }
    case "call": {
      const name = positionals[0];
      if (!name) throw new ArgError("missing tool name (see omnisynth tools)");
      let args: Record<string, unknown> = {};
      const raw = str(flags, "args");
      if (raw) {
        try {
          args = JSON.parse(raw) as Record<string, unknown>;
        } catch (error) {
          throw new ArgError(`--args is not valid JSON: ${(error as Error).message}`);
        }
        if (typeof args !== "object" || Array.isArray(args) || !args) throw new ArgError("--args must be a JSON object");
      }
      const r = await bridgeCall(name, args);
      if (!r.ok) throw new Fail(`${name} failed: ${r.error}`, r);
      out(json, r, () => sanitizeCliBlock(typeof r.result === "string" ? r.result : JSON.stringify(r.result, null, 2)));
      return 0;
    }
    case "fx": {
      if (positionals[0] === "types" && positionals.length === 1) {
        out(json, FX_TYPES, formatFxTypes);
        return 0;
      }
      const { tool, args } = fxCall(positionals, list(flags, "set"), num(flags, "at"));
      const r = await bridgeCall(tool, args);
      if (!r.ok) throw new Fail(`fx failed: ${r.error}`, r);
      const text = String(r.result);
      if (tool === "edit_fx") out(json, r, () => sanitizeCliBlock(text));
      else {
        const chain = JSON.parse(text) as Parameters<typeof formatFx>[0];
        out(json, chain, () => formatFx(chain));
      }
      return 0;
    }
    case "state": {
      const s = await bridgeState();
      out(json, s, () => JSON.stringify(s, null, 2));
      return 0;
    }
    case "generate": {
      const prompt = positionals.join(" ").trim();
      if (!prompt) throw new ArgError("missing prompt");
      const mode = str(flags, "mode") ?? "new";
      if (mode !== "new" && mode !== "iterate") throw new ArgError("--mode must be new or iterate");
      const attachments = list(flags, "attach").map((p) => needFile(p, "attachment"));
      log("sending the job to the running app…");
      const r = await bridgeGenerate(prompt, { attachments, mode, wait: flags.wait !== false });
      if (!r.ok) throw new Fail(`generate failed: ${r.error}`, r);
      out(json, r, () => (r.accepted ? "accepted (running in the app)" : sanitizeCliBlock(String(r.summary ?? "done"))));
      return 0;
    }
  }
  return 0;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const json = argv.slice(0, argv.indexOf("--") === -1 ? argv.length : argv.indexOf("--")).reduce((enabled, arg) => arg === "--json" ? true : arg === "--no-json" ? false : /^--json=(true|1|yes)$/i.test(arg) ? true : /^--json=(false|0|no)$/i.test(arg) ? false : enabled, false);
  try {
    return await run(argv);
  } catch (error) {
    const usage = error instanceof ArgError;
    const message = redactSecrets(String((error as Error)?.message ?? error ?? "unknown error"));
    const safeStderr = (v: unknown) =>
      redactSecrets(String(v ?? ""))
        .replace(/\r\n?|[\u2028\u2029]/g, "\n")
        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
    const safeStderrLine = (v: unknown) => sanitizeCliText(redactSecrets(String(v ?? "")));
    if (json) {
      const safeDetail =
        error instanceof Fail && error.payload && typeof error.payload === "object"
          ? redactSecretsDeep(error.payload)
          : undefined;
      process.stdout.write(safeJsonStringify({ ok: false, error: message, ...(safeDetail !== undefined ? { detail: safeDetail } : {}) }) + "\n");
    }
    process.stderr.write(`omnisynth: ${safeStderr(message)}\n${usage ? "Run `omnisynth --help` or `omnisynth <command> --help`.\n" : ""}`);
    const detail = error instanceof Fail ? (error.payload as { errors?: unknown; logs?: unknown } | undefined) : undefined;
    if (!json && detail) {
      const errors = Array.isArray(detail.errors) ? detail.errors.slice(1) : [];
      for (const e of errors) process.stderr.write(`  error: ${safeStderrLine(e)}\n`);
      for (const l of Array.isArray(detail.logs) ? detail.logs.slice(0, 10) : []) process.stderr.write(`  log: ${safeStderrLine(l)}\n`);
    }
    return usage ? 2 : 1;
  }
}

/**
 * Run the CLI and exit. Waits for stdout and stderr to flush (piped output is
 * asynchronous in Node) and then exits explicitly, so neither truncated
 * output nor a lingering Chromium handle can affect the result.
 */
export async function runAndExit(argv = process.argv.slice(2)): Promise<never> {
  const code = await main(argv);
  const drain = (stream: NodeJS.WriteStream) => new Promise<void>((resolve) => (stream.writableLength ? stream.write("", () => resolve()) : resolve()));
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all([drain(process.stdout), drain(process.stderr)]), new Promise((r) => (drainTimer = setTimeout(r, 5000)))]);
  clearTimeout(drainTimer);
  // Inside the app's Electron, exit through Electron (it tears down renderers and
  // the GPU process in order). Nothing may be left to call into JS while it does:
  // a keep-alive fetch socket's idle timer firing during teardown aborts V8
  // ("Invoke in DisallowJavascriptExecutionScope", issue #24). Destroy the fetch
  // connection pool first, and yield once so its close callbacks run.
  if (inElectronMain()) {
    const pool = (globalThis as Record<symbol, { destroy?: () => Promise<void> } | undefined>)[Symbol.for("undici.globalDispatcher.1")];
    await pool?.destroy?.().catch(() => {});
    await new Promise((r) => setImmediate(r));
    const { app } = await import("electron");
    app.exit(code);
    return new Promise<never>(() => {});
  }
  process.exit(code);
}
