import { createMemo, createSignal, For, Show } from "solid-js";
import { bars, blocks, defaultClips, drumGrid, fromBrief, parts, readStudio, sections, sketch, studioCode, styles, type Sketch } from "../../shared/studio";
import { controls, defaults, patches, instruments, type Instrument } from "../../shared/voices";
import { DEFAULT_STRUDEL, mixStudio, shapeStudio, strudel } from "../engine/strudel";
import { projectHistory } from "../lib/history";
import { store } from "../stores/app";
import "./Studio.css";

const palette = ["#ff8768", "#ffbc72", "#edda81", "#53d8ae", "#68bafd", "#c89bff"];
const steps = Array.from({length:16}, (_, i) => i);
const sliders = parts.map(() => ({}));
const starts = bars.map((_, i) => bars.slice(0, i).reduce((x,y) => x+y, 0));

export default function Studio() {
  const current = createMemo(() => readStudio(strudel.code()));
  const active = () => strudel.selected() === "strudel" && current();
  const [brief, setBrief] = createSignal("");
  const [tab, setTab] = createSignal<"Clips" | "Drums" | "Sound">("Clips");
  const busy = () => projectHistory.busy() || strudel.evaluating();
  const phase = () => strudel.status().playing ? strudel.status().cycle : 0;
  const position = () => Math.floor(phase() % 48);
  const lit = (i: number) => current()?.section === "song" && strudel.status().playing &&
    position() >= starts[i] && position() < starts[i] + bars[i];
  function play(value: Sketch) {
    void strudel.evaluate(studioCode(value)).catch(error => store.showToast(error.message));
  }
  function start(style?: Sketch["style"]) {
    if (busy()) return;
    try {
      const next = style ? sketch({ style, section: "drop" }) : fromBrief(brief());
      if (strudel.code().trim() && strudel.code() !== DEFAULT_STRUDEL &&
        !window.confirm("Replace the Strudel draft and play? Undo restores the draft. Tone tracks stay saved in this project.")) return;
      play(next);
    } catch (error) { store.showToast(String(error)); }
  }
  function update(change: Partial<Sketch>) {
    const value = current();
    if (!value || busy()) return;
    const next = studioCode({ ...value, bpm: strudel.captureProject().tempo?.bpm ?? value.bpm, ...change });
    if (strudel.status().playing) void strudel.evaluate(next).catch(error => store.showToast(error.message));
    else strudel.setCode(next);
  }
  async function mix(change: Partial<Sketch>, group?: object) {
    try { await mixStudio(change, group); }
    catch (error) { store.showToast(String(error)); }
  }
  function shape(part: Instrument, change: Record<string, unknown>) {
    void shapeStudio({ part, ...change }).catch(error => store.showToast(error.message));
  }
  function toggle(group: "mute" | "solo", name: string) {
    const list = current()![group];
    void mix({ [group]: list.includes(name) ? list.filter(v => v !== name) : [...list, name] });
  }
  function clip(lane: number, index: number) {
    const clips = [...(current()?.clips ?? defaultClips)];
    clips[index] ^= 1 << lane;
    update({ section: "song", clips });
  }
  const drums = createMemo(() => current()?.drums ?? drumGrid(current()?.style ?? "house"));
  function hit(lane: number, index: number) {
    const rows = drums().slice();
    const chars = [...rows[lane]];
    chars[index] = chars[index] === "x" ? "-" : "x";
    rows[lane] = chars.join("");
    update({ drums: rows });
  }
  return <section class="panel studio" aria-label="Studio">
    <div class="panel-head">
      <h2 title="Built in and offline, in F minor">Play a sketch</h2>
      <For each={styles}>{(style, i) =>
        <button disabled={busy()} aria-pressed={!!active() && current()?.style === style}
          onClick={() => start(style)}>{["House · 124", "Broken beat · 86", "Gallop · 7/8", "Afterglow · 122"][i()]}</button>}
      </For>
      <form class="sketch-prompt" onSubmit={event => {event.preventDefault(); start();}}>
      <input aria-label="Sketch keywords" maxLength={240} placeholder="Or try “warm dreamy house 118 bpm, no hats”" value={brief()} onInput={e => setBrief(e.currentTarget.value)}/>
      <Show when={brief().trim()}><button disabled={busy()}>Play keywords</button></Show>
    </form>
    </div>
    <Show when={active()}>{value => <>
      <div class="studio-row">
        <For each={sections}>{section =>
          <button disabled={busy()} aria-pressed={value().section === section}
            onClick={() => update({ section })}>{section === "song" ? "Full song · 48 bars" : section}</button>}
        </For>
        <span class="bar-counter">{value().section === "song" ? "Bar " + (position()+1) + " / 48" : "Loop · " + (1 + position()%4)}</span>
      </div>
      <div class="studio-row edit-tabs">
        <For each={["Clips","Drums","Sound"] as const}>{name =>
          <button aria-pressed={tab() === name} onClick={() => setTab(name)}>{name}</button>}
        </For>
        <span class="muted tiny">{tab() === "Clips" ? "Toggle a clip to arrange the full song." : tab() === "Drums" ? "Tap a step to add or remove a hit." : "Choose a patch, then shape its sound."} Score edits restart playback.</span>
      </div>
      <Show when={tab() !== "Sound"} fallback={
        <div class="voice-rack">
          <For each={instruments}>{(part, i) => <div class="voice" style={{"--lane":palette[i()+3]}}>
            <label><strong>{part}</strong>
              <select aria-label={part + " sound"} value={value()[part] ?? "original"} disabled={busy()}
                onChange={e => shape(part, {patch:e.currentTarget.value})}>
                <For each={["original", ...patches[part]]}>{name => <option value={name}>{name}</option>}</For>
              </select>
            </label>
            <For each={controls[part]}>{knob => <label>
              <span>{knob}</span>
              <input type="range" min="0" max="100" disabled={busy() || !value()[part]} aria-label={part + " " + knob}
                value={value()[knob] ?? defaults[knob]} onChange={e => shape(part, { [knob]: e.currentTarget.valueAsNumber })}/>
              <output>{value()[part] ? value()[knob] ?? defaults[knob] : "–"}</output>
            </label>}</For>
            <small>{part === "hook" ? "Sweep moves three times per bar. Reply adds an octave in the drop loop or second drop." :
              part === "bass" ? "Pulse moves the filter eight times per bar above a steady sub." : "Drift sweeps the filter over two bars."}</small>
          </div>}</For>
        </div>
      }>
      <div class="session-scroll">
        <Show when={tab() === "Clips"} fallback={
          <div class="beats" style={{"--steps": drums()[0].length}}>
            <For each={parts.slice(0,3)}>{(name,lane) => <div style={{"--lane":palette[lane()]}}>
              <strong>{name}</strong>
              <For each={steps.slice(0,drums()[0].length)}>{i =>
                <button aria-label={name + " step " + (i+1)} aria-pressed={drums()[lane()][i] === "x"} disabled={busy()}
                  classList={{pulse: strudel.status().playing && Math.floor(phase()%1 * drums()[0].length) === i}}
                  onClick={() => hit(lane(),i)}>{i+1}</button>}
              </For>
            </div>}</For>
          </div>}>
          <div class="clip-grid">
            <div><strong>Bar</strong><For each={blocks}>{(name,i) => <span classList={{pulse:lit(i())}}>{starts[i()]+1} {name}</span>}</For></div>
            <For each={parts}>{(name,lane) => <div style={{"--lane":palette[lane()]}}>
              <strong>{name}</strong>
              <For each={blocks}>{(block,i) =>
                <button aria-label={name + " " + block + " bar " + (starts[i()]+1)} title={name + " · " + block + " · " + bars[i()] + " bars"}
                  disabled={busy()} aria-pressed={!!((value().clips ?? defaultClips)[i()] & (1 << lane()))}
                  classList={{pulse:lit(i())}} onClick={() => clip(lane(),i())}/>
              }</For>
            </div>}</For>
          </div>
        </Show>
      </div>
      </Show>
      <div class="studio-mix">
        <For each={parts}>{(name, i) => <div style={{"--lane":palette[i()]}}>
          <strong>{name}</strong>
          <div class="meter"><i style={{width: (strudel.status().playing ? Math.min(100,Math.sqrt(strudel.status().meters[i()] ?? 0)*155) : 0) + "%"}}/></div>
          <input type="range" aria-label={name + " level"} min="0" max="150" disabled={busy()}
            value={value().levels[i()]} onInput={event => {
              const amount = event.currentTarget.valueAsNumber;
              void mix({ levels: value().levels.map((level, index) => index === i() ? amount : level) }, sliders[i()]);
            }}/>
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
        <button disabled={busy()} onClick={() => void mix({levels:parts.map(()=>100),mute:[],solo:[]})}>Reset mix</button>
        <span class="muted tiny">Editing code detaches the mixer. Undo to reconnect.</span>
      </div>
    </>}</Show>
  </section>;
}
