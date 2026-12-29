import { createSignal, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { isSongPath } from "../../shared/project";
import { signIn } from "./account";
import "./SignIn.css";

/** The studio's front door. A shared song waits behind it and opens afterwards. */
export default function SignIn(props: { problem: string }) {
  const [problem, setProblem] = createSignal(props.problem);
  const [leaving, setLeaving] = createSignal(false);
  const song = location.hash.startsWith("#p=") || isSongPath(location.pathname);
  // Coming back with the browser's Back button shows this page as it was left.
  window.addEventListener("pageshow", () => setLeaving(false));
  async function go() {
    setLeaving(true);
    try { await signIn(); } catch (error) { setLeaving(false); setProblem(errorMessage(error)); }
  }
  return <main class="signin-page" data-testid="signin">
    <span class="brand-mark" aria-hidden="true" />
    <h1>{song ? "Make this song yours" : "Make music in your browser"}</h1>
    <p>{song ? "Sign in and it opens in the studio as your own copy. The original stays as it is."
      : "The whole OmniSynth studio, with nothing to install. Your songs are saved to your Ditto account."}</p>
    <button class="signin-go" disabled={leaving()} onClick={() => void go()} data-testid="signin-go">{leaving() ? "Opening Ditto…" : "Sign in with Ditto"}</button>
    <Show when={problem()}><p class="signin-problem" role="alert">{problem()}</p></Show>
    <p class="signin-small">Ditto asks how much of your credit OmniSynth may spend each day. That pays for Producer, the AI you can ask for changes. You can leave it out and still make music.</p>
    <p class="signin-small"><a href="https://omnisynth.music/">About OmniSynth</a> · <a href="/workstation/NOTICES.txt">Licenses</a> · <a href="/workstation/source.tar.gz" download="omnisynth-source.tar.gz">Source code (AGPLv3)</a></p>
  </main>;
}
