import { For, createEffect, createSignal, on } from "solid-js";
import { CUSTOM_TUNING, DEFAULT_A4_HZ, MAX_A4_HZ, MAX_EDO, MIN_A4_HZ, MIN_EDO, SCALES, SCALE_GROUPS, TUNINGS, inspectTuning, tuningLabel } from "../../shared/tuning";
import { engine } from "../engine/engine";
import { projectHistory } from "../lib/history";
import { editTone } from "../lib/tone-history";
import { store } from "../stores/app";

/** Scale names in groups, for a select. */
export function ScaleOptions() {
  return (
    <For each={SCALE_GROUPS}>{(group) => (
      <optgroup label={group.label}>
        <For each={SCALES.filter((scale) => scale.group === group.id)}>{(scale) => <option value={scale.id}>{scale.label}</option>}</For>
      </optgroup>
    )}</For>
  );
}

/** The song's tuning for the top bar; empty when it is standard. */
export function tuningSummary(): string {
  const { system, cents, edo, a4Hz } = store.song.tuning;
  const name = cents ? "custom tuning" : edo ? `${edo}-EDO` : system === TUNINGS[0].id ? "" : TUNINGS.find((t) => t.id === system)?.label.replace(/ \(.*/, "");
  return [name, a4Hz === DEFAULT_A4_HZ ? "" : `A4 ${a4Hz}`].filter(Boolean).join(" · ");
}

/** Menu rows for the tuning system, custom divisions or cents, reference pitch, and what the scale sounds like. */
export default function TuningControl() {
  const song = store.song;
  const report = () => inspectTuning(song.key, song.scale, song.tuning);
  const [edo, setEdo] = createSignal("");
  const [cents, setCents] = createSignal("");
  const [a4, setA4] = createSignal("");
  // Show the saved values again after every change, including undo.
  function showSaved(): void {
    setEdo(String(song.tuning.edo ?? ""));
    setCents(song.tuning.cents?.join(", ") ?? "");
    setA4(String(song.tuning.a4Hz));
  }
  createEffect(on(() => JSON.stringify(song.tuning), showSaved));

  /** Fields save on Enter or when left. A refused value stays, to be corrected; an emptied field goes back. */
  function change(field: "system" | "edo" | "cents" | "a4Hz", value: string): void {
    if (!value.trim()) return showSaved();
    try {
      editTone(() => engine.setTuning({ [field]: value }));
    } catch (error) {
      store.showToast((error as Error).message);
      if (field === "a4Hz") setA4(String(song.tuning.a4Hz));
    }
  }

  return (
    <>
      <label class="menu-field"><span>Tuning</span>
        <select value={song.tuning.system} disabled={projectHistory.busy()} title={tuningLabel(song.tuning)} onChange={(e) => change("system", e.currentTarget.value)} data-testid="tuning-system">
          <For each={TUNINGS}>{(tuning) => <option value={tuning.id}>{tuning.label}</option>}</For>
          <option value={CUSTOM_TUNING} disabled>Custom</option>
        </select>
      </label>
      <details class="tuning-details" data-testid="tuning-details">
        <summary>Custom tuning and pitches</summary>
        <label class="menu-field"><span>A4 (Hz)</span>
          <input type="number" min={MIN_A4_HZ} max={MAX_A4_HZ} step="0.1" value={a4()} disabled={projectHistory.busy()} onInput={(e) => setA4(e.currentTarget.value)} onChange={() => change("a4Hz", a4())} data-testid="tuning-a4" />
        </label>
        <label class="menu-field"><span>Equal divisions</span>
          <input type="number" min={MIN_EDO} max={MAX_EDO} step="1" placeholder="17" value={edo()} disabled={projectHistory.busy()} onInput={(e) => setEdo(e.currentTarget.value)} onChange={() => change("edo", edo())} data-testid="tuning-edo" />
        </label>
        <label class="menu-field"><span>Cents from key</span>
          <input placeholder="0, 150, 350, 500, 700" value={cents()} disabled={projectHistory.busy()} onInput={(e) => setCents(e.currentTarget.value)} onChange={() => change("cents", cents())} data-testid="tuning-cents" />
        </label>
        <table data-testid="tuning-degrees">
          <caption>{report().source === "scale cents" ? "This scale sets its own pitches" : "Scale pitches"}</caption>
          <thead><tr><th>Note</th><th>Cents</th><th>vs 12-TET</th><th>Hz</th></tr></thead>
          <tbody>
            <For each={report().degrees}>{(degree) => (
              <tr><td>{degree.note}</td><td>{degree.cents.toFixed(1)}</td><td>{degree.offset > 0 ? "+" : ""}{degree.offset.toFixed(1)}</td><td>{degree.hz.toFixed(2)}</td></tr>
            )}</For>
          </tbody>
        </table>
      </details>
    </>
  );
}
