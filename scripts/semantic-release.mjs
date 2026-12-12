import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function parts(value) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) throw Error("Expected stable SemVer");
  const numbers = value.split(".").map(Number);
  if (!numbers.every(Number.isSafeInteger)) throw Error("Unsafe version component");
  return numbers;
}

export function nextVersion(previous, floor, messages) {
  const next = parts(previous);
  const minimum = parts(floor);
  let bump = 2; // Include security, dependency and unconventional commits.
  for (const message of messages) {
    if (/^[\w-]+(?:\([^)]*\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)) {
      bump = 0;
      break;
    }
    if (/^feat(?:\([^)]*\))?:/.test(message)) bump = 1;
  }
  next[bump]++;
  next.fill(0, bump + 1);
  const difference = next.findIndex((n, i) => n !== minimum[i]);
  return difference >= 0 && minimum[difference] > next[difference] ? floor : next.join(".");
}

// Interrupted publication may leave a draft or tag. Never mutate either.
export function availableVersion(planned, reserved) {
  const version = parts(planned);
  const taken = new Set(reserved);
  while (taken.has("v" + version.join("."))) {
    if (!Number.isSafeInteger(++version[2])) throw Error("Patch overflow");
  }
  return version.join(".");
}

// Electron 42.11.18 serverType "json" calls initWithUpdateRequest:forVersion:
// (shell/browser/auto_updater_mac.mm:82-89). This selects JSONFILE, whose
// parser reads currentRelease then releases[i].updateTo. Flat responses are
// for RELEASESERVER only. See the exact dependency pinned by Electron DEPS:
// https://github.com/Squirrel/Squirrel.Mac/blob/0e5d146ba13101a1302d59ea6e6e0b3cace4ae38/Squirrel/SQRLUpdater.m#L263-L285
export function feed(version, sha256, size, date) {
  parts(version);
  const url = `https://github.com/omniaura/omnisynth/releases/download/v${version}/OmniSynth-${version}-mac-arm64.zip`;
  return { currentRelease: version, releases: [{ version, updateTo: {
    version, name: version, url, sha256, size, pub_date: date,
  } }] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--reserve") {
    const taken = readFileSync(0, "utf8").split(/\r?\n/);
    console.log(availableVersion(process.argv[3], taken));
    process.exit(0);
  }
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const tag = process.argv[2];
  parts(tag.slice(1));
  if (!tag.startsWith("v")) throw Error("Invalid release tag");
  git("merge-base", "--is-ancestor", tag, "HEAD");
  if (git("rev-parse", tag + "^{commit}") !== git("rev-parse", "HEAD")) {
    const messages = git("log", "--format=%B%x00", tag + "..HEAD").split("\0").map(s => s.trim());
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    console.log("version=" + nextVersion(tag.slice(1), pkg.version, messages));
  }
}
