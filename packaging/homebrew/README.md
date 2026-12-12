# Homebrew packaging

The [semantic release workflow](../../docs/MACOS_RELEASE.md) stamps the desktop app and CLI together.
Use the published tag for the shipped version. CI owns version changes.

Source of truth for OmniSynth's entries in
[omniaura/homebrew-tap](https://github.com/omniaura/homebrew-tap). The tap
workflow updates the URLs, version, and checksums through a PR after a signed
release. Use the commands below when a release also needs a change to the
package definitions.

| File | Tap path | Installs | Published |
|---|---|---|---|
| `omnisynth.rb` | `Formula/omnisynth.rb` | `brew install omniaura/tap/omnisynth`: the CLI on Homebrew's Node; Chromium is fetched on first render (`omnisynth setup`) | every release |
| `omnisynth-app.rb` | `Casks/omnisynth-app.rb` | `brew install --cask omniaura/tap/omnisynth-app`: OmniSynth.app plus its bundled `omnisynth-app-cli` | only once a release is Developer ID signed and notarized |

Homebrew needs the SHA-256 of the actual published assets. Download
`SHA256SUMS.txt`, the CLI tarball and signed ZIP from the same release and
verify the checksums. From the OmniSynth checkout, set `version` to the
published version without its leading `v` and `assets` to that download
directory. Run:

```sh
cli_hash=$(shasum -a 256 "$assets/omnisynth-cli-$version.tar.gz" | cut -d' ' -f1)
zip_hash=$(shasum -a 256 "$assets/OmniSynth-$version-mac-arm64.zip" | cut -d' ' -f1)
node scripts/homebrew-formula.mjs formula --version "$version" --sha256 "$cli_hash" > "$tap/Formula/omnisynth.rb"
node scripts/homebrew-formula.mjs cask --version "$version" --sha256 "$zip_hash" > "$tap/Casks/omnisynth-app.rb"
```

Set `tap` to the tap checkout and create its `Formula` and `Casks` directories
before generating the files. Test the formula with `brew test omniaura/tap/omnisynth` and run
`omnisynth-app-cli --version` after installing the cask.

Validate a formula change locally without publishing anything:

```sh
node scripts/build-cli.mjs --tarball            # release/omnisynth-cli-<version>.tar.gz
node scripts/homebrew-local-test.mjs            # scratch tap, install, brew test, brew audit, uninstall
node scripts/cli-parity.mjs                     # tarball vs checkout render: same PCM within 1 LSB
```

Package QA and CI run both on every pull request.
