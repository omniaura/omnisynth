import { createResource, createSignal, For, Show } from "solid-js";
import { producer } from "../../shared/producer";
import "./ProducerProfile.css";

export default function ProducerProfile(props: { handle: string }) {
  const [result, {refetch}] = createResource(async () => {
    try {
      const profile = await producer(props.handle);
      if (profile) document.title = "@" + profile.handle + " · OmniSynth";
      return { profile, error:false };
    } catch { return {profile:null, error:true}; }
  });
  const [copied, setCopied] = createSignal("");
  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); setCopied("Link copied"); }
    catch { setCopied(url); }
  }
  return <main class="artist-page">
    <div class="artist-inner">
      <header><a href="/project/">OmniSynth</a><a href="/project/">Open studio ↗</a></header>
      <Show when={!result.loading} fallback={<p role="status">Loading producer…</p>}>
        <Show when={result()?.profile} fallback={<section>
          <h1>{result()?.error ? "Couldn’t load this profile" : "Producer not found"}</h1>
          <p>{result()?.error ? "Check your connection and try again." : "Check the Ditto handle. It may have changed."}</p>
          <button onClick={() => void refetch()}>Try again</button>
        </section>}>{p => <>
          <section class="artist-hero">
            <div class="artist-disc" aria-hidden="true"/>
            <div class="artist-info">
              <small>Producer</small>
              <h1>@{p().handle}</h1>
              <Show when={p().bio}><p dir="auto">{p().bio}</p></Show>
              <button onClick={() => void copy(p().url)}>Share profile</button>
              <a href={p().ditto} rel="noreferrer">View on Ditto ↗</a>
              <div role="status">{copied()}</div>
            </div>
          </section>
          <section>
            <h2>Featured projects</h2>
            <For each={p().tracks}>{(track,index) =>
              <a class="artist-track" href={track.url}>
                <small>0{index()+1}</small><strong dir="auto">{track.title}</strong>
                <span>{track.bpm} BPM</span><b>Open ↗</b>
              </a>}
            </For>
            <Show when={!p().tracks.length && !p().unavailable}>
              <p>No featured projects yet.</p>
              <details><summary>How to feature a project</summary>
                <p>In OmniSynth, choose Publish in the desktop app or Share on the web. Add its remix link to your public Ditto profile links. Only projects published under your handle appear here.</p>
              </details>
            </Show>
            <Show when={p().unavailable}>
              <p>Some links couldn’t be verified for this producer.</p>
              <button onClick={() => void refetch()}>Retry</button>
            </Show>
          </section>
        </>}</Show>
      </Show>
      <footer><a href="/workstation/source.tar.gz" download="omnisynth-source.tar.gz">Source · AGPLv3</a><a href="/workstation/NOTICES.txt">Licenses</a></footer>
    </div>
  </main>;
}
