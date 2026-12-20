// Preserve unity gain through -4 dBFS. Bend only the peaks toward -1 dBFS.
// The input trim gives WaveShaper (whose input is clamped to ±1) 12 dB of headroom.
export function monitorCurve() {
  const knee = 10 ** (-4 / 20);
  const span = 10 ** (-1 / 20) - knee;
  return Float32Array.from({ length: 16385 }, (_, i) => {
    const x = (i - 8192) / 2048;
    if (Math.abs(x) <= knee) return x;
    return Math.sign(x) * (knee + span * Math.tanh((Math.abs(x) - knee) / span));
  });
}
