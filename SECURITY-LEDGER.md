# OmniSynth Security Ledger

Running log of verified vulnerabilities, fixes, clean audits, and owner-only actions for `omniaura/omnisynth`.

## Findings

| Date | Area | Finding | Severity | PR | Status |
| --- | --- | --- | --- | --- | --- |
| 2026-12-05 | Network / CLI render | Added SSRF URL policy and origin-scoped CORS enforcement for headless CLI render, check, and sounds commands (tracked in #30). | High | #30 | Fixed |
| 2026-12-05 | Network / CLI render | Hardened headless render hosts with WebSocket blocking, strict CSP, `Host` validation, and Electron navigation/popup/permission guards (tracked in #30). | High | #30 | Fixed |
| 2026-12-05 | Network / CLI samples | Tightened sample-bank host/scheme validation, added DNS IP pinning, response size caps, cache path containment, and atomic cache writes (tracked in #30). | High | #30 | Fixed |
| 2026-12-05 | CLI / Secrets | Stripped sensitive credential environment variables when spawning headless browser render processes (tracked in #30). | Medium | #30 | Fixed |
| 2026-12-05 | Electron / Bridge & Consent | Deferred attachment file reads until after explicit user consent displaying all attached paths and enforced sensitive-path and symlink restrictions (tracked in #31). | High | #31 | Fixed |
| 2026-12-05 | Electron / Renderer & Navigation | Enabled renderer sandboxing, navigation/webview/permission blocks, trusted-sender IPC verification, and IPC argument allowlists/sanitization (tracked in #31). | High | #31 | Fixed |
| 2026-12-05 | Electron / Bridge & Frame Isolation | Removed bridge token exposure from renderer IPC, added bridge `Host` validation, enforced desktop session request filtering, and tightened secret file modes (tracked in #31). | Medium | #31 | Fixed |
| 2026-12-05 | CLI & Electron / Secrets | Disabled automatic redirects on authenticated API requests across CLI, Electron, and browser inference clients (tracked in #32). | High | #32 | Fixed |
| 2026-12-05 | CLI & Electron / Secrets | Added endpoint key revocation, SHA-256 account fingerprinting, `0600` cache modes, broader credential error redaction, and sanitized `ffmpeg` environments (tracked in #32). | Medium | #32 | Fixed |
| 2026-12-05 | CLI / Filesystem & Subprocess | Added stem manifest containment/symlink checks, secure temporary render paths, `ffmpeg` protocol whitelisting, and `--` option terminators (tracked in #32). | Medium | #32 | Fixed |
| 2026-12-05 | Packaging / Electron Fuses | Hardened packaged Electron fuses, enabled ASAR integrity validation, and removed unused audio-input entitlement (tracked in #33). | High | #33 | Fixed |
| 2026-12-05 | Supply Chain / Dependencies | Upgraded Electron and production/transitive dependencies to resolve audited security advisories (tracked in #33). | High | #33 | Fixed |
| 2026-12-05 | Electron / QA Flags | Restricted QA debugging port parsing to strict numeric TCP ports before passing Chromium switches (tracked in #33). | Medium | #33 | Fixed |
| 2026-12-05 | CLI / Bridge Client | Validated bridge port/token metadata, disabled redirects on authenticated bridge requests, and redacted tokens in client error output (tracked in #34). | Medium | #34 | Fixed |
| 2026-12-05 | CLI / Secrets Cache | Synchronized and atomically persisted CLI endpoint cache updates across concurrent invocations (tracked in #34). | Medium | #34 | Fixed |
| 2026-12-05 | Native Slice / Bridge | Switched native bridge bearer-token verification to constant-time comparison and restricted Unix directory permissions to `0700` (tracked in #34). | Low | #34 | Fixed |
| 2026-12-05 | Renderer / Engine Deserialization | Restricted song and patch deserialization to allowlisted synth types and own-property lookups, preventing preset clobbering (tracked in #35). | High | #35 | Fixed |
| 2026-12-05 | Renderer / Engine & Songs Bounds | Bounded song import, effect, generative-operation, and file-open limits and scoped song storage keys (tracked in #35). | Medium | #35 | Fixed |
| 2026-12-05 | Electron / Provider Config & URL Validation | Hardened provider config parsing, service base URL validation, NUL-delimited login-env framing, and login shell path verification (tracked in #36). | Medium | #36 | Fixed |
| 2026-12-05 | Electron / Secrets & Bridge Persistence | Switched secret and bridge state writes to atomic `0600` temp-file renames, added safe key lookups, and disabled redirects on local provider checks (tracked in #36). | Low | #36 | Fixed |
| 2026-12-05 | CLI / Render-Page Trust Boundary | Validated untrusted render-page metadata, stem paths, and chunked PCM transfers at the host boundary (tracked in #37). | High | #37 | Fixed |
| 2026-12-05 | CLI / Crafted WAV & DSP DoS | Added regular-file, sample-rate, channel-count, and decoded-size bounds to WAV parsing and loudness/DSP analysis (tracked in #37). | High | #37 | Fixed |
| 2026-12-05 | CLI / Mix, Song, Listen & Prototype Lookups | Bounded mix/EQ/song/compose/listen inputs and replaced unguarded property lookups with own-property checks (tracked in #37). | Medium | #37 | Fixed |
| 2026-12-05 | Electron & CLI / Auth Base URLs & HTTP Bounds | Validated configured auth/router base URLs, bounded HTTP response reads, and redacted credentials from network errors (tracked in #38). | High | #38 | Fixed |
| 2026-12-05 | Electron / Attachment & Main-Process File I/O | Enforced descriptor-bound regular-file and size checks across attachment, song, and credential file reads (tracked in #38). | High | #38 | Fixed |
| 2026-12-05 | Electron / Deep Links, Consent, Bridge & CLI Link | Bounded deep-link, drop-grant, and IPC sizes, clarified truncated consent previews, and made CLI link replacement atomic (tracked in #38). | Medium | #38 | Fixed |
| 2026-12-06 | Renderer / Agent & Audio-Analysis DoS | Eliminated quadratic JSON scanning and added size, sample-rate, and loop bounds to browser audio analysis (tracked in #39). | High | #39 | Fixed |
| 2026-12-06 | Renderer / MIME, CSS, CSP, Orchestrator & Frame Hardening | Restricted attachment MIME/CSS validation, tightened renderer CSP, added orchestrator tool/turn caps, and hardened frame message and lookup checks (tracked in #39). | Medium | #39 | Fixed |
| 2026-12-06 | CLI / Stems Symlinks, Prototype Lookups & DSP DoS | Enforced stem directory symlink containment, own-property lookups, linear-time DSP analysis, and valid numeric guards (tracked in #41). | High | #41 | Fixed |
| 2026-12-06 | Packaging / Source Bundle Secret Leakage & Release Scripts | Excluded signing material from source archives, hardened upstream downloads and notice collection, and validated release/QA script inputs (tracked in #41). | High | #41 | Fixed |
| 2026-12-06 | CLI / Argument Parser, Loudness Bounds & Render-Host Defense | Added own-property/numeric bounds to CLI flag parsing and DSP limits, and expanded Electron render-host scheme blocking (tracked in #41). | Medium | #41 | Fixed |
| 2026-12-06 | CLI / Render-Page Realm & Check DoS | Locked render-page host globals, added own-property map lookups, bounded check/chunk operations, and isolated consecutive check runs (tracked in #42). | High | #42 | Fixed |
| 2026-12-06 | CLI / Strudel Scanner ReDoS & File/Song Validation | Replaced quadratic Strudel lint/chord scans, hardened file/stem cleanup against symlinks, and validated malformed song sections (tracked in #42). | High | #42 | Fixed |
| 2026-12-06 | Renderer / Settings, Bridge Serialization, Songs & Tool Guards | Validated persisted settings/song storage, added safe provider lookups, serialized external generate jobs, and tightened tool/QA input checks (tracked in #42). | Medium | #42 | Fixed |
| 2026-12-06 | CLI / Sample Cache Symlinks & Credentialed URLs | Rejected credentialed sample URLs, enforced no-follow bounded cache reads, and switched negative cache writes to exclusive atomic renames (tracked in #43). | High | #43 | Fixed |
| 2026-12-06 | CLI / Direct-WAV OOM Bypass & Analysis DoS | Enforced descriptor-bound file-size limits on direct WAV decoding and added sample-rate and window bounds to PCM analysis (tracked in #43). | High | #43 | Fixed |
| 2026-12-06 | CLI & Electron / Ditto Cache, Local Servers, CLI Guards & Engine Bounds | Hardened endpoint cache reads/locks, local asset servers, CLI input validation, and engine/modulation collection bounds (tracked in #43). | Medium | #43 | Fixed |
| 2026-12-06 | Electron / Ditto Endpoint Privacy & Device Login | Required explicit privacy flags before reusing endpoints, validated device verification URLs, and bounded login polling timing (tracked in #44). | High | #44 | Fixed |
| 2026-12-06 | Electron / Main-Process File I/O, Sensitive Paths & Frame URL Policy | Enforced bounded no-follow reads for secret/provider files, expanded blocked attachment paths, and added redirect/frame-navigation guards (tracked in #44). | High | #44 | Fixed |
| 2026-12-06 | Desktop Strudel Frame, Bridge, CLI Client & Conversation Guards | Added initial Strudel query caps, primordial binding, bounded bridge/client reads, trusted drop checks, and malformed tool-call guards (tracked in #44). | Medium | #44 | Fixed |
| 2026-12-06 | Electron / Hydra & Strudel Subframe Navigation Isolation | Enforced frame-navigation rules ahead of subresource schemes, added `will-frame-navigate` policy, and bound Hydra frame primordials (tracked in #45). | High | #45 | Fixed |
| 2026-12-06 | CLI / Render-Host Navigation & Query Bounds | Restricted render-host navigations/popups, added chunked pre-probed pattern queries, and captured render-page primordials (tracked in #45). | High | #45 | Fixed |
| 2026-12-06 | Electron & CLI / Credential Symlinks, External Links, Inference & Launcher | Enforced no-follow credential reads, allowlisted external billing links, bounded inference inputs, and hardened the bundled CLI launcher (tracked in #45). | Medium | #45 | Fixed |
| 2026-12-06 | Network / WebRTC Isolation & Device Permissions | Disabled WebRTC transport surfaces across untrusted desktop/CLI sandboxes and added deny-all Electron device/display/Bluetooth handlers (tracked in #46). | High | #46 | Fixed |
| 2026-12-06 | Desktop & CLI / Strudel & Hydra Sandbox Bounds | Deferred Strudel autostart behind pre-allocation span/CPS/reverb bounds, captured CLI render primordials, and capped Hydra surface dimensions (tracked in #46). | High | #46 | Fixed |
| 2026-12-06 | Electron & CLI / Request Budget, Popups, Attachment Reads & IPC Bounds | Fixed pre-stringify UTF-8 byte estimation, restricted subframe popups, enforced no-follow attachment grant reads, and bounded IPC/bridge inputs (tracked in #46). | Medium | #46 | Fixed |
| 2026-12-06 | Sandbox / Strudel & CLI | Security hardening for desktop Strudel and CLI render-host isolation tracked in #47; exploit details are not recorded here. | High | #47 | Fixed |
| 2026-12-06 | Network / Desktop Electron | Connection-pinned outbound HTTPS validation and tighter desktop session protocol scoping tracked in #47; exploit details are not recorded here. | High | #47 | Fixed |
| 2026-12-06 | Desktop & CLI / Strudel & Web Audio | Live Strudel scheduler bounds and cumulative Web Audio allocation/decode limits tracked in #47; exploit details are not recorded here. | High | #47 | Fixed |
| 2026-12-06 | Electron / Bridge | Prompt length limits, decoded inline attachment byte caps, and `/health` method restrictions tracked in #47. | Medium | #47 | Fixed |
| 2026-12-07 | Sandbox / Hydra, Strudel & CLI | Expanded shared frame realm/DOM isolation across untrusted desktop and CLI surfaces tracked in #48; exploit details are not recorded here. | High | #48 | Fixed |
| 2026-12-07 | Desktop & CLI / Downloads | Added deny-all Chromium download cancellation across desktop Electron and CLI Playwright/Electron render hosts tracked in #48. | High | #48 | Fixed |
| 2026-12-07 | Sandbox / Graphics, GPU & Audio Bounds | Added shared 2D surface, WebGL GPU, and Hydra Web Audio bounds across untrusted frames plus pre-decode container validation for main-renderer audio analysis tracked in #48; exploit details are not recorded here. | High | #48 | Fixed |
| 2026-12-07 | Sandbox / Worklet, WebCodecs, WebGPU & Storage Isolation | Hardened `Worklet.prototype.addModule` loading with static-import prelude lockdown and strict bounds, disabled WebCodecs/WebGPU/persistent-storage/modal/cookie surfaces across untrusted frames, and expanded host storage clearing tracked in #49; exploit details are not recorded here. | High | #49 | Fixed |
| 2026-12-07 | Network & Memory / CLI Render-Host Asset Budget | Shared bounded host-fetch concurrency, queue, and aggregate in-flight memory accounting across CLI Playwright/Electron sample fetches and bounded cache stats logs tracked in #49; exploit details are not recorded here. | High | #49 | Fixed |
| 2026-12-07 | Sandbox / WebGL & 2D Graphics Coercion Hardening | Enforced single-coercion WebIDL argument handling across all WebGL1/2 allocation wrappers, `ImageData`, and `HTMLCanvasElement.prototype.transferControlToOffscreen` across untrusted frames tracked in #50; exploit details are not recorded here. | High | #50 | Fixed |
| 2026-12-07 | Sandbox / Web Audio Node & Context Bounds | Added cumulative live sample and instance bounds across `DelayNode`, `ConvolverNode`, `WaveShaperNode`, `PeriodicWave`, `AudioContext`, and Superdough audio helpers across Strudel and CLI render hosts tracked in #50; exploit details are not recorded here. | High | #50 | Fixed |
| 2026-12-07 | Sandbox / Browser Transport, Storage & Render-Host API Lockdown | Disabled additional network transport, cookie/filesystem storage, capture, speech, navigation, and hardware APIs across untrusted desktop/CLI sandboxes and locked deterministic render-page audio event hooks tracked in #50; exploit details are not recorded here. | Medium | #50 | Fixed |
| 2026-12-07 | Sandbox / Worklet Module Analyzer | Hardened `Worklet.prototype.addModule` lexical expression/division tracking across function/class expressions, default exports, contextual identifiers, and private fields tracked in #51; exploit details are not recorded here. | High | #51 | Fixed |
| 2026-12-07 | Sandbox / WebGL Container & Web Audio Curve Bounds | Added WebGL container-retainer VRAM accounting across framebuffers, VAOs, and transform feedbacks plus sequence/curve bounds on `WaveShaperNode` and `AudioParam.prototype.setValueCurveAtTime` tracked in #51; exploit details are not recorded here. | High | #51 | Fixed |
| 2026-12-07 | Network & Sandbox / Bounded Decompression, Protocol Scope & Media Surfaces | Enforced bounded host-side decompression without forwarding raw `Content-Encoding` across desktop/CLI fetchers, restricted unattributed desktop `devtools:`/`chrome-extension:` exemptions, and disabled unused sandbox decompression and font-loading APIs tracked in #51; exploit details are not recorded here. | High | #51 | Fixed |

## Open / Queued Areas (Next Passes)

- Periodic regression review across `electron/`, `src/`, `cli/`, and `scripts/`, plus auditing any newly introduced features or dependency updates.
- Remaining dev-only `electron-builder` transitive advisories (`tar@7`, `minimatch@10`, `glob@14` awaiting upstream `electron-builder` / `@electron/asar` major bumps).
- Note on `enableNodeCliInspectArguments`: kept enabled in `electron-builder.json` because `scripts/verify-macos.mjs` / `scripts/package-smoke.mjs` launch the packaged app via Playwright `_electron.launch()` (`--inspect=0`); reconsider disabling on signed builds if Package QA migrates to a non-inspector driver.

## Areas Reviewed Clean

| Date | Area | Notes |
| --- | --- | --- |
| 2026-12-05 | GitHub Actions workflows (`.github/workflows/*.yml`) | All 4 workflows pin third-party actions to full commit SHAs, set `persist-credentials: false`, default to `permissions: contents: read` (only `release.yml` escalates on `refs/heads/main` with `omnisynth-release` environment), and avoid `pull_request_target` or untrusted event interpolation in `run:`. |
| 2026-12-05 | Hydra iframe isolation (`hydra/`, `src/components/HydraCanvas.tsx`, `electron/strudel-assets.ts`) | Still runs in `sandbox="allow-scripts"` (opaque origin, no preload, no `window.omnisynth`), `hydra` CSP enforces `default-src 'none'` with no network access, and static/runtime tests pass. |
| 2026-12-05 | `bevy-slice` native engine, audio, and QA scripts (`bevy-slice/src/{main,engine,audio}.rs`, `bevy-slice/scripts/*.py`) | Bounded HTTP parser (8 KiB header/body caps, 1s/4s timeouts), loopback-only `Host` + `Origin` rejection, `O_CREAT|O_EXCL` `0600` `bridge.json`, validated MIDI/BPM/gain ranges, bounded 64-item command queue, and owned-process-only QA cleanup (bridge auth timing & dir mode hardened in #34). |

## Owner Actions

- **Branch protection & release environment**: Verify `main` branch protection requires passing CI + Package QA + code review and restricts force pushes; verify `omnisynth-release` GitHub Environment requires maintainer approval before signing/notarizing releases.
- **Homebrew tap secret scoping**: Verify `HOMEBREW_TAP_GITHUB_TOKEN` (used by `.github/workflows/release.yml`'s `update-tap` job) is scoped to the protected `omnisynth-release` environment (with least-privilege fine-grained repo permissions restricted to `omniaura/homebrew-tap` only) so non-release workflows cannot access it.
- **Apple signing & Homebrew tap**: Ensure `omniaura/homebrew-tap` formulas/casks are updated only from verified `release/SHA256SUMS.txt` outputs of signed releases.
