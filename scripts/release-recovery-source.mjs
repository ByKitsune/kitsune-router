import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { command } from "./release-publication-helpers.mjs";

const REPOSITORY = "ByKitsune/kitsune-router";
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const exact = (value, pattern) => typeof value === "string" && pattern.exec(value)?.[0] === value;
const positiveId = id => Number.isSafeInteger(id) && id > 0;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function canonicalRun(run) {
  return run?.repository?.full_name === REPOSITORY && run.head_repository?.full_name === REPOSITORY;
}

export function validateOriginalRun(run, { tag, sha, runId, workflowId }) {
  assert(canonicalRun(run) && positiveId(runId) && run.id === runId, "Wrong original release run or repository");
  assert(positiveId(workflowId) && run.workflow_id === workflowId && run.path === ".github/workflows/release.yml",
    "Wrong original release workflow");
  assert(run.head_branch === tag && run.head_sha === sha && run.event === "workflow_dispatch" && run.status === "completed",
    "Original run does not match the completed release tag and commit");
}

export function eligibleCiRun(run, { sha, event, workflowId }) {
  return canonicalRun(run) && positiveId(run.id) && positiveId(workflowId) && run.workflow_id === workflowId &&
    run.path === ".github/workflows/ci.yml" && run.head_sha === sha && run.head_branch === "master" && run.event === event &&
    run.status === "completed" && run.conclusion === "success";
}

export function verifiedCiJobs(jobs, { sha, event, runId }) {
  const required = ["test", "docs", "dependency-security"];
  if (event === "workflow_dispatch") required.push("candidate-package");
  return required.every(name => jobs.some(job => job.name === name && job.run_id === runId && job.head_sha === sha &&
    job.status === "completed" && job.conclusion === "success"));
}

// A cancelled run may still contain a tarball from before its source/package tests finished.
// Require the original packaging attempt and its completed test steps before trusting it.
function verifiedReleaseJob(job, runId, sha) {
  if (job.name !== "release" || job.run_id !== runId || job.head_sha !== sha || job.status !== "completed") return false;
  const successfulSteps = [
    "Validate release source and required credentials",
    "Verify exact source with shared CI gates",
    "Test documentation",
    "Build documentation export",
    "Build and pack CLI package",
    "Verify Bun SQLite and forced SQL.js fallback in the packed CLI",
    "Persist original tarball before immutable npm publication",
  ];
  return successfulSteps.every(name => job.steps.some(step => step.name === name && step.conclusion === "success")) &&
    job.steps.some(step => step.name === "Publish exact CLI tarball to npm" && ["success", "failure"].includes(step.conclusion));
}

export function validateArtifact(artifact, { runId, repositoryId, tag, sha, name }) {
  assert(artifact && positiveId(artifact.id) && artifact.name === name && artifact.expired === false, "Missing original release artifact");
  const source = artifact.workflow_run;
  assert(positiveId(repositoryId) && source?.id === runId && source.repository_id === repositoryId &&
    source.head_repository_id === repositoryId && source.head_branch === tag && source.head_sha === sha,
  "Artifact belongs to a different release source");
  assert(positiveId(artifact.size_in_bytes) && artifact.size_in_bytes <= MAX_PACKAGE_BYTES &&
    exact(artifact.digest, /^sha256:[a-f0-9]{64}$/), "Invalid GitHub artifact digest or size");
}

const READ_MEMBER = `
import io, stat, sys, zipfile
data = sys.stdin.buffer.read()
name, limit = sys.argv[1], int(sys.argv[2])
with zipfile.ZipFile(io.BytesIO(data)) as archive:
    members = archive.infolist()
    if len(members) != 1:
        raise ValueError("expected a single tarball")
    member = members[0]
    kind = stat.S_IFMT(member.external_attr >> 16)
    if (member.orig_filename != name or member.is_dir() or kind not in (0, stat.S_IFREG)
            or member.flag_bits & 1 or not 0 < member.file_size <= limit):
        raise ValueError("invalid tarball entry")
    with archive.open(member) as stream:
        contents = stream.read(limit + 1)
    if len(contents) != member.file_size:
        raise ValueError("tarball size mismatch")
    sys.stdout.buffer.write(contents)
`;

export function extractReleaseArchive(zip, artifact, file, run = command) {
  assert(Buffer.isBuffer(zip) && zip.length === artifact.size_in_bytes && zip.length > 0 && zip.length <= MAX_PACKAGE_BYTES,
    "GitHub archive size mismatch");
  assert.equal("sha256:" + sha256(zip), artifact.digest, "GitHub archive digest mismatch");
  return run("python3", ["-I", "-c", READ_MEMBER, file, String(MAX_PACKAGE_BYTES)],
    { input: zip, encoding: "buffer", maxBuffer: MAX_PACKAGE_BYTES });
}

export function recoverReleaseFiles({ env = process.env, run = command, directory }) {
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY, "Recovery must run in the canonical repository");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/master", "Recovery must use the default branch");
  assert(exact(env.GITHUB_SHA, /^[a-f0-9]{40}$/), "Invalid recovery workflow SHA");
  assert.equal(run("git", ["rev-parse", "HEAD"]).trim(), env.GITHUB_SHA, "Recovery checkout mismatch");

  const tag = env.RECOVERY_TAG;
  assert(exact(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/), "Invalid stable release tag");
  const version = tag.slice(1);
  assert(exact(env.ORIGINAL_RUN_ID, /^[1-9]\d*$/), "Invalid original release run ID");
  const runId = Number(env.ORIGINAL_RUN_ID);
  assert(positiveId(runId), "Invalid original release run ID");
  const repoApi = "repos/" + REPOSITORY;
  const api = endpoint => JSON.parse(run("gh", ["api", repoApi + endpoint]));
  const list = (endpoint, key) => {
    const output = run("gh", ["api", "--paginate", repoApi + endpoint, "--jq", "." + key + "[] | @json"]).trim();
    return output ? output.split("\n").map(line => JSON.parse(line)) : [];
  };
  const repo = api("");
  assert(repo.full_name === REPOSITORY && repo.default_branch === "master" && positiveId(repo.id), "Unexpected recovery repository");

  const tagRef = "refs/tags/" + tag;
  const serverTag = api("/git/ref/tags/" + tag);
  assert(serverTag.ref === tagRef && ["tag", "commit"].includes(serverTag.object?.type), "Missing exact remote tag");
  assert.equal(run("git", ["rev-parse", tagRef]).trim(), serverTag.object.sha, "Remote tag differs from the fetched tag");
  const sha = run("git", ["rev-parse", tagRef + "^{commit}"]).trim();
  assert(exact(sha, /^[a-f0-9]{40}$/), "Invalid release commit");
  run("git", ["merge-base", "--is-ancestor", sha, env.GITHUB_SHA]);

  const releaseWorkflow = api("/actions/workflows/release.yml");
  const original = api("/actions/runs/" + runId);
  validateOriginalRun(original, { tag, sha, runId, workflowId: releaseWorkflow.id });
  const jobs = list("/actions/runs/" + runId + "/jobs?filter=all&per_page=100", "jobs");
  assert(jobs.some(job => verifiedReleaseJob(job, runId, sha)), "Original release did not reach a tested package and npm upload attempt");

  const ciWorkflow = api("/actions/workflows/ci.yml");
  const ciRuns = list("/actions/workflows/ci.yml/runs?branch=master&head_sha=" + sha + "&status=success&per_page=100", "workflow_runs");
  for (const event of ["push", "workflow_dispatch"]) {
    const matching = ciRuns.filter(ciRun => eligibleCiRun(ciRun, { sha, event, workflowId: ciWorkflow.id }));
    assert(matching.some(ciRun => verifiedCiJobs(list("/actions/runs/" + ciRun.id + "/jobs?per_page=100", "jobs"),
      { sha, event, runId: ciRun.id })), "Missing successful exact-SHA CI jobs for " + event);
  }

  const name = "npm-release-" + version + "-" + sha;
  const artifacts = list("/actions/runs/" + runId + "/artifacts?per_page=100", "artifacts").filter(item => item.name === name);
  assert.equal(artifacts.length, 1, "Expected one original npm release artifact");
  const [artifact] = artifacts;
  validateArtifact(artifact, { runId, repositoryId: repo.id, tag, sha, name });
  const zip = run("gh", ["api", repoApi + "/actions/artifacts/" + artifact.id + "/zip"],
    { encoding: "buffer", maxBuffer: MAX_PACKAGE_BYTES });
  const packageName = "bykitsune-router-" + version + "-" + sha + ".tgz";
  const contents = extractReleaseArchive(zip, artifact, packageName, run);
  const fromTag = path => run("git", ["show", sha + ":" + path], { encoding: "buffer", maxBuffer: 4 * 1024 * 1024 });
  const save = (name, bytes) => {
    const path = join(directory, name);
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    return { name, path, size: bytes.length, sha256: sha256(bytes) };
  };
  const files = [save(packageName, contents), ...["install.sh", "docker-compose.yml"].map(name => save(name, fromTag(name)))];
  const notes = fromTag("releases/RELEASE_NOTES_" + tag + ".md").toString("utf8");
  assert(notes.trim(), "Missing tagged release notes");
  return { tag, version, sha, files, notes };
}
