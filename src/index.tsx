/* @refresh reload */
import { render } from "solid-js/web";
import App from "./App";
import { resumeSession } from "./lib/session";

async function start() {
  if (import.meta.env.MODE !== "web") await resumeSession();
  const handle = import.meta.env.MODE === "web" && /^\/@([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})\/?$/.exec(location.pathname)?.[1];
  if (handle) {
    const { default: ProducerProfile } = await import("./components/ProducerProfile");
    render(() => <ProducerProfile handle={handle} />, document.getElementById("root") as HTMLElement);
    return;
  }
  render(() => <App />, document.getElementById("root") as HTMLElement);
}
void start();
