import { For, Index, Show, createMemo, createSignal } from "solid-js";
import { engine, type FxView } from "../engine/engine";
import { FX_TYPES, type FxEdit } from "../engine/fx";
import { projectHistory } from "../lib/history";
import { editTone } from "../lib/tone-history";
import { store } from "../stores/app";
import "./FxChain.css";

type Setting = FxView["settings"][number];

const LABELS: Record<string, string> = {
  wet: "Mix", preDelay: "Pre-delay", roomSize: "Room size", dampening: "Damping", delayTime: "Time", frequency: "Frequency", baseFrequency: "Base frequency",
  distortion: "Drive", order: "Harmonics", windowSize: "Window", lowFrequency: "Low split", highFrequency: "High split", filterType: "Type", rolloff: "Slope", Q: "Resonance",
};
const label = (name: string) => LABELS[name] ?? name[0].toUpperCase() + name.slice(1);

// Pitches and times span so much that an even slider would be useless at the low end.
const curved = (s: Setting) => s.min! > 0 && s.max! / s.min! > 100;
const toSlider = (s: Setting, value: number) => (curved(s) ? Math.log(value / s.min!) / Math.log(s.max! / s.min!) : (value - s.min!) / (s.max! - s.min!));
const fromSlider = (s: Setting, at: number) => {
  const value = curved(s) ? s.min! * (s.max! / s.min!) ** at : s.min! + at * (s.max! - s.min!);
  return s.whole ? Math.round(value) : Number(value.toPrecision(4));
};
const shown = (value: number | string) => (typeof value === "number" ? String(Number(value.toPrecision(3))) : value);

/** Memos keep what someone is typing or dragging in place while the song around it changes. */
function SettingRow(props: { setting: Setting; turn: (value: number | string, group?: object) => void }) {
  const text = createMemo(() => shown(props.setting.value));
  const numeric = createMemo(() => typeof props.setting.value === "number");
  const at = createMemo(() => (numeric() ? toSlider(props.setting, props.setting.value as number) : 0));
  const heavy = () => props.setting.heavy;
  const read = (input: HTMLInputElement) => fromSlider(props.setting, Number(input.value));
  return (
    <label class="fx-setting">
      <span>{label(props.setting.name)}</span>
      <Show when={!props.setting.options} fallback={
        <select disabled={projectHistory.busy()} value={text()} onChange={(e) => props.turn(e.currentTarget.value)}>
          <For each={props.setting.options}>{(option) => <option value={String(option)} selected={String(option) === text()}>{String(option)}</option>}</For>
        </select>
      }>
        <Show when={numeric()} fallback={<span />}>
          <input type="range" min="0" max="1" step="0.001" disabled={projectHistory.busy()} value={at()}
            onInput={(e) => { if (!heavy()) props.turn(read(e.currentTarget), e.currentTarget); }}
            onChange={(e) => { if (heavy()) props.turn(read(e.currentTarget)); }} />
        </Show>
        <input class="fx-value" disabled={projectHistory.busy()} value={text()} title={`${props.setting.min} to ${props.setting.max}${props.setting.notes ? ", or a note length like 8n." : ""}`} onChange={(e) => {
          const typed = e.currentTarget.value.trim();
          if (typed && typed !== text()) props.turn(Number.isFinite(Number(typed)) ? Number(typed) : typed);
          e.currentTarget.value = text();
        }} />
      </Show>
    </label>
  );
}

/** An effects chain you can change while it plays. `target` is a track id or "master". */
export default function FxChain(props: { target: string }) {
  const [open, setOpen] = createSignal<number | null>(null);
  const [edits, setEdits] = createSignal(0);
  const song = store.song;
  const chain = createMemo<FxView[]>(() => {
    // The store hears of changes a moment later; an edit made here should show at once.
    edits();
    const configs = props.target === "master" ? song.masterFx : song.tracks.find((track) => track.id === props.target)?.fx;
    // The store is updated in place, so read all of it to notice a changed setting.
    JSON.stringify([configs, song.modulations.map((m) => m.target), song.automations.map((a) => a.target)]);
    return configs ? engine.getFx(props.target) : [];
  });
  const selected = () => chain()[open() ?? -1];

  function edit(change: FxEdit): void {
    if (projectHistory.busy()) return;
    try { editTone(() => engine.editFx(props.target, change)); setEdits((n) => n + 1); }
    catch (error) { store.showToast(error instanceof Error ? error.message : String(error)); }
  }

  function move(index: number, to: number): void {
    edit({ action: "move", index, to });
    if (open() === index) setOpen(to);
    else if (open() === to) setOpen(index);
  }

  function turn(setting: Setting, value: number | string, group?: object): void {
    const index = open();
    if (index === null || projectHistory.busy()) return;
    const { target } = props;
    const apply = (next: number | string) => { engine.editFx(target, { action: "set", index, settings: { [setting.name]: next } }); setEdits((n) => n + 1); };
    try {
      apply(value);
      projectHistory.record(setting.value, value, apply, group);
    } catch (error) { store.showToast(error instanceof Error ? error.message : String(error)); }
  }

  return (
    <div class="fx-chain" data-testid={`fx-${props.target}`}>
      <div class="fx-row">
        <Index each={chain()}>
          {(fx, i) => (
            <div class="fx-item" classList={{ off: fx().bypassed, open: open() === i }}>
              <button class="fx-power" disabled={projectHistory.busy()} aria-pressed={!fx().bypassed} aria-label={`${fx().label} on`} title={fx().bypassed ? "Turn on" : "Bypass"} onClick={() => edit({ action: "bypass", index: i })} />
              <button class="fx-name" aria-expanded={open() === i} onClick={() => setOpen(open() === i ? null : i)}>{fx().label}</button>
            </div>
          )}
        </Index>
        <select class="fx-add" aria-label="Add effect" disabled={projectHistory.busy()} value="" onChange={(e) => {
          const type = e.currentTarget.value;
          e.currentTarget.value = "";
          if (!type) return;
          const count = chain().length;
          edit({ action: "add", effect: { type } });
          if (chain().length > count) setOpen(count);
        }}>
          <option value="">+ Effect</option>
          <For each={Object.entries(FX_TYPES)}>{([type, spec]) => <option value={type}>{spec.label}</option>}</For>
        </select>
      </div>
      <Show when={selected()}>
        {(fx) => (
          <div class="fx-settings">
            <Index each={fx().settings}>
              {(setting) => <SettingRow setting={setting()} turn={(value, group) => turn(setting(), value, group)} />}
            </Index>
            <div class="fx-actions">
              <button class="btn-ghost small" disabled={projectHistory.busy() || fx().index === 0} onClick={() => move(fx().index, fx().index - 1)}>Earlier</button>
              <button class="btn-ghost small" disabled={projectHistory.busy() || fx().index === chain().length - 1} onClick={() => move(fx().index, fx().index + 1)}>Later</button>
              <button class="btn-ghost small" disabled={projectHistory.busy()} onClick={() => { const { index } = fx(); setOpen(null); edit({ action: "remove", index }); }}>Remove</button>
              <Show when={fx().movedBy.length}><span class="muted tiny">Moved by {fx().movedBy.join(", ")}</span></Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
