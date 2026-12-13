/**
 * `mixcheck --png`: a labeled spectrogram a vision model can read. Log
 * frequency (30 Hz–16 kHz) with the six mix bands marked, time in m:ss (and
 * bars when the tempo is known), the phone-speaker version underneath when
 * the target includes a phone, and a strip of the flagged findings on the
 * same time axis. No dependencies: a minimal PNG encoder and a 5×7 font.
 */
import { deflateSync } from "node:zlib";
import { basename } from "node:path";
import { writeOutputFileAtomic } from "./fs-safe.ts";
import type { MixcheckReport } from "./mixcheck.ts";
import { phoneLinear, phoneProfile } from "./phone.ts";
import { BANDS, mono, spectralFrames } from "./spectrum.ts";

// ---------------------------------------------------------------- PNG

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export class Canvas {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
  constructor(width: number, height: number, bg: [number, number, number] = [16, 16, 20]) {
    this.width = width;
    this.height = height;
    this.rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) this.rgb.set(bg, i * 3);
  }
  set(x: number, y: number, c: [number, number, number]): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.rgb.set(c, (Math.floor(y) * this.width + Math.floor(x)) * 3);
  }
  rect(x: number, y: number, w: number, h: number, c: [number, number, number]): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  hline(x0: number, x1: number, y: number, c: [number, number, number], dash = 0): void {
    for (let x = x0; x <= x1; x++) if (!dash || Math.floor((x - x0) / dash) % 2 === 0) this.set(x, y, c);
  }
  vline(x: number, y0: number, y1: number, c: [number, number, number], dash = 0): void {
    for (let y = y0; y <= y1; y++) if (!dash || Math.floor((y - y0) / dash) % 2 === 0) this.set(x, y, c);
  }
  text(x: number, y: number, s: string, c: [number, number, number] = [235, 235, 235], scale = 2): number {
    let cx = x;
    for (const ch of s.toUpperCase()) {
      const g = Object.hasOwn(FONT, ch) ? FONT[ch] : FONT["?"];
      for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) if (g[row] & (1 << (4 - col))) this.rect(cx + col * scale, y + row * scale, scale, scale, c);
      cx += 6 * scale;
    }
    return cx;
  }
  png(): Uint8Array {
    const raw = new Uint8Array((this.width * 3 + 1) * this.height);
    for (let y = 0; y < this.height; y++) {
      raw[y * (this.width * 3 + 1)] = 0;
      raw.set(this.rgb.subarray(y * this.width * 3, (y + 1) * this.width * 3), y * (this.width * 3 + 1) + 1);
    }
    const ihdr = new Uint8Array(13);
    const v = new DataView(ihdr.buffer);
    v.setUint32(0, this.width);
    v.setUint32(4, this.height);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

// 5×7 glyphs, one byte per row, bit 4 = leftmost column.
const FONT: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11], B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e], C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e], E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f], F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f], H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11], I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c], K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11], L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11], N: [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11], O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10], Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d], R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e], T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04], U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04], W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x15, 0x0a], X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04], Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e], "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e], "2": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e], "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02], "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e], "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08], "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c], " ": [0, 0, 0, 0, 0, 0, 0], ":": [0, 0x0c, 0x0c, 0, 0x0c, 0x0c, 0],
  ".": [0, 0, 0, 0, 0, 0x0c, 0x0c], "-": [0, 0, 0, 0x1f, 0, 0, 0], "/": [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
  "%": [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03], "+": [0, 0x04, 0x04, 0x1f, 0x04, 0x04, 0], "(": [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ")": [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08], "=": [0, 0, 0x1f, 0, 0x1f, 0, 0], ">": [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  "<": [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02], ",": [0, 0, 0, 0, 0x0c, 0x04, 0x08], "_": [0, 0, 0, 0, 0, 0, 0x1f],
  "#": [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a], "|": [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04], "&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  "?": [0x0e, 0x11, 0x01, 0x02, 0x04, 0, 0x04], "–": [0, 0, 0, 0x1f, 0, 0, 0],
};

// ---------------------------------------------------------------- spectrogram

const MAGMA: Array<[number, number, number]> = [
  [0, 0, 4], [28, 16, 68], [79, 18, 123], [129, 37, 129], [181, 54, 122], [229, 80, 100], [251, 135, 97], [254, 194, 135], [252, 253, 191],
];
function colormap(v: number): [number, number, number] {
  const clamped = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  const x = clamped * (MAGMA.length - 1);
  const i = Math.min(MAGMA.length - 2, Math.floor(x));
  const t = x - i;
  const a = MAGMA[i];
  const b = MAGMA[i + 1];
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

const F_LO = 30;
const F_HI = 16000;
const yOf = (hz: number, top: number, h: number) => top + h - 1 - Math.round(((Math.log(hz) - Math.log(F_LO)) / (Math.log(F_HI) - Math.log(F_LO))) * (h - 1));

function drawSpectrogram(cv: Canvas, x0: number, top: number, w: number, h: number, channels: Float32Array[], sampleRate: number, title: string, dbRange = 80): void {
  const binOfRow = new Int32Array(h);
  const binOfRowHi = new Int32Array(h);
  const colF0 = new Int32Array(w);
  const colF1 = new Int32Array(w);
  const rowMax = new Float32Array(h);
  // Column images: max power over frames in each pixel column, streamed without retaining full STFT columns.
  const imgPower = new Float32Array(w * h);
  let xCursor = 0;
  spectralFrames([mono(channels)], sampleRate, {
    skipBands: true,
    onFrame(f, power, binHz, totalFrames) {
      if (f === 0) {
        for (let r = 0; r < h; r++) {
          const frac = (h - 1 - r) / (h - 1);
          const hz = Math.exp(Math.log(F_LO) + frac * (Math.log(F_HI) - Math.log(F_LO)));
          const hzNext = Math.exp(Math.log(F_LO) + ((h - r) / (h - 1)) * (Math.log(F_HI) - Math.log(F_LO)));
          binOfRow[r] = Math.max(1, Math.round(hz / binHz));
          binOfRowHi[r] = Math.max(binOfRow[r], Math.round(hzNext / binHz));
        }
        for (let x = 0; x < w; x++) {
          const f0 = Math.floor((x / w) * totalFrames);
          colF0[x] = f0;
          colF1[x] = Math.min(totalFrames, Math.max(f0 + 1, Math.floor(((x + 1) / w) * totalFrames)));
        }
      }
      while (xCursor < w && colF1[xCursor] <= f) xCursor++;
      if (xCursor >= w || colF0[xCursor] > f) return;
      for (let r = 0; r < h; r++) {
        let p = 0;
        const hi = Math.min(binOfRowHi[r], power.length - 1);
        for (let k = binOfRow[r]; k <= hi; k++) if (power[k] > p) p = power[k];
        rowMax[r] = p;
      }
      for (let x = xCursor; x < w && colF0[x] <= f; x++) {
        if (f >= colF1[x]) continue;
        for (let r = 0; r < h; r++) {
          const idx = r * w + x;
          if (rowMax[r] > imgPower[idx]) imgPower[idx] = rowMax[r];
        }
      }
    },
  });
  const img = new Float32Array(w * h);
  let max = -200;
  for (let i = 0; i < img.length; i++) {
    const p = imgPower[i];
    const db = p > 1e-20 ? (Number.isFinite(p) ? 10 * Math.log10(p) : 385) : -200;
    img[i] = db;
    if (db > max) max = db;
  }
  for (let r = 0; r < h; r++) for (let x = 0; x < w; x++) cv.set(x0 + x, top + r, colormap(max > -200 ? (img[r * w + x] - (max - dbRange)) / dbRange : 0)); // silence stays dark
  // Band boundaries and labels.
  for (const b of BANDS.slice(1)) cv.hline(x0, x0 + w - 1, yOf(b.lo, top, h), [120, 200, 255], 6);
  for (const b of BANDS) {
    const yMid = Math.round((yOf(Math.max(F_LO, b.lo), top, h) + yOf(Math.min(F_HI, b.hi), top, h)) / 2);
    cv.text(x0 + w + 6, yMid - 7, b.id === "presence" ? "PRES" : b.id === "lowmid" ? "LOWMID" : b.id, [120, 200, 255]);
  }
  for (const hz of [50, 100, 250, 500, 1000, 2000, 5000, 10000]) {
    const y = yOf(hz, top, h);
    cv.hline(x0 - 6, x0 - 1, y, [200, 200, 200]);
    const label = hz >= 1000 ? `${hz / 1000}K` : String(hz);
    cv.text(x0 - 8 - label.length * 12, y - 7, label, [200, 200, 200]);
  }
  cv.text(x0, top - 20, title);
}

const KIND_COLORS: Record<string, [number, number, number]> = {
  masking: [255, 170, 60], flam: [255, 80, 80], "kick-bass": [120, 220, 120], "phone-bass": [90, 170, 255], "phone-kick": [90, 170, 255], harshness: [255, 230, 90], mud: [190, 140, 90],
};

export function writeMixcheckPng(path: string, channels: Float32Array[], sampleRate: number, report: MixcheckReport): void {
  const W = 1500;
  const left = 80;
  const right = 110;
  const plotW = W - left - right;
  const specH = 300;
  const withPhone = report.target !== "headphones";
  const timed = report.findings.filter((f) => f.start !== undefined && f.end !== undefined).slice(0, 10);
  const stripH = Math.max(1, timed.length) * 22 + 30;
  const H = 50 + (specH + 70) * (withPhone ? 2 : 1) + stripH + 20;
  const cv = new Canvas(W, H);
  const dur = Math.max(1e-6, Number.isFinite(report.durationSec) ? report.durationSec : 0);
  const xOf = (t: number) => left + Math.round((t / dur) * (plotW - 1));
  const lufs = report.loudness.integratedLufs;
  cv.text(10, 10, `MIXCHECK ${basename(report.file)}  ${lufs} LUFS  TP ${report.loudness.truePeakDb} DBTP  ${Object.entries(report.scores).map(([k, v]) => `${k} ${v}/100`).join("  ")}`);
  const timeAxis = (y: number) => {
    cv.hline(left, left + plotW - 1, y, [160, 160, 160]);
    const step = dur > 240 ? 30 : dur > 90 ? 10 : 5;
    for (let t = 0; t <= dur; t += step) {
      const x = xOf(t);
      cv.vline(x, y, y + 5, [200, 200, 200]);
      cv.text(x - 18, y + 8, `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`, [200, 200, 200]);
    }
    if (report.grid.kind === "bars") {
      const every = report.grid.count > 64 ? 8 : 4;
      for (let b = 0; b < report.grid.count; b += every) {
        const t = report.grid.offset + b * report.grid.seconds;
        const x = xOf(t);
        cv.vline(x, y - 4, y, [120, 255, 160]);
        cv.text(x + 2, y + 26, `B${b + 1}`, [120, 255, 160]);
      }
    }
  };
  let top = 60;
  drawSpectrogram(cv, left, top, plotW, specH, channels, sampleRate, "MIX (LOG FREQUENCY, 80 DB RANGE)");
  timeAxis(top + specH + 2);
  if (withPhone) {
    top += specH + 70;
    const p = phoneProfile(report.profile);
    drawSpectrogram(cv, left, top, plotW, specH, phoneLinear(channels, sampleRate, p), sampleRate, `ON ${p.id} SPEAKER (SAME SCALE AS ITS OWN MAX)`);
    timeAxis(top + specH + 2);
  }
  top += specH + 64;
  cv.text(10, top - 2, "FLAGGED:");
  timed.forEach((f, i) => {
    const y = top + 16 + i * 22;
    const c = Object.hasOwn(KIND_COLORS, f.kind) ? KIND_COLORS[f.kind] : ([220, 220, 220] as [number, number, number]);
    const x0 = xOf(f.start!);
    const x1 = Math.max(x0 + 3, xOf(f.end!));
    cv.rect(x0, y, x1 - x0, 14, c);
    const label = `${report.findings.indexOf(f) + 1} ${f.kind}`;
    const lx = x1 + 6 + label.length * 12 < W ? x1 + 6 : Math.max(0, x0 - 6 - label.length * 12);
    cv.text(lx, y, label, c);
  });
  writeOutputFileAtomic(path, cv.png());
}
