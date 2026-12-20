# OmniSynth contributor instructions

## Every push to main can ship

Read [the release runbook](docs/MACOS_RELEASE.md) before changing packaging,
CI, versioning or updates. Use a reviewed PR. Keep the intended Conventional
Commit prefix in the **squash title**. Check all commits that will reach main.

| Change | Example squash title | Bump |
| --- | --- | --- |
| Fix, security patch or dependency refresh | `fix(security): reject unsafe input` | patch |
| New capability | `feat(cli): add a renderer` | minor |
| Incompatible API or format | `feat(api)!: remove legacy format` | major |

A breaking footer also selects major. The highest change since the latest
stable release wins. Unknown prefixes, docs and maintenance default to patch.
Never rely on a skip marker. Never bump package.json for a routine release,
push a release tag, upload replacement assets or publish from a workstation.
CI stamps the app and CLI together. Keep signing confined to the main-only
release environment. Never expose signing material to PR jobs.

## Before and after merge

- Run `bun install --frozen-lockfile`, `bun run typecheck`, `bun run test:release`
  and relevant feature tests. Require build and Mac package QA to pass.
- For a dry run on a full checkout with tags, run
  `node scripts/semantic-release.mjs "$(gh release view --json tagName --jq .tagName)"`.
  Include the intended squash title when interpreting a branch preview.
- After merge, follow Release and verify the tag, provenance, checksums,
  update feed, bundled and standalone CLI versions, then check the tap.
  A queued run can be superseded. Verify that the published commit includes
  your change. Report any unverified step.
- Follow [recovery](docs/MACOS_RELEASE.md#recovery) for failed runs. Keep
  existing tags and drafts intact. Update the runbook and tests alongside
  changes to `scripts/semantic-release.mjs` or the release workflow.

## Keep the UI and CLI in sync

Ship every musical action in the desktop UI and the omnisynth CLI together.
Use a shared implementation and expose live actions to Producer through the
bridge. Include inspection, editable parameters, errors, examples in CLI help
and a parity test in the same PR. Check matching musical output and project
round trips. Document any OS-only interaction such as choosing a file.
