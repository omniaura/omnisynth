import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { layout, type AudioClip, type AudioTrack } from "../../shared/audio-track";
import { errorMessage } from "../../shared/errors";
import { engine, type TrackState } from "../engine/engine";
import { stepsPerBar } from "../engine/patterns";
import { listInputs, type InputDevice } from "../engine/recorder";
import { strudel } from "../engine/strudel";
import { projectHistory } from "../lib/history";
import { editTone } from "../lib/tone-history";
import { store } from "../stores/app";
import "./Timeline.css";

/** The whole song left to right: sections, recorded takes, and (in the studio) what each part plays. */

const COLORS = ["#ff8768", "#ffbc72", "#edda81", "#53d8ae", "#68bafd", "#c89bff", "#ff8fc7", "#9be36d"];
const deviceKey = "omnisynth.microphone";

function remembered(): string { try { return localStorage.getItem(deviceKey) ?? ""; } catch { return ""; } }

/** Redraw a canvas at the display's resolution whenever its inputs or size change. */
function Drawing(props: { draw: (context: CanvasRenderingContext2D, width: number, height: number) => void; class?: string }) {
  let canvas!: HTMLCanvasElement;
  const [size, setSize] = createSignal(0);
  onMount(() => {
    const observer = new ResizeObserver(() => setSize(canvas.clientWidth));
    observer.observe(canvas);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    const width = size();
    const draw = props.draw;
    if (!width) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.min(8192, Math.round(width * ratio));
    canvas.height = Math.round(canvas.clientHeight * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(canvas.width / width, ratio);
    draw(context, width, canvas.clientHeight);
  });
  return <canvas ref={canvas} class={props.class} aria-hidden="true" />;
}

function Clip(props: { clip: AudioClip; total: number }) {
  const beats = () => {
    void [store.song.bpm, store.song.arrangement.length, ...store.song.sections.map((section) => section.bpm)];
    return engine.deck.tempo().end(props.clip.start, props.clip.duration) - props.clip.start;
  };
  return <div class="clip" classList={{ missing: engine.deck.isMissing(props.clip) }} style={{ left: `${(props.clip.start / props.total) * 100}%`, width: `${(beats() / props.total) * 100}%` }}
    title={engine.deck.isMissing(props.clip) ? "This recording is not on this computer" : `${props.clip.duration.toFixed(1)} seconds`}>
    <Drawing draw={(context, width, height) => {
      void store.song.audioTracks.length;
      const wave = engine.deck.waveform(props.clip, Math.max(8, Math.floor(width / 3)));
      if (!wave) return;
      context.fillStyle = "#fff";
      const step = width / wave.length;
      wave.forEach((level, i) => { const tall = Math.max(1.5, Math.sqrt(level) * height * 0.9); context.fillRect(i * step, (height - tall) / 2, Math.max(1, step - 1), tall); });
    }} />
  </div>;
}

function RecordedLane(props: { track: AudioTrack; total: number; armed: boolean; arm: () => void; position: () => number }) {
  const live = () => store.song.recording?.track === props.track.id ? store.song.recording : null;
  const change = (value: Partial<AudioTrack>, group?: object) => editTone(() => engine.deck.update(props.track.id, value), group);
  return <div class="lane recorded" classList={{ off: props.track.muted }} data-testid={`voice-${props.track.id}`}>
    <div class="lane-head">
      <button class="arm" classList={{ on: props.armed }} aria-pressed={props.armed} aria-label={`Record onto ${props.track.name}`} title="Choose this track for recording" onClick={props.arm} />
      <input value={props.track.name} aria-label="Track name" maxLength={80} disabled={projectHistory.busy()} onChange={(event) => change({ name: event.currentTarget.value })} />
      <button class="chip" classList={{ on: props.track.muted }} aria-pressed={props.track.muted} title="Mute" disabled={projectHistory.busy()} onClick={() => change({ muted: !props.track.muted })}>M</button>
      <button class="chip" classList={{ "on solo": props.track.solo }} aria-pressed={props.track.solo} title="Hear only this" disabled={projectHistory.busy()} onClick={() => change({ solo: !props.track.solo })}>S</button>
      <input class="lane-volume" type="range" min="-36" max="6" step="0.5" aria-label={`${props.track.name} volume`} value={props.track.volume} disabled={projectHistory.busy()} onInput={(event) => change({ volume: event.currentTarget.valueAsNumber }, event.currentTarget)} />
      <button class="chip danger" aria-label={`Remove ${props.track.name}`} title="Remove track (Undo brings it back)" disabled={projectHistory.busy() || Boolean(live())} onClick={() => editTone(() => engine.deck.remove(props.track.id))}>×</button>
    </div>
    <div class="lane-body">
      <For each={props.track.clips}>{(clip) => <Clip clip={clip} total={props.total} />}</For>
      <Show when={live()}>{(pass) => <div class="clip live" style={{ left: `${(pass().start / props.total) * 100}%`, width: `${(Math.max(0, props.position() - pass().start) / props.total) * 100}%` }}>Recording</div>}</Show>
      <Show when={!props.track.clips.length && !live()}><span class="lane-hint">Press Record. You’ll hear a count-in first.</span></Show>
    </div>
  </div>;
}

/** Notes of one part across the song, higher notes higher up. */
function PartLane(props: { track: TrackState; color: string; total: number; sections: ReturnType<typeof layout>["sections"] }) {
  return <div class="lane" classList={{ off: props.track.muted }}>
    <div class="lane-head"><i style={{ background: props.color }} /><span>{props.track.name}</span></div>
    <div class="lane-body"><Drawing draw={(context, width, height) => {
      const pitch = (note: unknown) => { const name = Array.isArray(note) ? note[0] : note; const match = typeof name === "string" ? /^([A-G])([#b]?)(-?\d)/.exec(name) : null; return match ? Number(match[3]) * 12 + "C D EF G A B".indexOf(match[1]) + (match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0) : 48; };
      const base = props.track.pattern;
      const meter = store.song.timeSignature;
      const perBeat = stepsPerBar(base.subdivision, meter[0], meter[1]) / ((meter[0] * 4) / meter[1]);
      const spans = props.sections.length ? props.sections.map((section) => ({ start: section.start, beats: section.beats, notes: engine.sections.get(section.id)?.trackPatterns[props.track.id] ?? base.notes })) : [{ start: 0, beats: props.total, notes: base.notes }];
      const heights = spans.flatMap((span) => span.notes.filter((step) => !step.rest).map((step) => pitch(step.note)));
      const low = Math.min(...heights, 48), high = Math.max(...heights, low + 1);
      context.fillStyle = props.color;
      const each = width / props.total;
      const songLength = props.sections.length ? props.sections.at(-1)!.start + props.sections.at(-1)!.beats : props.total;
      if (!(songLength > 0) || !(perBeat > 0) || !(props.total > 0)) return;
      // Bound synchronous step iteration so a crafted project with distant clip timestamps (even all-rest patterns) cannot freeze the UI thread.
      const MAX_STEPS_EXAMINED = 8192;
      let examined = 0;
      for (let lap = 0; lap < props.total - 0.01 && examined < MAX_STEPS_EXAMINED; lap += songLength) {
        context.globalAlpha = lap ? 0.4 : 0.9;
        for (const { start, beats, notes } of spans) {
          if (!notes.length || examined >= MAX_STEPS_EXAMINED) continue;
          const stepLimit = Math.min(beats * perBeat, MAX_STEPS_EXAMINED - examined);
          for (let i = 0; i < stepLimit; i++) {
            examined++;
            const step = notes[i % notes.length];
            if (!step || step.rest) continue;
            const y = props.track.isDrum ? height * 0.3 : height - 6 - ((pitch(step.note) - low) / (high - low)) * (height - 12);
            context.fillRect((lap + start + i / perBeat) * each, y, Math.max(1.5, (each / perBeat) * 0.8), props.track.isDrum ? height * 0.4 : 4);
          }
        }
      }
    }} /></div>
  </div>;
}

export default function Timeline(props: { simple?: boolean }) {
  const song = store.song;
  const [position, setPosition] = createSignal(0);
  const [level, setLevel] = createSignal(0);
  const [inputs, setInputs] = createSignal<InputDevice[]>([]);
  const [device, setDevice] = createSignal(remembered());
  const [armed, setArmed] = createSignal("");
  const [starting, setStarting] = createSignal(false);
  const [hearMyself, setHearMyself] = createSignal(false);
  const recording = () => song.recording !== null;
  const shape = createMemo(() => { void song.tracks.length; return layout({ timeSignature: song.timeSignature, arrangement: song.arrangement, sections: song.sections, loopBeats: engine.deck.length() }); });
  const total = createMemo(() => {
    void song.audioTracks.map((track) => track.clips.length);
    const lap = Math.max(shape().length, engine.deck.lap());
    // While recording past the end, let the timeline grow a loop at a time.
    return recording() ? Math.max(lap, Math.ceil((position() + 1) / shape().length) * shape().length) : lap;
  });
  const target = () => song.audioTracks.find((track) => track.id === armed()) ?? song.audioTracks[0];

  onMount(() => {
    let frame = 0;
    const follow = () => { setPosition(engine.deck.position()); setLevel(engine.deck.level()); frame = requestAnimationFrame(follow); };
    frame = requestAnimationFrame(follow);
    const refresh = () => void listInputs().then(setInputs).catch(() => undefined);
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    onCleanup(() => { cancelAnimationFrame(frame); navigator.mediaDevices?.removeEventListener("devicechange", refresh); });
  });

  async function record() {
    if (recording()) { await strudel.stop(); return; }
    if (starting()) return;
    setStarting(true);
    try {
      await strudel.select("tone");
      await engine.init();
      const before = target()?.id;
      const id = before ?? editTone(() => engine.deck.add()).id;
      setArmed(id);
      const known = inputs().some((input) => input.id === device());
      try { await engine.deck.record(id, { device: known ? device() : "", countIn: 1 }); }
      catch (error) {
        // Do not leave an empty track behind when the microphone could not be used.
        if (!before) await projectHistory.undo();
        throw error;
      }
      // Names are only available once the microphone has been allowed.
      setInputs(await listInputs());
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      store.showToast(name === "NotAllowedError" ? "OmniSynth can’t use the microphone. Allow it in System Settings → Privacy & Security → Microphone."
        : name === "NotFoundError" || name === "OverconstrainedError" ? "No microphone found. Connect one and try again." : errorMessage(error));
    } finally { setStarting(false); }
  }
  function choose(id: string) {
    setDevice(id);
    try { localStorage.setItem(deviceKey, id); } catch { /* remembered for this session only */ }
    void engine.deck.setMonitor(false).then(() => setHearMyself(false));
  }
  const lanes = () => props.simple ? [] : song.tracks;
  const bars = () => Math.round(total() / ((song.timeSignature[0] * 4) / song.timeSignature[1]));

  return <section class="timeline" classList={{ simple: props.simple, panel: !props.simple }} aria-label="Timeline" data-testid="timeline">
    <div class="timeline-bar">
      <button class="record" classList={{ on: recording() }} disabled={starting() || projectHistory.busy()} onClick={() => void record()} data-testid="record-take"><i />{recording() ? "Stop recording" : props.simple && !song.audioTracks.length ? "Sing or rap over it" : "Record"}</button>
      <Show when={!props.simple || song.audioTracks.length}>
        <label class="mic"><span>Microphone</span>
          <select value={device()} disabled={recording()} onChange={(event) => choose(event.currentTarget.value)}>
            <option value="">Mac default</option>
            <For each={inputs()}>{(input) => <option value={input.id} selected={input.id === device()}>{input.label}</option>}</For>
          </select>
        </label>
        <div class="input-level" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="1" aria-valuenow={Number(level().toFixed(2))}><i classList={{ hot: level() > 0.98 }} style={{ width: `${Math.sqrt(level()) * 100}%` }} /></div>
      </Show>
      <Show when={!props.simple}>
        <button class="btn-ghost small" classList={{ active: song.metronome }} aria-pressed={song.metronome} onClick={() => engine.deck.setMetronome(!song.metronome)}>Metronome</button>
        <button class="btn-ghost small" classList={{ active: hearMyself() }} aria-pressed={hearMyself()} title="Use headphones, or it will feed back" disabled={recording()} onClick={() => { const on = !hearMyself(); void engine.init().then(() => engine.deck.setMonitor(on, device())).then(() => setHearMyself(on)).catch((error) => store.showToast(errorMessage(error))); }}>Hear myself</button>
        <span class="spacer" />
        <button class="btn-ghost small" disabled={projectHistory.busy()} onClick={() => { void engine.init().then(() => editTone(() => engine.deck.add())).catch((error) => store.showToast(errorMessage(error))); }}>+ Voice track</button>
      </Show>
      <Show when={recording()}><span class="recording-tip">Headphones keep the beat out of your take.</span></Show>
    </div>
    <Show when={!props.simple || song.audioTracks.length}>
      <div class="timeline-lanes" style={{ "--bars": bars() }}>
        <div class="lane ruler"><div class="lane-head">{bars()} bars</div><div class="lane-body">
          <For each={shape().sections}>{(section) => <button style={{ left: `${(section.start / total()) * 100}%`, width: `${(section.beats / total()) * 100}%` }} disabled={recording()} onClick={() => engine.jumpToSection(section.index)}>{section.name}</button>}</For>
        </div></div>
        <For each={song.audioTracks}>{(track) => <RecordedLane track={track} total={total()} armed={target()?.id === track.id} arm={() => setArmed(track.id)} position={position} />}</For>
        <For each={lanes()}>{(track, i) => <PartLane track={track} color={COLORS[i() % COLORS.length]} total={total()} sections={shape().sections} />}</For>
        <div class="playhead"><i style={{ left: `${Math.min(100, (position() / total()) * 100)}%` }} /></div>
      </div>
    </Show>
  </section>;
}
