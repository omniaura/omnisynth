cask "omnisynth-app" do
  arch arm: "arm64"

  version "0.2.0"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"

  url "https://github.com/omniaura/omnisynth/releases/download/v#{version}/OmniSynth-#{version}-mac-#{arch}.zip"
  name "OmniSynth"
  desc "LLM-native DAW for electronic music"
  homepage "https://github.com/omniaura/omnisynth"

  # The bundled launcher installs as `omnisynth`, like the CLI formula.
  conflicts_with formula: "omnisynth"
  depends_on arch: :arm64
  depends_on macos: :monterey

  app "OmniSynth.app"
  # The app's bundled CLI: runs on the app's own Electron and Chromium.
  binary "#{appdir}/OmniSynth.app/Contents/Resources/bin/omnisynth"

  zap trash: [
    "~/.cache/omnisynth",
    "~/Library/Application Support/OmniSynth",
    "~/Library/Caches/com.omniaura.omnisynth",
    "~/Library/Caches/com.omniaura.omnisynth.ShipIt",
    "~/Library/HTTPStorages/com.omniaura.omnisynth",
    "~/Library/Logs/OmniSynth",
    "~/Library/Preferences/com.omniaura.omnisynth.plist",
    "~/Library/Saved Application State/com.omniaura.omnisynth.savedState",
  ]

  caveats <<~EOS
    This cask installs the app and links its bundled `omnisynth` command, so it
    conflicts with the `omnisynth` formula (the Node-based CLI). Install one or
    the other.
  EOS
end
