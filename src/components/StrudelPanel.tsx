import { EVALUATE_KEYS } from "../lib/keys";
import prism from "../../cli/examples/prism-140.strudel?raw";
import { strudel, DEFAULT_STRUDEL } from "../engine/strudel";
import { store } from "../stores/app";
import { projectHistory } from "../lib/history";
import CodeEditor from "./CodeEditor";

export default function StrudelPanel() {
  const typingGroup = {};
  function loadDemo(code: string) {
    const current = strudel.code();
    if (current !== DEFAULT_STRUDEL && current !== prism && current.trim() && !window.confirm("Replace your current Strudel draft with the demo?")) return;
    strudel.setCode(code);
  }
  const run = () => void strudel.evaluate().catch((error) => store.showToast(error.message));
  return <section class="panel strudel-panel" data-testid="strudel-panel">
    <div class="panel-head">
      <h2>Strudel</h2>
      <span class="muted">Tone tracks preserved</span>
      <span class="spacer" />
      <button disabled={projectHistory.busy()} onClick={() => loadDemo(DEFAULT_STRUDEL)}>Synth demo</button>
      <button disabled={projectHistory.busy()} onClick={() => loadDemo(prism)} data-testid="prism">Prism 140</button>
      <button class="btn-primary small" disabled={projectHistory.busy()} onClick={run} data-testid="strudel-evaluate">Evaluate & play {EVALUATE_KEYS}</button>
        <button onClick={() => void strudel.stop().catch((error) => store.showToast(error.message))} data-testid="strudel-stop">Stop</button>
    </div>
    <div class="strudel-editor"><CodeEditor label="Strudel code" code={strudel.code} onCodeChange={(value) => {
      try { strudel.setCode(value, typingGroup); }
      catch (error) { store.showToast((error as Error).message); }
    }} onEvaluate={run} /></div>
    <div class="strudel-status" role="status" data-testid="strudel-status">
      {strudel.status().error || `${strudel.status().playing ? "Playing" : "Stopped"} · ${strudel.status().events} events/cycle · RMS ${strudel.status().rms.toFixed(3)} · audio ${strudel.status().audioContext}`}
    </div>
    <p class="muted tiny">{import.meta.env.MODE === "web" ? "Edit the score, then Evaluate & play. External sample banks are disabled on the web." : "Load public HTTPS sample banks with samples(). Generate shares project context with your chosen producer. Switching engines stops playback."}</p>
  </section>;
}
