# OmniSynth Security Ledger

Running log of verified vulnerabilities, fixes, clean audits, and owner-only actions for `omniaura/omnisynth`.

## Findings

| Date | Area | Finding | Severity | PR | Status |
| --- | --- | --- | --- | --- | --- |
| 2026-12-05 | Network / CLI render | `omnisynth render`, `check`, and `sounds` ran untrusted Strudel code with no SSRF URL policy and injected `Access-Control-Allow-Origin: *`, allowing loopback/metadata reads and exfiltration. | High | This PR | Fixed |
| 2026-12-05 | Network / CLI render | WebSocket (`ws://`/`wss://`) bypassed `urlPolicy`, `allowUrl`, and `--offline` in both Playwright (`context.route`) and Electron (`ses.protocol.handle`) render hosts; render-page server lacked CSP and `Host` validation; Electron render window lacked navigation/popup/webview/permission blocks. | High | This PR | Fixed |
| 2026-12-05 | Network / CLI samples | `cli/samples.ts` had trailing-dot internal host bypasses (`localhost.`, `*.internal.`), bare-hostname `--samples` scheme/port downgrade (`github:` allowed plaintext `http://raw.githubusercontent.com`), `alias:` non-http(s) acceptance, no DNS IP validation/pinning (DNS rebinding & IPv4-mapped IPv6), unbounded asset response size, cache dir `..` escape, and concurrent write temp-file race. | High | This PR | Fixed |
| 2026-12-05 | CLI / Secrets | Headless Chromium launched by `cli/browser.ts` inherited API-key/token environment variables (`DITTO_API_KEY`, `OMNISYNTH_DITTO_KEY`, `GEMINI_API_KEY`, etc.). | Medium | This PR | Fixed |

## Open / Queued Areas (Next Passes)

- Electron desktop window isolation, navigation/permission policies, IPC validation, and local bridge attachment handling.
- CLI and desktop secret lifecycle, key revocation, redaction, file permissions, and child-process environment isolation.
- CLI filesystem, manifest, temp-file, and media-decoder subprocess hardening.
- Supply-chain dependency audit remediation, Electron/Chromium version upgrade, and Electron fuses / ASAR integrity.

## Areas Reviewed Clean

| Date | Area | Notes |
| --- | --- | --- |
| 2026-12-05 | GitHub Actions workflows (`.github/workflows/*.yml`) | All 4 workflows pin third-party actions to full commit SHAs, set `persist-credentials: false`, default to `permissions: contents: read` (only `release.yml` escalates on `refs/heads/main` with `omnisynth-release` environment), and avoid `pull_request_target` or untrusted event interpolation in `run:`. |
| 2026-12-05 | Hydra iframe isolation (`hydra/`, `src/components/HydraCanvas.tsx`, `electron/strudel-assets.ts`) | Still runs in `sandbox="allow-scripts"` (opaque origin, no preload, no `window.omnisynth`), `hydra` CSP enforces `default-src 'none'` with no network access, and static/runtime tests pass. |

## Owner Actions

- **Branch protection & release environment**: Verify `main` branch protection requires passing CI + Package QA + code review and restricts force pushes; verify `omnisynth-release` GitHub Environment requires maintainer approval before signing/notarizing releases.
- **Apple signing & Homebrew tap**: Ensure `omniaura/homebrew-tap` formulas/casks are updated only from verified `release/SHA256SUMS.txt` outputs of signed releases.
