# OmniSynth Security Ledger

Running log of verified vulnerabilities, fixes, clean audits, and owner-only actions for `omniaura/omnisynth`.

## Findings

| Date | Area | Finding | Severity | PR | Status |
| --- | --- | --- | --- | --- | --- |
| 2026-12-05 | Network / CLI render | `omnisynth render`, `check`, and `sounds` ran untrusted Strudel code with no SSRF URL policy and injected `Access-Control-Allow-Origin: *`, allowing loopback/metadata reads and exfiltration. | High | #30 | Fixed |
| 2026-12-05 | Network / CLI render | WebSocket (`ws://`/`wss://`) bypassed `urlPolicy`, `allowUrl`, and `--offline` in both Playwright (`context.route`) and Electron (`ses.protocol.handle`) render hosts; render-page server lacked CSP and `Host` validation; Electron render window lacked navigation/popup/webview/permission blocks. | High | #30 | Fixed |
| 2026-12-05 | Network / CLI samples | `cli/samples.ts` had trailing-dot internal host bypasses (`localhost.`, `*.internal.`), bare-hostname `--samples` scheme/port downgrade (`github:` allowed plaintext `http://raw.githubusercontent.com`), `alias:` non-http(s) acceptance, no DNS IP validation/pinning (DNS rebinding & IPv4-mapped IPv6), unbounded asset response size, cache dir `..` escape, and concurrent write temp-file race. | High | #30 | Fixed |
| 2026-12-05 | CLI / Secrets | Headless Chromium launched by `cli/browser.ts` inherited API-key/token environment variables (`DITTO_API_KEY`, `OMNISYNTH_DITTO_KEY`, `GEMINI_API_KEY`, etc.). | Medium | #30 | Fixed |
| 2026-12-05 | Electron / Bridge & Consent | Local bridge `/generate` and MCP `omnisynth_generate` read arbitrary file-path attachments (including sensitive credential/config paths and symlinks) from disk before user consent ran, and the consent dialog omitted attached files. | High | #31 | Fixed |
| 2026-12-05 | Electron / Renderer & Navigation | Main `BrowserWindow` lacked `sandbox: true`, `will-navigate`, `will-attach-webview`, and deny-all permission handlers; navigating the window to an untrusted URL retained the privileged `window.omnisynth` preload; IPC handlers lacked `senderFrame` + trusted-origin checks and argument allowlists (`providers:setKey`/`clearKey` accepted arbitrary keys in `secrets.json`, `providers:setCustom` accepted arbitrary URL schemes/credentials, `files:saveJson` accepted unsanitized filenames). | High | #31 | Fixed |
| 2026-12-05 | Electron / Bridge & Frame Isolation | `window.omnisynth.bridge.info()` exposed the plaintext bridge bearer token to the renderer; loopback bridge accepted arbitrary `Host` headers (DNS rebinding); desktop `/strudel/` iframe and spawned workers were not restricted at the Electron `webRequest` layer from reaching bridge API routes or loopback/internal hosts and WebSockets; `secrets.json` and `bridge.json` lacked explicit `chmodSync(0o600)`. | Medium | #31 | Fixed |
| 2026-12-05 | CLI & Electron / Secrets | `cli/listen.ts` (`viaGemini`) sent `x-goog-api-key` without `redirect: "error"`, leaking custom credential headers across HTTP 3xx cross-origin redirects; authenticated fetch calls in `cli/ditto.ts`, `cli/listen.ts`, `electron/ditto.ts`, `electron/inference.ts`, and `src/agent/client.ts` lacked `redirect: "error"`. | High | TBD | In Progress |
| 2026-12-05 | CLI & Electron / Secrets | `cli/ditto.ts` never stored `keyId` or revoked replaced CLI endpoint keys when switching models/re-minting, used 32-bit FNV-1a instead of SHA-256 for account fingerprinting, and omitted `chmodSync(0o600)` on cache drop; error redaction missed `dk_`/`ek_`/`AIza`/`Bearer` patterns and was missing from desktop/browser inference & Ditto API errors; `ffmpeg` subprocesses inherited API-key environment variables. | Medium | TBD | In Progress |
| 2026-12-05 | CLI / Filesystem & Subprocess | `cli/mixcheck.ts` (`stemPaths`) resolved `.stems.json` manifest entries without path-containment or symlink checks (allowing directory traversal); `cli/compose.ts` wrote temporary check renders to a predictable `/tmp` path; `cli/analyze.ts`/`cli/listen.ts` invoked `ffmpeg` without `-protocol_whitelist file`; `cli/ditto.ts` passed user queries/content to `heyditto` without `--` option terminators. | Medium | TBD | In Progress |

## Open / Queued Areas (Next Passes)

- Supply-chain dependency audit remediation, Electron/Chromium version upgrade, and Electron fuses / ASAR integrity.
- `bevy-slice` module review (if shipped or invoked by build/runtime).

## Areas Reviewed Clean

| Date | Area | Notes |
| --- | --- | --- |
| 2026-12-05 | GitHub Actions workflows (`.github/workflows/*.yml`) | All 4 workflows pin third-party actions to full commit SHAs, set `persist-credentials: false`, default to `permissions: contents: read` (only `release.yml` escalates on `refs/heads/main` with `omnisynth-release` environment), and avoid `pull_request_target` or untrusted event interpolation in `run:`. |
| 2026-12-05 | Hydra iframe isolation (`hydra/`, `src/components/HydraCanvas.tsx`, `electron/strudel-assets.ts`) | Still runs in `sandbox="allow-scripts"` (opaque origin, no preload, no `window.omnisynth`), `hydra` CSP enforces `default-src 'none'` with no network access, and static/runtime tests pass. |

## Owner Actions

- **Branch protection & release environment**: Verify `main` branch protection requires passing CI + Package QA + code review and restricts force pushes; verify `omnisynth-release` GitHub Environment requires maintainer approval before signing/notarizing releases.
- **Homebrew tap secret scoping**: Verify `HOMEBREW_TAP_GITHUB_TOKEN` (used by `.github/workflows/release.yml`'s `update-tap` job) is scoped to the protected `omnisynth-release` environment (with least-privilege fine-grained repo permissions restricted to `omniaura/homebrew-tap` only) so non-release workflows cannot access it.
- **Apple signing & Homebrew tap**: Ensure `omniaura/homebrew-tap` formulas/casks are updated only from verified `release/SHA256SUMS.txt` outputs of signed releases.
