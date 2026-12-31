import { createSignal, For, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { autosave } from "../lib/autosave";
import { mayReplaceProject } from "../lib/songs";
import { projectHistory } from "../lib/history";
import { store } from "../stores/app";
import { account, signIn, signOut } from "./account";

const fail = (error: unknown) => store.showToast(errorMessage(error));
/** Every edit is in the recovery slot a moment after it is made, so leaving for Ditto loses nothing. */
const again = () => void signIn().catch(fail);

/** Shown when a sign-in runs out while someone is working. */
export function SessionNotice() {
  return <Show when={account.ended()}>
    <div class="session-ended" role="alert" data-testid="session-ended">
      <span>Your Ditto sign-in has ended, so new changes stay in this browser for now.</span>
      <button class="btn-primary small" onClick={again}>Sign in again</button>
    </div>
  </Show>;
}

const BUDGETS = [["frugal", "Cheapest models and short runs"], ["balanced", "A full arrangement"], ["lavish", "The strongest model and long runs"]] as const;

/** Everything there is to set up in the browser: who is signed in and what Producer may spend. */
export default function AccountSettings() {
  const [leaving, setLeaving] = createSignal(false);
  async function leave() {
    if (leaving() || projectHistory.busy()) return;
    if (store.running() !== "idle") {
      store.showToast("Stop Producer or wait for the current turn before signing out.");
      return;
    }
    if (store.song.recording) {
      store.showToast("Stop recording before signing out.");
      return;
    }
    setLeaving(true);
    try {
      if (!(await mayReplaceProject())) return;
      // One that failed to save may hold edits from before a reload, which leave nothing to undo.
      const { state } = autosave.current();
      if ((state === "failed" || (state !== "saved" && projectHistory.canUndo())) && !confirm("This song isn’t in your Ditto account yet. Sign out and lose it?")) return;
      if (!confirm("Sign out? Your saved songs stay in Ditto. Chats with Producer are removed from this browser.")) return;
      if (store.running() !== "idle" || projectHistory.busy() || store.song.recording) {
        store.showToast(store.song.recording ? "Stop recording before signing out." : "Stop Producer or wait for the current turn before signing out.");
        return;
      }
      await signOut();
      location.replace("/");
    } catch (error) { fail(error); }
    finally { setLeaving(false); }
  }
  const handle = () => account.session()?.handle;
  return <>
    <section class="card" data-testid="account-card">
      <div class="card-head"><h3>{handle() ? `@${handle()}` : "Your Ditto account"}</h3><span class={`badge ${account.session() ? "ok" : ""}`}>{account.session() ? "signed in" : "signed out"}</span></div>
      <p class="muted">Your songs save to this account. Recordings of your voice stay in this browser, even after you sign out.</p>
      <div class="row"><button class="btn-ghost small" disabled={leaving()} onClick={() => void leave()} data-testid="sign-out">Sign out</button></div>
    </section>
    <section class="card">
      <div class="card-head"><h3>Producer</h3><span class={`badge ${account.canSpend() ? "ok" : ""}`}>{account.canSpend() ? "ready" : "not allowed yet"}</span></div>
      <Show when={account.canSpend()} fallback={<>
        <p class="muted">Producer is the AI you can ask for changes. It uses your Ditto credits, up to a daily amount you choose. Allow spending when Ditto asks.</p>
        <div class="row"><button class="btn-primary" onClick={again} data-testid="allow-spending">Allow Producer</button></div>
      </>}>
        <p class="muted">Uses your Ditto credits, up to the daily amount you chose when you signed in.</p>
        <div class="row budget-row">
          <span class="muted tiny">Each request</span>
          <For each={BUDGETS}>{([tier, title]) =>
            <button class="chip" classList={{ on: store.settings.budget === tier }} aria-pressed={store.settings.budget === tier} title={title} onClick={() => store.updateSettings({ budget: tier })}>{tier}</button>}</For>
        </div>
        <div class="row"><button class="btn-ghost small" onClick={again}>Change the daily amount</button></div>
      </Show>
    </section>
  </>;
}
