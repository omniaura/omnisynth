import { For, createEffect, createSignal, on } from "solid-js";
import { CUSTOM_TUNING, MAX_A4_HZ, MAX_EDO, MIN_A4_HZ, MIN_EDO, SCALES, SCALE_GROUPS, TUNINGS, inspectTuning, tuningLabel } from "../../shared/tuning";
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

/** Tuning system, custom divisions or cents, reference pitch, and what the scale sounds like. */
export default function TuningControl() {
  const song = store.song;
  const report = () => inspectTuning(song.key, song.scale, song.tuning);
  const [edo, setEdo] = createSignal("");
  const [cents, setCents] = createSignal("");
  const [a4, setA4] = createSignal("");
  // Show the saved values again after every change, including undo.
  createEffect(on(() => JSON.stringify(song.tuning), () => {
    setEdo(String(song.tuning.edo ?? ""));
    setCents(song.tuning.cents?.join(", ") ?? "");
    setA4(String(song.tuning.a4Hz));
  }));

  function change(value: Record<string, unknown>): void {
    try {
      editTone(() => engine.setTuning(value));
    } catch (error) {
      store.showToast((error as Error).message);
      setA4(String(song.tuning.a4Hz));
    }
  }

  return (
    <>
      <button class="btn-ghost small" popovertarget="tuning-panel" disabled={projectHistory.busy()} title={`Tuning: ${tuningLabel(song.tuning)}`} data-testid="tuning">
        {song.tuning.cents ? "Custom" : song.tuning.edo ? `${song.tuning.edo}-EDO` : TUNINGS.find((t) => t.id === song.tuning.system)?.label.replace(/ \(.*/, "")}
      </button>
      <div id="tuning-panel" class="tuning-panel" popover="auto" data-testid="tuning-panel">
        <label>Tuning
          <select value={song.tuning.system} disabled={projectHistory.busy()} onChange={(e) => change({ system: e.currentTarget.value })} data-testid="tuning-system">
            <For each={TUNINGS}>{(tuning) => <option value={tuning.id}>{tuning.label}</option>}</For>
            <option value={CUSTOM_TUNING} disabled>Custom</option>
          </select>
        </label>
        <label>A4 (Hz)
          <input type="number" min={MIN_A4_HZ} max={MAX_A4_HZ} step="0.1" value={a4()} disabled={projectHistory.busy()} onInput={(e) => setA4(e.currentTarget.value)} onChange={() => change({ a4Hz: a4() })} data-testid="tuning-a4" />
        </label>
        <form onSubmit={(e) => { e.preventDefault(); change({ edo: edo() }); }}>
          <label>Equal divisions
            <input type="number" min={MIN_EDO} max={MAX_EDO} step="1" required placeholder="17" value={edo()} onInput={(e) => setEdo(e.currentTarget.value)} data-testid="tuning-edo" />
          </label>
          <button class="btn-ghost small" disabled={projectHistory.busy()}>Set</button>
        </form>
        <form onSubmit={(e) => { e.preventDefault(); change({ cents: cents() }); }}>
          <label>Cents from the key
            <input required placeholder="0, 150, 350, 500, 700, 850, 1000" value={cents()} onInput={(e) => setCents(e.currentTarget.value)} data-testid="tuning-cents" />
          </label>
          <button class="btn-ghost small" disabled={projectHistory.busy()}>Set</button>
        </form>
        <table data-testid="tuning-degrees">
          <caption>{report().source === "scale cents" ? "This scale sets its own pitches" : "Scale pitches"}</caption>
          <thead><tr><th>Note</th><th>Cents</th><th>vs 12-TET</th><th>Hz</th></tr></thead>
          <tbody>
            <For each={report().degrees}>{(degree) => (
              <tr><td>{degree.note}</td><td>{degree.cents.toFixed(1)}</td><td>{degree.offset > 0 ? "+" : ""}{degree.offset.toFixed(1)}</td><td>{degree.hz.toFixed(2)}</td></tr>
            )}</For>
          </tbody>
        </table>
      </div>
    </>
  );
}
