import { For, Show, createResource, createSignal } from "solid-js";
import type { Attachment, ProviderId } from "../../shared/ipc";
import { isSafeCssColor, sanitizeAttachmentMime, sanitizeImageMime } from "../../shared/sanitize";
import { store } from "../stores/app";
import { bridge, isDesktop } from "../agent/client";
import { studio } from "../lib/site";
import { cancelRun, effectiveTier, runGenerate, resolveModel } from "../lib/run";
import { audioIsSendable, hearsAudio, type Brief } from "../agent/perceive";
import Microphone from "./Microphone";
import Icon from "./Icon";
import { chats } from "../lib/chats";
import { projectHistory } from "../lib/history";
import { isAgentProviderId } from "../../shared/agents";
import Conversation from "./Conversation";

/**
 * The prompt composer: text + attachments (images, audio, notes) → Generate.
 * Shows the perceived brief (editable) and the orchestrator's tool-call log.
 */

const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/** Room left for attachments on the message being written, shared by both views. */
export const attachmentRoom = () => Math.max(0, MAX_TOTAL_ATTACHMENT_BYTES - store.attachments().reduce((sum, item) => sum + item.size, 0));
const EXT_MIME: Record<string, { kind: Attachment["kind"]; mime: string }> = {
  ".png": { kind: "image", mime: "image/png" },
  ".jpg": { kind: "image", mime: "image/jpeg" },
  ".jpeg": { kind: "image", mime: "image/jpeg" },
  ".webp": { kind: "image", mime: "image/webp" },
  ".gif": { kind: "image", mime: "image/gif" },
  ".wav": { kind: "audio", mime: "audio/wav" },
  ".mp3": { kind: "audio", mime: "audio/mpeg" },
  ".m4a": { kind: "audio", mime: "audio/mp4" },
  ".aac": { kind: "audio", mime: "audio/aac" },
  ".ogg": { kind: "audio", mime: "audio/ogg" },
  ".flac": { kind: "audio", mime: "audio/flac" },
  ".aif": { kind: "audio", mime: "audio/aiff" },
  ".aiff": { kind: "audio", mime: "audio/aiff" },
  ".opus": { kind: "audio", mime: "audio/opus" },
  ".txt": { kind: "text", mime: "text/plain" },
  ".md": { kind: "text", mime: "text/markdown" },
  ".json": { kind: "text", mime: "application/json" },
  ".lrc": { kind: "text", mime: "text/plain" },
};

export async function fileToAttachment(file: File, remainingBytes = MAX_TOTAL_ATTACHMENT_BYTES): Promise<Attachment | null> {
  const dot = file.name.lastIndexOf(".");
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
  const byExt = Object.hasOwn(EXT_MIME, ext) ? EXT_MIME[ext] : undefined;
  const kind: Attachment["kind"] | null = sanitizeImageMime(file.type)
    ? "image"
    : file.type.startsWith("audio/")
      ? "audio"
      : file.type.startsWith("text/")
        ? "text"
        : (byExt?.kind ?? null);
  if (!kind || file.size > MAX_TOTAL_ATTACHMENT_BYTES || file.size > remainingBytes) return null;
  const mime = sanitizeAttachmentMime(kind, file.type || byExt?.mime || "");
  if (!mime) return null;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  if (kind === "text") return { id, kind, name: file.name, mime, data: await file.text(), size: file.size };
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { id, kind, name: file.name, mime, data: btoa(bin), size: file.size };
}

function AttachmentChip(props: { a: Attachment; onRemove: () => void }) {
  const safeImageMime = () => (props.a.kind === "image" ? sanitizeImageMime(props.a.mime) : null);
  return (
    <div class={`attachment ${props.a.kind}`} title={`${props.a.name} · ${(props.a.size / 1024).toFixed(0)} KB`}>
      <Show when={safeImageMime()} fallback={<span class="attachment-icon">{props.a.kind === "audio" ? "♫" : "¶"}</span>}>
        {(mime) => <img src={`data:${mime()};base64,${props.a.data}`} alt="" />}
      </Show>
      <Show when={props.a.kind === "audio" && props.a.mime === "audio/wav"}>
        <audio controls preload="none" aria-label={props.a.name} src={`data:audio/wav;base64,${props.a.data}`} />
      </Show>
      <span class="attachment-name">{props.a.name}</span>
      <button onClick={props.onRemove} title="Remove">
        ×
      </button>
    </div>
  );
}

function BriefCard(props: { brief: Brief }) {
  const [open, setOpen] = createSignal(false);
  const b = () => props.brief;
  const update = (patch: Partial<Brief>) => store.setBrief({ ...b(), ...patch });
  return (
    <div class="brief" data-testid="brief">
      <button class="brief-head" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <span class="brief-title">{b().title}</span>
        <span class="muted">
          {b().bpm} BPM · {b().key} {b().scale}
        </span>
        <span class="muted">{open() ? "▾" : "▸"}</span>
      </button>
      <Show when={open()}>
        <div class="brief-body">
          <div class="chips">
            <For each={[...b().mood, ...b().genre]}>{(m) => <span class="chip tag">{m}</span>}</For>
          </div>
          <label>
            <span>Energy</span>
            <input value={b().energy_curve} onChange={(e) => update({ energy_curve: e.currentTarget.value })} />
          </label>
          <label>
            <span>Rhythm</span>
            <input value={b().rhythm} onChange={(e) => update({ rhythm: e.currentTarget.value })} />
          </label>
          <label>
            <span>Palette</span>
            <input value={b().sound_palette.join("; ")} onChange={(e) => update({ sound_palette: e.currentTarget.value.split(";").map((s) => s.trim()).filter(Boolean) })} />
          </label>
          <div class="swatches">
            <For each={b().visual_palette}>{(c) => <span class="swatch" style={{ background: isSafeCssColor(c) ? c.trim() : undefined }} title={c}>{isSafeCssColor(c) ? "" : c}</span>}</For>
          </div>
          <button class="btn-ghost small" onClick={() => store.setBrief(null)}>
            Discard brief
          </button>
        </div>
      </Show>
    </div>
  );
}

export default function Composer() {
  const [dragging, setDragging] = createSignal(false);
  const [recording, setRecording] = createSignal(false);
  const [reading, setReading] = createSignal(0);
  let prompt: HTMLTextAreaElement | undefined;
  let fileInput: HTMLInputElement | undefined;

  let recordingThread = "";
  async function pick(): Promise<void> {
    const thread = chats.selected();
    try {
      const b = bridge();
      if (b && isDesktop()) {
        const picked = await b.files.pick(["image", "audio", "text"]);
        if (thread !== chats.selected()) return;
        const existing = store.attachments();
        let remaining = Math.max(0, MAX_TOTAL_ATTACHMENT_BYTES - existing.reduce((sum, a) => sum + a.size, 0));
        const accepted: Attachment[] = [];
        for (const a of picked) {
          if (a.size > remaining) continue;
          remaining -= a.size;
          accepted.push(a);
        }
        if (accepted.length < picked.length) store.showToast("Some files were skipped (total attachments are limited to 50MB)");
        store.setAttachments([...existing, ...accepted]);
      } else fileInput?.click();
    } catch (err) {
      store.showToast(`Could not attach files: ${String(err)}`);
    }
  }

  async function onFiles(files: FileList | File[]): Promise<void> {
    const thread = chats.selected();
    setReading(n => n + 1);
    try {
      const list = Array.from(files);
      const existing = store.attachments();
      let remaining = Math.max(0, MAX_TOTAL_ATTACHMENT_BYTES - existing.reduce((sum, a) => sum + a.size, 0));
      const added: Attachment[] = [];
      let pictures = 0;
      for (const file of list) {
        const attachment = await fileToAttachment(file, remaining);
        // An app that spends Ditto credits can only send text.
        if (studio && attachment?.kind === "image") { pictures++; continue; }
        if (attachment) {
          remaining = Math.max(0, remaining - attachment.size);
          added.push(attachment);
        }
      }
      const skipped = [
        pictures ? "Producer can’t look at pictures in the browser yet. Describe the picture instead, or use the desktop app." : "",
        added.length + pictures < list.length ? "Some files were skipped (unsupported type, over the 50MB limit, or unreadable)" : "",
      ].filter(Boolean);
      if (skipped.length) store.showToast(skipped.join(" "));
      if (thread === chats.selected()) store.setAttachments([...existing, ...added]);
    } catch (err) {
      store.showToast(`Could not attach files: ${String(err)}`);
    } finally {
      setReading(n => n - 1);
    }
  }

  function onPaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return; // Native paste preserves selection, undo and multiline text.
    if (!e.clipboardData?.getData("text/plain")) e.preventDefault();
    void onFiles(files);
  }

  function onDrop(e: DragEvent): void {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) void onFiles(e.dataTransfer.files);
  }

  const agent = () => isAgentProviderId(store.settings.orchestrateProvider);
  // Set while audio is attached and the producer model can hear it without a perception step.
  const [listener] = createResource(
    () => {
      if (agent() || !audioIsSendable(store.attachments())) return false;
      // The same balance limit the run applies, or this could describe a model that is never used.
      const tier = effectiveTier(store.settings.orchestrateProvider === "ditto" ? store.credits()?.balance : null);
      const { provider, model } = resolveModel("orchestrate", tier);
      return `${provider}\n${model}`;
    },
    async (key) => {
      const [provider, model] = key.split("\n");
      return await hearsAudio(provider as ProviderId, model) ? model : "";
    },
  );
  const direct = () => !agent() && !listener.loading && audioIsSendable(store.attachments()) ? listener() || "" : "";
  const blocked = () => recording() || reading() > 0 || (!agent() && store.settings.skipPerceive && !direct() && store.attachments().some(a => a.kind === "audio"));
  function send() {
    if (busy() || blocked() || (!store.prompt().trim() && !store.attachments().length)) return;
    prompt?.focus();
    void runGenerate();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== "Enter" || e.shiftKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!e.repeat) send();
  }

  const busy = () => store.running() !== "idle";
  const switchingDisabled = () => busy() || projectHistory.busy() || recording() || reading() > 0;
  function switchChat(id?: string) {
    if (switchingDisabled() || id === chats.selected()) return;
    if (store.attachments().length && !confirm("Remove the unsent attachments and switch chats? Your text draft will be kept.")) return;
    try {
      store.changeChat(() => chats.select(id));
      prompt?.focus();
    } catch { store.showToast("Could not save this chat. Check local storage and try again."); }
  }
  const producer = () => store.providers().find((p) => p.id === store.settings.orchestrateProvider);
  const producerLabel = () => producer()?.authenticated ? producer()!.label : studio ? "Allow Producer" : "Choose your AI";
  const perceiver = () => resolveModel("perceive");

  return (
    <aside aria-label="Producer" class={`panel composer ${dragging() ? "dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop} data-testid="composer">
      <div class="chat-picker">
        <select aria-label="Project chats" title="Chats for this project on this computer"
          disabled={switchingDisabled()} value={chats.selected()}
          onChange={event => { switchChat(event.currentTarget.value); event.currentTarget.value = chats.selected(); }}>
          <For each={chats.book().chats}>{chat =>
            <option value={chat.id} selected={chat.id === chats.selected()}>{chat.title}</option>
          }</For>
        </select>
        <button class="btn-icon" disabled={switchingDisabled()} onClick={() => switchChat()}
          title="Start a conversation without changing the music" aria-label="New chat"><Icon name="plus" /></button>
      </div>
      <Show when={chats.selected()} keyed>{(_id) => <Conversation />}</Show>

      <Show when={store.status()}>
        <div class="status-line" data-testid="status">
          <span class="spinner" />
          {store.status()}
        </div>
      </Show>

      <Show when={store.brief()}>{(b) => <BriefCard brief={b()} />}</Show>

      <div class="compose-box">
        <Show when={store.attachments().length}><div class="attachments">
          <For each={store.attachments()}>{(a) => <AttachmentChip a={a} onRemove={() => store.setAttachments(store.attachments().filter((x) => x.id !== a.id))} />}</For>
        </div></Show>
        <textarea
          ref={prompt}
          class="prompt"
          aria-label="Message the producer"
          title="Enter to send · Shift+Enter for a new line"
          onPaste={onPaste}
          placeholder="Message the producer…"
          value={store.prompt()}
          onInput={(e) => store.setPrompt(e.currentTarget.value)}
          onKeyDown={onKey}
          rows="3"
          data-testid="prompt"
        />
        <div class="run-row">
          <button class="btn-icon" onClick={() => void pick()} aria-label="Attach" title={studio ? "Attach audio or text" : "Attach images, audio or text"} data-testid="attach"><Icon name="plus" /></button>
          <Microphone active={active => {
            if (active) recordingThread = chats.selected();
            setRecording(active);
          }} attach={async file => {
            const existing = store.attachments();
            const remaining = Math.max(0, MAX_TOTAL_ATTACHMENT_BYTES - existing.reduce((sum, a) => sum + a.size, 0));
            const attachment = await fileToAttachment(file, remaining);
            if (!attachment) throw new Error(file.size > remaining ? "Total attachments are limited to 50MB" : "Invalid recording");
            if (recordingThread !== chats.selected()) throw Error("The chat changed during recording. Record again in this chat.");
            store.setAttachments([...existing, attachment]);
            prompt?.focus();
          }} />
          <input ref={fileInput} type="file" multiple accept={studio ? "audio/*,.txt,.md,.json,.lrc" : "image/png,image/jpeg,image/webp,image/gif,audio/*,.txt,.md,.json,.lrc"} style={{ display: "none" }} onChange={(e) => e.currentTarget.files && void onFiles(e.currentTarget.files)} />
          <button class="run-models" title="Change which AI makes the music" onClick={() => store.setSettingsOpen(true)} data-testid="producer-pick">{producerLabel()}</button>
          <Show when={!busy()} fallback={
            <button class="btn-send" onClick={cancelRun} aria-label="Stop" title="Stop" data-testid="cancel"><Icon name="stop" /></button>
          }>
            <button class="btn-send" onClick={send} disabled={blocked()} aria-label="Send" title="Send (Enter)" data-testid="generate"><Icon name="send" /></button>
          </Show>
        </div>
      </div>
      <Show when={store.attachments().some(a => a.kind === "audio")}>
        <Show when={agent() || direct() || !store.settings.skipPerceive} fallback={
          <button class="btn-ghost small" onClick={() => store.updateSettings({ skipPerceive: false })}>Enable perception to send audio</button>
        }>
          <span class="muted tiny audio-note">{studio ? "Producer gets the tempo, pitch and loudness measured from your audio, not the sound itself." : direct() ? `Send shares audio directly with ${direct()}.` : `Send shares audio or its analysis with ${agent() ? producerLabel() : perceiver().model || perceiver().provider}.`}</span>
        </Show>
      </Show>
    </aside>
  );
}
