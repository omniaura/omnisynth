import FxChain from "./FxChain";
import { editTone } from "../lib/tone-history";
import { projectHistory } from "../lib/history";
import { attempt } from "../lib/transport";
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { engine, type TrackState } from "../engine/engine";
import { store } from "../stores/app";
import Icon from "./Icon";
import Menu, { MenuItem } from "./Menu";
import { instrumentGroups } from "../library/palette";
import { MAX_EXPANDED_STEPS, parseSteps, type Step } from "../engine/patterns";

/**
 * Track list with inline mixer controls and a step grid per track. Short
 * patterns (≤ 64 steps) are clickable buttons; long ones (agent-written
 * 224–896 step lines) are drawn on a canvas strip so the DOM stays small and
 * the playhead costs one draw call instead of hundreds of class flips.
 */

const BUTTON_GRID_MAX = 64;

/** The same color a part has in the timeline and the simple view. */
const COLORS = ["#ff8768", "#ffbc72", "#edda81", "#53d8ae", "#68bafd", "#c89bff", "#ff8fc7", "#9be36d"];

function stepLabel(s: Step): string {
  if (s.rest) return "";
  if (s.hit) return "●";
  if (Array.isArray(s.note)) return s.note.length > 1 ? `${s.note[0]}+` : s.note[0];
  return s.note ?? "";
}

/** Canvas strip for long patterns: velocity-shaded cells, beat ticks, locks, playhead. */
function StepStrip(props: { track: TrackState; color: string; onToggle: (i: number) => void }) {
  let canvas: HTMLCanvasElement | undefined;
  let playhead: HTMLDivElement | undefined;
  const current = () => store.currentStep[props.track.id] ?? -1;

  function draw(): void {
    if (!canvas) return;
    const notes = props.track.pattern.notes;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const n = notes.length || 1;
    const cw = w / n;
    const accent = props.color;
    for (let i = 0; i < n; i++) {
      const s = notes[i];
      const x = i * cw;
      if (!s.rest) {
        const vel = Math.max(0.15, Math.min(1, s.velocity ?? 0.8));
        ctx.globalAlpha = 0.35 + vel * 0.65;
        ctx.fillStyle = accent;
        ctx.fillRect(x + 0.5, 2, Math.max(1, cw - 1), h - 4);
        ctx.globalAlpha = 1;
        // Same 1-4 clamp the engine plays, so a huge ratchet cannot stall the draw loop.
        const ratchet = Math.max(1, Math.min(4, Math.round(Number.isFinite(s.ratchet) ? s.ratchet! : 1)));
        if (ratchet > 1) {
          ctx.fillStyle = "rgba(255,255,255,0.8)";
          for (let r = 1; r < ratchet; r++) ctx.fillRect(x + (cw * r) / ratchet, 2, 1, h - 4);
        }
        if (s.prob !== undefined && s.prob < 1) {
          ctx.fillStyle = "rgba(0,0,0,0.35)";
          ctx.fillRect(x + 0.5, 2, Math.max(1, cw - 1), (h - 4) * (1 - s.prob));
        }
      }
      if (s.lock) {
        ctx.strokeStyle = "rgba(255,255,255,0.6)";
        ctx.setLineDash([2, 2]);
        ctx.strokeRect(x + 1, 1.5, Math.max(1, cw - 2), h - 3);
        ctx.setLineDash([]);
      }
      if (i % 16 === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.18)";
        ctx.fillRect(Math.floor(x), 0, 1, h);
      } else if (i % 4 === 0 && cw >= 3) {
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.fillRect(Math.floor(x), 0, 1, h);
      }
    }
  }

  // Redraw when the pattern changes; the playhead is a separate element so it never triggers a redraw.
  // reconcile() updates steps in place, so track every field draw() reads, not just the array.
  createEffect(() => {
    const notes = props.track.pattern.notes;
    for (let i = 0; i < notes.length; i++) {
      const s = notes[i];
      void s.rest;
      void s.velocity;
      void s.ratchet;
      void s.prob;
      void s.lock;
    }
    void props.color;
    queueMicrotask(draw);
  });
  function placePlayhead(i: number): void {
    if (!playhead || !canvas) return;
    const n = props.track.pattern.notes.length || 1;
    playhead.style.transform = `translateX(${(i / n) * canvas.clientWidth}px)`;
    playhead.style.width = `${Math.max(2, canvas.clientWidth / n)}px`;
  }
  createEffect(() => placePlayhead(current()));
  onMount(() => {
    const ro = new ResizeObserver(() => {
      draw();
      placePlayhead(current());
    });
    if (canvas) ro.observe(canvas);
    onCleanup(() => ro.disconnect());
  });

  function onClick(e: MouseEvent): void {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const n = props.track.pattern.notes.length || 1;
    const i = Math.floor(((e.clientX - rect.left) / rect.width) * n);
    props.onToggle(Math.max(0, Math.min(n - 1, i)));
  }

  return (
    <div class="step-strip" title={`${props.track.pattern.notes.length} steps @ ${props.track.pattern.subdivision} — click to toggle a step`}>
      <canvas ref={canvas} onClick={onClick} />
      <div ref={playhead} class="step-strip-playhead" />
    </div>
  );
}

function TrackRow(props: { track: TrackState; index: number }) {
  const [editing, setEditing] = createSignal(false);
  const [showFx, setShowFx] = createSignal(false);
  const [notesText, setNotesText] = createSignal("");
  const current = () => store.currentStep[props.track.id] ?? -1;
  const color = () => COLORS[props.index % COLORS.length];
  const isDrum = () => props.track.isDrum;
  const dense = () => props.track.pattern.notes.length > BUTTON_GRID_MAX;

  function toggleStep(i: number): void {
    if (projectHistory.busy()) return;
    const notes = props.track.pattern.notes.map((s) => ({ ...s }));
    const s = notes[i];
    if (!s) return;
    // Toggling off keeps the step's note/hit and settings, so toggling back on restores them.
    if (s.rest) {
      if (s.hit || s.note !== undefined) notes[i] = { ...s, rest: false };
      else notes[i] = isDrum() ? { hit: true, velocity: 0.85 } : { note: `${store.song.key}3`, duration: props.track.pattern.subdivision, velocity: 0.8 };
    } else notes[i] = { ...s, rest: true };
    editTone(() => engine.updateTrack(props.track.id, { notes }));
  }

  /** The pattern as it was when the editor opened; Apply refuses if the grid changed it since. */
  let editorSnapshot = "";

  function openEditor(): void {
    editorSnapshot = JSON.stringify(props.track.pattern.notes);
    setNotesText(editorSnapshot);
    setEditing(true);
  }

  function applyNotes(): void {
    try {
      if (JSON.stringify(props.track.pattern.notes) !== editorSnapshot) {
        store.showToast("The pattern changed while the editor was open; reopen it before applying");
        return;
      }
      const parsed: unknown = JSON.parse(notesText());
      if (!Array.isArray(parsed)) throw new Error("expected an array of valid step objects");
      if (parsed.length > MAX_EXPANDED_STEPS) throw new Error(`pattern exceeds maximum length of ${MAX_EXPANDED_STEPS} steps`);
      if (
        parsed.some((step) => {
          if (step === null || typeof step !== "object" || Array.isArray(step)) return true;
          const s = step as Record<string, unknown>;
          const isPitch = (note: unknown): note is string => typeof note === "string" && note.length > 0;
          const validNote = isPitch(s.note) || (Array.isArray(s.note) && s.note.length > 0 && s.note.length <= 16 && s.note.every(isPitch));
          return !(
            (s.rest === true || s.hit === true || validNote) &&
            (s.rest === undefined || typeof s.rest === "boolean") &&
            (s.hit === undefined || typeof s.hit === "boolean") &&
            (s.note === undefined || validNote) &&
            (s.velocity === undefined || (typeof s.velocity === "number" && Number.isFinite(s.velocity))) &&
            (s.ratchet === undefined || (typeof s.ratchet === "number" && Number.isInteger(s.ratchet) && s.ratchet >= 1 && s.ratchet <= 4)) &&
            (s.prob === undefined || (typeof s.prob === "number" && Number.isFinite(s.prob) && s.prob >= 0 && s.prob <= 1)) &&
            (s.cond === undefined || typeof s.cond === "string") &&
            (s.nudge === undefined || (typeof s.nudge === "number" && Number.isFinite(s.nudge))) &&
            (s.slide === undefined || (typeof s.slide === "number" && Number.isFinite(s.slide))) &&
            (s.duration === undefined || typeof s.duration === "string") &&
            (s.lock === undefined || typeof s.lock === "boolean")
          );
        })
      ) throw new Error("expected an array of valid step objects");
      const notes = parseSteps(parsed, MAX_EXPANDED_STEPS);
      editTone(() => engine.updateTrack(props.track.id, { notes }));
      setEditing(false);
    } catch (err) {
      store.showToast(`Pattern JSON invalid: ${(err as Error).message}`);
    }
  }

  return (
    <div class={`track ${props.track.muted ? "muted" : ""} ${props.track.solo ? "solo" : ""}`} style={{ "--part": color() }} data-testid={`track-${props.track.id}`}>
      <div class="track-head">
        <div class="track-title">
          <i class="track-color" />
          <input disabled={projectHistory.busy()} class="track-name" value={props.track.name} onChange={(e) => editTone(() => engine.updateTrack(props.track.id, { name: e.currentTarget.value }))} />
          <select disabled={projectHistory.busy()} class="track-instrument" value={props.track.instrument} onChange={(e) => editTone(() => engine.updateTrack(props.track.id, { instrument: e.currentTarget.value }))} title="Instrument">
            <For each={instrumentGroups()}>{(group) => <optgroup label={group.label}><For each={group.ids}>{(name) => <option value={name}>{name}</option>}</For></optgroup>}</For>
          </select>
        </div>
        <div class="track-controls">
          <button class="badge tiny" aria-expanded={showFx()} onClick={() => setShowFx(!showFx())} title={props.track.fx.map((f) => f.type).join(" › ") || "Add effects"} data-testid={`fx-toggle-${props.track.id}`}>
            fx {props.track.fx.length || "+"}
          </button>
          <Show when={props.track.modCount}>
            <span class="badge tiny mod" title="modulations">mod {props.track.modCount}</span>
          </Show>
          <Show when={props.track.rules.length}>
            <span class="badge tiny evolve" title={props.track.rules.map((r) => `${r.id}: ${r.ops.map((o) => o.type).join(",")} every ${r.every} bars`).join("\n")}>evolving</span>
          </Show>
          <button disabled={projectHistory.busy()} class={`chip ${props.track.muted ? "on" : ""}`} onClick={() => editTone(() => engine.setMute(props.track.id, !props.track.muted))} title="Mute">
            M
          </button>
          <button disabled={projectHistory.busy()} class={`chip ${props.track.solo ? "on solo" : ""}`} onClick={() => editTone(() => engine.setSolo(props.track.id, !props.track.solo))} title="Solo">
            S
          </button>
          <input disabled={projectHistory.busy()} class="fader" type="range" min="-40" max="6" step="0.5" value={props.track.volume} onInput={(e) => {
            if (projectHistory.busy()) return;
            const id = props.track.id;
            const before = engine.trackMixValue(id, "volume");
            const after = Number(e.currentTarget.value);
            const apply = (value: number) => { engine.updateTrack(id, { volume: value }); };
            apply(after);
            projectHistory.record(before, after, apply, e.currentTarget);
          }} title={`${props.track.volume} dB`} />
          <input disabled={projectHistory.busy()} class="pan" type="range" min="-1" max="1" step="0.05" value={props.track.pan} onInput={(e) => {
            if (projectHistory.busy()) return;
            const id = props.track.id;
            const before = engine.trackMixValue(id, "pan");
            const after = Number(e.currentTarget.value);
            const apply = (value: number) => { engine.updateTrack(id, { pan: value }); };
            apply(after);
            projectHistory.record(before, after, apply, e.currentTarget);
          }} title="Pan" />
          <Menu label={`More for ${props.track.name}`} align="end" class="btn-icon small" trigger={<Icon name="more" size={16} />}>
            <div class="menu-note">{props.track.pattern.notes.length} steps of {props.track.pattern.subdivision}</div>
            <MenuItem disabled={projectHistory.busy()} onClick={openEditor}>Edit pattern as JSON</MenuItem>
            <MenuItem disabled={projectHistory.busy()} onClick={() => attempt(() => editTone(() => engine.duplicateTrack(props.track.id)))} testid={`duplicate-${props.track.id}`}>Duplicate track</MenuItem>
            <MenuItem danger disabled={projectHistory.busy()} onClick={() => editTone(() => engine.removeTrack(props.track.id))}>Remove track</MenuItem>
          </Menu>
        </div>
      </div>
      <Show when={!dense()} fallback={<StepStrip track={props.track} color={color()} onToggle={toggleStep} />}>
        <div class="steps" style={{ "--count": props.track.pattern.notes.length }}>
          <For each={props.track.pattern.notes}>
            {(step, i) => (
              <button disabled={projectHistory.busy()} class={`step ${step.rest ? "" : "on"} ${current() === i() ? "now" : ""} ${i() % 4 === 0 ? "beat" : ""} ${step.lock ? "locked" : ""} ${step.prob !== undefined && step.prob < 1 ? "prob" : ""}`} style={{ "--vel": step.velocity ?? 0.8 }} onClick={() => toggleStep(i())} title={`Step ${i() + 1}${step.prob !== undefined ? ` · p${step.prob}` : ""}${step.ratchet ? ` · ×${step.ratchet}` : ""}${step.cond ? ` · ${step.cond}` : ""}`}>
                <span>{stepLabel(step)}</span>
                <Show when={step.ratchet && step.ratchet > 1}>
                  <i class="ratchet">×{step.ratchet}</i>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={showFx()}>
        <FxChain target={props.track.id} />
      </Show>
      <Show when={editing()}>
        <div class="pattern-editor">
          <textarea value={notesText()} onInput={(e) => setNotesText(e.currentTarget.value)} rows="3" spellcheck={false} />
          <div class="row">
            <button disabled={projectHistory.busy()} class="btn-primary small" onClick={applyNotes}>
              Apply
            </button>
            <button class="btn-ghost small" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}

export default function TrackList() {
  const song = store.song;
  const [showMaster, setShowMaster] = createSignal(false);

  function setMaster(db: number, group?: object): void {
    attempt(async () => {
      projectHistory.check();
      if (!engine.ready) await engine.init(false);
      const before = engine.masterVolume();
      projectHistory.record(before, engine.setMasterVolume(db), (value) => { engine.setMasterVolume(value); }, group);
    });
  }

  async function openMaster(): Promise<void> {
    await engine.init(false);
    setShowMaster(!showMaster());
  }

  async function addEmptyTrack(): Promise<void> {
    await engine.init();
    let n = song.tracks.length + 1;
    while (song.tracks.some((track) => track.id === `track-${n}`)) n++;
    const id = `track-${n}`;
    editTone(() => engine.addTrack({ id, name: `Track ${n}`, instrument: "studio-keys-tines", volume: -7, pattern: { subdivision: "16n", notes: Array.from({ length: 16 }, () => ({ rest: true })) } }));
  }

  return (
    <section class="panel tracks" data-testid="tracks">
      <div class="panel-head">
        <h2>Tracks</h2>
        <span class="muted">{song.tracks.length}</span>
        <div class="spacer" />
        <label class="master-volume" title={`Master volume: ${song.masterVolume.toFixed(1)} dB. Double-click for 0.`}><span>Master</span>
          <input type="range" class="fader" min="-40" max="5" step="0.5" aria-label="Master volume" value={song.masterVolume} disabled={projectHistory.busy()}
            onInput={(event) => setMaster(event.currentTarget.valueAsNumber, event.currentTarget)} onDblClick={() => setMaster(0)} data-testid="master-volume" />
        </label>
        <button class="btn-ghost small" aria-expanded={showMaster()} onClick={() => void openMaster()} data-testid="fx-toggle-master">
          Master fx{song.masterFx.length ? ` ${song.masterFx.length}` : ""}
        </button>
        <button disabled={projectHistory.busy()} class="btn-ghost small" onClick={() => void addEmptyTrack().catch((error) => store.showToast(error instanceof Error ? error.message : String(error)))} data-testid="add-track">
          + Track
        </button>
      </div>
      <Show when={showMaster()}>
        <FxChain target="master" />
      </Show>
      <Show
        when={song.tracks.length > 0}
        fallback={
          <div class="empty">
            <p>No tracks yet.</p>
            <p class="muted">Tell the Producer what you want to hear, or add a track and draw the steps yourself.</p>
          </div>
        }
      >
        <div class="track-list">
          <For each={song.tracks}>{(t, i) => <TrackRow track={t} index={i()} />}</For>
        </div>
      </Show>
    </section>
  );
}
