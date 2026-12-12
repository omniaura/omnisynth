/**
 * Entry point of the precompiled CLI (scripts/build-cli.mjs bundles it to
 * cli/omnisynth.mjs in the app bundle and the Homebrew tarball). Run directly
 * by Node it executes the command line; imported by the app's Electron main
 * process (`OmniSynth --omnisynth-cli …`) it only exports `runAndExit`.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runAndExit } from "./main.ts";

export { main, runAndExit } from "./main.ts";

function real(path: string | undefined): string {
  try {
    return path ? realpathSync(path) : "";
  } catch {
    return "";
  }
}

const invoked = real(process.argv[1]);
const self = real(fileURLToPath(import.meta.url));
if (invoked && invoked === self) await runAndExit();
