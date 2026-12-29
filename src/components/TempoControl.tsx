import { createSignal } from "solid-js";
import { strudel } from "../engine/strudel";
import { projectHistory } from "../lib/history";
import { attempt, commitTempo, tap } from "../lib/transport";
import { store } from "../stores/app";

const MIN = 40;
const MAX = 300;
const clamp = (bpm: number) => Math.max(MIN, Math.min(MAX, bpm));
const display = (bpm: number) => String(Math.round(bpm * 100) / 100);

export default function TempoControl() {
  const [preview, setPreview] = createSignal<number>();
  const [draft, setDraft] = createSignal<string>();
  const bpm = () => strudel.selected() === "strudel" ? strudel.getTempo() : store.song.bpm;
  const disabled = () => projectHistory.busy() || strudel.evaluating();
  let drag: { id: number; x: number; y: number; start: number } | undefined;

  function commit(value: number): void {
    if (disabled() || !Number.isFinite(value) || value < MIN || value > MAX) return;
    attempt(() => commitTempo(value));
  }

  function finish(event: PointerEvent, apply: boolean): void {
    if (drag?.id !== event.pointerId) return;
    const value = preview();
    drag = undefined;
    if (apply && value !== undefined) commit(value);
    else if (apply) tap();
    setPreview(undefined);
  }

  function commitInput(input: HTMLInputElement): void {
    const value = input.valueAsNumber;
    const valid = !disabled() && Number.isFinite(value) && value >= MIN && value <= MAX;
    if (valid) commit(value);
    setDraft(undefined);
    input.value = display(valid ? value : bpm());
  }

  return (
    <label class="field tempo-field"
      title="Type a tempo, drag the BPM label, or tap it in time (T). Right or up increases BPM."
      onPointerDown={(event) => {
        if (disabled() || event.button !== 0 || event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: bpm() };
      }}
      onPointerMove={(event) => {
        if (drag?.id !== event.pointerId || !(event.buttons & 1)) return;
        const dx = event.clientX - drag.x;
        const dy = drag.y - event.clientY;
        const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
        if (preview() === undefined && Math.abs(delta) < 5) return;
        setDraft(undefined);
        setPreview(clamp(Math.round(drag.start + delta / 3)));
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}>
      <span class="tempo-drag" data-testid="bpm-drag">BPM</span>
      <input aria-label="BPM" disabled={disabled()} type="number" min={MIN} max={MAX} step="any"
        value={preview() !== undefined ? display(preview()!) : draft() ?? display(bpm())}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onChange={(event) => { if (preview() === undefined) commitInput(event.currentTarget); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitInput(event.currentTarget);
          } else if (event.key === "Escape" && draft() !== undefined) {
            event.preventDefault();
            setDraft(undefined);
            event.currentTarget.value = display(bpm());
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            commit(clamp((event.currentTarget.valueAsNumber || bpm()) + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1)));
            setDraft(undefined);
          }
        }}
        data-testid="bpm" />
    </label>
  );
}
