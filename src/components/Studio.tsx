import { createMemo, For, Show } from "solid-js";
import { parts, readStudio, sections, sketch, studioCode, styles, type Sketch } from "../../shared/studio";
import { DEFAULT_STRUDEL, strudel } from "../engine/strudel";
import { projectHistory } from "../lib/history";
import { store } from "../stores/app";

export default function Studio() {
  const current = createMemo(() => readStudio(strudel.code()));
  const active = () => strudel.selected() === "strudel" && current();
  const busy = () => projectHistory.busy() || strudel.evaluating();
  function play(value: Sketch) {
    void strudel.evaluate(studioCode(value)).catch(error => store.showToast(error.message));
  }
  function start(style: Sketch["style"]) {
    if (strudel.code().trim() && strudel.code() !== DEFAULT_STRUDEL &&
      !window.confirm("Replace the Strudel draft and play? Undo restores the draft. Tone tracks stay saved in this project.")) return;
    play(sketch({ style, section: "drop" }));
  }
  function update(change: Partial<Sketch>) {
    const value = current();
    if (!value || busy()) return;
    play({ ...value, bpm: strudel.captureProject().tempo?.bpm ?? value.bpm, ...change });
  }
  function toggle(group: "mute" | "solo", name: string) {
    const list = current()![group];
    update({ [group]: list.includes(name) ? list.filter(v => v !== name) : [...list, name] });
  }
  return <section class="panel studio" aria-label="Studio">
    <div class="panel-head">
      <h2>Play a sketch</h2>
      <For each={styles}>{(style, i) =>
        <button disabled={busy()} aria-pressed={!!active() && current()?.style === style}
          onClick={() => start(style)}>{["House · 124", "Broken beat · 86", "Gallop · 7/8"][i()]}</button>}
      </For>
      <span class="muted tiny">Offline · F minor</span>
    </div>
    <Show when={active()}>{value => <>
      <div class="studio-row">
        <For each={sections}>{section =>
          <button disabled={busy()} aria-pressed={value().section === section}
            onClick={() => update({ section })}>{section === "song" ? "Full song · 48 bars" : section}</button>}
        </For>
        <span class="muted tiny">Loops from the start on edit</span>
      </div>
      <div class="studio-mix">
        <For each={parts}>{(name, i) => <div>
          <strong>{name}</strong>
          <input type="range" aria-label={name + " level"} min="0" max="150" disabled={busy()}
            value={value().levels[i()]} onChange={event => update({ levels: value().levels.map((level, index) => index === i() ? event.currentTarget.valueAsNumber : level) })}/>
          <span>{value().levels[i()]}%</span>
          <For each={["mute", "solo"] as const}>{group =>
            <button disabled={busy()} aria-label={group + " " + name} aria-pressed={value()[group].includes(name)}
              onClick={() => toggle(group, name)}>{group[0].toUpperCase()}</button>}
          </For>
        </div>}</For>
      </div>
      <div class="studio-row">
        <label>Brightness <input type="range" value={value().brightness} disabled={busy()}
          onChange={event => update({ brightness: event.currentTarget.valueAsNumber })}/></label>
        <button disabled={busy()} onClick={() => update({ variation: (value().variation + 1) % 4 })}>Change hook · {value().variation + 1}/4</button>
        <span class="muted tiny">Editing code detaches the mixer. Undo to reconnect.</span>
      </div>
    </>}</Show>
  </section>;
}
