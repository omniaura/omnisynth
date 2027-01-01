/* @refresh reload */
// First, so a returning sign-in gives the address back before anything reads it.
import "./web/account";
import { render } from "solid-js/web";
import { onStudioClear, player, studio, studioLink } from "./lib/site";

let disposeRoot: (() => void) | undefined;
let studioCleared = false;
onStudioClear(() => {
  studioCleared = true;
  const dispose = disposeRoot;
  disposeRoot = undefined;
  dispose?.();
});

async function start() {
  if (import.meta.env.MODE === "web" && studio) {
    const { openStudio } = await import("./web/start");
    if (!(await openStudio()) || studioCleared) return;
  }
  // Without a song this address is an empty studio, and that now needs a sign-in.
  const elsewhere = /^\/(?:project\/?|workstation\/(?:index\.html)?)?$/.test(location.pathname) && !location.hash.startsWith("#p=") && studioLink("/");
  if (elsewhere) { location.replace(elsewhere); return; }
  const handle = import.meta.env.MODE === "web" && player && /^\/@([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})\/?$/.exec(location.pathname)?.[1];
  if (handle) {
    const { default: ProducerProfile } = await import("./components/ProducerProfile");
    if (studioCleared) return;
    disposeRoot = render(() => <ProducerProfile handle={handle} />, document.getElementById("root") as HTMLElement);
    return;
  }
  // Load studio state modules only after openStudio() has verified/cleaned browser ownership,
  // so stale cross-user localStorage entries are never hydrated into memory before sign-in completes.
  const [{ default: App }, { resumeSession }] = await Promise.all([
    import("./App"),
    import("./lib/session"),
  ]);
  if (!player) await resumeSession();
  if (studioCleared) return;
  disposeRoot = render(() => <App />, document.getElementById("root") as HTMLElement);
}
void start();
