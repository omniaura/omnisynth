# OmniSynth architecture

The [semantic release workflow](MACOS_RELEASE.md) stamps the desktop app and CLI together.
Use the published tag for the shipped version. CI owns version changes.

OmniSynth is an LLM-native DAW for electronic music. The artist gives a
multisensory prompt — text plus images, audio and notes — and an agent builds a
playable, editable song out of synthesizers, step sequencers, effects and
audio-reactive visuals.

```
 prompt + attachments
        │
        ▼
 ┌──────────────┐   brief (JSON)   ┌──────────────────┐   tool calls   ┌─────────────────┐
 │  PERCEIVE    │ ───────────────▶ │   ORCHESTRATE    │ ─────────────▶ │  DAW ENGINE     │
 │ cheap multi- │                  │ producer agent   │                │ Tone.js tracks, │
 │ modal model  │                  │ (Jev / Sonnet /  │ ◀───────────── │ patches,        │
 │ + local audio│                  │  any tool-caller)│   results      │ sections, Hydra │
 │   analysis   │                  └──────────────────┘                └─────────────────┘
 └──────────────┘
```

## Processes

**Electron main** (`electron/`)
- `providers.ts` — detects inference providers on this machine: Ditto Router
  (app sign-in, `heyditto` CLI login, or Claude Code's `ANTHROPIC_*` env when it
  points at the router), OpenRouter, Ollama, and coding-agent gateways (Claude
  Code, Codex, OpenCode). Reads the user's login shell once so packaged apps
  see the same env as the terminal.
- `agents.ts` / `agent-runner.ts` — runs an installed agent (Claude Code, Codex,
  Antigravity, Cursor, OpenCode, custom ACP) as the producer. See [PROVIDERS.md](PROVIDERS.md).
- `inference.ts` — OpenAI-compatible `/chat/completions` proxy. Keys never
  reach the renderer; no CORS. Retries without sampling params when a model
  rejects them.
- `ditto.ts` — "Sign in with Ditto" via the same device flow as `heyditto
  login`; lists/creates inference endpoints and mints a key for this install.
  The OmniSynth endpoint is created in passthrough mode with memory and
  server-side tools off, so the app chooses the model per stage.
- `secrets.ts` — `safeStorage`-encrypted key/value store in `userData`.
- `main.ts` — window, IPC registration, file dialogs, `OMNISYNTH_QA_PORT`
  (exposes CDP for `scripts/qa.mjs`).

**Preload** (`electron/preload.ts`) exposes `window.omnisynth` (typed in
`shared/ipc.ts`). Built as CJS so it exists before the renderer boots.

**Renderer** (`src/`, SolidJS)
- `engine/` — the DAW engine (ported from [MIDI Gen](https://github.com/omarzanji/midi-gen)):
  `presets.ts` instrument presets + patch model, `patterns.ts` step model and
  generators (Markov, euclidean, scale sequences, mutations), `engine.ts`
  transport, tracks, effects chains, sections/arrangement, persistence.
- `agent/` — `perceive.ts` (brief extraction; audio is analyzed locally in
  `lib/audio-analysis.ts` for BPM/key/energy so any model can use it),
  `orchestrate.ts` (tool loop), `tools.ts` (tool schemas + executor),
  `client.ts` (bridge wrapper with a browser fallback for `vite dev`).
- `components/` — Transport, Arrangement, TrackList (step grid + mixer),
  Composer (prompt, attachments, brief, run log), Settings (providers,
  Ditto sign-in, per-stage model), HydraCanvas (visuals; `a.fft[0..3]`,
  `level`, `time` are live inside sketches).
- `stores/app.ts` — reactive mirror of engine state + UI state.

## Tool surface

Transport/song: `set_song_title`, `set_bpm`, `set_key`, `set_tuning`, `inspect_tuning`, `list_scales`, `set_time_signature`
Transport: `play`, `pause`, `stop`, `seek`, `set_loop`, `set_metronome`
Tracks: `add_track`, `update_track`, `remove_track`, `duplicate_track`, `mute_track`, `set_master_volume`
Sound design: `create_patch`, `set_track_fx`, `set_master_fx`
Effects chains: `get_fx`, `edit_fx` (add, remove, move, bypass, set, replace, clear, reset)
Mastering: `master_song`, `mastering_status` (`shared/mastering.ts` reads requests, `cli/song-master.ts` makes the audio for the app and the CLI)
Parameter graph: `list_params`, `set_param`, `automate_param`
Modulation: `add_modulation`, `remove_modulation`, `set_macro`
Structure: `create_section` (optional per-section meter/tempo), `update_section`, `set_section_pattern`, `arrange_parts` (which parts play in each section), `set_arrangement`, `jump_to_section`
Generative: `generate_pattern`, `mutate_pattern`, `set_evolution`, `evolve_now`, `clear_evolution`
Visuals/view: `set_visuals`, `set_view`
Persistence: `project_status`, `save_project`, `list_projects`, `open_project`, `list_project_versions`, `restore_project_version`, `save_song`, `list_songs`, `load_song`, `get_state`, `done`

Patches created mid-run are added to the instrument enum for the next turn.

## Parameter graph

Every node the engine builds is addressable by path, so the agent can patch
anything into anything (Max/MSP style):

```
kick.synth.pitchDecay          acid.synth.filterEnvelope.baseFrequency
acid.fx.2.frequency            pad.volume      hats.pan
master.fx.1.wet                bpm
```

`<track>.fx.<i>` indexes the combined chain: the patch's own effects first,
then the track chain set by `add_track`/`set_track_fx`. Signals/Params
(filter frequency, wet, feedback, detune, volume…) get audio-rate handles;
option leaves (PolySynth envelope.attack, oscillator.spread, Reverb.decay)
go through `node.set()`. Ranges are clamped per parameter name.

## Effects chains (`engine/fx.ts`, `engine/resting.ts`)

`fx.ts` holds the catalog of effects with their settings and ranges, and works
out every chain edit without touching audio. `engine.editFx(target, edit)`
applies the plan to the running graph. The producer (`edit_fx`), the CLI
(`omnisynth fx`) and the interface (`components/FxChain.tsx`) all call it.

- An edit never restarts the instrument. Untouched effects keep playing, and
  modulations, automations and evolution rules follow their effect to its new
  index. They are removed when their effect is.
- `bypass: true` in an effect's config leaves it out of the signal path, so
  its settings stay but it is not processed.
- Changing an effect that came with the instrument gives that track its own
  copy, saved as `patchFx`. `reset` drops it. Choosing another instrument, or
  redesigning the patch's effects, drops it too.
- Tone runs a constant source for every knob. `resting.ts` writes an idle knob
  straight into the audio parameter and unplugs its signal. The signal is
  plugged back in when a modulation or a long ramp needs it. Code that connects
  to `ParamHandle.signal` must call `wake()` first.
- `node scripts/fx-bench.mjs` measures what each effect and a whole song cost
  the audio thread, and `--compare` checks that the sound did not change.
  `node scripts/fx-smoke.mjs` edits chains in the built app all three ways.

Effects that are on still use CPU. The two reverbs and the phaser cost the most.
Recorded audio tracks have no effects chain yet.

## The open project (`lib/autosave.ts`, `electron/project-store.ts`)

Every project has an id. It travels in project-wide undo steps, so undoing New
or Open also returns to the right file. The renderer only ever names a project
by id. `project-store.ts` in the main process maps ids to paths, which come
from a native file dialog or from the projects folder.

- `projectHistory.onEdit` starts a save 400 ms after the last edit, at most 2
  seconds after the first. The song is captured on the renderer thread (about
  a millisecond for 500 KB) and written in the main process: a temporary file,
  a sync, then a rename.
- A closing window sends its last edit synchronously. That save replaces any
  still in the background.
- A file that no longer matches what the store last wrote was changed by
  another program. The store moves on to a new file and says so.
- Earlier versions and the id list live in the app's data folder.
  `omnisynth.lastSession` in browser storage remains for songs without a file.
  On launch it wins only with edits that are newer than the file.
- `project-pages.json` in the data folder maps project ids to their published
  pages. It is never written into a project, so a copied or shared file has no
  page. An update sends the last known revision: a newer one on the server, or a
  page that is gone, is reported and never overwritten or recreated unasked.
- Packaged QA runs may not write project files, so autosave is off there. QA
  profiles of a checkout save inside the profile, never in Music.

- A recording is stored apart from the project while it is made
  (`engine/unfinished.ts`): once a second, and once more when the window closes,
  the deck hands the new samples to IndexedDB with the song, track, beat and
  latencies. `lib/recordings.ts` turns what a quit or a crash left behind into a
  take when its song is open. A stored recording is deleted only after the
  project that holds its take is saved. `node scripts/take-recovery-smoke.mjs`
  quits and kills the built app mid-recording.

`node scripts/autosave-smoke.mjs` runs all of this in the built app, including
a killed process.

## Mod matrix (`engine/modulation.ts`)

`value = offset + depth * source`, clamped to the target range.

| Source | Notes |
| --- | --- |
| `lfo` | tempo-synced (`"1m"`, `"4n"`) or Hz; sine/triangle/sawtooth/square connect at audio rate when the target is a Signal, random/S&H tick at 32n |
| `follower` | envelope follower on a track's output; `invert: true` = sidechain ducking |
| `random` | smoothed random walk at a rate |
| `steps` | a mod lane of 0..1 values |
| `band` | live audio band 0..3 from the visualizer analyser |
| `macro` | 0..1 knob set with `set_macro` |
| `bar` / `section` | position within the current section / arrangement |

Automations (`automate_param`) are bar-synced ramps scheduled on the bar
clock; they are removed when they finish.

## Evolution engine (`engine/evolution.ts`)

Rules live on tracks: `{every, prob, ops[], min_density, max_density,
max_generations}`. On each bar boundary the engine runs due rules on the
track's current pattern (and the active section's copy), then applies
density constraints. Locked steps are never touched.

Ops: `markov` (order-N, temperature), `cellular` (elementary CA on the hit
mask), `lsystem` (scale-degree rewriting), `genetic` (hill-climb toward
density/syncopation/similarity), `euclid_morph`, `rotate`, `dropout`,
`humanize`, `density`, `transpose_scale`, `stutter` (ratchets),
`probability`, `reverse`, `param_walk` (random-walk any parameter path),
`reset` (back to the seed).

Steps carry `prob`, `ratchet`, `nudge`, `cond` (`"1:4"`, `"!1:2"`), `slide`
and `lock`, evaluated per pass in the track loop.

## Sections

Sections own `bars`, optional `timeSignature` and `bpm`, and per-track
pattern copies. The first track's loop advances the bar clock using the
active meter; at a section boundary the transport switches meter/tempo and
patterns swap. The count finishes a step before the bar line, so the change
waits in `turn` until the first part reaches the line (`arrive`). Parts with
shorter steps than the first track play out their section.

## Playhead and loop

`shared/transport.ts` maps beats to bars across sections and meters. The bar the
playhead is in starts at transport tick 0, so every part begins on its own grid
wherever playback starts. When the loop ends, `AudioEngine.advanceBarClock` marks
the tick. The first part or beat to reach it moves all of them back together
(`arrive`), which keeps the loop gapless. The loop and the playhead belong to the
session: they are never saved, exported or applied to a take. Undo keeps both.
`src/lib/transport.ts` holds the actions the buttons, keys and tools share.
Strudel code has no playhead, so only play and stop apply there. Check it with
`node scripts/transport-smoke.mjs` after a build.

## Views

`studio` (transport, arrangement, tracks, modulation panel, composer) and
`visualizer` (Hydra full-window; `F` toggles, Esc returns, cursor
auto-hides). The agent can switch with `set_view`. The studio bar keeps the
transport, tempo, undo and Publish in reach. Everything else sits in a `Menu.tsx` popover:
project, key/time/engine, view and settings, and one per track.


## Models

| Stage | Ditto Router | OpenRouter | Local |
| --- | --- | --- | --- |
| Perceive | `anthropic/claude-sonnet-5.5` (images), Gemini 3.5 Flash Lite (audio) | `google/gemini-3.5-flash-lite` (images + audio) | any vision model |
| Orchestrate | `typesafe/jev-router` (Balanced) | `typesafe/jev-router` (Jev) | any tool-calling model |

Jev Router selects a chat model through the existing passthrough endpoint.
The raw Jev decisions API cannot produce a tool-calling assistant reply.

Audio skips Perceive when the producer model can hear it (`hearsAudio` in
`src/agent/perceive.ts`): any Gemini model, or one whose provider model list
declares audio input. The producer then gets every attachment plus the local
analysis, on every turn of that run, and no brief is written. WAV and MP3 only;
other formats, and endpoints that refuse audio, use Perceive. The bridge's
`omnisynth_generate` and the CLI follow the same path.

Frugal keeps GLM and Lavish keeps Opus. Explicit model choices take precedence.

## QA

```sh
OMNISYNTH_QA_PORT=9333 bun run dev            # or the packaged app binary
node scripts/qa.mjs smoke|generate|edit|all   # Playwright over CDP
```

Screenshots land in `/tmp/omnisynth-qa/`. `window.__omnisynth` exposes the
engine and store for inspection.

## Build

```sh
bun install
bun run dev        # Vite + Electron with HMR
bun run dist:unsigned  # release/OmniSynth-<version>-mac-arm64.dmg
bun run dist:win       # release/OmniSynth-<version>-windows-x64.exe
```


## One pattern, two instruments

Today src/engine/strudel.ts stops the previous engine when switching.
Strudel schedules inside an isolated frame, while Tone owns the editable
tracks, effects, modulation and arrangement. Playing both independently
would introduce two clocks. The CLI already renders both offline.

Try **Strudel → Prism 140 → Evaluate & play** for a four-bar bass sketch.
The Tone counterpart is the `bass-prism` mid voice. Double `sub-sine` one
octave up with it. They share a recipe, with different effects and voicing.
The Strudel file uses a sine sub, an FM transient and a filtered saw three
octaves above the sub. Keeping the notes linked makes a rhythm edit cheap.
Render with `omnisynth render cli/examples/prism-140.strudel --cycles 4 --normalize -14 --ceiling -1.5 --out prism.wav`.
Check harmonics with `omnisynth mixcheck prism.wav` and listen on headphones,
in mono and on a phone. The heuristic cannot assess a hook or timbre.

### Next experiment (SYNTH-56 and SYNTH-57)

1. Make the host transport authoritative. Query the isolated Strudel pattern
   for the next bounded beat interval. Return validated note, beat, duration,
   velocity and patch ID data only. Cap event density and polyphony. Discard
   late batches or a stale transport revision after stop, seek or tempo edits.
2. Schedule the events in Tone against the same timeline as the arrangement.
   Keep Strudel-specific samples and unsupported effects in its native mode.
   Render the same events offline and compare onset samples over 64 bars,
   including tempo changes, swing and a seek. Keep the original source editable.
3. Expose patch IDs and four normalized controls (bite, movement, width,
   release). Keep the sub mono. Let a tool change a single control and return
   only the diff. Measure tokens per revision and blind-test matched renders.
4. Prototype one native voice only if profiling shows a specific bottleneck.
   Compare a Zig or Rust AudioWorklet WASM kernel against Web Audio at the same
   voice count. Measure missed deadlines, worst block time, aliasing, CPU,
   memory and offline parity before considering a new language or runtime.

### Sound design experiments

| Reference | Experiment | What to compare |
| --- | --- | --- |
| [Serum 2](https://www.xferrecords.com/products/serum-2) | Resample a short FM hit, scan it as a wavetable, then freeze partials for a spectral answer | Motion and aliasing across octaves |
| [Phase Plant](https://kilohearts.com/docs/phase_plant) | Map one macro to phase modulation depth, filter drive and envelope decay | Transient character at equal loudness |
| [Pigments](https://www.arturia.com/company/press/press-releases/pigments-6-the-next-chapter-arrives-january-28th) | Use a recorded tap to excite modal resonators and scatter grains from the tail | Pitch stability and legibility of the original gesture |
| [Live 12](https://www.ableton.com/en/release-notes/live-12/) | Split the sub before parallel saturation, oversample the driven mids, duck on kick onsets | Phone harmonics, intersample peaks and mono cancellation |
| [Strudel synthesis](https://dough.strudel.cc/) | Render the same riff through FM, unison and noise attacks using one pattern | Edit cost and timing against the Tone voice |
