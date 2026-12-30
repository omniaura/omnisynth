# Independent OmniSynth macOS releases (SYNTH-31)

This pipeline releases the Electron product from `main`: a signed Apple silicon
Mac app and an unsigned [Windows installer](#windows).

## Release workflow

Every push to `main` queues **Release**. The highest change since the latest
published stable tag wins. A Conventional Commit with `!` or a
`BREAKING CHANGE:` footer bumps major, `feat` bumps minor, and everything
else (including security and dependency changes) bumps patch. Use these
prefixes on squash titles. Concurrent pushes can share one release. Dispatch
from main to retry. An already published commit is skipped.

The checked-in package version is a minimum. To reproduce a tagged build,
run `npm pkg set version="${TAG#v}"` with TAG set to the release tag before
building. CI stamps the app and both CLI packages in its checkout.

Signed Apple silicon builds check GitHub’s latest release for
`mac-arm64.json` after 30 seconds and every four hours. Electron’s native
Mac updater downloads the ZIP and checks code signing. Use **OmniSynth →
Check for Updates** to check now, or choose **Later** to finish working and
install on quit. Older builds without this feature need one manual upgrade.
The studio toolbar mirrors download, retry and restart actions from the app menu.
Development, unsigned builds, isolated QA and CLI runs skip the updater.

The workflow requires all Apple credentials, signs and notarizes
the Apple silicon app and DMG, verifies both distribution formats, and
exercises both the bundled and Homebrew-installed CLI. That job leaves a draft
with the DMG, ZIP, CLI tarball, checksums (covering `provenance.json` as well),
and provenance, and emits the `SHA256SUMS.txt` digest as a job output.
**package-windows** runs with read-only repository permissions (no secrets and
no release write token) and passes its verified Windows files and
`SHA256SUMS-windows.txt` digest to **publish** as an Actions artifact.
**publish** verifies both checksum manifests against their producing jobs'
pinned digests, verifies every file checksum and source commit, uploads the
verified Windows files to the draft, and makes the release public. A failure on
either platform publishes nothing. Pull requests run unsigned package QA on both.

The [direct Mac download](https://github.com/omniaura/omnisynth/releases/latest/download/OmniSynth-mac-arm64.dmg)
tracks the latest stable release. Publish the verified DMG under both its
versioned name and `OmniSynth-mac-arm64.dmg`. Both SHA256SUMS entries must
match. Check the permanent URL after publishing.

After publication, the **Notify the tap of the published release** step
triggers the [tap's sync workflow](https://github.com/omniaura/homebrew-tap/actions/workflows/omnisynth-release.yml).
The tap verifies the release, opens a PR for both entries, and merges after
Ditto approves the current commit and the checks pass. Its scheduled sync
retries missed notifications and picks up approvals.

The `homebrew-tap-dispatch` environment is restricted to `main`. Set its
`HOMEBREW_TAP_APP_CLIENT_ID` variable and `HOMEBREW_TAP_APP_PRIVATE_KEY` secret
for the private GitHub App installed only on `omniaura/homebrew-tap`. The
installation token needs Contents write to send `repository_dispatch`.
Without this configuration the tap still discovers releases on its schedule.
To test or retry immediate delivery, run **Release** from `main` with
`homebrew_only` enabled. This uses the same notification job without building,
signing, or publishing a release. A failed notification fails that manual run.
You can also run **Sync OmniSynth release** directly in the tap with dry run
cleared. An interrupted asset upload can leave a draft. Inspect it before
recovery and preserve published assets.

## Build and review

`bun install --frozen-lockfile` uses `bun.lock` (Electron 39.8.10 and
electron-builder 26.15.3 at implementation time). CI pins Bun 1.3.14 and Node
22.23.4. PR CI builds an explicitly unsigned package without any signing
secrets. On a Mac:

```sh
bun run test:release
bun run dist:unsigned
node scripts/verify-macos.mjs --unsigned
```

`bun run dist` requires Developer ID and notarization credentials. There is no
silent unsigned fallback. It enables hardened runtime, JIT and audio-input
entitlements, signs, and notarizes through electron-builder's v26 support.
`CSC_NAME` can select an existing local identity instead of exporting a key;
`CSC_LINK` is the CI certificate input. For an existing local notarytool
keychain profile, set `APPLE_KEYCHAIN_PROFILE` (and optionally `APPLE_KEYCHAIN`).
Alternatively, `APPLE_API_KEY` must point to a `.p8` file, accompanied by
`APPLE_API_KEY_ID` and `APPLE_API_ISSUER`. Mixing credential modes is rejected.
The profile name must be identified by the owner; its presence is not assumed.
Credentials
must stay on the trusted signing Mac or protected macOS release runner, never
on Boat. This task does not export or upload any credential.

Packaging snapshots only compiled frontend/main/preload files and minimal
metadata. No workspace node_modules, env files, credentials or unrelated
source are packaged. In CI, `node scripts/package-macos.mjs --stage <dir>`
prepares licensing source bundles (`prepareSource`) and compiles the bundled
CLI (`buildCli`) in the secret-free build step before the signing step runs
`node scripts/package-macos.mjs --staged <dir>`, so build tools and upstream
downloads never execute with Apple signing or notarization credentials in
`process.env`. The archive subprocess PATH puts `/usr/bin` first and
checks that `ditto` resolves to `/usr/bin/ditto`; `@heyditto/cli` must not
intercept Apple's archiver. Both automatic electron-builder publishing and
update metadata generation are disabled.

Artifacts in `release/`:

* `OmniSynth-0.2.3-mac-arm64.dmg` and `.zip` (version follows package.json).
* `SHA256SUMS.txt`, `provenance.json`, `package-qa.json`, `package-qa.png`.

`bun run dist:dir` writes an unpacked development app under `release/dir/`.
Package QA builds with `dist:unsigned`, whose app lands in `release/mac-arm64/`; to
run the packaged smoke locally against a `dist:dir` build, point it at
`release/dir/mac-arm64/OmniSynth.app/Contents/MacOS/OmniSynth` instead.
Archive verification checks the build commit embedded in the app so an archive
from an older checkout cannot be reported as the current release.

Verification mounts the DMG read-only, extracts the ZIP with Apple's ditto,
compares executable and ASAR payloads with the original `.app`, checks bundle
and URL identities, and launches the mounted executable. Signed verification
also checks the DMG signature and stapled ticket, and requires deep/strict
app codesign, the Omni Aura Developer ID team
`HS4W876DT9`, hardened runtime, Gatekeeper acceptance and a stapled ticket
on all three app copies. SHA256SUMS covers both distributables.

The UI smoke uses a disposable home/profile and no inference credentials, attaching over CDP (`OMNISYNTH_QA_PORT`) rather than Node Inspector so packaged builds keep `enableNodeCliInspectArguments: false` and strip direct-argv `--remote-debugging-*` flags. It
exercises Settings, track editing, play/stop controls, bridge state, denial of
unauthenticated/browser-origin bridge requests, and profile persistence after
reload. A neighboring Ditto state fixture must remain byte-for-byte intact.
This is not audio-output, real-account, real-keychain, or simultaneous live
Ditto-process proof. Keep those limits beside a green package run. QA skips
protocol registration so it does not replace the workstation's installed app
association. QA profiles remain under ignored `.tmp/` for diagnosis.

## Owner setup: signing access is a separate step

Use an existing Omni Aura Developer ID Application identity on a trusted
signing Mac, or provision its encrypted export and a notarization API key in
the protected [OmniSynth release environment](https://github.com/omniaura/omnisynth/settings/environments).
A certificate visible in Apple Developer still requires its matching private
key. An authorized maintainer must complete any Keychain or Apple sign-in
prompts privately.

The GitHub workflow expects these environment secrets:

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE_BASE64` | Base64-encoded encrypted Developer ID Application `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | Password for that `.p12` |
| `APPLE_API_KEY_BASE64` | Base64-encoded App Store Connect notarization `.p8` |
| `APPLE_API_KEY_ID` | Key ID for that `.p8` |
| `APPLE_API_ISSUER_ID` | Issuer ID of the key's team |

The workflow decodes the key to a private temporary directory during signing
and removes the directory when the step exits. Secret names confirm
configuration presence. The signed artifact checks confirm the values work.
The release environment must stay restricted to `main` with administrator
bypass off. Signing runs automatically without a manual reviewer.

## Windows

`bun run dist:win` builds `release/OmniSynth-<version>-windows-x64.exe`, a
per-user NSIS installer that needs no administrator. It installs to
`%LOCALAPPDATA%\Programs\omnisynth` and keeps songs and settings in
`%APPDATA%\OmniSynth`, including after an uninstall. Windows on Arm runs it
through emulation; there is no native Arm build.

`node scripts/verify-windows.mjs` installs the result on a clean machine, runs
the CLI from cmd, PowerShell, Git Bash and a console window, checks the fuses,
launch guards and `app.asar` integrity, drives the studio, then reinstalls and
uninstalls. It refuses to run where OmniSynth is already installed. The Windows
job uses no secrets and holds only read-only repository permissions; it hands
the verified files and manifest digest to **publish** for upload.

**The installer is not code-signed.** SmartScreen warns people until it is. The
release therefore never installs a Windows update by itself: the app reads
`windows-x64.json` from the latest release after 30 seconds and every four hours,
and offers to open the download. Verify downloads with `SHA256SUMS-windows.txt`
and `provenance-windows.json`, which records `signed: false`. The Mac
`SHA256SUMS.txt` is unchanged because the Homebrew tap reads it. To sign, add a
Windows certificate to the `omnisynth-release` environment, sign in the release
job only, and check the signature in `verify-windows.mjs`. Automatic updates
should wait for that.

If only **package-windows** or **publish** failed, use **Re-run failed jobs** on
that run. The draft keeps the verified Mac files and its reserved version.

## Coexistence contract

| Surface | OmniSynth | Current Ditto Desktop |
| --- | --- | --- |
| Bundle id | `com.omniaura.omnisynth` | `ai.omniaura.ditto.desktop` |
| App/executable | `/Applications/OmniSynth.app` / `OmniSynth` | `/Applications/Ditto.app` / `Ditto` |
| macOS user data / Chromium profile | `~/Library/Application Support/OmniSynth` | `~/Library/Application Support/Ditto` |
| Encrypted store | own profile's `secrets.json`; Electron safeStorage | Ditto's own identity vault/profile |
| Keychain | Electron app name `OmniSynth` (set before ready) | Electron app name `Ditto` / own passkey group |
| Scheme declared by package | `omnisynth://` | No OmniSynth scheme in Ditto package |
| Bridge | own `bridge.json`, random loopback port and token | client only when integration is available |
| Release home / tag | `omniaura/omnisynth`, `v…` | current Ditto pipeline/repository unchanged |
| Assets | `OmniSynth-…-mac-arm64.*` | `Ditto-…-mac-arm64.*` |
| Update feed | GitHub Releases mac-arm64.json | independently managed by Ditto |

Single-instance locking follows OmniSynth's own profile. No shared keychain
access group is added. The existing credential fallback reads CLI or legacy
Ditto account files read-only; this is intentional integration, not shared
storage ownership. It targets legacy `~/.t3` / `~/.ditto` files and does **not**
prove shared sign-in with the current ditto-app identity vault. This change
does not migrate, delete, import or modify those files or change either app's
account. The current Ditto integration needs its own acceptance test.

Before a public candidate is accepted, an owner QA session should install both
apps side by side (preserve any existing installs), launch both, verify each
has its own process/profile and only OmniSynth handles its scheme, restart
both with independent settings, and check real safeStorage keychain service
labels. Do not test against somebody else's account or replace an existing
app without authorization. Intel macOS and Linux releases are not built.

## Licensing evidence and public distribution gate

The owner selected AGPL-3.0-only for the full Electron app on 2026-11-04.
The root LICENSE and package metadata now agree. Hydra is retained; the
current DAW uses Tone.js and includes a separate Strudel live-code surface.
The original MIDI Gen MIT notice is retained in `third-party/`.
Packaging includes this checkout's application source, installed production
dependency source, dependency inventory and license notices under
`Contents/Resources/licensing/`. See [LICENSING.md](LICENSING.md).
Electron's own license and Chromium notices remain in its packaged resources.
The independent Bevy experiment retains its own MIT license.

AGPL selection does not publish the private repository, configure signing
secrets, notarize a package or activate an updater. Validate matching source,
dependency notices and any additional asset terms before public distribution.

## Recovery

1. Inspect `gh run list -w Release` and `gh run view RUN_ID --log-failed`.
   Confirm the failed commit is still on main and check whether a newer
   release already includes it. Never re-publish a superseded build.
   If the Mac job says "not acquired by Runner of type hosted", GitHub had no
   free Mac and nothing was built. The 15-minute wait is GitHub's and can't be
   raised here. **Rerun lost Macs** starts such a run again, up to 16 attempts
   within 24 hours, while it is the newest run and its commit is still current.
   It leaves every other failure alone. To use GitHub's paid Macs for releases,
   set the repository variable `OMNISYNTH_RELEASE_MAC` to `macos-15-xlarge`;
   remove it to go back.
2. If the latest release is missing, malformed or outside main history,
   stop and investigate the repository and tag history. Never guess a
   baseline. If it changed during packaging, start a fresh run on main.
3. After correcting a transient failure, use
   `gh workflow run release.yml --ref main`. CI recomputes the version and
   skips occupied draft/tag numbers by advancing patch. Preserve the old
   objects for inspection. For a bad published build, revert or fix it
   through a new PR and roll forward. Never replace a signed asset.
4. Check `gh release view --json tagName,assets`. In an empty directory,
   download all assets for that tag with `gh release download TAG -R omniaura/omnisynth`
   and run `shasum -a 256 -c SHA256SUMS.txt`. Match provenance source and
   workflow SHAs to the tag commit. Check signed, notarizationVerified,
   published and updaterEnabled. Confirm mac-arm64.json points to the same
   tag and ZIP with matching size and SHA-256. Test a signed upgrade on a
   disposable Mac install before claiming end-to-end installation.
5. If automatic checks fail, use **Retry Update** or **Download Latest Release**
   in the app menu. Older clients can use [GitHub Releases](https://github.com/omniaura/omnisynth/releases/latest).
   Keep Gatekeeper enabled. Save work and quit before replacing the app.
6. For tap-only failures, dispatch `gh workflow run release.yml --ref main -f homebrew_only=true`.
   The scheduled sync also retries. Leave the signed release in place.

## Historical closeout (2026-11-08)

The following notes describe past attempts. Use the workflow above for current releases.

The full Electron candidate now integrates the selected Light loom icon from
main commit `c1f420863b14f423bb4b02ea91f739b83239f6c5`. Artifact verification
compares the icon in the built app, DMG and ZIP to `build/icon.icns`, and records
its SHA-256 in provenance. The selected icon hash is
`9d94363ab870b79a8f972fcab737a2d4fa846769df058666e96109fc97ff77fc`.
Both unsigned and signed workflows exercise the continuing-conversation fixture.

The November 4 package failure came from a later bridge review suggestion that
used a tool result before its declaration and removed the local-history guard.
The closeout restores the guard and records completed external calls only while
the Producer is idle. Solid is pinned to 1.9.18, carrying the reviewed
serialization dependency correction into the full Electron candidate.

Read-only preflight on November 8 found a valid local Omni Aura Developer ID
identity, but no repository/organization signing secrets or release environment
in `omniaura/omnisynth`. These observations do not prove private-key use,
notarization, or a signed release. The owner setup above remains the precise
credential gate; do not copy credentials from Ditto or weaken the environment
policy to make a release run. The installed app with a manually replaced icon
remains an unsigned QA candidate until a complete signed artifact passes
verification.

The closeout also checks that a completed question answer makes only one
model request and that a delayed older Strudel evaluation cannot stop a newer
pattern. Both checks failed against the prior candidate and passed after
restoring the ordinary-answer return and serializing frame transport commands.
External perception results no longer replace the artist's editable brief.
Stop also bypasses a pending evaluation: a three-second evaluation control
made Stop exceed its deadline before the fix. The current native fixture
requires a prompt stop reply, no frame reset, and stopped playback after the
old evaluation settles. Linux icon generation preserves both committed ICNS
files instead of replacing the selected Mac encoding.

macOS run 42529595791 passed build, DMG/ZIP/icon verification, packaged UI and
the conversation fixture, then failed only because GitHub's artifact storage
quota prevented retention. That run is package-test evidence, not a retained
download, signed/notarized artifact or release. Do not treat quota failure as
permission to delete unrelated artifacts, buy storage or change release policy.

The later macOS run 42534302246 exposed a real first-repair regression: the
frame kept the previous parser error after a valid evaluation cleared it.
Its packaged UI check failed before conversation QA, and artifact retention
also failed from quota. Restoring both error updates and error clears fixes
the independently reproduced native control, which now requires the first
valid replacement to succeed. The expanded native fixture passes after the
fix; a fresh macOS package run is still required.

Timeout teardown now sends a terminal disposal command before detaching the
old frame. That command invalidates its queued work, hushes and closes its
AudioContext, then acknowledges completion. A one-second removal fallback
bounds an unresponsive frame. The native test observes the real close promise
and `closed` context state; it failed on plain frame removal and passes with
the handshake, followed by successful recovery in a fresh frame. This proves
engine teardown, not physical speaker output.

Both Mac workflows now pass the built OmniSynth executable to the conversation
fixture. It verifies packaged identity and the launched executable path.
Checkout-mode native QA remains available on Boat; it is not packaged proof.

The November 8 attempt to configure required reviewers failed while the
repository was private and its GitHub plan lacked that feature. The public
repository now has a protected release environment. The owner approved
self-review on December 5. On December 12 the owner requested automatic signing.
Only main can deploy and administrator bypass remains disabled.

References: [electron-builder v26 macOS options](https://www.electron.build/v26/docs/mac/),
[Electron notarization](https://github.com/electron/notarize),
[Omar signing handoff](https://heyditto.slack.com/archives/D0AV3JCCDN3/p1793566970046399).
