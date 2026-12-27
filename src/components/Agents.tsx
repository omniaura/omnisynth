import { createResource, createSignal, For, Index, Show } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { AGENT_DRIVERS, agentProviderId, DRIVER_INFO, type AgentDriver, type AgentInstance, type AgentStatus } from "../../shared/agents";
import { errorMessage } from "../../shared/errors";
import { bridge } from "../agent/client";
import { refreshProviders } from "../lib/run";
import { store } from "../stores/app";
import "./Agents.css";

/** Agents installed on this computer, and custom ones. The provider format matches T3 Code's. */

const blank = (driver: AgentDriver, taken: string[]): AgentInstance => {
  let id = `${driver}-2`;
  for (let n = 2; taken.includes(id); n++) id = `${driver}-${n}`;
  return { id, driver, displayName: "", enabled: true, environment: [], config: driver === "acp" ? { commandArgs: [] } : {} };
};

function AgentForm(props: { value: AgentInstance; isNew: boolean; builtIn: boolean; taken: string[]; done: () => void }) {
  const [form, setForm] = createStore<AgentInstance>(structuredClone(unwrap(props.value)));
  const [error, setError] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const info = () => DRIVER_INFO[form.driver];

  async function save(event: Event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const value = structuredClone(unwrap(form));
      await bridge()!.agents.save({
        ...value, environment: value.environment.filter((item) => item.name.trim()),
        config: { ...value.config, commandArgs: value.config.commandArgs?.filter((line) => line.trim()) },
      });
      props.done();
    } catch (cause) {
      const message = errorMessage(cause);
      if (message !== "Not saved") setError(message);
    } finally { setSaving(false); }
  }
  async function remove() {
    try { await bridge()!.agents.remove(form.id); props.done(); }
    catch (cause) {
      const message = errorMessage(cause);
      if (message !== "Not saved") setError(message);
    }
  }

  return <form class="agent-form" onSubmit={(event) => void save(event)} data-testid="agent-form">
    <Show when={props.isNew}>
      <label><span>Agent</span>
        <select value={form.driver} onChange={(event) => setForm(reconcile(blank(event.currentTarget.value as AgentDriver, props.taken)))}>
          <For each={AGENT_DRIVERS}>{(driver) => <option value={driver}>{DRIVER_INFO[driver].label}</option>}</For>
        </select>
      </label>
    </Show>
    <label><span>Name</span><input value={form.displayName} maxLength={80} placeholder={info().label} onInput={(event) => setForm("displayName", event.currentTarget.value)} /></label>
    <label><span>Model</span><input value={form.config.model ?? ""} placeholder="The agent’s default" onInput={(event) => setForm("config", "model", event.currentTarget.value)} /></label>
    <label><span>Program</span><input value={form.config.binaryPath ?? ""} required={form.driver === "acp"} placeholder={form.driver === "acp" ? "/full/path/to/agent" : `Found automatically (${info().binary})`} onInput={(event) => setForm("config", "binaryPath", event.currentTarget.value)} /></label>
    <Show when={info().homeEnv}>
      <label><span>Settings folder</span><input value={form.config.homePath ?? ""} placeholder="The agent’s default" title={`Sets ${info().homeEnv}, for a second account`} onInput={(event) => setForm("config", "homePath", event.currentTarget.value)} /></label>
    </Show>
    <Show when={form.driver === "acp"}>
      <label><span>Arguments</span><textarea rows={2} value={(form.config.commandArgs ?? []).join("\n")} placeholder={"One per line, e.g.\nacp"} onInput={(event) => setForm("config", "commandArgs", event.currentTarget.value.split("\n"))} /></label>
      <p class="muted tiny">Any program that speaks the Agent Client Protocol with HTTP tools.</p>
    </Show>
    <fieldset>
      <legend>Environment variables</legend>
      <Index each={form.environment}>{(item, index) => <div class="agent-env">
        <input aria-label="Variable name" placeholder="NAME" value={item().name} onInput={(event) => setForm("environment", index, "name", event.currentTarget.value)} />
        <input aria-label="Variable value" type={item().sensitive ? "password" : "text"} placeholder={item().valueRedacted ? "Saved" : "value"} value={item().value}
          onInput={(event) => setForm("environment", index, { value: event.currentTarget.value, valueRedacted: undefined })} />
        <label class="check"><input type="checkbox" checked={item().sensitive} disabled={item().valueRedacted} onChange={(event) => setForm("environment", index, "sensitive", event.currentTarget.checked)} />Secret</label>
        <button type="button" class="btn-icon" aria-label={`Remove ${item().name || "variable"}`} onClick={() => setForm("environment", (list) => list.filter((_, i) => i !== index))}>×</button>
      </div>}</Index>
      <button type="button" class="btn-ghost small" onClick={() => setForm("environment", (list) => [...list, { name: "", value: "", sensitive: true }])}>+ Add variable</button>
    </fieldset>
    <Show when={error()}><div class="error" role="alert">{error()}</div></Show>
    <div class="row">
      <button class="btn-primary small" disabled={saving()}>Save</button>
      <button type="button" class="btn-ghost small" onClick={props.done}>Cancel</button>
      <Show when={!props.isNew}><button type="button" class="btn-ghost small" onClick={() => void remove()}>{props.builtIn ? "Reset" : "Remove"}</button></Show>
    </div>
  </form>;
}

export default function Agents() {
  const [refresh, setRefresh] = createSignal(false);
  const [agents, { refetch }] = createResource(async () => {
    try { return await bridge()?.agents.list(refresh()) ?? []; }
    catch (error) { store.showToast(errorMessage(error)); return []; }
  });
  const [editing, setEditing] = createSignal<string | null>(null);
  const list = () => agents.latest ?? [];
  const usable = (agent: AgentStatus) => agent.health === "ready" || agent.health === "installed";
  const selected = (agent: AgentStatus) => store.settings.orchestrateProvider === agentProviderId(agent.id);

  async function reload(force = false) {
    setRefresh(force);
    await refetch();
    await refreshProviders().catch((error) => store.showToast(errorMessage(error)));
  }
  function use(agent: AgentStatus) {
    const id = agentProviderId(agent.id);
    store.updateSettings({ orchestrateProvider: id, perceiveProvider: id, orchestrateModel: "", perceiveModel: "", autoProvider: false });
  }
  async function toggle(agent: AgentStatus) {
    const { health: _health, note: _note, ...instance } = agent;
    try { await bridge()!.agents.save({ ...instance, enabled: !agent.enabled }); await reload(); }
    catch (error) { store.showToast(errorMessage(error)); }
  }

  return <section data-testid="agents">
    <div class="agents-head">
      <h3 class="section-title">Your AI</h3>
      <button class="btn-ghost small" onClick={() => void reload(true)}>Check again</button>
    </div>
    <p class="muted">OmniSynth makes music with the AI you already pay for. There is no OmniSynth account.</p>
    <ul class="agents-list">
      <For each={list()}>{(agent) => <li class="card agent" classList={{ chosen: selected(agent), quiet: !usable(agent) }} data-testid={`agent-${agent.id}`}>
        <div class="agent-row">
          <span class="dot" classList={{ ok: usable(agent) }} />
          <div class="agent-text"><strong>{agent.displayName}</strong><span class="muted tiny">{agent.note}</span></div>
          <Show when={usable(agent)}>
            <button class={selected(agent) ? "btn-ghost small active" : "btn-primary small"} aria-pressed={selected(agent)} disabled={selected(agent)} onClick={() => use(agent)}>{selected(agent) ? "In use" : "Use"}</button>
          </Show>
          <Show when={agent.health === "missing" && !agent.config.binaryPath}>
            <button class="btn-ghost small" onClick={() => void bridge()?.shell.openExternal(DRIVER_INFO[agent.driver].installUrl)}>Get it ↗</button>
          </Show>
          <button class="btn-ghost small" onClick={() => void toggle(agent)}>{agent.enabled ? "Turn off" : "Turn on"}</button>
          <button class="btn-ghost small" aria-expanded={editing() === agent.id} onClick={() => setEditing(editing() === agent.id ? null : agent.id)}>Edit</button>
        </div>
        <Show when={editing() === agent.id}>
          <AgentForm value={agent} isNew={false} builtIn={(AGENT_DRIVERS as readonly string[]).includes(agent.id)} taken={[]} done={() => { setEditing(null); void reload(); }} />
        </Show>
      </li>}</For>
    </ul>
    <Show when={editing() === "+"} fallback={<button class="btn-ghost small" onClick={() => setEditing("+")} data-testid="agent-add">+ Add another account or agent</button>}>
      <div class="card"><AgentForm value={blank("claudeAgent", list().map((agent) => agent.id))} isNew builtIn={false} taken={list().map((agent) => agent.id)} done={() => { setEditing(null); void reload(); }} /></div>
    </Show>
  </section>;
}
