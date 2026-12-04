class Omnisynth < Formula
  include Language::Node::Shebang

  desc "Command-line renderer and analyzer for Strudel code and OmniSynth songs"
  homepage "https://github.com/omniaura/omnisynth"
  url "https://github.com/omniaura/omnisynth/releases/download/v0.2.0/omnisynth-cli-0.2.0.tar.gz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "AGPL-3.0-only"

  depends_on "node"

  def install
    libexec.install Dir["*"]
    cli = libexec/"cli/omnisynth.mjs"
    chmod 0755, cli
    rewrite_shebang detected_node_shebang, cli
    (bin/"omnisynth").write_env_script cli, OMNISYNTH_INSTALL: "homebrew"
  end

  def caveats
    <<~EOS
      Renders run in Playwright's headless Chromium, which a formula cannot ship.
      The first render downloads it (about 90 MB) into ~/Library/Caches/ms-playwright;
      run `omnisynth setup` to fetch it now and `omnisynth doctor` to check.

      The OmniSynth desktop app bundles the same CLI and needs no download.
    EOS
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/omnisynth --version").strip

    doctor = JSON.parse(shell_output("#{bin}/omnisynth doctor --json"))
    assert_equal "homebrew", doctor["install"]
    assert doctor["renderPage"]["built"]

    # One second of a 440 Hz sine, 8 kHz mono 16-bit: pure-JS analysis and loudness, no browser.
    rate = 8000
    data = (0...rate).map { |i| (Math.sin(2 * Math::PI * 440 * i / rate) * 8000).round }.pack("s<*")
    header = ["RIFF", 36 + data.bytesize, "WAVE", "fmt ", 16, 1, 1, rate, rate * 2, 2, 16, "data", data.bytesize]
    (testpath/"tone.wav").binwrite(header.pack("a4Va4a4VvvVVvva4V") + data)
    analysis = JSON.parse(shell_output("#{bin}/omnisynth analyze #{testpath}/tone.wav --json"))
    assert_in_delta 1.0, analysis["durationSec"], 0.001
    system bin/"omnisynth", "normalize", testpath/"tone.wav", "--out", testpath/"loud.wav", "--lufs", "-14", "--quiet"
    assert_path_exists testpath/"loud.wav"

    # `check` evaluates the pattern in Chromium, which the test sandbox does not
    # download: it must fail fast and say how to get it.
    (testpath/"beat.strudel").write 's("bd*4")'
      with_env("PLAYWRIGHT_BROWSERS_PATH" => (testpath/"pw-browsers").to_s, "OMNISYNTH_CHROMIUM" => nil) do
        output = shell_output("#{bin}/omnisynth check #{testpath}/beat.strudel --offline 2>&1", 1)
      end
    assert_match "omnisynth setup", output
  end
end
