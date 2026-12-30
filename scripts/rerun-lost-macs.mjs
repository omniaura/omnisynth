// GitHub sometimes never gives a macOS job a machine. It retries for about 15
// minutes, then cancels the job and fails the run. This finds those runs and
// starts them again. A job that reached a machine is never re-run here.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const MAX_ATTEMPTS = 16;
export const MAX_AGE_HOURS = 24;
export const DEFAULT_MAC_LABELS = ["macos-15"];
const LOST = /was not acquired by Runner of type hosted/;

function normalizeAllowedLabels(extra) {
  const allowed = new Set(DEFAULT_MAC_LABELS);
  const items = Array.isArray(extra) ? extra : typeof extra === "string" ? extra.split(",") : [];
  for (const raw of items) {
    const label = typeof raw === "string" ? raw.trim() : "";
    if (label && /^macos[a-zA-Z0-9._-]{0,60}$/.test(label)) allowed.add(label);
  }
  return allowed;
}

function sanitizeLogField(value, maxLen = 120) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f\u0080-\u009f\u2028\u2029]/g, " ").trim().slice(0, maxLen) || "workflow";
}

/** Runs worth inspecting: the newest of each workflow and branch, if it failed recently. */
export function candidates(runs, { now = Date.now(), mainSha, repo } = {}) {
  const newest = new Map();
  for (const run of runs) {
    const key = [run.workflow_id, run.head_repository?.full_name, run.head_branch].join("|");
    const seen = newest.get(key);
    if (!seen || run.run_number > seen.run_number) newest.set(key, run);
  }
  return [...newest.values()].filter((run) => {
    if (
      run.status !== "completed" ||
      run.conclusion !== "failure" ||
      !(run.run_attempt < MAX_ATTEMPTS) ||
      !(now - Date.parse(run.created_at) < MAX_AGE_HOURS * 3_600_000)
    ) {
      return false;
    }
    // Release runs may only ever restart for trusted push/dispatch runs on main at HEAD.
    if (run.file === "release.yml") {
      return (
        (run.event === "push" || run.event === "workflow_dispatch") &&
        run.head_branch === "main" &&
        run.head_sha === mainSha &&
        (!repo || run.head_repository?.full_name === repo)
      );
    }
    // Package QA pull-request reruns are restricted to same-repo PRs so fork PRs cannot
    // amplify runner usage by adding synthetic macOS labels or modifying workflow files.
    if (run.event === "pull_request") {
      return !repo || run.head_repository?.full_name === repo;
    }
    // Never release or restart a main run that main has moved past.
    return run.head_branch === "main" && run.head_sha === mainSha && (!repo || run.head_repository?.full_name === repo);
  });
}

/** The macOS jobs that never got a machine, or [] if anything else went wrong. */
export function lostJobs(jobs, { allowedLabels = DEFAULT_MAC_LABELS } = {}) {
  const allowed = normalizeAllowedLabels(allowedLabels);
  const bad = jobs.filter((job) => !["success", "skipped", "neutral"].includes(job.conclusion));
  const lost = bad.filter((job) => job.conclusion === "cancelled" && !job.runner_id &&
    !job.steps?.length && Array.isArray(job.labels) && job.labels.some((label) => allowed.has(label)));
  return lost.length === bad.length ? lost : [];
}

function api(path, method = "GET") {
  const out = execFileSync("gh", ["api", "-X", method, path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.trim() ? JSON.parse(out) : null;
}

export function sweep({ repo, call = api, now = Date.now(), log = console.log, allowedLabels = process.env.OMNISYNTH_RELEASE_MAC }) {
  const at = `repos/${repo}`;
  const mainSha = call(`${at}/commits/main`).sha;
  const runs = ["release.yml", "package-ci.yml"].flatMap((file) =>
    call(`${at}/actions/workflows/${file}/runs?per_page=100`).workflow_runs.map((run) => ({ ...run, file })));
  const started = [];
  for (const run of candidates(runs, { now, mainSha, repo })) {
    try {
      const lost = lostJobs(call(`${at}/actions/runs/${run.id}/jobs?per_page=100`).jobs, { allowedLabels });
      if (!lost.length || !lost.every((job) =>
        call(`${at}/check-runs/${job.id}/annotations`).some((note) => LOST.test(note.message)))) continue;
      if (run.event === "pull_request") {
        const owner = run.head_repository?.owner?.login;
        if (!owner) continue;
        const head = `${owner}:${run.head_branch}`;
        const open = call(`${at}/pulls?state=open&head=${encodeURIComponent(head)}`);
        if (!open.some((pull) => pull.head.sha === run.head_sha)) continue;
      }
      // A release starts over so that it plans its version from the latest release.
      call(`${at}/actions/runs/${run.id}/${run.file === "release.yml" ? "rerun" : "rerun-failed-jobs"}`, "POST");
      started.push(run.id);
      log(`Started ${sanitizeLogField(run.name)} ${run.id} again after attempt ${run.run_attempt}: no Mac was available.`);
    } catch (error) {
      // One run that can't restart must not hold back the others.
      log(`::warning::Could not restart run ${run.id}: ${sanitizeLogField(String(error.message).split("\n")[0], 200)}`);
    }
  }
  if (!started.length) log("No run is waiting for a Mac.");
  return started;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  sweep({ repo: process.env.GITHUB_REPOSITORY });
}
