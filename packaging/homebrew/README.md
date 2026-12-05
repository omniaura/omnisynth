# Homebrew packaging

Source of truth for OmniSynth's entries in
[omniaura/homebrew-tap](https://github.com/omniaura/homebrew-tap). The release
workflow (`.github/workflows/release.yml`) fills in `version`/`url`/`sha256`
and pushes them to the tap.

| File | Tap path | Installs | Published |
|---|---|---|---|
| `omnisynth.rb` | `Formula/omnisynth.rb` | `brew install omniaura/tap/omnisynth`: the CLI on Homebrew's Node; Chromium is fetched on first render (`omnisynth setup`) | every release |
| `omnisynth-app.rb` | `Casks/omnisynth-app.rb` | `brew install --cask omniaura/tap/omnisynth-app`: OmniSynth.app plus its bundled `omnisynth` | only once a release is Developer ID signed and notarized |

The cask stays here until then: an unsigned app downloaded through Homebrew is
quarantined and Gatekeeper refuses to open it. The sha256 values committed here
are placeholders; the workflow writes the real ones into the tap copy.

Validate a formula change locally without publishing anything:

```sh
node scripts/build-cli.mjs --tarball            # release/omnisynth-cli-<version>.tar.gz
node scripts/homebrew-local-test.mjs            # scratch tap, install, brew test, brew audit, uninstall
```
