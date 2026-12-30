import { render } from "solid-js/web";
import { signedInFetch } from "../agent/client";
import { account, arrive, request } from "./account";
import { host } from "./host";
import SignIn from "./SignIn";
import { errorMessage } from "../../shared/errors";

/** Set the studio up for the signed-in person, or ask them to sign in. False means the page now does the asking. */
export async function openStudio(): Promise<boolean> {
  let problem = "";
  try { await arrive(); } catch (error) { problem = errorMessage(error); }
  if (!account.session()) {
    render(() => <SignIn problem={problem} />, document.getElementById("root") as HTMLElement);
    return false;
  }
  window.omnisynth = host;
  signedInFetch(request, () => account.session()?.token ?? "");
  return true;
}
