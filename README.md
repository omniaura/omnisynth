<p align="center">
  <img src="assets/branding/omnisynth-logo-original.png" width="200" alt="OmniSynth logo — three flowing bands of light" />
</p>

# OmniSynth

An LLM-native DAW for electronic music. Give it a multisensory prompt — words,
reference images, a song, your notes — and a producer agent builds a playable,
editable track out of synthesizers, step sequencers, effects and audio-reactive
visuals. Made for the Aphex Twin / Autechre / Four Tet lineage and anyone making
EDM.

**Use the AI you already pay for.** If Claude Code, Codex, Antigravity or Cursor is
installed and signed in on your computer, OmniSynth finds it and makes music with that
plan. There is no OmniSynth account. [Ditto](https://heyditto.ai), OpenRouter and
local models through Ollama work too. See [providers](docs/PROVIDERS.md).

Built with Electron + SolidJS + Tone.js + Strudel + Hydra.

Logo assets and source: [branding](assets/branding/README.md).

## License

OmniSynth application source is licensed under [GNU AGPL version 3 only](LICENSE).
Third-party projects retain their own licenses, including Strudel, Hydra and
Tone.js; this repository's license does not replace their upstream terms. See
[licensing and source delivery](docs/LICENSING.md) for upstream attribution.
The independent Bevy experiment remains [MIT licensed](bevy-slice/LICENSE).
Earlier revisions retain the licenses granted with those revisions.

## Start here

Open the app and say what you want to hear, or tap a mood. Music starts at once.
With an AI connected, it reworks the song while you listen. Without one you still
get a complete groove to play with.

- Tap a part's name to take it out or bring it back.
- Tap its squares to change the rhythm. Drag to change the volume.
- Type what should change, or hum it.
- Choose **Sing or rap over it** to record yourself. See [recording](docs/RECORDING.md).
- **Export** masters a finished song from plain-words requests, or saves stems and MIDI for Logic, Ableton and other
  apps. See [exporting](docs/EXPORT.md).
- **Studio** opens every track, sound and setting. **Simple** brings you back.

## Install

- **Mac (Apple silicon):** [download the DMG](https://github.com/omniaura/omnisynth/releases/latest/download/OmniSynth-mac-arm64.dmg).
- **Windows 10 or 11 (64-bit):** [download the installer](https://github.com/omniaura/omnisynth/releases/latest/download/OmniSynth-windows-x64.exe).
  It is not code-signed yet, so SmartScreen asks first: choose **More info**, then
  **Run anyway**. It installs for your account only and needs no administrator.

## How it works

1. **Perceive** — a cheap multimodal model turns the prompt and attachments
   into a creative brief: mood, tempo, key, energy curve, sound palette, visual
   palette. Attached audio is also analyzed locally (BPM, key, energy curve).
   When the producer model can hear audio itself, such as Gemini 4 Neon, this
   step is skipped and the recording goes straight to the producer.
2. **Orchestrate** — a tool-calling producer agent builds the song: designs
   patches, adds tracks, writes sections and the arrangement, sets visuals,
   hits play.
3. **Edit** — everything it made is a normal DAW object you can tweak: steps,
   instruments, faders, sections. Prompt again to iterate.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Command line

`omnisynth` renders Strudel code and OmniSynth songs to WAV headlessly, checks
and analyzes them, lists every callable sound, composes tracks with the
Producer on Ditto Router credits (with your Ditto memories as taste), and
drives the running app through its bridge. The desktop app ships it (menu:
*Install 'omnisynth' Command in PATH…*), or install just the CLI:

```sh
brew install omniaura/tap/omnisynth
omnisynth doctor
omnisynth render cli/examples/fusion-7-8.strudel --out fusion.wav --cycles 16 --normalize -14
omnisynth compose "dusty boom bap, 86 bpm" --out beat.strudel --render beat.wav --taste
```

On Apple silicon, install the desktop app with
`brew install --cask omniaura/tap/omnisynth-app`. Homebrew exposes the app's
bundled CLI as `omnisynth-app-cli`.

From a checkout, `bun cli/omnisynth.mjs …` runs the same commands.

Full agent-facing reference and a Strudel cookbook: [docs/CLI.md](docs/CLI.md).

## Works with Ditto Desktop

Install [Ditto Desktop](https://github.com/ditto-assistant/ditto-desktop) and
its agents get `omnisynth_*` tools whenever OmniSynth is open: ask for music in
any chat and hear it here. Both apps share one Sign in with Ditto, and runs are
budgeted against your Ditto Router credits. OmniSynth also exposes an MCP
server any client can mount. See [docs/DITTO_DESKTOP.md](docs/DITTO_DESKTOP.md).

## Development

```sh
bun install
bun run dev          # Vite + Electron
bun run typecheck
bun run dist:unsigned # internal Apple silicon DMG + ZIP, no signing credentials
bun run dist          # requires Developer ID signing + notarization credentials
bun run dist:win      # unsigned Windows x64 installer
```

QA against a running app: `OMNISYNTH_QA_PORT=9333 bun run dev` then
`node scripts/qa.mjs smoke|generate|attach|edit`.

Signed releases, private candidate QA, owner credential setup and coexistence
with Ditto are documented in [docs/MACOS_RELEASE.md](docs/MACOS_RELEASE.md).
Contributors should follow [AGENTS.md](AGENTS.md) for semantic squash titles.
Every push to `main` queues a semantic release with signing, notarization and
package verification. Install the latest Mac build once to receive future
updates automatically. Use **OmniSynth → Check for Updates** to check now. On
Windows the app tells you about a new version and opens the download.

## Tracking

Work is tracked in Jira project **SYNTH**: https://omniaura-team.atlassian.net/jira/software/projects/SYNTH/boards/37

Epics: Electron shell (SYNTH-4), DAW engine (SYNTH-5), multimodal pipeline
(SYNTH-6), inference providers (SYNTH-7), visuals (SYNTH-8), packaging/QA
(SYNTH-9). Jev on Ditto Router is tracked as SYNTH-24.

## Producer chats

Choose **New chat** to try a different direction without changing the music.
The picker lists this project’s chats by first message. Each remembers its
own text draft. **New** starts a project with an empty conversation.

On this computer, reopening a library song or an unchanged desktop file at its
saved location restores the selected chat. A moved or externally edited file
and a shared link start fresh. Save a project before switching away if you
want to return to its chats later.

Transcripts and drafts live in local app storage. They stay out of project
files, links and Ditto Files. Sending a prompt still sends context from that
conversation to your chosen model provider. Chat sync is off.

## Studio transport

The top bar has back to start, one bar back and forward, stop, play or pause,
record, loop and metronome, then the playhead as bar, beat and time. Click the
ruler above the tracks to move the playhead, or drag across it to loop those bars.
Tap the BPM label in time to set the tempo.

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| Space | Play or pause | R | Record |
| Enter | Back to start | L | Loop |
| , and . | One bar back or forward | K | Metronome |
| F | Full-screen visuals | T | Tap tempo |

The Producer and `omnisynth call` can do the same: see [the CLI](docs/CLI.md).

## Producer shortcuts

Enter or Cmd/Ctrl+Enter sends. Shift+Enter adds a line. Paste text or a
screenshot into the message field. Choose **Record**, hum or tap, then stop
and preview the WAV before sending. Discard cancels recording. Capture stops
after 60 seconds. Close the producer to cancel. A clip stays on this device
until Send. With Ditto and automatic model selection, Gemini Flash Lite hears
the clip and Jev Router handles the resulting brief on Balanced. If you pick a
producer model that hears audio, such as `google/gemini-4-neon`, it gets the WAV
or MP3 directly and no brief is written. Otherwise audio requires perception, and
a perception model that cannot hear receives only local analysis.

## Feedback

Choose **Feedback** in Producer or ask the producer to open the feedback form.
Write your report and choose **Copy report**. **Open GitHub** opens a blank
public issue. Review what you paste before posting. The form never attaches
chat history, audio or diagnostics. Discard clears the draft.

The [HeyDitto SDK](https://www.npmjs.com/package/@heyditto/sdk) supplies the desktop Router
transport, multimodal inputs and interactive feedback tool. OmniSynth keeps producer history
on this device and makes no automatic Dreams requests.

## Lineage

OmniSynth started in 2019 as a SuperCollider sound engine with a Kivy GUI and
hardware controllers ([omnisynth-dev](https://github.com/omniaura/omnisynth-dev),
[omnisynth-dsp](https://github.com/omniaura/omnisynth-dsp)). The engine and
agent tool surface here are ported from
[MIDI Gen](https://github.com/omarzanji/midi-gen).

### Editable projects on desktop and web

On desktop, a project saves itself. The first sound creates a `.omnisynth` file (version 3 JSON) in Music/OmniSynth/Projects, and every edit after that goes to the same file within about half a second. The status beside the song name says whether the last edit is saved. Point at it to see the file.

- The file follows the song's title. A file you named yourself in a file chooser keeps its name.
- New (⌘N) and Open (⌘O) leave the current project saved. Open lists your projects and any songs from the older library. **Choose a file…** opens the OS file chooser.
- **Earlier versions** brings back an older state. OmniSynth keeps one every five minutes while you work and always before tracks disappear.
- If another program changes the open file, OmniSynth leaves that change alone and continues in a new file.
- **Save a copy** writes the song somewhere else. The open project stays where it is. ⌘S saves right away.
- Recordings stay in OmniSynth on this computer, not in the project file.

A shared song, library song or Ditto file gets a project file once you change it. The web studio saves to your Ditto account instead. The public pages for shared songs keep nothing, so use **Download project** there.

Use Publish to put a song on share.omnisynth.music under your Ditto name. Publishing again after a change updates that page and keeps its link, even if you rename the song. A saved copy is a separate song and gets its own page. If you published a song before OmniSynth kept track of its page, or on another computer, Publish lists your pages with the same title and asks which to update. **Get a link without publishing** copies a compressed snapshot instead (Share on the web). Open it on the web or paste it into File → Import Share Link (⇧⌘O). Play starts the selected engine. Check the source before running a stranger’s project. Open Visuals and press Run to start imported Hydra. Edits stay local until you publish or share again. Links include inactive code, comments and muted material. They cannot be revoked. Large projects need a file. Some messengers truncate long links. External samples are unavailable on the web.

With the app running, the CLI uses the same project operations.

```sh
omnisynth call project_status          # which project is open, its file, and whether it is saved
omnisynth call list_projects
omnisynth call open_project --args '{"id":"<id from list_projects>","confirm":true}'
omnisynth call list_project_versions
omnisynth call restore_project_version --args '{"version":"<version>","confirm":true}'
omnisynth call save_project            # write a waiting edit now
omnisynth call get_project > draft.omnisynth
omnisynth call project_link
# Publish under your Ditto handle after confirming in the desktop dialog
omnisynth call project_link --args '{"managed":true,"confirm":true}'
# Publishing again updates the same page. When asked to choose, pass the page's id, or "new"
omnisynth call project_link --args '{"managed":true,"confirm":true,"page":"new"}'
omnisynth call import_project_link --args '{"confirm":true,"link":"https://share.omnisynth.music/project/murmur"}'
omnisynth call new_project --args '{"confirm":true}'
```

### The studio in a browser

The studio at app.omnisynth.music needs a Ditto sign-in and nothing else. Songs save to your Ditto account, and Producer uses your Ditto credits up to a daily amount you choose when you sign in. Open a shared song at the same address there to get a copy you can change. The browser studio has no installed agents, API keys, local bridge, picture attachments, earlier versions or WAV export. Producer gets measurements of attached audio rather than the sound. Voice recordings stay in the browser that made them.

One build serves two addresses. share.omnisynth.music plays shared songs for anyone and keeps nothing. app.omnisynth.music is the studio, and nothing else may run on that origin because the account's tokens are there. `src/lib/site.ts` tells them apart. Set `VITE_WEB_STUDIO=on` when building the public pages to link them to the studio.

Build the browser editor and both isolated frames with `bun run build:web`. Serve dist-web at /workstation/ with /project/** and /p/* mapped to its index, and on the studio's address / and /callback too. Check both with `node scripts/share-smoke.mjs` and, after a build with the variable set, `node scripts/studio-smoke.mjs`, which also lists the headers each address must send. Provide the corresponding source archive at /workstation/source.tar.gz. Safari starts a Strudel song only after a tap inside its frame, so the page shows the frame's own button when the sound stays suspended. Frame assets require anonymous CORS, CSP `default-src 'none'`, `sandbox allow-scripts`, `frame-ancestors 'self'`, `connect-src 'none'` (Hydra) or `connect-src blob: data:` (web Strudel), and script permission for the frame bundle and evaluation. Keep the parent script policy restricted to self.

## Make a beat in Studio

Click **Afterglow** to start a six-part loop, or type **warm dreamy house
118 bpm no hats**. The offline sketcher recognizes style, tempo, brightness,
variation and instrument keywords. Use Producer for open-ended instructions.
Solo the bass, bring the kick back in and ride the faders while the loop runs.
In Clips, switch parts on or off across eight sections. Drums uses 16 steps
per bar, or 14 in Gallop. Score edits restart active playback. Mix moves keep
time. Reopen the project to get the controls back. Editing the generated source
directly switches to freeform Strudel.

```sh
omnisynth studio --brief "warm dreamy house 118 bpm no hats" --play
omnisynth call mix_studio --args '{"solo":["kick","bass"]}'
omnisynth call strudel_status
omnisynth studio afterglow --section song --clips 20,31,48,63,29,49,63,18 \
  --drums x---x---x---x---,----x-------x---,xxxxxxxxxxxxxxxx > song.strudel
```

Each clip mask adds the parts you want. Kick is 1, snap 2, hats 4, bass 8,
keys 16 and hook 32. A silent section is 0 and the full ensemble is 63.

On desktop, reopening OmniSynth opens the last project with playback stopped.
Imported visuals remain in the editor until you run them. A crash can cost
about the last half second of edits. The web studio also keeps the last project, and saves it to your Ditto account a second or two after a change. Web share links open their own projects.

## Shape a Studio sound

Open **Sound** on a sketch. Select a patch to unlock its controls. **Original**
restores that part's original instrument. Sound edits restart an active pattern.
Faders, mute and solo still move without restarting.

| Part | Patches | Controls |
| --- | --- | --- |
| Bass | Rubber, Reese, Hollow, Coil | Pulse sweeps the upper layer eight times per bar. Coil combines saw and FM.  Weight sets the centered sub level. Bite controls the filter envelope and Rubber's FM attack. |
| Keys | Velvet, Tines, Choir, Halo | Drift moves the filter over two bars. Halo pairs a triangle with a detuned FM layer.  Width spreads and detunes two layers. Bloom shapes the filter swell, release and room. |
| Hook | Prism, Reed, Ember, Alloy | Sweep moves the filter three times per bar. Alloy adds an inharmonic octave attack.  Strike mixes in a short FM transient. Echo sends to a dotted eighth delay. Reply adds an octave answer three sixteenths later in the drop loop or second song drop. |

Try **reese tines ember 126 bpm** in Sketch keywords, or use the same names
with the CLI. All controls range from 0 to 100. A control without a patch
selects the first patch for that part.

```sh
omnisynth studio afterglow --section drop --bass coil --keys halo --hook alloy --pulse 90 --drift 100 --sweep 86 --play
omnisynth studio afterglow --section drop --bass reese --bite 67 --keys tines --hook ember --reply 83 --play
omnisynth call shape_studio --args '{"part":"keys","bloom":70,"width":85}'
omnisynth call shape_studio --args '{"part":"keys","patch":"original"}'
```

### Producer links

Connect Ditto Files in the desktop app, choose Publish and
approve the full project snapshot. Anyone with the link can play or copy it.
Open it on the web or paste it into Import link on desktop. Sharing includes
both engines and visuals, up to 1 MiB. Review your code before publishing.
Use Ditto Files → My files to copy a link again or revoke future access.

The path is `/p/shareId`. Ditto resolves the ID and supplies the title and the
current producer credit. Titles can repeat, and a rename never changes the link.
Older `/project/@handle/title/shareId` links keep working. Offline links embed the project and cannot be revoked.

### Share a producer profile

Sign in through **Ditto Files** and choose **Copy profile link**. Your Ditto
username is your producer handle at `https://share.omnisynth.music/@handle`.
The page uses your public Ditto bio. To feature an editable project, use
**Publish**, then add its link to your public Ditto profile
links. Anyone who sees the link can download a copy. The page checks the
first six distinct OmniSynth edition links and only displays projects credited
to you. Remove a profile link to unfeature it. Use **Revoke** in Ditto Files
to disable future downloads through that link.

Private saves and chats are never listed. Unlisted editions stay off the
profile until linked. If you rename your Ditto account, share your new URL.
