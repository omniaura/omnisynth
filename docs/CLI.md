# OmniSynth CLI

The [semantic release workflow](MACOS_RELEASE.md) stamps the desktop app and CLI together.
Use the published tag for the shipped version. CI owns version changes.

`omnisynth` is the agent-facing command line for OmniSynth. It renders
Strudel code and OmniSynth songs to WAV without the app, checks code in a
fraction of a second, measures audio, lists every sound it can call, composes
tracks with the Producer on Ditto Router credits, and drives the desktop app
through its local bridge when the app is running.

Everything is non-interactive. Every command takes `--json` (machine-readable
stdout) and `--quiet` (no progress on stderr). Exit codes: `0` success, `1`
failure (render/check errors, silent audio from `analyze`, app not running for
`status`), `2` usage error. With `--json`, failures print
`{ "ok": false, "error": "…", "detail": {…} }` on stdout.

- [Install and run](#install-and-run)
- [Commands](#commands)
- [Tempo, cycles and meters](#tempo-cycles-and-meters)
- [Scales and tuning](#scales-and-tuning)
- [Sounds, sample banks and the offline cache](#sounds-sample-banks-and-the-offline-cache)
- [Rendering details](#rendering-details)
- [Agentic mixing](#agentic-mixing)
- [Ditto integration](#ditto-integration)
- [Strudel cookbook](#strudel-cookbook)
- [Tests](#tests)
- [Limitations](#limitations)

## Install and run

Four ways to get `omnisynth`, all the same program:

| Install | Runs on | Renders with |
|---|---|---|
| **OmniSynth.app** (menu: *Install 'omnisynth' Command in PATH…*) | the app's own Electron; no Node, Bun or download | the app's built-in Chromium, in a hidden window |
| **OmniSynth for Windows** (Help menu: *Install 'omnisynth' Command in PATH…*) | the app's own Electron; no Node, Bun or download | the app's built-in Chromium, in a hidden window |
| **Homebrew**: `brew install omniaura/tap/omnisynth` | Homebrew's Node | Playwright's headless Chromium, downloaded on first render (`omnisynth setup`) |
| **Checkout** (after `bun install`): `bun cli/omnisynth.mjs` or `node cli/omnisynth.mjs` (Node >= 22 strips the TypeScript) | Bun or Node | Playwright's headless Chromium (`omnisynth setup`) |

`omnisynth doctor` prints which runtime and renderer are in use, where the
render page and sample cache live, and anything missing (`--json` for agents).
The app's launcher is `OmniSynth.app/Contents/Resources/bin/omnisynth`; the menu
item symlinks it into `/usr/local/bin` (or `~/.local/bin` when that is not
writable) and tells you if the directory is not on your PATH. Symlink it
yourself if you prefer; the launcher follows the link back to the app.

On Windows the launchers are in
`%LOCALAPPDATA%\Programs\omnisynth\resources\bin`: `omnisynth.cmd` for cmd and
PowerShell, `omnisynth` for Git Bash. The menu item adds that folder to your
user PATH, and uninstalling removes it. Open a new terminal afterwards. The app's
CLI finds ffmpeg when winget, Chocolatey or Scoop installed it, or in
`C:\Program Files\ffmpeg\bin`.

Without the app, rendering needs a headless Chromium: the first render (or
`omnisynth setup`) downloads Playwright's build (about 90 MB) into
`~/Library/Caches/ms-playwright` (`%LOCALAPPDATA%\ms-playwright` on Windows). `--offline` and
`OMNISYNTH_NO_BROWSER_DOWNLOAD=1` never download it; `OMNISYNTH_CHROMIUM`
points at any Chrome/Chromium binary instead. In a checkout the first command
builds the headless render page (`cli/render-page/` → `dist-cli/render-page/`)
with Vite and rebuilds it when its sources change; installed copies ship it
prebuilt.

`node scripts/build-cli.mjs` precompiles the CLI to one ESM file plus the
render page (`dist-cli/pkg`, what the app bundles); `--tarball` also writes
`release/omnisynth-cli-<version>.tar.gz` (what Homebrew installs, with
`playwright-core` vendored). See [packaging/homebrew](../packaging/homebrew/README.md).

## Commands

| Command | What it does |
| --- | --- |
| `render <file> --out track.wav` | Render a `.strudel`/`.js` file or an `.omnisynth.json` song to WAV |
| `check <file>` | Evaluate without rendering: errors, unknown sounds, onsets per cycle (Strudel) or structure and section timeline (Tone) |
| `analyze <audio>` | Duration, peak, integrated LUFS, RMS, tempo and key estimates with confidence, brightness, energy over time (WAV, or anything ffmpeg reads: mp4, m4a, mp3, flac…) |
| `normalize <audio> --out x.wav` | Loudness-normalize an existing file (BS.1770 LUFS target + limiter) |
| `mixcheck <mix.wav>` | Mix analysis as text: band energy per bar, stem masking, flams, kick/bass, loudness/LRA/true peak, stereo/mono, harshness/mud, phone translation, prioritized Strudel fixes, optional spectrogram PNG ([Agentic mixing](#agentic-mixing)) |
| `phone <audio> --out p.wav` | Render a phone/laptop speaker simulation |
| `master <song\|audio> --out m.wav` | Master a whole song, with changes asked in plain words ([mastering a song](#mastering-a-song)), or deterministic mastering for phones and headphones, with mixcheck before/after and optional mastered stems |
| `listen <audio>` | A listening model's timestamped critique and scores (on Ditto Router credits; Gemini API key as a fallback) |
| `describe <audio>` | Tempo, key, sections and instrument families per section, no model |
| `scales` | Every scale and tuning, with intervals and cents ([Scales and tuning](#scales-and-tuning)) |
| `tuning [song]` | Cents and Hz of a scale in a tuning, or retune a song file |
| `sounds` | Synths, General MIDI soundfonts, sample-bank sounds, Tone instruments, effects, bank presets |
| `compose "<brief>" --out song.strudel` | The Producer writes, checks, repairs (and optionally renders) a track on Ditto Router credits |
| `remember <file>` | Save a track you made to your Ditto memories |
| `status` | Is the desktop app running? Bridge port, version, current song |
| `tools` | The running app's DAW tool catalog |
| `call <tool> --args '{…}'` | Run one DAW tool in the running app |
| `fx` | Show or change a track's or the master's effects chain in the running app |
| `state` | The running app's compact song state |
| `generate "<prompt>"` | Run the in-app Producer on a prompt |

### render

```
omnisynth render <file.strudel|.js|.omnisynth.json> --out track.wav [flags]
```

| Flag | Meaning |
| --- | --- |
| `--out FILE` | Output WAV (required) |
| `--seconds N` | Length in seconds. Strudel default: 8 cycles. Tone default: one pass through the arrangement (8 bars if there is none) |
| `--cycles N` | Length in Strudel cycles (one cycle = one bar). Strudel only |
| `--bpm N` | Quarter-note BPM. Strudel: overrides `setcpm`/`setcps` in the code using `--meter` (default 4/4). Tone: sets the song tempo and scales every section tempo by the same ratio, so tempo changes are kept |
| `--cps N` | Strudel cycles per second; overrides the code and `--bpm` |
| `--meter B/U` | e.g. `7/8`. Strudel: used to turn `--bpm` into cps. Tone: replaces the song's default meter (sections with their own meter keep it) |
| `--sample-rate N` | Hz, default 48000 |
| `--bit-depth 16\|24\|32` | 16 (default) and 24 are PCM, 32 is IEEE float |
| `--fade-in S` / `--fade-out S` | Sine fades, applied before normalization |
| `--tail S` | Extra seconds after the last onset so reverb and delay tails ring out |
| `--normalize LUFS` | Normalize integrated loudness (ITU-R BS.1770-4, K-weighted, gated) to the target, then peak-limit; see [Loudness](#loudness) |
| `--ceiling dBTP` | Measured true-peak ceiling with `--normalize`, default -1 |
| `--stems` | Also write one WAV per Strudel orbit: `track.orbit1.wav`, `track.orbit2.wav`, …. Each orbit renders separately with the same voices and random streams, ducking from other orbits still applied, and the mix's exact per-sample gain (normalize + limiter), so the stems sum to the pre-master mix within quantization error. A voice limit or dropped notes keep the full render and can prevent a match. Stems from an earlier render that this one did not produce are removed, and `track.stems.json` lists what was written (mixcheck reads it). A stem that peaks above full scale on its own is written as 32-bit float instead of clipping
| `--mix FILE` | Post-render mix chain: per-orbit and master EQ, exciter, saturation, compression, mono-below, width ([render mix chain](#the-render-mix-chain---mix-mix---mono-below)); an `@mix` comment in the file works too |
| `--mono-below HZ` | Make the mix mono below this frequency before `--normalize` |
| `--strict` | Exit 1 when any note was dropped or any sample failed to load (the WAV is still written) |
| `--start S` / `--from-cycle N` | Render a range starting at S seconds / cycle N. Up to 4 s of pre-roll is rendered and dropped so notes and tails that began earlier carry in. Tone songs render from the top and are trimmed |
| `--max-polyphony N` | Strudel voice limit (the oldest sounding voice fades out over 0.25 s). Default unlimited offline; `setMaxPolyphony(n)` in the code works too |
| `--timeout S` | Abort a render that takes longer than S seconds (default 300 + 6× the audio length); a render never hangs |
| `--engine tone\|strudel` | For song files: which engine to render (default: the song's selected engine) |
| `--key`, `--scale`, `--tuning`, `--edo`, `--cents`, `--a4` | Tone songs: use another key, scale or tuning for this render ([Scales and tuning](#scales-and-tuning)) |
| `--samples BANK` | Load a sample bank preset or URL first (repeatable, or comma-separated) |
| `--seed N` | Seed for `Math.random` (noise, reverb impulses, Tone/OmniSynth randomness). Default 0 |
| `--offline` | Never touch the network; only cached assets |
| `--analyze` | Append the `analyze` report of the output |
| `--mix-notes` | List what to fix in the mix (loudness, top end, width, mud, sub-audio rumble) and, for Tone songs, how each part sits. With `--json` they are under `mixNotes`. The app's producer runs the same check before it finishes a new song |

Inputs:

- **Strudel** (`.strudel`, `.js`, anything not JSON): upstream Strudel 1.3 code,
  exactly what the app's Strudel engine runs. `setcpm`/`setcps`, `samples()`,
  `$:` labels, `hush`, `all`/`each` work. Visual functions (`pianoroll`,
  `scope`, …) are accepted and ignored.
- **OmniSynth song** (`.omnisynth.json`): rendered by the real Tone engine
  (`src/engine/engine.ts`) with its sections, per-section meter and tempo,
  arrangement, patches, FX, modulation and evolution. If the project file
  carries Strudel code (`strudel.code`) and Strudel was the selected engine, the
  Strudel code is rendered instead; `--engine` picks explicitly.

```sh
omnisynth render beat.strudel --out beat.wav --cycles 16 --tail 2 --fade-out 3 --normalize -14
omnisynth render songs/fractal-syncopation-engine.omnisynth.json --out fractal.wav --seconds 60
omnisynth render groove.strudel --out groove.wav --bpm 112 --meter 7/8 --cycles 24 --stems
```

### check

```
omnisynth check <file> [--cycles 8] [--bpm N --meter B/U | --cps N] [--samples BANK] [--json]
```

Strudel: evaluates the code, loads the banks it names, queries `--cycles`
cycles, and reports evaluation errors, every sound name that is not loaded,
tempo, onsets per cycle, the sounds used (with their type) and orbits. It also
warns about things that evaluate but play nothing or break at render time:

- chord symbols the voicing dictionary does not know (`Cmaj7`, `B7sus4`,
  `C9sus4`, `G7sus2` …), even when other layers keep the bar busy; see the
  spellings list in the cookbook;
- `stack()` layers or `arrange()` sections that produce no events in any
  checked cycle;
- note values that are not notes, including `not a note: "object"` (a pattern
  ended up inside a note, usually from string concatenation or `note(note(…))`);
- soundfont notes whose zone does not decode in the chosen font (for example
  `gm_vibraphone` from D6 up); render plays them from the next font variant;
- mini-notation parse errors get a hint: double quotes and backticks are
  mini-notation in Strudel, use single quotes for plain JS strings.

The bpm in the report uses the meter from `--meter`, `setMeter(11, 8)` /
`setMeter("11/8")` in the code, or a `// @meter 11/8` comment; without one it
is the 4/4 equivalent. Tone songs: validates structure
and instrument names and prints the section timeline (start, bars, meter,
tempo). Typical runtime is 0.3–1 s, so call it on every draft.

```json
{ "ok": true, "cps": 0.5333, "secondsPerCycle": 1.875, "eventsPerCycle": [29, 30, 29, 30],
  "sounds": { "gm_epiano1": { "events": 120, "type": "soundfont" } }, "orbits": [1], "warnings": [] }
```

### analyze

```
omnisynth analyze <audio> [--window 2] [--json]
```

Reads WAV directly and anything else through `ffmpeg` (first audio stream;
`OMNISYNTH_FFMPEG` overrides the binary). Reports duration, sample rate, peak
(dBFS), integrated loudness (LUFS, BS.1770-4), RMS, clipped fraction,
leading/trailing silence, tempo, key, brightness (spectral centroid), bass
share and energy per window (RMS, peak and 0–1 relative energy, plus a
sparkline). Exits 1 when the file is silent.

WAVs in PCM or IEEE float (including WAVE_FORMAT_EXTENSIBLE) decode directly;
everything else (A-law, µ-law, ADPCM, mp3, m4a, mp4, flac, …) goes through
`ffmpeg`, resampled to 48 kHz stereo for analysis. To bound memory, analyze
looks at most at the first hour (`OMNISYNTH_ANALYZE_MAX_SECONDS`) and about
1.5 GiB of decoded float audio. `analyzedSeconds` and `truncated` in the report
come from the samples actually decoded (ffmpeg is asked for one frame past the
limit), never from container metadata.

- **Tempo** (`bpm`, `bpmConfidence`, `bpmAlternative`): spectral-flux onsets,
  autocorrelation and a comb score over 1–4 beat periods with a tempo prior
  centered at 100 bpm, refined to 0.1 bpm. Swung material reads correctly
  (72–94 bpm hip hop with `swingBy` in tests); fast tempos can fold to half
  (140 → 70). Below 0.15 confidence, treat it as a guess and look at the
  alternative. Clips under 4 s report `bpm` and `bpmAlternative` as `null`.
- **Key** (`key`, `keyConfidence`, `keyAlternatives`): energy chroma correlated
  with Krumhansl-Kessler profiles plus a bass-tonic bonus. Diatonic material
  reads correctly; modal music (dorian, mixolydian) often reports the parallel
  or relative key, and confidence is low when it is ambiguous. Clips under 1 s
  report `key` as `null`.

### normalize

```
omnisynth normalize <audio> --out out.wav [--lufs -14] [--ceiling -1] [--fade-in S] [--fade-out S] [--bit-depth 24] [--json]
```

Normalizes an existing file (WAV, or anything ffmpeg reads) exactly as
`render --normalize` does, writing WAV (24-bit by default). Pass the input path
as `--out` to overwrite it. It never writes a prefix: it decodes the whole file
at its own sample rate and refuses, with a hint to split it first, when the
decoded float32 audio (frames × channels × 4 bytes, as actually produced) is
over about 1.5 GiB.

### sounds

```
omnisynth sounds [--bank BANK]... [--type synth|soundfont|sample|tone|older|effects|banks] [--filter TEXT] [--json]
```

Lists Strudel synths (`sine`, `sawtooth`, `supersaw`, `sbd`, `white`, `crackle`, …),
the 125 General MIDI soundfont instruments (`gm_epiano1`, `gm_acoustic_bass`, …),
sample names in the banks you pass (with the number of variants, e.g.
`gretsch(24)`, usable as `s("gretsch:13")` or `.n(13)`), the Tone engine's
instrument ids and effect types. `tone` starts with the `studio-*` and `real-*`
sounds, the same list Producer and the desktop menu offer first
(`omnisynth sounds --type tone --filter studio-`). `older` lists the ids kept only
so saved songs sound the same. `--type banks` prints the bank presets and
their licenses.

### compose

```
omnisynth compose "<brief>" --out song.strudel [--engine strudel|tone] [--meter 7/8] [--bpm 112]
  [--key "D dorian"] [--seconds 90] [--taste] [--remember] [--render track.wav] [--normalize -14]
  [--model ID] [--max-turns 16] [--samples BANK] [--seed N] [--json]
```

See [Ditto integration](#ditto-integration).

### remember

```
omnisynth remember <file> [--note "intro music for the onboarding video"] [--json]
```

Saves a short memory about a WAV, Strudel file or song to Ditto with
`heyditto save --source omnisynth --source-context <file name>`.

### Bridge commands (desktop app running)

```
omnisynth status [--json]
omnisynth tools [--json]
omnisynth call <tool> --args '{"bpm": 112}' [--json]
omnisynth state [--json]
omnisynth generate "<prompt>" [--attach file]... [--mode new|iterate] [--no-wait] [--json]
```

These read the bridge discovery file described in
[DITTO_DESKTOP.md](DITTO_DESKTOP.md) (`~/Library/Application Support/OmniSynth/bridge.json`
on macOS, `%APPDATA%\OmniSynth\bridge.json` on Windows,
`$XDG_CONFIG_HOME/omnisynth/bridge.json` on Linux; `OMNISYNTH_QA_USER_DATA_DIR`
overrides), check `GET /health`, and call `GET /tools`, `POST /tools/:name`,
`GET /state` and `POST /generate` with the per-launch bearer token. The token is
never printed. `status` exits 1 when the app is not running and says whether a
stale discovery file was found.

```sh
omnisynth status --json
omnisynth call set_bpm --args '{"bpm": 112}'
omnisynth call play
omnisynth call pause                                    # keeps the playhead; stop goes back to the start
omnisynth call seek --args '{"bar": 9}'                 # or {"bar": 9, "beat": 3}, or {"by_bars": -1}
omnisynth call set_loop --args '{"on": true, "start_bar": 5, "end_bar": 8}'
omnisynth call set_metronome --args '{"on": true}'
omnisynth call set_master_volume --args '{"db": -3}'    # saved with the song and used in renders
omnisynth call duplicate_track --args '{"id": "bass"}'
omnisynth call set_key --args '{"key": "D", "scale": "maqam_bayati"}'
omnisynth call set_tuning --args '{"system": "24-edo", "a4Hz": 442}'
omnisynth call inspect_tuning
# Titles an untitled song. Add "replace": true to rename one; `omnisynth state` shows the title.
omnisynth call set_song_title --args '{"title": "Laminate Cathedral"}'
# A complete editable groove in an empty project, offline: rainy, dance, boss, sleep, drive, sunny, movie, dark
omnisynth call play_starter --args '{"prompt": "a slow rainy day, 72 bpm"}'
# Record the microphone over the song. OmniSynth asks the person at the screen first.
omnisynth call list_microphones
omnisynth call record_audio --args '{"count_in_bars": 1, "microphone": "DJI"}'
omnisynth call stop
omnisynth call update_audio_track --args '{"id": "voice", "volume": -3}'
omnisynth call evaluate_strudel --args "$(jq -Rs '{code: .}' groove.strudel)"
omnisynth generate "make the hats evolve every 2 bars" --mode iterate
```

#### Effects chains

`omnisynth fx` changes the running app's chains without stopping the music. It
makes the same edits as the producer's `edit_fx` tool and the fx button on each
track. A chain is numbered from 0, starting with the instrument's own effects.

```bash
omnisynth fx types                      # every effect, its settings and ranges (offline)
omnisynth fx bass                       # the chain, its settings and what moves them
omnisynth fx bass add delay --set delayTime=8n. --set wet=0.25
omnisynth fx bass add filter --at 0 --set frequency=900
omnisynth fx bass set 1 --set wet=0.4
omnisynth fx bass move 2 0
omnisynth fx bass bypass 1              # keeps the settings, uses no CPU; `enable 1` brings it back
omnisynth fx bass replace reverb --at 1 --set decay=4
omnisynth fx bass remove 1
omnisynth fx bass reset                 # back to the instrument's own effects; `clear` empties the chain
omnisynth fx master add compressor --set threshold=-18
```

Indexes shift after `add`, `remove` and `move`, so read the chain it prints.
To move a setting over time, use `call add_modulation` or `call automate_param`
with the path `bass.fx.1.wet`. Modulations follow their effect when it moves.

## Tempo, cycles and meters

Strudel counts time in **cycles**. The CLI (like Strudel's `setcpm(bpm/4)`
idiom) treats one cycle as one bar, and BPM always means quarter notes per
minute:

```
cps = bpm / 60 / (beats × 4 / unit)        setcpm(bpm / (beats × 4 / unit))
4/4 at 120 bpm  → cps 0.5     setcpm(120/4)
7/8 at 112 bpm  → cps 0.5333  setcpm(112/3.5)   (a 7/8 bar is 3.5 quarter notes)
5/4 at 100 bpm  → cps 0.3333  setcpm(100/5)
11/8 at 132 bpm → cps 0.4     setcpm(132/5.5)
```

Inside one cycle, the number of steps sets the subdivision: `"bd ~ sd bd ~ sd ~"`
is a 7/8 bar of eighth notes when the cycle is 3.5 quarter notes long. For
meters that change while the pulse stays fixed, make one cycle one quarter note
(`setcpm(bpm)`), slow each one-bar pattern to its length (5/4 → `.slow(5)`,
11/8 → `.slow(5.5)`, 7/8 → `.slow(3.5)`) and sequence the sections with
`arrange([cycles, pattern], …)`. See the odd-meter recipe.

`setcpm`/`setcps` in the code set the render tempo. `--bpm`/`--cps` override
them for that render only. `check` reports `cps`, `secondsPerCycle` and the
4/4-equivalent BPM.

Tone songs carry `bpm`, `timeSignature` and per-section `timeSignature`/`bpm`
overrides; the renderer uses the engine's own Transport, so odd meters (7/8,
5/4, 11/8, 13/16 …) and tempo changes between sections render exactly as the
app plays them. The section's tempo takes effect on the bar line where it
starts. `check` on a song prints the timeline.

## Scales and tuning

`omnisynth scales` lists every scale and tuning. Besides the Western modes there
are jazz fusion scales (`melodic_minor`, `lydian_dominant`, `altered`,
`half_whole_diminished`), world scales in twelve notes (`hirajoshi`, `bhairav`,
`hijaz`, `tizita` …) and microtonal scales with exact cents (`maqam_bayati`,
`pelog`, `raga_yaman_ji`, `thai_7tet` …).

```sh
omnisynth scales --filter maqam
omnisynth tuning --key D --scale maqam_bayati                       # cents and Hz of each degree
omnisynth tuning --key C --scale major --tuning just_intonation --a4 432
omnisynth tuning song.omnisynth --scale raga_yaman_ji --out yaman.omnisynth
omnisynth render song.omnisynth --key D --scale maqam_rast --a4 442 --out rast.wav
```

**Tone songs** keep ordinary note names. The tuning sets what each name sounds
like, as cents above the key: `hz = tonicHz * 2^(cents / 1200)`. The tonic keeps
its 12-TET pitch under `--a4` (415 to 466 Hz, default 440). The cents come from
the first of these that applies:

1. `--cents`, a list that starts at 0, rises and stays below 1200. Up to twelve
   pitches each take their nearest free note name.
2. The exact cents of a microtonal scale, for the notes in it. In D
   `maqam_bayati`, `E4` is 150 cents above `D4`. Choosing another system does not
   move these notes.
3. The nearest pitch of the tuning system: `12-tet`, `24-edo`, `19-edo`,
   `31-edo`, `5-edo`, `7-edo`, `just_intonation`, `22-shruti`, or `--edo N`
   (2 to 96).

An octave has twelve note names, so a song reaches at most twelve pitches per
octave at a time. In `24-edo` the names already sit on the grid; reach the
quarter tones with a maqam scale or `--cents`. Written notes on drum parts
follow the tuning too; plain hits do not.

The song file stores this in an optional `tuning` field, for example
`{"system": "custom", "edo": 17, "a4Hz": 440}`. Songs without it play as before.
MIDI files carry the note names only, and `omnisynth midi` warns about it.

**Strudel** code has two methods that give the same pitches. Both take
`tonic:scale:tuning:A4`; the last two are optional.

```js
n("0 1 2 3 4").microscale("D4:maqam_bayati").s("sawtooth")   // scale degrees
note("c4 eb4 g4").retune("C:dorian:19-edo:432").s("triangle") // note names
n("0 2 4").microscale({ tonic: 'D4', scale: 'major', cents: [0, 150, 350, 500, 700] })
```

Transpose before these methods: they set `freq`, so a later `.add(note(12))` has
no effect.

## Sounds, sample banks and the offline cache

Built in, no download: Strudel synths (`sine`, `square`, `triangle`, `sawtooth`,
`supersaw`, `pulse`, `sbd`, `white`, `pink`, `brown`, `crackle`, the `z_*`
ZZFX sounds) and the General MIDI soundfonts from `@strudel/soundfonts`
(fetched on first use, then cached).

Sample banks are the ones the strudel.cc REPL loads. Name them with
`--samples`, with a directive comment anywhere in the code, or with explicit
`samples(...)` calls:

```js
// @samples tidal-drum-machines,piano,dirt
samples('github:tidalcycles/dirt-samples')   // also works; the CLI awaits it before rendering
```

| Preset | Contents | License |
| --- | --- | --- |
| `tidal-drum-machines` | Classic drum machines from `felixroos/dough-samples` (RolandTR808, RolandTR909, LinnDrum, AkaiMPC60, …) via `.bank("RolandTR808")`, plus the strudel.cc short aliases (`tr808`, …) | No license file upstream (ritchse / geikha `tidal-drum-machines`, distributed for TidalCycles/Strudel use). Treat as unlicensed vintage drum-machine samples: fine for sketches; clear rights before commercial release |
| `piano` | Salamander Grand Piano (`s("piano")`) | CC-BY 3.0, Alexander Holm (credit required) |
| `vcsl` | Versilian Community Sample Library: orchestral, percussion, world | CC0 1.0 |
| `emusp12` | E-mu SP-12 kit (`.bank("EmuSP12")`) | No license file upstream (`felixroos/dough-samples`) |
| `dirt-lite` | The small Dirt-Samples subset strudel.cc preloads | No license file upstream (`tidalcycles/Dirt-Samples`) |
| `dirt` | Full Dirt-Samples via `github:tidalcycles/dirt-samples`: breaks (`breaks125`, `breaks165`, `amencutup`), `gretsch` jazz kit, `jazz`, `bd`, `sn`, `hh`, `crackle`… | No license file upstream; collected for TidalCycles. Some breaks are sampled records: do not assume commercial clearance |
| `mridangam` | Mridangam strokes | CC-BY-SA 4.0, Arthur Carabott; performer Harishankar V Menon |
| `uzu-drumkit` | Minimal electronic kit made for Strudel | Unlicense |
| `default` | Everything strudel.cc preloads (tidal-drum-machines, piano, dirt-lite, emusp12, vcsl, mridangam) | Union of the above |
| General MIDI soundfonts (`gm_*`) | WebAudioFont data (`felixroos/webaudiofontdata`), FluidR3 / GeneralUser GS / JCLive / Aspirin / Chaos SF2 sources | Mixed per source font: FluidR3 is MIT, GeneralUser GS has its own permissive license; check `surikov/webaudiofont` (GPL-3.0 player) and `felixroos/webaudiofontdata` before redistribution |

Any `https://…` sample map or `github:user/repo[/branch]` works too.

**Where assets may come from.** `render`, `check` and `sounds` run your own
files, which may load assets from anywhere. `compose` runs model-written code,
so its render host fetches only over https from the hosts the presets and
soundfonts use (`raw.githubusercontent.com`, `felixroos.github.io`,
`shabda.ndre.gr`, `codeberg.org`) plus hosts you pass with `--samples`.
`// @samples` directives in generated code may only name presets, and
loopback, private, link-local and IP-literal addresses are refused unless you
named them yourself. Blocked requests show up as `asset failed: … (blocked: …)`.

**Cache.** Every HTTP(S) request the render page makes (sample maps, sample
audio, soundfont data) is intercepted with Playwright route handling and served
from `~/.cache/omnisynth/samples/<host>/<sha256(url)>` (`$XDG_CACHE_HOME` and
`OMNISYNTH_CACHE_DIR` override). Misses are downloaded once and stored with a
small JSON sidecar (URL, status, content type, fetch time). After a render has
succeeded once, re-rendering the same file needs no network and produces the
same audio; `--offline` turns any cache miss into an error instead of a
download. Render reports include `cache: { hits, misses, failures }`.

## Rendering details

**Strudel.** The render page imports the same Strudel 1.3 packages as the app's
isolated Strudel frame plus `@strudel/soundfonts`, evaluates the code with the
Strudel transpiler, queries the pattern over the render span (`queryArc` with
the cycle tempo) and schedules each onset, in time order, into superdough on an
`OfflineAudioContext`. This starts from upstream `renderPatternAudio`, with
these changes:

- The buffer is returned as PCM instead of downloaded through an `<a>` tag.
- Voices are scheduled while rendering, in onset order, about 0.2 s ahead of
  the render position at fixed suspension points, instead of all before
  rendering starts. Released voices leave the graph, so render time is linear
  in length (96 s of drums renders in about 2 s).
- Superdough's voice stealing is turned off. It assumes a live clock: offline,
  once 128 notes were scheduled, every new note faded an older sample voice
  from t=0, and kicks sank 10–15 dB over long renders. `--max-polyphony` /
  `setMaxPolyphony()` apply a limit against the voices actually sounding.
- A note that fails (an undecodable soundfont zone, a bad value) is logged and
  skipped instead of stalling the render; soundfont zones that do not decode
  are first retried from the instrument's next font variant.
- Stems render each orbit in a fresh page (no audio nodes shared across
  contexts) and get the mix's gain envelope.

Output is written as stereo WAV.

**Tone songs.** The real `AudioEngine` runs on a Tone `OfflineContext` backed by
a native `OfflineAudioContext`, which stays the global Tone context for the
whole render. `importSong` + `play` run unchanged; Tone emulates its clock
offline, so Transport scheduling, sections, per-section meter/tempo,
modulation, automation and evolution happen as in the app. Reverb impulse
responses are generated before the clock runs. The engine starts its transport
50 ms in, so Tone renders begin with 50 ms of silence. Tone songs render at
roughly 2–4× real time; Strudel renders at 10–50× real time depending on voice
count and per-voice effects, linear in length.

**Determinism.** `Math.random` is replaced with a seeded generator (`--seed`)
before any page script runs and in every AudioWorklet scope; every render runs
in a fresh page; reverb impulse responses must be ready before rendering; and
the `ended` handlers that superdough and Tone use to release voices are queued
and applied at fixed suspension points of the offline render instead of
whenever the main thread gets to them. Same input + same seed + same cached
assets therefore give the same audio. One residue remains: Chromium sums the
inputs of a node in an internal order that changes between processes, so where
three or more voices overlap at one node a few samples can differ in the last
float bits (at most 1 LSB at 16-bit, i.e. below -90 dBFS). The smoke tests
assert this bound, and `scripts/cli-parity.mjs` asserts it between the
installed CLI and the checkout: it unpacks the Homebrew tarball outside the
checkout, runs it with `PATH=/usr/bin:/bin` (no Bun or Node on PATH), checks,
renders and analyzes `cli/test/fixtures/parity.strudel`, renders the same file
from the checkout, and compares the 16-bit PCM sample by sample. Both runs use
the same Chromium (the Playwright cache, `PLAYWRIGHT_BROWSERS_PATH` or
`OMNISYNTH_CHROMIUM`).

### Loudness

`--normalize LUFS` is integrated-loudness normalization, not peak or RMS
normalization: it measures BS.1770-4 loudness (K-weighting, 400 ms blocks with
75 % overlap, -70 LUFS absolute gate, -10 LU relative gate), applies the gain
to reach the target, then runs a deterministic stereo-linked look-ahead peak
limiter (5 ms look-ahead, 60 ms release). Up to three passes use measurements
rounded to 0.01 LU. Finally the same 4× true-peak meter as `mixcheck` measures
intersample peaks. If needed, a linked gain trim brings the mix below
`--ceiling` (default −1 dBTP) with 0.05 dB of margin. This can leave the
output quieter than the target. Stems receive the same trim.

The report separates makeup gain, deepest limiter reduction, final
`truePeakTrimDb`, sample peak and `outputTruePeakDb` before WAV quantization.
Use `mixcheck` on the saved file to check the encoded result. The meter
samples fewer positions on sustained dense signals. If limiter reduction
exceeds 6 dB, try lowering the loudest layer before increasing the target.

## Agentic mixing

Use listening comparisons alongside measurements with bar numbers and Strudel-phrased fixes
(`mixcheck`), what a phone speaker does to the mix (`phone`), a deterministic
mastering chain that reports what it changed (`master`), a listening model's
critique with timestamps (`listen`), and a plain summary of what is where
(`describe`).

### The loop

```sh
omnisynth render song.strudel --out mix/track.wav --stems                     # one WAV per orbit + mix/track.stems.json
omnisynth mixcheck mix/track.wav --stems mix --cps 0.38 --target both --png mix/spec.png
#   → fix what it lists, in Strudel (hpf/lpf, gains, rests, octaves) or in the file's @mix chain
omnisynth render song.strudel --out mix/track.wav --stems                     # again, until the [high] items are gone
omnisynth master mix/track.wav --out final.wav --target balanced --stems-in mix --stems-out mix/mastered
omnisynth listen final.wav --brief "what it should be" --with-phone           # ears: timestamps + scores
```

`mixcheck --target both` scores the mix for headphones and for a phone at
once. `master --target balanced` (the default) must translate to both: it
prints `mixcheck` before and after and warns when the headphones score drops.
`listen --with-phone` sends the phone simulation as a second clip, so the
model says what disappears on a phone.

### mixcheck

```
omnisynth mixcheck <mix.wav> [--stems dir|file|label=file]… [--label orbit2=rhodes] [--role kick=drums]
                   [--bpm N --meter 4/4 | --cps N] [--offset S] [--target phone|headphones|both]
                   [--profile iphone|android-small|laptop] [--exclude STEM|FILE]… [--voice F] [--sfx F]
                   [--allow-ratchets] [--png out.png] [--fail-on SCORE] [--verbose] [--json]
```

Text output is written for an LLM: a prioritized fix list first, then the
measurements. Each finding carries its severity and its source, `[mix]`
(measured on the full mix) or `[stems: a, b]` (a per-part diagnosis), plus
concrete fixes:

```
 2. [high] [stems: rhodes, piano+choir] bars 29–32 (cycles 28–31, 1:13.7–1:24.3): rhodes (keys/pad) and
    piano+choir (keys/pad) overlap 36% in 140 Hz–1.8 kHz (piano+choir is louder, rhodes gets masked)
      → split the range: .lpf(500) on rhodes and .hpf(500) on piano+choir, or move rhodes up an octave
```

With `--bpm`/`--meter` or `--cps` everything is per bar: "bar N" is Strudel
cycle N-1, and both are printed. Without a tempo, windows are 2 s (`--window`).

What it measures:

| Area | How |
| --- | --- |
| Band energy over time | STFT (4096 points at 48 kHz) summed into sub <60, low 60–250, low-mid 250–500, mid 500–2k, presence 2–5k and air 5k+ Hz, per bar or window (dB table with `--verbose`, sparklines always) |
| Kick vs bass | 35–160 Hz envelope: how far each kick rises over the sustained low end (want ≥ 6 dB). With stems, how often the bass stem is within 6 dB of each kick |
| Masking (stems) | Per pair of stems, per third octave, per frame: overlap = Dice score of the two amplitudes (100% = same level in the same bands at the same time; 6 dB apart = 67%; a pad under stabs ≈ 35–45%). Runs of bars at ≥ 33% become findings with the shared range, e.g. "350 Hz–2.5 kHz" |
| Flams and doubled transients | 1 ms onset envelope above 1.5 kHz; a second attack 5–40 ms after the first that repeats on the same step with the same gap, bar after bar. Evenly spaced rolls (ply, ratchets) are ignored; `--allow-ratchets` or `// @intent ratchets` turns the check off. Across drum stems: onsets 5–40 ms apart, and which stem is late |
| Loudness and dynamics | BS.1770-4 integrated LUFS, 4x-oversampled true peak, EBU R128 LRA, short-term and momentary max, crest factor, PLR |
| Stereo and mono | Per band side share and L/R correlation, mono fold-down loss per band |
| Harshness, mud, tilt | Third-octave long-term spectrum against a neutral -4.5 dB/octave tilt: excess at 2–5 kHz (harsh) and 200–500 Hz (mud) |
| Phone translation | The phone profile's speaker response: energy kept per band; bass harmonic support (energy at the bass's 2nd–8th harmonics in 280 Hz–1.2 kHz vs its fundamental; ≥ -6 dB on a full mix reads on a phone); kick audibility (how far the phone mix rises in 1–4 kHz and 300 Hz–1 kHz at each kick, and with a drum stem the kick transient against the phone mix) |

**Scores.** `headphones` and `phone` are 0–100 (100 = nothing flagged),
heuristic, and computed only from `[mix]` findings: the same file gives the
same scores with or without `--stems` and for every `--target` (a phone-only
run still computes the phone score the same way). The scoring version
(`mixcheck-3`) is printed; compare scores only within one version.

**Stems.** `render --stems` writes `track.orbitN.wav` and `track.stems.json`;
`--stems <dir>` reads that manifest, so stems left over from an earlier render
are not picked up. Without a manifest every audio file in the directory except
the mix is a stem. Stem roles (drums, bass, keys/pad, lead/high, texture) are
guessed from spectral flatness, decay time and whether low hits repeat one
pitch (a kick) or move (a bass line); guesses print with `?` and `--role`
overrides them. When the stems no longer sum to the mix (mastered or
re-rendered since), mixcheck says so and the `[mix]` findings stay
authoritative.

**Soundtracks.** For a finished video mix, pass the narration and sound
effects with `--voice`/`--sfx` (or `--exclude`): they are subtracted from the
mix so speech and UI sounds are not read as music problems.

**PNG.** `--png` writes a labeled spectrogram (log frequency, band lines,
m:ss and bar ticks, the phone version underneath, and the flagged findings
on the same time axis) for a vision model.

`mixcheck` exits 0 whenever the analysis ran. `--fail-on 70` exits 1 when a
reported score is below 70 (for CI).

### phone

```
omnisynth phone <audio> --out phone.wav [--profile iphone|android-small|laptop] [--json]
```

Renders the mix as a small speaker plays it: fold-down to mono (laptop keeps
30% width), a steep Butterworth high-pass (iPhone 300 Hz 36 dB/oct,
android-small 350 Hz 48 dB/oct, laptop 180 Hz), the speaker's presence
resonance (+5 dB at 2.7 kHz on iPhone, +7 dB at 3 kHz on android-small), a
low-mid dip and top roll-off, then small-driver compression and a limiter,
level-matched to the input. The report lists, per band, the input's energy
share and how much of it the speaker keeps. `mixcheck --target phone` uses
the same profile's linear response.

### master

```
omnisynth master <audio> --out final.wav [--target balanced|phone|headphones] [--lufs -14] [--ceiling -1]
                 [--mono-below 120] [--exciter 0–2] [--preserve-dynamics] [--loudness-first]
                 [--stems-in DIR --stems-out DIR] [--bpm N --meter 4/4 | --cps N] [--no-check] [--json]
```

A deterministic chain; every decision comes from measurements and is
reported:

1. High-pass 25 Hz (35 Hz for phone), and mono below 120 Hz (the side
   channel is high-passed with a Linkwitz-Riley filter).
2. Corrective EQ: a high shelf at 4.5 kHz that moves the tilt halfway to
   neutral (±2 dB at most), a narrow mud cut at 240 Hz when 200–500 Hz is
   over neutral, and a static 3.2 kHz cut when 2–5 kHz is. `phone` adds -1.5
   dB at 2.7 kHz (the speaker's resonance) and a -3 dB shelf at 80 Hz.
3. Psychoacoustic bass exciter (balanced 0.4, phone 0.7, headphones off): the
   40–150 Hz band is normalized by an instant-attack envelope and fed through
   Chebyshev polynomials T2 and T3 (plus T4 and T5 for phone), which turn a
   sine into exactly its 2nd, 3rd… harmonics. They are kept to 280 Hz–1.2 kHz,
   delay-compensated so they line up with the bass attack, and added in
   parallel. A phone then suggests the missing fundamental. If the exciter
   would leave the bass harmonics weaker than the input's, it is topped up.
   Above about 1 the harmonics smear and muddy (mixcheck will say so).
4. 4-band compression (120 Hz / 2 kHz / 5 kHz, Linkwitz-Riley with allpass
   compensation) that only touches peaks more than 6 dB above each band's own
   2 s level, at most 3 dB (4 for phone), so a quiet intro and a loud drop keep
   their levels. The 2–5 kHz band is keyed to the mids instead: it is pulled
   down where it jumps above its usual relation to 500 Hz–2 kHz (dynamic
   de-harsh).
5. Loudness to `--lufs`, a soft clipper for transient overs (up to 4 dB, 2
   with `--preserve-dynamics`), and a true-peak limiter (4x oversampled) at
   `--ceiling`, with a 2 dB limiter budget (1 with `--preserve-dynamics`). If
   the target needs more than that, master stops short and says so;
   `--loudness-first` pushes anyway.

`--preserve-dynamics` also skips the multiband stage: use it for music whose
quiet and loud moments are the point. Master warns when the loudness range or
the section contrast (short-term loudness P95 - P10) shrinks by more than 1.5
LU / 2 dB, and when the limiter works hard.

`--stems-in DIR --stems-out DIR` writes the stems through exactly the same
processing (same EQ, multiband gain curves and per-sample loudness, clipper
and limiter gain, and the exciter's harmonics on the stem with the most
40–150 Hz energy), as 32-bit float, so they sum to the mastered mix and
`mixcheck --stems` on mastered material is consistent.

Unless `--no-check`, master runs mixcheck on the input and the output and
prints both scores, the tonal and dynamic numbers, the bass harmonics and the
findings before and after.

#### Mastering a song

```
omnisynth master song.omnisynth --out final.wav [--prompt "vocals up front"]... [--settings JSON|FILE]
                 [--voice FILE]... [--before FILE] [--plan] [--save-settings] [--model ID] [--json]
```

A song file is rendered from its parts, so a request can reach one of them. This is the
same master the app makes under **Export → Finished song**, sample for sample apart from
rounding between browsers.

- `--prompt` says how it should sound. Repeat it for feedback; each builds on the last and
  on the settings saved in the song. Words are read on this computer. `--model` lets a
  Ditto Router model read them instead and uses your credits.
- `--settings` sets it exactly: `lufs` (-24 to -8), `low` and `high` (dB), `width` (1 is
  unchanged), `dynamics` (`balanced` or `open`) and `parts`, a list of `part` (`vocals`,
  `drums`, `bass`, `music` or a part id) with `gain`, `bright` (dB) and `punch` (0 to 1).
- `--plan` shows the settings a request leads to without rendering. `--save-settings`
  keeps them in the song file, as the app does.
- `--voice` adds a 48 kHz recording from bar 1. Name it with `--voice "Lead=take.wav"`.
- `--before` also writes the unmastered song, equally loud, for a fair comparison.

`--json` reports the loudness, peak, changes, warnings, how loud the vocals are against the
music, and any words that were not understood. Finished audio takes `--prompt` too, for the
whole song only. Without `--prompt`, `--settings`, `--model` or `--plan`, finished audio
goes through the chain above exactly as before.

### listen

```
omnisynth listen <audio> [--brief "intent"] [--focus mix|arrangement|phone|all] [--compare other.wav]
                 [--with-phone] [--profile iphone] [--model gemini-4-neon] [--via auto|router|gemini]
                 [--key-file FILE] [--max-seconds 600] [--save notes.md] [--json]
```

A multimodal listening model (default Gemini 4 Neon) hears the track and
writes a producer's critique: clutter and masking, groove and flams, low end,
tone, dynamics and stereo (`--focus mix`), sections, build and density
(`arrangement`), or what survives a phone (`phone`). Every note has a
timestamp. The reply ends in a JSON block that listen parses into `scores`
(genre authenticity, mix clarity, arrangement, phone translation, overall,
1–10) and `issues` (start, end, category, instruments, note, fix).

Clip A is the track (mp3 at 128 kb/s through ffmpeg, or a 24 kHz 16-bit WAV
without ffmpeg). `--compare` adds another version as clip B, and
`--with-phone` adds the phone simulation of clip A.

Transport:

1. **Ditto Router** (the default; no Gemini key needed). It uses the same
   Ditto login and credits as `compose`, with OpenAI-format `input_audio`
   parts, model `google/gemini-4-neon` and `max_tokens` 32768. Gemini's
   reasoning counts against that limit: a 15 s clip used about 6,300
   reasoning tokens of 9,000, and small limits come back empty.
2. **The Gemini API directly**, for people without a Ditto login, or when
   Router answers `503 managed_media_unavailable` (an endpoint that cannot
   take audio). It calls `models/<model>:generateContent` with `inline_data`
   audio and `maxOutputTokens` 32768. The key comes from `--key-file` or
   `GEMINI_API_KEY`. It is read once, sent only in the `x-goog-api-key`
   header, and redacted from every message. Router authentication and other
   errors are reported rather than silently retried elsewhere.

`--via router` or `--via gemini` forces one path.

### describe

```
omnisynth describe <audio> [--json]
```

No model. Tempo and key (the `analyze` estimators), sections found from
energy and spectral novelty in 1 s windows, labeled A, B, A' when similar,
and which instrument families are present in each section: kick, snare/clap,
hats/cymbals, bass, chords/pads, lead/melody and noise/texture, estimated
from band energies, onset rates (10 ms windows so crackle does not count as
hits), spectral flatness and whether low hits repeat one pitch. Use it to
sanity-check an arrangement ("the bass is missing in B", "the drop starts at
1:13"), not as a transcription.

### The render mix chain (`--mix`, `@mix`, `--mono-below`)

Strudel has filters but no peaking or shelving EQ, multiband dynamics or a
harmonic exciter. `render` can apply them after rendering, per orbit and on
the mix, from a JSON file (`--mix mix.json`) or a comment in the Strudel file:

```js
/* @mix {
  "orbits": {
    "2": { "eq": [{ "type": "peak", "hz": 2600, "db": -3, "q": 1.2 }, { "type": "hpf", "hz": 200 }] },
    "3": { "exciter": { "from": 40, "to": 150, "amount": 0.6, "mix": 0.7 }, "monoBelow": 150 }
  },
  "master": { "monoBelow": 150, "eq": [{ "type": "lowshelf", "hz": 200, "db": -1.5 }] }
} */
```

Per orbit or `master`: `gain` (dB), `eq` (bands of `peak`, `lowshelf`,
`highshelf`, `hpf`, `lpf`, `notch` with `hz`, `db`, `q`, and `order` for
hpf/lpf), `hpf`/`lpf` shorthands, `exciter` (`from`, `to`, `amount` 0–1 for
drive toward higher harmonics, `mix` 0–2 for level against the source band,
`lo`/`hi` for where the harmonics go), `saturate` (tanh drive 0–1),
`compress` (`thresholdDb`, `ratio`, `attackMs`, `releaseMs`, `makeupDb`),
`monoBelow` (Hz) and `width` (0 = mono … 2). With orbit settings, render
renders every orbit separately, processes each, and sums them into the mix
before `--normalize`. The report lists what was applied. `--mono-below 150`
is the one-flag version for the mix.

### Phone-speaker checklist

- [ ] `mixcheck --target phone`: no `[high]` phone findings. The phone score
  is ≥ 75.
- [ ] **Bass is carried by harmonics.** Bass harmonics in 280 Hz–1.2 kHz are
  ≥ -6 dB on the mix. If not, use an `exciter` on the bass orbit (`@mix`), an
  octave-up double (`.superimpose(x => x.add(note(12)).gain(0.3).hpf(250))`),
  or `master --target balanced|phone`.
- [ ] **The kick reads.** The phone mix rises at least 4 dB in 1–4 kHz at
  each kick. If not, layer a beater click (`stack(kick, kick.s("rim").hpf(2000).lpf(5000).gain(0.15))`)
  or saturate the kick orbit.
- [ ] **Nothing harsh.** 2–5 kHz is no more than about +2 dB over neutral: the
  speaker adds +5–7 dB there. Low-pass the brightest part, or let master
  de-harsh.
- [ ] **Mono-safe.** Correlation is above 0.3, there is no mono fold-down loss
  in the mids, and the low end is mono (`--mono-below 120`, no `.jux`/`.pan`
  on bass or kick).
- [ ] **Hooks live in 300 Hz–5 kHz.** A melody below C3 vanishes on a phone.
- [ ] **True peak ≤ -1 dBTP.** Phone codecs and small-driver limiters clip
  earlier than a DAC.
- [ ] `listen --with-phone`: the model agrees that the groove and hook
  survive.

### Strudel gotchas the mixing loop surfaced

`check` warns about these:

- `"…"` and backtick strings are mini-notation patterns, not JS strings.
  `"a b".replaceAll(…)` fails with "pat.replaceAll is not a function". Use
  single quotes in helpers.
- `note("e1").add(12)` does not transpose by semitones; use `.add(note(12))`
  or `.transpose(12)`. `n(…).add(12)` adds scale steps.
- `.mask()` gates where events start: a whole-bar note that starts in an
  unmasked step plays the whole bar. Cut it first with `.struct("x*16")` or
  `.segment(16)`.
- `.shape`, `.distort` and `.crush` barely change `gm_*` soundfont voices in
  a render; use the mix chain's `exciter` or `saturate` on that orbit.
- `.nudge()` shifts samples only, and `.late`/`.early` with a continuous
  signal (`rand`, `perlin`) shift whole spans by one value offline. Use a
  stepwise pattern such as `.late("<0 0.01 0.005>")` for humanized timing.

`render --strict` exits 1 when any note was dropped (a sample failed to
download or decode, for example) and lists the dropped notes by sound.
Samples that answer 404 are cached as missing for a day
(`OMNISYNTH_NEGATIVE_CACHE_SECONDS`), so a broken sample is not re-downloaded
on every render.

## Ditto integration

`omnisynth` and the Ditto CLI (`heyditto`) work together:

**Credentials.** `compose` sends inference to Ditto Router
(`https://router.heyditto.ai/v1`, OpenAI-compatible `/chat/completions`) on your
Ditto credits. Credential order:

1. `OMNISYNTH_DITTO_KEY`: a router key, used as is.
2. Your Ditto account from `DITTO_API_KEY` or the `heyditto login` config
   (`~/.config/heyditto/cli/config.json`; `DITTO_CONFIG_DIR`/`XDG_CONFIG_HOME`
   respected), the same file the desktop app reads (`shared/ditto-cli-login.ts`,
   used by `electron/ditto.ts`). The account key is exchanged for a key on the
   app's own `omnisynth-*` inference endpoint, exactly as the app's "Create
   endpoint" does: passthrough mode, memory recall and **recording off**. The CLI
   reuses an existing `omnisynth-*` endpoint (shared with the desktop app) or
   creates one, mints a key named "OmniSynth CLI on <host>", and caches it in
   `~/.config/omnisynth/cli-endpoint.json` (mode 0600). This matters: requests
   made with the bare account key are recorded by the router into your memories,
   so compose prompts would show up in later `--taste` searches. If the exchange
   fails, `compose` stops with an error; the account key is never sent to the
   router.

Keys are never printed; error bodies are redacted. `DITTO_ROUTER_BASE` and
`DITTO_API_BASE` override the hosts. The report includes the credit balance
before the run (`GET /v1/key`, which needs an endpoint key) and the run's cost.

**compose.** The Producer runs headlessly with the app's Strudel composition
instruction (`STRUDEL_SYSTEM` in `src/agent/instructions.ts`, shared with the
in-app orchestrator) plus a CLI addendum and this document's cookbook. Its
tools are:

| Tool | Does |
| --- | --- |
| `check_strudel(code)` | the `check` command; errors and onsets per cycle come back as JSON |
| `render_preview(code, seconds ≤ 20)` | offline render + `analyze` (LUFS, peak, energy per second, BPM estimate) |
| `submit(code, title, notes)` | final answer; checked again, errors are returned for repair |

It loops (default 16 turns) until a submission passes `check`. The output file
gets a header comment (title, model, brief). With `--render`, the full track is
rendered for `--seconds` with `--normalize` (default -14 LUFS) and a short
fade-out, and the `analyze` report is included. `--engine tone` writes an
`.omnisynth.json` SongFile instead, validated with `check_song` (structure,
instrument ids, then a 2 s load into the real engine).

`--meter`, `--bpm` and `--key` become explicit instructions, including the
exact `setcpm(...)` expression for the meter.

**Taste (`--taste`).** Runs
`heyditto search "<taste queries>" "music like: <brief>" --output json --limit 5`
and folds the de-duplicated memory titles and previews into the prompt as
untrusted reference context. (heyditto 3.26 has no `--json` flag; `--output
json` is its JSON switch.)

**Remember (`--remember`, or `omnisynth remember <file>`).** Saves
`OmniSynth composed "<title>" (<engine, meter, bpm, key>) from the brief: … <notes>`
with `heyditto save --source omnisynth --source-context <file name> --output json`.
Only the file name is sent, never a path. Opt-in only.

```sh
omnisynth compose "warm 7/8 jazz fusion for a product launch video, Rhodes and fretless bass" \
  --meter 7/8 --bpm 120 --key "D dorian" --seconds 50 --taste --remember \
  --out launch.strudel --render launch.wav --json
```

## Strudel cookbook

Every recipe below is a file in `cli/recipes/` and is checked by
`cli/test/smoke/recipes.test.ts`. Render any of them with
`omnisynth render cli/recipes/<name>.strudel --out x.wav --cycles 8`.

General rules for genre results:

- **Tempo first.** `setcpm(bpm/4)` for 4/4; see the table above for odd meters.
- **Real drums come from samples.** `// @samples tidal-drum-machines` and
  `.bank("AkaiMPC60")` (boom bap), `"RolandTR808"` (trap, electro),
  `"RolandTR909"` (house/techno), `"LinnDrum"` (80s); `// @samples dirt` for
  `breaks125`/`breaks165`/`amencutup` breaks, the `gretsch` jazz kit
  (`gretsch:13` kick, `:20` snare, `:21` ghost, `:19` ride, `:4` closed hat,
  `:10` foot hat) and `crackle`. `omnisynth sounds --bank <preset>` lists names.
- **Harmony.** `chord("<Dm9 G13 C^9>").voicing()` voice-leads chord symbols
  in iReal notation; see [chord spellings](#chord-spellings) below.
  `n("0 2 4").chord(...).mode("root:d2").voicing()` picks chord tones for bass.
  `n("0 2 4 6").scale("D3:dorian")` writes scale degrees.
- **Keys.** `s("gm_epiano1")` (Rhodes), `gm_epiano2` (DX), `piano` (Salamander,
  needs `piano` bank), `gm_vibraphone`, `gm_drawbar_organ`, `gm_string_ensemble_1`.
  **Bass:** `gm_acoustic_bass` (upright), `gm_electric_bass_finger`,
  `gm_fretless_bass`, `gm_synth_bass_1`, or `s("sine")` sub.
- **Groove.** `.swingBy(1/6, 4)` swings 16ths (try 1/8–1/5), `.degradeBy(0.1)`
  and `.sometimesBy(0.2, x => x.ply(2))` humanize, `.gain("[0.5 0.3]*4")`
  accents.
- **Structure.** `arrange([bars, pattern], …)` for sections, `"<a b c>"` to
  alternate per cycle, `.mask("<1 0 1 1>")` to drop layers, `.every(4, f)` /
  `.lastOf(4, f)` for fills, `.lpf(sine.range(400, 3000).slow(8))` for sweeps.
- **Mix.** Keep layer gains 0.2–0.9 and let `--normalize -14` set loudness;
  use `.orbit(n)` to split layers for `--stems` and ducking.
- **Group levels: use `.postgain()`.** `gain` is a per-event control, so
  `stack(a.gain(0.8), b.gain(0.3)).gain(0.5)` replaces both layers' gains with
  0.5. `stack(a.gain(0.8), b.gain(0.3)).postgain(0.5)` scales the group and
  keeps the balance. Same for `arrange` sections and helper functions that
  return stacks.
- **Quotes.** Double quotes and backticks are mini-notation in Strudel
  (`"bd ~ sd"`, `` `<a b>` ``). Use single quotes for plain JavaScript strings:
  labels, object keys, values you build with `+` or `.join()`. A plain string
  in double quotes is parsed as a pattern, and `"<" + p + ">"` with a pattern
  `p` fails with a mini-notation parse error or `not a note: "object"`. To
  build a pattern from strings, join them in single quotes and call
  `mini('<' + parts.join(' ') + '>')`.
- **Breaks.** `breaks125` is a one-bar loop recorded at 125 bpm.
  `s("breaks125").fit().chop(16)` follows your tempo: `fit()` stretches the
  sample to the event (one cycle), `chop(16)` cuts it into 16 slices that each
  play in their own slot, so you can mask or re-sequence hits and it stays
  locked to `setcpm`. `.slice(16, "0 2 4 …")` picks slices in a new order.
  `.speed(92/125)` changes the playback rate and pitch together: the loop plays
  at 92 bpm but a fourth lower and darker, which suits a dusty layer under the
  chopped one but does not stay in sync if the tempo changes.

### Chord spellings

The voicing dictionary (`@strudel/tonal`, iReal Pro symbols) recognizes, on
any root (`C`, `Db`, `F#` …):

| Quality | Spellings |
| --- | --- |
| Triads | `C` (major), `Cm` / `C-`, `Co` (diminished), `Caug`, `Csus`, `C5` |
| Major | `C^`, `C^7` (also `CM7`), `C^9` (also `CM9`), `C^13`, `C^7#11`, `C^9#11`, `C^7#5`, `C6`, `C69`, `Cadd9`, `C2` |
| Minor | `Cm7` / `C-7`, `Cm9`, `Cm11`, `Cm6`, `Cm69`, `Cm^7`, `Cm^9`, `Cmadd9`, `Cmb6`, `Cm#5` |
| Dominant | `C7`, `C9`, `C11`, `C13`, `C7b9`, `C7#9`, `C7#11`, `C7b5`, `C7#5`, `C9#11`, `C9b5`, `C9#5`, `C7b13`, `C7#9#5`, `C7#9b5`, `C7#9#11`, `C7b9#11`, `C7b9b5`, `C7b9#5`, `C7b9#9`, `C7b9b13`, `C7alt`, `C13#11`, `C13b9`, `C13#9` |
| Suspended | `C7sus`, `C9sus`, `C13sus`, `C7b9sus`, `C7b13sus`, `C7susadd3` |
| Half / fully diminished | `Ch`, `Ch7` / `Cm7b5`, `Ch9`, `Co7` |

Not recognized (they voice to nothing, and `check` warns): `Cmaj7` (write
`C^7`), `Cmin7` (write `Cm7`), `Cdim7` (write `Co7`), `C7sus4` / `B7sus4`
(write `C7sus`), `C9sus4` (write `C9sus`), `G7sus2`, `Cm7#5`.

Two complete ~50 s tracks made with these techniques are in `cli/examples/`:
`dusty-86.strudel` (boom bap / trip hop, 86 bpm, MPC60 + break + Rhodes + upright)
and `fusion-7-8.strudel` (7/8 jazz fusion, Gretsch kit, Rhodes, finger bass,
vibraphone). Render them with
`omnisynth render cli/examples/dusty-86.strudel --out dusty.wav --cycles 18 --tail 2 --fade-out 3 --normalize -14`
and `… fusion-7-8.strudel --out fusion.wav --cycles 30 --tail 2.5 --fade-out 3 --normalize -14`.

### Boom bap / conscious hip hop drums with swing

```js
// @samples tidal-drum-machines,dirt
// Boom bap / conscious hip hop drums, 88 bpm, MPC-style swing.
setcpm(88/4)
stack(
  s("bd ~ ~ bd ~ ~ bd ~, ~ ~ sd ~").bank("AkaiMPC60").gain(0.9),
  s("hh*8").bank("AkaiMPC60").gain("[0.5 0.3]*4"),
  s("~ ~ ~ ~ ~ ~ ~ oh").bank("AkaiMPC60").gain(0.35).mask("<0 1>")
).swingBy(1/6, 4)
```

### Trip hop

```js
// @samples dirt
// Trip hop: slowed break, sub bass, dark Rhodes, dub delay. 76 bpm.
setcpm(76/4)
stack(
  s("breaks165").fit().slice(8, "0 ~ 2 3 4 ~ 6 [7 7]").speed(0.88).lpf(5000).gain(0.7),
  note("<a1 a1 f1 g1>").s("sine").decay(0.6).sustain(0.4).lpf(220).gain(0.6),
  chord("<Am9 Am9 F^7 G7sus>").voicing().s("gm_epiano1").room(0.4).delay(0.3).delaytime(3/8).delayfeedback(0.45).gain(0.4)
)
```

### Jazz fusion in 7/8

```js
// 7/8 jazz fusion: one cycle = one bar of 7/8 (2+2+3), 112 quarter-note bpm.
setcpm(112/3.5)
stack(
  s("sbd ~ ~ ~ sbd ~ ~, ~ ~ ~ ~ ~ ~ white").gain("0.8 0.4"),
  s("white*7").hpf(9000).decay(0.04).sustain(0).gain("0.25 0.12 0.18 0.12 0.25 0.12 0.15"),
  note("<[d2 ~ d2 a2 ~ c3 ~] [g2 ~ g2 d3 ~ f3 e3]>").s("gm_electric_bass_finger").gain(0.8),
  chord("<Dm9 G13>").voicing().s("gm_epiano1").struct("~ x ~ x ~ ~ x").gain(0.45).room(0.3)
)
```

### Prog: changing meters (5/4, 11/8, 7/8) at a steady pulse

```js
// Changing meters at a steady pulse: 5/4 → 11/8 → 7/8, four bars each.
// Here one cycle is one quarter note (setcpm(bpm)), so a bar of 5/4 is 5 cycles,
// 11/8 is 5.5 cycles and 7/8 is 3.5 cycles: write one bar per pattern and .slow() it to its length.
// arrange([cycles, pattern], …) then plays each section for exactly that many cycles.
setcpm(120)
const five   = stack(s("sbd ~ white sbd white").gain(0.7),             note("d3 f3 a3 c4 e4").s("triangle"))
const eleven = stack(s("sbd ~ ~ white ~ sbd ~ ~ white ~ ~").gain(0.7), note("d3 ~ f3 ~ a3 ~ c4 ~ e4 ~ g4").s("triangle"))
const seven  = stack(s("sbd ~ white ~ sbd white ~").gain(0.7),         note("d3 f3 a3 c4 a3 f3 e3").s("triangle"))
arrange(
  [4 * 5,   five.slow(5)],
  [4 * 5.5, eleven.slow(5.5)],
  [4 * 3.5, seven.slow(3.5)]
).decay(0.15).sustain(0).gain(0.35)
```

### Rhodes / piano voicings

```js
// Rhodes voicings with voicing(): chord symbols in, voice-led notes out.
setcpm(84/4)
stack(
  chord("<Dm9 G13 C^9 A7b13>").voicing().s("gm_epiano1").struct("x ~ ~ x ~ x ~ ~").gain(0.5).room(0.35),
  n("<0 3 1 2>").chord("<Dm9 G13 C^9 A7b13>").mode("root:d2").voicing().s("gm_acoustic_bass").gain(0.8)
)
```

### Bass lines

```js
// Bass lines: scale degrees with n().scale(), octave jumps and slides on a sine sub + gm bass.
setcpm(92/4)
stack(
  n("0 ~ 0 7 ~ 5 ~ 3").scale("D2:dorian").s("gm_fretless_bass").gain(0.8),
  n("0 ~ ~ ~ 0 ~ ~ ~").scale("D1:dorian").s("sine").decay(0.4).sustain(0.2).gain(0.5)
)
```

### Arrangement over time (arrange, every, mask, filter sweep)

```js
// @samples tidal-drum-machines
// Arrangement over time: arrange() sections, every() fills, mask() drop-outs, a filter sweep.
setcpm(90/4)
const drums = stack(
  s("bd ~ ~ bd ~ ~ bd ~").bank("RolandTR808"),
  s("~ sd").bank("RolandTR808").every(4, (x) => x.ply(2)),
  s("hh*8").bank("RolandTR808").gain(0.4)
)
const keys = chord("<Am7 Dm7 F^7 E7>").voicing().s("gm_epiano1").gain(0.4)
const bass = note("<a1 d2 f1 e1>").s("gm_acoustic_bass").gain(0.8)
arrange(
  [4, stack(keys.lpf(sine.range(400, 3000).slow(4)))],
  [8, stack(drums, keys, bass)],
  [4, stack(drums.mask("<1 0 1 1>"), bass)],
  [8, stack(drums, keys, bass)]
)
```

### Sidechain-style ducking

```js
// Sidechain-style ducking: the kick on orbit 1 ducks the pad on orbit 2 (superdough duckorbit).
setcpm(124/4)
stack(
  s("sbd*4").duckorbit(2).duckattack(0.2).duckdepth(0.9).gain(0.8),
  chord("<Cm9 Ab^7>").voicing().s("sawtooth").lpf(1800).attack(0.05).release(0.3).gain(0.25).orbit(2)
)
```

### Breaks: fit().chop() vs speed()

```js
// @samples dirt
// Layering a break at the song tempo, 92 bpm. breaks125 is a one-bar loop recorded at 125 bpm.
// fit() stretches each event's sample to the event length (so the whole loop spans one cycle),
// chop(16) cuts it into 16 slices that each play in their own slot: tempo follows setcpm and
// the slices can be re-sequenced or masked. speed() instead changes playback rate and pitch
// together: speed(92/125) plays the loop at 92 bpm but a fourth lower and darker.
setcpm(92/4)
stack(
  s("breaks125").fit().chop(16).mask("1 1 1 1 1 1 1 1 1 1 1 1 <1 0> 1 1 1").postgain(0.7),
  s("breaks125").speed(92/125).lpf(900).postgain(0.25),
  s("bd ~ ~ bd ~ ~ bd ~").gain(0.6)
).postgain(0.9)
```

### Lofi texture (crackle, coarse, crush)

```js
// @samples dirt
// Lofi texture: vinyl crackle, bit-crushed and sample-rate-reduced keys, a wobbly lowpass.
setcpm(72/4)
stack(
  s("crackle*8").density(0.08).gain(0.5),
  chord("<F^9 Em7 Dm9 C^9>").voicing().s("gm_epiano1").coarse(3).crush(7).lpf(sine.range(1200, 2600).slow(8)).gain(0.45),
  s("bd ~ ~ bd, ~ sn").gain(0.7).lpf(3500)
)
```

## Tests

```sh
bun run test:cli         # argument parsing, WAV encode/decode, BS.1770, limiter, timelines, mixing DSP
                         # (band energies, flams vs ratchets, mono compatibility, exciter 2f/3f, true peak
                         # for every exciter level, mastered stems summing, score consistency, listen fallback)
bun run test:cli:smoke   # renders, determinism, >128-voice level, stems sum, Tone meter/tempo, analyze, compose loop,
                         # recipes, and render → mixcheck → phone → master → describe on cli/examples
bun run test:cli:parity  # builds the Homebrew tarball, then packaged vs checkout PCM (max |diff| <= 1 LSB);
                         # `node scripts/cli-parity.mjs --bin "$(command -v omnisynth)"` checks an installed copy
bun run typecheck
```

The smoke tests need Chromium. The recipe test downloads the sample banks the
recipes name on its first run and uses the cache afterwards; the compose test
runs against a local mock of Ditto Router and spends no credits.

## Limitations

- Rendering needs a Chromium: the app's own (bundled CLI), Playwright's
  (downloaded on first use or by `omnisynth setup`), or `OMNISYNTH_CHROMIUM`.
  `check` and `sounds` evaluate in it too; `analyze` and `normalize` do not.
- Determinism is exact except for the ≤ 1 LSB summation-order residue
  described above.
- Strudel stems are per orbit. With `--max-polyphony`, voice stealing is
  decided per stem pass, so stems sum to the mix only approximately.
- Tone songs render the arrangement once (no loop); `--seconds` longer than the
  arrangement loops it as the app does.
- The bridge commands need the desktop app running; without it `status` reports
  "not running" and the other bridge commands fail with that message.
- `compose` quality depends on the model; it always returns code that passes
  `check`, which is not proof that it sounds good. Listen, or use `analyze` as a
  proxy (loudness, energy curve, silence).

### Start with a playable sketch

Run these without a model, samples or a network connection. The first command
writes a 48-bar arrangement. The second renders it with six separate stems.

```sh
omnisynth studio gallop --variation 2 > song.strudel
omnisynth render song.strudel --cycles 48 --stems --offline --out song.wav
omnisynth studio house --section drop --solo kick,bass --play
```

The last command replaces the open Strudel draft and plays a loop. Undo restores
the previous draft. The desktop sketch buttons start at the drop. Choose Full
song to hear the arrangement. Mixer changes regenerate the code and restart
playback. Hand edits detach the mixer to preserve your work. Run
`omnisynth studio --help` for all controls. Producer uses `play_studio` with
the same options. Read the current settings in the first line of
`omnisynth call strudel_status`'s code field.

### Compare Producer takes

Use this fixed brief with `compose` and the same settings per model
(`--meter 7/8 --bpm 148 --seconds 45.405 --seed 0`). Composition spends
Router credits. Keep failed attempts and record model, turns and cost.

> Make a fierce but danceable 7/8 electronic gallop in F minor grouped 2+2+3,
> 148 quarter BPM. 32 bars, a four-bar hook with a different reply, breakdown,
> snare pickup and second drop. Six separate orbits, no samples or network.

From a scratch directory run `node /path/to/scripts/studio-eval.mjs *.strudel`
with a packaged CLI on PATH. The offline check returns nonzero for failed
renders, tempo, duration, orbit count, silence, clipping or less than 1 dB
of true-peak headroom. Orbit count alone cannot prove stem content.
Listen to the numbered WAVs before reading results.json. Score each 0 (absent),
1 (partial) or 2 (clear) for 2+2+3 pulse, hook and reply, breakdown and return,
pickup, and kick/bass separation. Check phone playback separately.

When a session runs out of turns, `compose --keep-draft` writes the last
passing check to `--out` as an unfinished draft. The command still exits with
an error and skips rendering and memory. Without a passing check it writes
nothing. Omit the flag to require an explicit final submission before writing.

## Share the whole project

In **Ditto Files → Export project WAV**, choose the number of Strudel cycles or use the Tone arrangement. The offline export uses the bundled CLI. The save dialog stays on the Mac. For the equivalent command run

    omnisynth render my.omnisynth.json --out my.omnisynth.wav --embed-project --offline --engine strudel --cycles 80 --normalize -16 --seed 11

For Tone use `--engine tone` and omit `--cycles`. Bare .strudel files work too. The JSON report includes `output.embeddedSource`. Render settings affect the audio. The embedded input stays unchanged. All project data including inactive sketches, visuals and muted tracks travels with the mix. Inspect every part for sensitive content before distributing. Only render trusted sketches. This creates a local file with no uploads. Send the original file as a document since transcoding strips metadata. Ordinary WAV export remains audio only.

The player at https://share.omnisynth.music/play reads files up to 256 MiB locally. A trailing RIFF chunk named OMNI contains version byte 1, kind byte 1 for project JSON or 2 for plain Strudel, then UTF-8 source. Stems do not include this chunk. Recipients play the mix without running scripts and can download the project to import into OmniSynth.

### Producer profiles

`omnisynth producer @handle --json` returns the public profile URL, Ditto URL,
bio and verified featured projects. The command works without the desktop
app or a login. It never runs project code. The unavailable count includes
revoked links, failed fetches and projects credited to another producer.
