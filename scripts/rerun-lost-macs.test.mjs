import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { candidates, lostJobs, sweep, MAX_ATTEMPTS } from "./rerun-lost-macs.mjs";

const now = Date.parse("2026-12-29T21:00:00Z");
const repository = { full_name: "o/r", owner: { login: "o" } };
const release = { id: 1, name: "Release", workflow_id: 10, run_number: 5, run_attempt: 1, event: "push", status: "completed",
  conclusion: "failure", created_at: "2026-12-29T20:30:00Z", head_branch: "main", head_sha: "main1", head_repository: repository };
const qa = { ...release, id: 2, name: "QA", workflow_id: 20, event: "pull_request", head_branch: "fix", head_sha: "fix1" };
const lost = { id: 7, conclusion: "cancelled", runner_id: 0, steps: [], labels: ["macos-15"] };
const passed = { id: 8, conclusion: "success", runner_id: 3, steps: [{}], labels: ["windows-2025"] };
const pick = (...runs) => candidates(runs, { now, mainSha: "main1" }).map((run) => run.id);

test("only the newest recent failure of each branch is considered", () => {
  assert.deepEqual(pick(release, qa), [1, 2]);
  assert.deepEqual(pick(qa, { ...qa, id: 3, run_number: 6, status: "queued", conclusion: null }), []);
  assert.deepEqual(pick({ ...qa, conclusion: "cancelled" }), [], "superseded by a push");
  assert.deepEqual(pick({ ...qa, run_attempt: MAX_ATTEMPTS }), []);
  assert.deepEqual(pick({ ...qa, created_at: "2026-12-28T20:00:00Z" }), []);
  assert.deepEqual(pick({ ...release, head_sha: "older" }), [], "main moved on");
});

test("a job that ran, or any other failure, is left for a person", () => {
  assert.deepEqual(lostJobs([lost, passed]), [lost]);
  assert.deepEqual(lostJobs([{ ...lost, runner_id: 4, steps: [{}] }]), []);
  assert.deepEqual(lostJobs([lost, { ...passed, conclusion: "failure" }]), []);
  assert.deepEqual(lostJobs([{ ...lost, labels: ["ubuntu-latest"] }]), []);
});

function fake({ note = "The job was not acquired by Runner of type hosted even after multiple attempts", pulls = [{ head: { sha: "fix1" } }], fail } = {}) {
  const posts = [];
  const call = (path, method) => {
    if (method === "POST") {
      if (fail && path.includes(fail)) throw new Error("HTTP 403");
      posts.push(path);
      return null;
    }
    if (path.endsWith("/commits/main")) return { sha: "main1" };
    if (path.includes("release.yml/runs")) return { workflow_runs: [release] };
    if (path.includes("package-ci.yml/runs")) return { workflow_runs: [qa] };
    if (path.includes("/jobs")) return { jobs: [lost, passed] };
    if (path.includes("/annotations")) return [{ message: note }];
    if (path.includes("/pulls?")) return pulls;
    throw new Error(`Unexpected ${path}`);
  };
  return { posts, run: () => sweep({ repo: "o/r", call, now, log() {} }) };
}

test("a release restarts whole and a pull request repeats only the lost job", () => {
  const github = fake();
  assert.deepEqual(github.run(), [1, 2]);
  assert.deepEqual(github.posts, ["repos/o/r/actions/runs/1/rerun", "repos/o/r/actions/runs/2/rerun-failed-jobs"]);
});

test("other cancellations, closed pull requests and refusals do not restart or stop the rest", () => {
  assert.deepEqual(fake({ note: "The operation was canceled." }).run(), []);
  assert.deepEqual(fake({ pulls: [] }).run(), [1]);
  assert.deepEqual(fake({ fail: "runs/1/" }).run(), [2]);
});

test("the workflow runs trusted code from main without secrets", () => {
  const workflow = readFileSync(new URL("../.github/workflows/rerun-lost-macs.yml", import.meta.url), "utf8");
  assert.match(workflow, /ref: main\n/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /OMNISYNTH_RELEASE_MAC: \$\{\{ vars\.OMNISYNTH_RELEASE_MAC \}\}/);
  assert.doesNotMatch(workflow, /secrets\.|environment:|contents: write/);
});

test("fork PRs, pull_request release runs, unknown macOS labels, and log-command injection are rejected", () => {
  const forkRepo = { full_name: "attacker/fork", owner: { login: "attacker" } };
  const prRelease = { ...release, id: 101, file: "release.yml", event: "pull_request", head_branch: "pwn", head_sha: "abc", head_repository: forkRepo };
  const sameRepoPrRelease = { ...prRelease, id: 102, head_repository: repository };
  const forkQa = { ...qa, id: 103, file: "package-ci.yml", head_repository: forkRepo };
  const missingOwnerQa = { ...qa, id: 104, file: "package-ci.yml", head_branch: "missing-owner", head_repository: { full_name: "o/r" } };

  // release.yml never restarts on pull_request (even same-repo), and fork PRs never restart on package-ci.yml.
  assert.deepEqual(candidates([prRelease, sameRepoPrRelease, forkQa], { now, mainSha: "main1", repo: "o/r" }), []);

  // Only allowlisted macOS runner labels qualify (arbitrary macos-* labels are ignored).
  assert.deepEqual(lostJobs([{ ...lost, labels: ["macos-nonexistent"] }]), []);
  assert.deepEqual(lostJobs([{ ...lost, labels: ["macos-15-custom"] }], { allowedLabels: "macos-15-custom" }).map((j) => j.id), [lost.id]);

  // End-to-end sweep: fork PR on release.yml with fake macos-* label triggers zero POSTs;
  // missing owner does not throw; control chars/newlines in run.name are stripped from logs.
  const posts = [];
  const logs = [];
  const injectedQa = { ...qa, id: 105, name: "QA\n::error::spoofed\r\x1b[31m" };
  const call = (path, method) => {
    if (method === "POST") { posts.push(path); return null; }
    if (path.endsWith("/commits/main")) return { sha: "main1" };
    if (path.includes("release.yml/runs")) return { workflow_runs: [prRelease, sameRepoPrRelease] };
    if (path.includes("package-ci.yml/runs")) return { workflow_runs: [forkQa, missingOwnerQa, injectedQa] };
    if (path.includes("runs/104/jobs") || path.includes("runs/105/jobs")) return { jobs: [lost, passed] };
    if (path.includes("/jobs")) return { jobs: [{ ...lost, labels: ["macos-nonexistent"] }] };
    if (path.includes("/annotations")) return [{ message: "The job was not acquired by Runner of type hosted" }];
    if (path.includes("/pulls?")) return [{ head: { sha: "fix1" } }];
    throw new Error(`Unexpected ${path}`);
  };
  const started = sweep({ repo: "o/r", call, now, log: (m) => logs.push(m) });
  assert.deepEqual(started, [105]);
  assert.deepEqual(posts, ["repos/o/r/actions/runs/105/rerun-failed-jobs"]);
  assert.equal(logs.length, 1);
  assert.ok(!/[\r\n\x1b]/.test(logs[0]), `log line must not contain control characters: ${JSON.stringify(logs[0])}`);
});
