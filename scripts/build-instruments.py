"""Cut playable instruments from public-domain recordings into the set OmniSynth ships.

Sources, all CC0 1.0, each cloned into one folder under its own name:
  vsco-2-ce, vcsl (sgossner), spanish-classical-guitar (freepats),
  karoryfer.emilyguitar, karoryfer.black-and-blue-basses (sfzinstruments)
Usage: python3 scripts/build-instruments.py <that folder> src/engine/recordings
Needs numpy, scipy and ffmpeg. Run it after build-recordings.py, which rewrites kit.json.
The output is checked in, so this only runs to change the set.
"""
import glob, json, os, subprocess, sys
import numpy as np
from scipy.signal import butter, resample, sosfiltfilt

RATE = 44100
src, out = sys.argv[1], sys.argv[2]
kit_path = os.path.join(out, "kit.json")
kit = json.load(open(kit_path))

def find(pattern):
    files = sorted(glob.glob(os.path.join(src, pattern)))
    if not files: raise SystemExit(f"nothing matches {pattern}")
    return files

def read(path):
    """Stereo, starting exactly at the attack."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"], check=True, capture_output=True).stdout
    x = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)
    loud = np.abs(x).max(1)
    return x[max(0, int(np.argmax(loud > loud.max() * 0.04)) - 60):]

def pitch(x, low=30, high=1500):
    """The recorded note as a fractional MIDI number. File names count octaves differently, so listen instead."""
    m = x.mean(1)[int(0.25 * RATE):int(1.1 * RATE)]
    m = m - m.mean()
    size = 1 << (int(np.ceil(np.log2(len(m)))) + 1)
    power = np.abs(np.fft.rfft(m * np.hanning(len(m)), size)) ** 2
    auto = np.fft.irfft(power)[:len(m) // 2]
    auto /= (auto[0] + 1e-12) * (1 - np.arange(len(auto)) / len(m))
    a, b = int(RATE / high), min(int(RATE / low), len(auto) - 2)
    peaks = [i for i in range(a, b) if auto[i] > auto[i - 1] and auto[i] >= auto[i + 1]]
    best = max(auto[i] for i in peaks)
    i = next(i for i in peaks if auto[i] > best * 0.9)
    y0, y1, y2 = auto[i - 1:i + 2]
    return 69 + 12 * np.log2(RATE / (i + (y0 - y2) / (2 * (y0 - 2 * y1 + y2))) / 440)

def shift(x, semitones):
    return resample(x, max(1, int(round(len(x) / 2 ** (semitones / 12)))))

def narrow(x, side):
    mid, off = x.mean(1), (x[:, 0] - x[:, 1]) / 2 * side
    return np.stack([mid + off, mid - off], 1)

def place(x, pan):
    """Narrow to one spot, keeping a little of the recording's own room."""
    mid, side = x.mean(1), (x[:, 0] - x[:, 1]) / 2
    a = (pan + 1) * np.pi / 4
    return np.stack([mid * np.cos(a) + side * 0.35, mid * np.sin(a) - side * 0.35], 1)

def high_pass(x, hz): return sosfiltfilt(butter(2, hz, "highpass", fs=RATE, output="sos"), x, axis=0)
def shelf(x, hz, db): return x + sosfiltfilt(butter(1, hz, "highpass", fs=RATE, output="sos"), x, axis=0) * (10 ** (db / 20) - 1)

def hold(x, note, earliest, longest):
    """Find where the note repeats itself best, and blend that join so it can be held forever."""
    fade = int(0.22 * RATE)
    m = x.mean(1)
    start = int(earliest * RATE)
    head = m[start - fade:start]
    ends = np.arange(start + int(0.9 * RATE), min(len(m) - 10, int(longest * RATE)))
    if len(ends) < 10: raise SystemExit(f"note {note} is too short to hold")
    windows = np.correlate(m[ends[0] - fade:ends[-1]], head, "valid") if len(ends) < 2000 else np.fft.irfft(
        np.fft.rfft(m[ends[0] - fade:ends[-1]], 1 << 19) * np.conj(np.fft.rfft(head, 1 << 19)))[:len(ends) - 1]
    energy = np.cumsum(np.concatenate([[0], m ** 2]))
    scale = np.sqrt((energy[ends[:len(windows)]] - energy[ends[:len(windows)] - fade]) * (head ** 2).sum()) + 1e-9
    match = windows / scale
    end = int(ends[int(np.argmax(match))])
    w = np.linspace(0, 1, fade)[:, None]
    # Alike sounds add up linearly, unlike ones by power; the match says which this is.
    c = float(np.clip(match.max(), 0, 1))
    norm = np.sqrt((1 - w) ** 2 + w ** 2 + 2 * c * w * (1 - w))
    level = np.sqrt((x[end - fade:end] ** 2).mean() / ((x[start - fade:start] ** 2).mean() + 1e-12))
    # Even out any swell first, so the join has no step in level.
    ramp = np.ones(len(x)); ramp[start:end] = np.linspace(1, 1 / level, end - start)
    y = (x * ramp[:, None])[:end].copy()
    y[end - fade:end] = (y[end - fade:end] * (1 - w) + x[start - fade:start] * w) / norm
    return y, [round(start / RATE, 6), round(end / RATE, 6)], c

def add(sound, takes, target=-17.0):
    group = []
    for f in glob.glob(os.path.join(out, f"{sound}-[0-9]*.flac")): os.remove(f)
    total = 0
    for take in takes:
        x = take["x"]
        # A slow breath or bow before the note speaks would put it behind the beat.
        loud = np.abs(x[:int(0.5 * RATE)]).max(1)
        early = max(0, int(np.argmax(loud > loud.max() * 0.15)) - int(0.006 * RATE))
        if early > int(0.012 * RATE):
            x = x[early:]
            if "loop" in take: take["loop"] = [round(at - early / RATE, 6) for at in take["loop"]]
        x = x.copy(); x[:40] *= np.linspace(0, 1, 40)[:, None]
        if "loop" not in take:
            n = min(len(x) // 2, int(take.get("fade", 0.6) * RATE)); x[-n:] *= np.linspace(1, 0, n)[:, None] ** 2
        first = x[:int(0.5 * RATE)]
        gain = min(10 ** (target / 20) / np.sqrt((first ** 2).mean()), 0.97 / np.abs(x).max())
        channels = take.get("channels", 2)
        y = x * gain if channels == 2 else x.mean(1, keepdims=True) * gain
        file = f"{sound}-{len(group)}.flac"; path = os.path.join(out, file)
        noise = np.random.default_rng(len(group)).random(y.shape) - 0.5
        pcm = np.clip(np.round(y * 32767 + noise), -32768, 32767).astype("<i2").tobytes()
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(RATE), "-ac", str(channels), "-i", "-", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", "-compression_level", "12", path], input=pcm, check=True)
        total += os.path.getsize(path)
        group.append({"file": file, "layer": take.get("layer", 0), "note": round(float(take["note"]), 2), **({"loop": take["loop"]} if "loop" in take else {})})
    kit[sound] = group
    print(f"{sound:14} {len(group):3} files {total / 1e6:5.2f} MB  notes {[g['note'] for g in group]}")

def load(pattern, **limits):
    notes = []
    for f in find(pattern):
        x = read(f); notes.append((pitch(x, **limits), x))
    return sorted(notes, key=lambda n: n[0])

def thin(notes, targets):
    """The recording nearest each wanted pitch, once each."""
    picked = []
    for target in targets:
        best = min(range(len(notes)), key=lambda i: abs(notes[i][0] - target))
        if best not in picked: picked.append(best)
    return [notes[i] for i in sorted(picked)]

def section(parts, targets, earliest, longest, tone=lambda x: x):
    """Several sections playing one note, seated across the stage."""
    takes = []
    for target in targets:
        mix = None
        for notes, pan, gain, (low, high) in parts:
            if not low <= target <= high: continue
            at, x = min(notes, key=lambda n: abs(n[0] - target))
            if abs(at - target) > 4: continue
            y = shift(x[:int((longest + 1) * RATE)], target - at)
            y = place(y / np.sqrt((y[:RATE] ** 2).mean()), pan) * gain
            mix = y if mix is None else mix[:min(len(mix), len(y))] + y[:min(len(mix), len(y))]
        x, loop, match = hold(tone(high_pass(mix, 440 * 2 ** ((target - 69) / 12) * 0.6)), target, earliest, longest)
        print(f"  {target}: join {match:.2f} loop {loop}")
        takes.append({"x": x, "note": target, "loop": loop})
    return takes

VSCO, VCSL = "vsco-2-ce", "vcsl/*/*"
want = set(sys.argv[3:])
def wanted(name): return not want or name in want

if wanted("grand"):
    takes = []
    for layer, vl in enumerate((2, 4)):
        notes = load(f"{VCSL}/Grand Piano, Steinway B/Sus/JHPiano_Sus_Close_*_vl{vl}_rr1.wav", low=25)
        for at, x in thin(notes, range(30, 91, 6)):
            takes.append({"x": shelf(narrow(x, 0.65)[:int((3.4 if at < 62 else 2.4) * RATE)], 5000, 2.5), "note": at, "layer": layer, "fade": 1.3})
    add("grand", takes)
if wanted("nylon-guitar"):
    notes = load("spanish-classical-guitar/samples/*.flac", low=60)
    add("nylon-guitar", [{"x": shelf(high_pass(x[:int(2.6 * RATE)], 70), 3500, 2), "note": at, "fade": 1.1, "channels": 1} for at, x in thin(notes, range(40, 85, 4))])
if wanted("electric-guitar"):
    takes = []
    for at, x in thin(load("karoryfer.emilyguitar/notes/*_mf_rr1.wav", low=60), range(40, 86, 5)):
        # The same take a few milliseconds and cents apart on each side: the classic doubled guitar.
        x = shelf(high_pass(x[:int(2.6 * RATE)], 75), 3000, 3); m = np.tanh(x.mean(1) / np.abs(x).max() * 1.6)
        twin = shift(m[:, None], 0.07)[:, 0]; twin = np.concatenate([np.zeros(int(0.009 * RATE)), twin])[:len(m)]; twin = np.pad(twin, (0, len(m) - len(twin)))
        takes.append({"x": np.stack([m + twin * 0.3, m * 0.3 + twin], 1), "note": at, "fade": 1.0})
    add("electric-guitar", takes)
if wanted("electric-bass"):
    takes = []
    for layer, name in enumerate(("f", "ff")):
        for at, x in thin(load(f"karoryfer.black-and-blue-basses/Samples/babyblue/reg/babyblue_*_{name}_rr1.wav", low=25, high=500), range(28, 60, 4)):
            takes.append({"x": shelf(high_pass(np.tanh(x[:int(2.2 * RATE)] / np.abs(x).max() * 1.5), 28), 1200, 4), "note": at, "layer": layer, "fade": 0.8, "channels": 1})
    add("electric-bass", takes, -14)
if wanted("upright-bass"):
    add("upright-bass", [{"x": high_pass(x[:int(1.8 * RATE)], 28), "note": at, "fade": 0.8, "channels": 1}
        for at, x in thin(load(f"{VSCO}/Strings/Solo Contrabass/Pizz/*_v1_rr1.wav", low=25, high=500), range(30, 58, 4))], -14)
if wanted("vibraphone"):
    add("vibraphone", [{"x": high_pass(x[:int(2.8 * RATE)], 120), "note": at, "fade": 1.4, "channels": 1} for at, x in thin(load(f"{VCSL}/Vibraphone/Soft Mallets/Vibes_soft_*_v2_rr1_Main.wav", low=120), range(53, 90, 5))])
if wanted("strings"):
    violins, violas, cellos = (load(f"{VSCO}/Strings/{p}") for p in ("Violin Section/susVib/*.wav", "Viola Section/susvib/*.wav", "Cello Section/susvib/*.wav"))
    add("strings", section([(violins, -0.6, 1, (54, 96)), (violas, 0.3, 0.8, (47, 84)), (cellos, 0.6, 0.85, (30, 70))], range(36, 88, 5), 1.3, 3.6, lambda x: shelf(x, 4500, 2)))
if wanted("brass-section"):
    horns, trumpets, bones = (load(f"{VSCO}/Brass/{p}") for p in ("F Horn/sus/*.wav", "Trumpet/sus/*.wav", "Tenor Trombone/sus/*.wav"))
    add("brass-section", section([(trumpets, -0.45, 1, (54, 90)), (horns, 0.1, 0.7, (34, 74)), (bones, 0.5, 0.9, (30, 68))], range(36, 82, 5), 0.8, 2.6))
if wanted("flute"):
    takes = []
    for at, x in thin(load(f"{VSCO}/Woodwinds/Flute/susvib/*.wav", low=200, high=2500), range(60, 98, 5)):
        y, loop, match = hold(high_pass(x, 200), at, 0.9, 3); print(f"  {at:.1f}: join {match:.2f}")
        takes.append({"x": y, "note": at, "loop": loop, "channels": 1})
    add("flute", takes)
if wanted("saxophone"):
    takes = []
    for at, x in thin(load(f"{VCSL}/Tenor Saxophone/Vibrato/BrettTenor_Vib_Main_*.wav", low=80, high=900), range(46, 80, 4)):
        y, loop, match = hold(high_pass(x, 90), at, 0.9, 3); print(f"  {at:.1f}: join {match:.2f}")
        takes.append({"x": y, "note": at, "loop": loop, "channels": 1})
    add("saxophone", takes)

with open(kit_path, "w") as f: json.dump(kit, f, indent=1); f.write("\n")
