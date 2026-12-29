/* @refresh reload */
// First, so a returning sign-in gives the address back before anything reads it.
import "./web/account";
import { render } from "solid-js/web";
import App from "./App";
import { resumeSession } from "./lib/session";
import { player, studio, studioLink } from "./lib/site";

async function start() {
  if (import.meta.env.MODE === "web" && studio) {
    const { openStudio } = await import("./web/start");
    if (!(await openStudio())) return;
  }
  if (!player) await resumeSession();
  // Without a song this address is an empty studio, and that now needs a sign-in.
  const elsewhere = /^\/(?:project\/?|workstation\/(?:index\.html)?)?$/.test(location.pathname) && !location.hash.startsWith("#p=") && studioLink("/");
  if (elsewhere) { location.replace(elsewhere); return; }
  const handle = import.meta.env.MODE === "web" && player && /^\/@([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})\/?$/.exec(location.pathname)?.[1];
  if (handle) {
    const { default: ProducerProfile } = await import("./components/ProducerProfile");
    render(() => <ProducerProfile handle={handle} />, document.getElementById("root") as HTMLElement);
    return;
  }
  render(() => <App />, document.getElementById("root") as HTMLElement);
}
void start();
