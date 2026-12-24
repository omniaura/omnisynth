import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { Artifact, ArtifactSummary } from "@heyditto/sdk/artifacts";
import { exportProject, importProject, projectContainsUntrustedCode } from "../lib/songs";
import { strudel } from "../engine/strudel";
import { store } from "../stores/app";
import { projectHistory } from "../lib/history";
import { LOOP, PROJECT, names, loopSong, projectLoop, type Loop } from "../../shared/loops";
import { editionLink, readProject } from "../../shared/project";
import { producerUrl } from "../../shared/producer";
import "./DittoFiles.css";

export default function DittoFiles() {
  let dialog!: HTMLDialogElement;
  let profileField!: HTMLInputElement;
  const app = window.omnisynth!;
  const [cycles, setCycles] = createSignal(8);
  const [busy, setBusy] = createSignal(false);
  const [disabled, setDisabled] = createSignal(false);
  const [connected, setConnected] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [items, setItems] = createSignal<ArtifactSummary[]>([]);
  const [profile, setProfile] = createSignal("");
  const [link, setLink] = createSignal("");
  const [preview, setPreview] = createSignal<Loop>();
  const title = () => (store.songName().trim() || "Untitled").slice(0, 80);
  async function refresh() {
    setProfile("");
    const state = await app.artifacts({ action: "status" });
    if (state === "disabled") {
      setDisabled(true);
      setConnected(false);
      setItems([]);
      return;
    }
    setDisabled(false);
    const signed = state === true;
    setConnected(signed);
    if (signed) {
      const handle = await app.artifacts({action:"handle"}).catch(() => null);
      if (typeof handle === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(handle)) setProfile(handle);
    }
    setItems(signed ? ((await app.artifacts({ action: "list" })) as ArtifactSummary[]) : []);
  }
  async function run(fn: () => Promise<void>) {
    if (busy()) return;
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (err) {
      const text = err instanceof Error ? err.message : "Unable to complete the request.";
      setMessage(text.includes("(403)") ? "Set a public handle in Ditto before sharing." : text);
      const state = await app.artifacts({ action: "status" }).catch(() => false);
      if (state === "disabled") {
        setDisabled(true);
        setProfile("");
        setConnected(false);
        setItems([]);
      } else if (state !== true) {
        setDisabled(false);
        setProfile("");
        setConnected(false);
        setItems([]);
      }
    } finally {
      setBusy(false);
    }
  }
  async function open(id: string) {
    if (!confirm("Replace the current song with a file from Ditto? You can undo this edit.")) return;
    const file = (await app.artifacts({ action: "open", id })) as Artifact;
    if (file.format !== PROJECT && file.format !== LOOP) throw Error("Unsupported file.");
    const data: ReturnType<typeof exportProject> =
      file.format === LOOP
        ? loopSong(file.data, file.title)
        : (readProject(JSON.stringify(file.data)) as unknown as ReturnType<typeof exportProject>);
    if (data?.version !== 3 || !Array.isArray(data.tracks)) throw Error("Unsupported project.");
    if (projectContainsUntrustedCode(data)) {
      if (!confirm("This private project contains code. Only load code you trust. Playback and visuals will stay stopped until you run them.")) return;
      store.setVisualsOpen(false);
    }
    await importProject(data, file.title, { deferVisuals: true, noAutoResume: true });
    dialog.close();
  }
  async function save() {
    const data = exportProject(title());
    const saved = await app.artifacts({ action: "save", data, title: title() });
    if (!saved) return;
    setMessage("Saved a new private project in Ditto Files.");
    await refresh();
  }
  async function publish() {
    const result = (await app.artifacts({ action: "share", title: title(), data: preview() })) as
      | ArtifactSummary
      | undefined;
    if (!result?.shareId) return;
    setLink("https://share.omnisynth.music/s/" + result.shareId);
    setPreview(undefined);
    await refresh();
  }
  return (
    <>
      <button
        class="btn-ghost"
        onClick={() => {
          setLink("");
          setPreview(undefined);
          dialog.showModal();
          void run(refresh);
        }}
      >
        Ditto Files
      </button>
      <Portal>
        <dialog class="ditto-files" ref={dialog}>
          <header>
            <h2>Ditto Files</h2>
            <button class="btn-ghost" onClick={() => dialog.close()}>
              Close
            </button>
          </header>
          <fieldset disabled={busy() || projectHistory.busy()}>
            <section>
              <h3>Export an audio mix</h3>
              <p>For editable web playback, use Share in the studio. This WAV contains an audio mix and embedded source. Offline export includes muted parts and code. No upload or sign-in.</p>
              <Show when={strudel.selected() === "strudel"}>
                <label>Cycles <input type="number" min="1" max="256" value={cycles()}
                  onInput={(e) => setCycles(e.currentTarget.valueAsNumber)} /></label>
              </Show>
              <button onClick={() => void run(async () => {
                setMessage("Rendering the selected engine…");
                const saved = await app.files.exportWave(JSON.stringify(exportProject(title())), strudel.selected() === "strudel" ? cycles() : 8);
                setMessage(saved ? "Project WAV saved. Send the original file to keep the source intact." : "Export cancelled.");
              })}>Export project WAV</button>
            </section>
            <Show when={!disabled()} fallback={<p>Ditto Files is disabled in packaged QA sessions.</p>}>
            <Show
              when={connected()}
              fallback={
                <>
                  <p>Sign in to use your Ditto handle as your producer name and save projects. Producer chats stay on this Mac.</p>
                  <button
                    onClick={() =>
                      void run(async () => {
                        await app.artifacts({ action: "begin" });
                        setPending(true);
                      })
                    }
                  >
                    Sign in with Ditto
                  </button>
                  <Show when={pending()}>
                    <p>In your browser, copy the one-time sign-in response. Then return here.</p>
                    <button
                      onClick={() =>
                        void run(async () => {
                          await app.artifacts({ action: "connect" });
                          setPending(false);
                          await refresh();
                        })
                      }
                    >
                      Paste response and connect
                    </button>
                  </Show>
                </>
              }
            >
              <Show when={profile()} fallback={<p>Couldn’t find a producer handle. Check your public username in Ditto.</p>}>
                {handle => <section>
                  <h3>Producer profile · @{handle()}</h3>
                  <input ref={profileField} aria-label="Producer profile link" readOnly value={producerUrl(handle())} onFocus={e => e.currentTarget.select()} />
                  <button onClick={() => void app.shell.openExternal(producerUrl(handle()))}>View profile ↗</button>
                  <button onClick={() => {
                    profileField.focus();
                    profileField.select();
                    setMessage("Profile link selected. Press ⌘C or Ctrl+C to copy it.");
                    try {
                      if (document.execCommand("copy")) setMessage("Profile link copied.");
                    } catch { /* Keep the selection available for manual copy. */ }
                  }}>Copy profile link</button>
                  <p>Add published project links to your public Ditto profile to feature them. Other remix links stay unlisted.</p>
                </section>}
              </Show>
              <p>
                Save a new private copy of <strong>{title()}</strong>, or make a separate one-bar remix.
              </p>
              <button onClick={() => void run(save)}>Save to Ditto</button>
              <button
                onClick={() =>
                  void run(async () => {
                    setPreview(projectLoop(exportProject(title())));
                    setLink("");
                  })
                }
              >
                Share a loop…
              </button>
              <Show when={preview()}>
                {(loop) => (
                  <section>
                    <h3>Glasshouse · {loop().bpm} BPM</h3>
                    <p>
                      First bar of the audible base patterns, mapped to the web kit. Pitches, patches, effects,
                      arrangement and code stay private.
                    </p>
                    <For each={names}>
                      {(name) => (
                        <div class="steps">
                          <span>{name}</span>
                          <code>{loop().rows[name].replaceAll("1", "●").replaceAll("0", "·")}</code>
                        </div>
                      )}
                    </For>
                    <button onClick={() => void run(publish)}>Create remix link</button>
                  </section>
                )}
              </Show>
              <Show when={link()}>
                <p>
                  <button onClick={() => void app.shell.openExternal(link())}>Play in browser</button>{" "}
                  <input aria-label="Share link" readOnly value={link()} onFocus={(e) => e.currentTarget.select()} />
                </p>
              </Show>
              <header>
                <h3>My files</h3>
                <button onClick={() => void run(refresh)}>Refresh</button>
              </header>
              <For each={items()} fallback={<p>Your saved projects and loops will appear here.</p>}>
                {(item) => (
                  <div class="entry">
                    <button onClick={() => void run(() => open(item.id))}>
                      {item.title} · {item.format === LOOP ? "Loop" : "Project"}
                    </button>
                    <Show when={item.shareId}>
                      {(key) => (
                        <>
                          <button onClick={() => void run(async () => {
                            if (item.format === LOOP) { setLink("https://share.omnisynth.music/s/" + key()); return; }
                            const doc = await app.artifacts({action:"edition", id:key()}) as {handle:string; title:string};
                            setLink(editionLink(doc.handle,doc.title,key()));
                          })}>Link</button>
                          <button
                            onClick={() =>
                              void run(async () => {
                                if (await app.artifacts({ action: "revoke", id: key() })) {
                                  setLink("");
                                  setMessage("Link revoked.");
                                  await refresh();
                                }
                              })
                            }
                          >
                            Revoke
                          </button>
                        </>
                      )}
                    </Show>
                  </div>
                )}
              </For>
              <button
                onClick={() =>
                  void run(async () => {
                    await app.artifacts({ action: "logout" });
                    setLink("");
                    setPreview(undefined);
                    await refresh();
                  })
                }
              >
                Sign out of Files
              </button>
            </Show>
            </Show>
          </fieldset>
          <p role="status">{busy() ? "Working…" : message()}</p>
        </dialog>
      </Portal>
    </>
  );
}
