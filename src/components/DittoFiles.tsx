import { fileGroups } from "../lib/file-groups";
import { createEffect, onCleanup, createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { Artifact, ArtifactSummary } from "@heyditto/sdk/artifacts";
import { exportProject, importProject, projectContainsUntrustedCode } from "../lib/songs";
import { strudel } from "../engine/strudel";
import { store } from "../stores/app";
import { projectHistory } from "../lib/history";
import { LOOP, PROJECT, names, loopSong, projectLoop, type Loop } from "../../shared/loops";
import { editionLink, readProject } from "../../shared/project";
import { producerUrl } from "../../shared/producer";
import { mayPersistLocal, onStudioClear, onStudioLeave, studio } from "../lib/site";
import { mayReplaceProject } from "../lib/songs";
import { openListedProject } from "../lib/project-files";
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
  let revealLink = false;
  function showLink(value: string) {
    setLink(value);
    revealLink = true;
  }
  function selectLink() {
    if (!revealLink) return;
    revealLink = false;
    queueMicrotask(() => {
      const field = dialog.querySelector<HTMLInputElement>('input[aria-label="Share link"]');
      if (!field || !dialog.open) return;
      field.focus();
      field.select();
      field.scrollIntoView({block:"nearest"});
    });
  }
  const [preview, setPreview] = createSignal<Loop>();
  let sessionGen = 0;
  const activeSession = (gen: number) => gen === sessionGen && (!studio || mayPersistLocal());
  function resetSession() {
    sessionGen++;
    revealLink = false;
    if (dialog?.open) dialog.close();
    setBusy(false);
    setDisabled(false);
    setConnected(false);
    setPending(false);
    setMessage("");
    setItems([]);
    setProfile("");
    setLink("");
    setPreview(undefined);
  }
  onCleanup(onStudioLeave(resetSession));
  onCleanup(onStudioClear(resetSession));
  onCleanup(() => { sessionGen++; });
  const title = () => (store.songName().trim() || "Untitled").slice(0, 80);
  async function refresh(gen = sessionGen) {
    if (!activeSession(gen)) return;
    const state = await app.artifacts({ action: "status" });
    if (!activeSession(gen)) return;
    if (state === "disabled") {
      setProfile("");
      setDisabled(true);
      setConnected(false);
      setItems([]);
      return;
    }
    setDisabled(false);
    const progress = state === true ? "connected" : await app.artifacts({ action: "progress" });
    if (!activeSession(gen)) return;
    const signed = progress === "connected";
    setConnected(signed);
    setPending(progress === "waiting");
    if (!signed) setProfile("");
    if (signed) {
      const handle = await app.artifacts({action:"handle"}).catch(() => null);
      if (!activeSession(gen)) return;
      setProfile("");
      if (typeof handle === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(handle)) setProfile(handle);
    }
    setItems([]);
    if (signed) {
      const listed = await app.artifacts({ action: "list" }) as ArtifactSummary[];
      if (!activeSession(gen)) return;
      setItems(listed);
    }
  }
  createEffect(() => {
    if (!pending() || busy()) return;
    let stopped = false;
    let timer: number;
    let failures = 0;
    const gen = sessionGen;
    async function check() {
      const progress = await app.artifacts({ action: "progress" }).catch(() => null);
      if (stopped || !activeSession(gen)) return;
      if (progress === null) {
        if (++failures < 4) timer = window.setTimeout(check, 900 * failures);
        else setMessage("Couldn’t check sign-in. Reopen Ditto Files to check again.");
        return;
      }
      failures = 0;
      if (progress === "waiting") {
        timer = window.setTimeout(check, 900);
        return;
      }
      setPending(false);
      if (progress === "connected") void run(() => refresh(gen));
      else setMessage("Sign-in ended. Start again to reconnect.");
    }
    timer = window.setTimeout(check, 300);
    onCleanup(() => { stopped = true; clearTimeout(timer); });
  });
  async function run(fn: () => Promise<void>) {
    if (busy()) return;
    const gen = sessionGen;
    if (!activeSession(gen)) return;
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (err) {
      if (!activeSession(gen)) return;
      const text = err instanceof Error ? err.message : "Unable to complete the request.";
      setMessage(text.includes("(403)") ? "Set a public handle in Ditto before sharing." : text);
      const state = await app.artifacts({ action: "status" }).catch(() => false);
      if (!activeSession(gen)) return;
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
      if (gen === sessionGen) {
        setBusy(false);
        if (activeSession(gen)) selectLink();
      }
    }
  }
  async function open(id: string) {
    const gen = sessionGen;
    if (!activeSession(gen)) return;
    if (studio && items().some((item) => item.id === id && item.format === PROJECT && !item.shareId)) {
      // The studio keeps saving to this file, so it opens as itself and not as a copy.
      if (!(await mayReplaceProject()) || !activeSession(gen)) return;
      await openListedProject(id);
      if (activeSession(gen)) dialog.close();
      return;
    }
    if (!confirm("Replace the current song with a file from Ditto? You can undo this edit.")) return;
    if (!activeSession(gen)) return;
    const file = (await app.artifacts({ action: "open", id })) as Artifact;
    if (!activeSession(gen)) return;
    if (file.format !== PROJECT && file.format !== LOOP) throw Error("Unsupported file.");
    const rawData: ReturnType<typeof exportProject> =
      file.format === LOOP
        ? loopSong(file.data, file.title)
        : (readProject(JSON.stringify(file.data)) as unknown as ReturnType<typeof exportProject>);
    if (rawData?.version !== 3 || !Array.isArray(rawData.tracks)) throw Error("Unsupported project.");
    // Strip inbound audioTracks so remote or shared Ditto Files artifacts cannot rebind local IndexedDB voice takes.
    const { audioTracks: _recorded, ...data } = rawData;
    if (projectContainsUntrustedCode(data)) {
      if (!confirm("This private project contains code. Only load code you trust. Playback and visuals will stay stopped until you run them.")) return;
      if (!activeSession(gen)) return;
      store.setVisualsOpen(false);
    }
    await importProject(data, file.title, { deferVisuals: true, noAutoResume: true });
    if (activeSession(gen)) dialog.close();
  }
  async function save() {
    const gen = sessionGen;
    if (!activeSession(gen)) return;
    const exported = exportProject(title());
    const hadRecordings = Boolean(exported.audioTracks?.some((track) => track.clips.length));
    const { audioTracks: _recorded, ...data } = exported;
    const saved = await app.artifacts({ action: "save", data, title: title() });
    if (!saved || !activeSession(gen)) return;
    setMessage(
      hadRecordings
        ? "Saved a new private project in Ditto Files. Your recordings stay on this computer."
        : "Saved a new private project in Ditto Files.",
    );
    await refresh(gen);
  }
  async function publish() {
    const gen = sessionGen;
    if (!activeSession(gen)) return;
    const result = (await app.artifacts({ action: "share", title: title(), data: preview() })) as
      | ArtifactSummary
      | undefined;
    if (!result?.shareId || !activeSession(gen)) return;
    showLink("https://share.omnisynth.music/s/" + result.shareId);
    setPreview(undefined);
    await refresh(gen);
  }
  return (
    <>
      <button
        class="btn-ghost"
        onClick={() => {
          setLink("");
          setPreview(undefined);
          dialog.showModal();
          dialog.scrollTop = 0;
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
          <p role="status">{busy() ? message() || "Working…" : message()}</p>
          <fieldset disabled={busy() || projectHistory.busy()}>
            <Show when={!disabled()} fallback={<p>Ditto Files is disabled in packaged QA sessions.</p>}>
            <Show
              when={connected()}
              fallback={
                <section class="signin">
                  <h3>{pending() ? "Finish in your browser" : "Your projects in Ditto"}</h3>
                  <Show when={pending()} fallback={
                    <>
                      <p>Save private copies and share projects under your Ditto handle. Producer chats stay on this computer.</p>
                      <button class="primary" onClick={() => void run(async () => {
                        await app.artifacts({ action: "begin" });
                        setPending(true);
                      })}>Sign in with Ditto</button>
                    </>
                  }>
                    <p>Approve access in Ditto, then choose Open OmniSynth. This window will update automatically.</p>
                    <button onClick={() => void run(async () => {
                      await app.artifacts({action:"begin"});
                    })}>Restart sign-in</button>
                    <button onClick={() => void run(async () => {
                      await app.artifacts({action:"logout"});
                      setPending(false);
                    })}>Cancel</button>
                    <details>
                      <summary>App didn’t open?</summary>
                      <p>Copy the one-time response from the browser, then paste it here.</p>
                      <button onClick={() => void run(async () => {
                        await app.artifacts({ action: "connect" });
                        await refresh();
                      })}>Paste response and connect</button>
                    </details>
                  </Show>
                </section>
              }
            >
              <Show when={profile()} fallback={<p>Check your public username in Ditto to share a profile.</p>}>
                {handle => <section class="identity">
                  <h3>@{handle()}</h3>
                  <button onClick={() => void app.shell.openExternal(producerUrl(handle()))}>View profile ↗</button>
                  <button onClick={() => {
                    profileField.focus();
                    profileField.select();
                    setMessage("Profile link selected. Press ⌘C or Ctrl+C to copy it.");
                    try {
                      if (document.execCommand("copy")) setMessage("Profile link copied.");
                    } catch { /* Keep the selection available for manual copy. */ }
                  }}>Copy profile link</button>
                  <input ref={profileField} aria-label="Producer profile link" readOnly value={producerUrl(handle())} onFocus={e => e.currentTarget.select()} />
                </section>}
              </Show>
              <section>
                <h3>{title()}</h3>
                <Show when={!studio}><button class="primary" onClick={() => void run(save)}>Save private copy</button></Show>
                <button onClick={() => void run(async () => {
                  setPreview(projectLoop(exportProject(title())));
                  setLink("");
                })}>Share a loop…</button>
                <p>Use Publish in the studio for the full project. Add its link to your Ditto profile to feature it.</p>
              </section>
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
              <For each={fileGroups(items())} fallback={<p>Your saved projects and loops will appear here.</p>}>
                {(group) => {
                  const row = (item: ArtifactSummary) => (
                  <div class="entry">
                    <button onClick={() => void run(() => open(item.id))}>
                      <strong>{group.length === 1 ? item.title : "Copy · " + item.id.slice(-8)}</strong>
                      <small>{item.format === LOOP ? "Loop" : "Project"} · {item.shareId ? "Shared by link" : "Private"}</small>
                    </button>
                    <Show when={item.shareId}>
                      {(key) => (
                        <>
                          <button onClick={() => void run(async () => showLink(item.format === LOOP ? "https://share.omnisynth.music/s/" + key() : editionLink(key())))}>Link</button>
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
                  );
                  return group.length === 1 ? row(group[0]) : (
                    <details class="copies">
                      <summary>{group[0].title} · {group[0].format === LOOP ? "Loop" : "Project"}
                        <small>{group.length} copies · {group.filter(item => item.shareId).length} shared</small>
                      </summary>
                      <For each={group}>{row}</For>
                    </details>
                  );
                }}
              </For>
              <Show when={!studio}><button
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
              </button></Show>
            </Show>
            </Show>
            <Show when={!studio}><details class="mix">
              <summary>Export an audio mix</summary>
              <p>For editable web playback, use Publish in the studio. This WAV contains an audio mix and embedded source. Offline export includes muted parts and code. No upload or sign-in.</p>
              <Show when={strudel.selected() === "strudel"}>
                <label>Cycles <input type="number" min="1" max="256" value={cycles()}
                  onInput={(e) => setCycles(e.currentTarget.valueAsNumber)} /></label>
              </Show>
              <button onClick={() => void run(async () => {
                setMessage("Rendering the selected engine…");
                const { audioTracks: _recorded, ...portable } = exportProject(title());
                const saved = await app.files.exportWave(JSON.stringify(portable), strudel.selected() === "strudel" ? cycles() : 8);
                setMessage(!saved ? "Export cancelled." : store.song.audioTracks.some((track) => track.clips.length) ? "Project WAV saved without your recorded voice. Use Export at the top to include it." : "Project WAV saved. Send the original file to keep the source intact.");
              })}>Export project WAV</button>
            </details></Show>
          </fieldset>

        </dialog>
      </Portal>
    </>
  );
}
