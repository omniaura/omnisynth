/* @refresh reload */
import { render } from "solid-js/web";
import App from "./App";
import { resumeSession } from "./lib/session";

async function start() {
  if (import.meta.env.MODE !== "web") await resumeSession();
  render(() => <App />, document.getElementById("root") as HTMLElement);
}
void start();
