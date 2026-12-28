"""Cut the public-domain source recordings into the small set OmniSynth ships.

Sources (both CC0 1.0): sfzinstruments/virtuosity_drums and sgossner/VCSL on GitHub.
Usage: python3 scripts/build-recordings.py <folder with the source files> src/engine/recordings
Needs numpy and ffmpeg. The output is checked in, so this only runs to change the set.
"""
import json, os, subprocess, sys
import numpy as np

RATE = 44100
src, out = sys.argv[1], sys.argv[2]

def read(name):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", os.path.join(src, name), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.float32).copy()

def cut(x, seconds, fade):
    """Start exactly at the attack, so a hit lands on its beat, and end in silence."""
    loud = np.abs(x)
    start = max(0, int(np.argmax(loud > loud.max() * 0.05)) - 44)
    x = x[start:start + int(seconds * RATE)]
    x[:22] *= np.linspace(0, 1, 22)
    n = min(len(x), int(fade * RATE))
    x[-n:] *= np.linspace(1, 0, n) ** 2
    return x

kit = {}
def write(sound, layer, x, note=None):
    """Every take is stored at the same peak; how hard it was played decides which one is chosen."""
    peak = np.abs(x).max()
    if not np.isfinite(peak) or peak == 0:
        raise ValueError(f"source for {sound} is silent or non-finite")
    group = kit.setdefault(sound, [])
    file = f"{sound}-{len(group)}.flac"
    pcm = (x / peak * 0.95 * 32767).astype("<i2").tobytes()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", "-", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", "-compression_level", "12", os.path.join(out, file)], input=pcm, check=True)
    group.append({"file": file, "layer": layer, **({"note": note} if note is not None else {})})

for layer, vl in enumerate((2, 4)):
    for rr in (1, 2, 3):
        room, close = read(f"mid_kick_snon_vl{vl}_rr{rr}.flac"), read(f"kickmic_kick_snon_vl{vl}_rr{rr}.flac")
        n = min(len(room), len(close))
        write("kick", layer, cut(room[:n] / np.abs(room).max() * 0.5 + close[:n] / np.abs(close).max(), 0.55, 0.25))
for layer, vls in enumerate(((6, 8, 10), (18, 19, 20), (30, 32, 34))):
    for vl in vls: write("snare", layer, cut(read(f"mid_snare_center_vl{vl}.flac"), 0.5, 0.25))
for layer, vls in enumerate(((6, 7, 8), (13, 14, 15))):
    for vl in vls: write("rim", layer, cut(read(f"mid_snare_crossstick_vl{vl}.flac"), 0.3, 0.15))
for layer, vl in enumerate((2, 4)):
    for rr in (1, 2, 3, 4): write("hat", layer, cut(read(f"mid_hh_closed_vl{vl}_rr{rr}.flac"), 0.25, 0.12))
for rr in (1, 2, 3): write("open-hat", 0, cut(read(f"mid_hh_open_vl3_rr{rr}.flac"), 0.9, 0.5))
for rr in range(1, 7): write("claps", 0, cut(read(f"Clap_rr{rr}.wav"), 0.4, 0.2))
for name in ("Down_rr1", "Up_rr1", "Down_rr2", "Up_rr2"): write("shaker", 0, cut(read(f"Mid_ShakerLowFaster_{name}.wav"), 0.17, 0.05))
for vl in (1, 2): write("tambourine", vl - 1, cut(read(f"Tamb1_Hit_v{vl}_rr1_Mid.wav"), 0.5, 0.25))
for rr in (1, 2): write("crash", 0, cut(read(f"mid_crash_crash_vl3_rr{rr}.flac"), 2.2, 1.6))
STEP = {"A": 9, "C#": 1, "F": 5}
for layer, vl in enumerate((1, 2)):
    # The source names its octaves one lower than MIDI does; a tuning check confirmed it.
    for octave in range(0, 5):
        for name in ("C#", "F", "A"):
            midi = (octave + 2) * 12 + STEP[name]
            write("piano", layer, cut(read(f"Player_vl{vl}_rr1_{name}{octave}.wav"), 3.5 if octave < 3 else 2.2, 1.2), midi)
with open(os.path.join(out, "kit.json"), "w") as f: json.dump(kit, f, indent=1); f.write("\n")
