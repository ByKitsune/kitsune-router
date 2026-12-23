import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  eligibleCiRun,
  extractReleaseArchive,
  recoverReleaseFiles,
  stageCiCandidate,
  validateArtifact,
  validateOriginalRun,
  verifiedCiJobs,
} from "../../scripts/release-recovery-source.mjs";

const repository = { id: 91, full_name: "ByKitsune/kitsune-router" };
const tag = "v1.2.3";
const sha = "a".repeat(40);
const runId = 42;
const workflowId = 17;
const name = `npm-release-1.2.3-${sha}`;
const file = `bykitsune-router-1.2.3-${sha}.tgz`;
const source = { tag, sha, runId, workflowId, repositoryId: repository.id };
const run = {
  id: runId,
  repository,
  head_repository: repository,
  workflow_id: workflowId,
  path: ".github/workflows/release.yml",
  head_sha: sha,
  head_branch: tag,
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "failure",
};
const workflowRun = {
  id: runId,
  repository_id: repository.id,
  head_repository_id: repository.id,
  head_branch: tag,
  head_sha: sha,
};
const contents = Buffer.from("original bytes from the trusted CI run");

function zipEntries(entries) {
  const script = [
    "import io,json,sys,zipfile",
    "out=io.BytesIO()",
    "with zipfile.ZipFile(out,'w') as archive:",
    " for name,kind,*custom in json.load(sys.stdin):",
    "  info=zipfile.ZipInfo(name)",
    "  info.create_system=3",
    "  info.external_attr=(0o120777 if kind=='link' else 0o100644) << 16",
    "  archive.writestr(info, custom[0] if custom else bytes.fromhex(sys.argv[1]))",
    "sys.stdout.buffer.write(out.getvalue())",
  ].join("\n");
  return execFileSync("python3", ["-c", script, contents.toString("hex")], { input: JSON.stringify(entries) });
}

function artifact(zip) {
  return {
    id: 500,
    name,
    expired: false,
    size_in_bytes: zip.length,
    digest: "sha256:" + createHash("sha256").update(zip).digest("hex"),
    workflow_run: workflowRun,
  };
}

const archive = zipEntries([[file, "file"]]);

describe("promotion of a deployed CI tarball", () => {
  const digest = createHash("sha256").update(contents).digest("hex");
  const candidateFile = "bykitsune-router-1.2.3.tgz";
  const candidateName = `candidate-package-${sha}`;
  const meta = {
    file: candidateFile, runId: String(runId), sourceSha: sha, sourceTree: "c".repeat(40),
    bun: process.versions.bun, platform: "linux", arch: "x64", sha256: digest,
  };
  function exercise(changes = {}) {
    const dir = mkdtempSync(join(tmpdir(), "tested-package-"));
    const env = {
      GITHUB_REPOSITORY: repository.full_name, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: `refs/tags/${tag}`,
      GITHUB_SHA: sha, RELEASE_TAG: tag, RELEASE_CANDIDATE: `${runId}:${digest}`, TARBALL_FILE: file,
    };
    const zip = zipEntries([[candidateFile, "file", ...(changes.bytes ? [changes.bytes] : [])],
      ["candidate-build.json", "file", JSON.stringify({ ...meta, ...changes.meta })], ...(changes.extra || [])]);
    const lookup = new Map([
      ["actions/workflows/ci.yml", { id: workflowId }],
      [`actions/runs/${runId}`, { ...run, path: ".github/workflows/ci.yml", head_branch: "master", conclusion: "success", ...changes.source }],
      [`actions/runs/${runId}/jobs?per_page=100`, { jobs: ["test", "docs", "dependency-security", "candidate-package"].map(name => ({
        name, head_sha: sha, run_id: runId, status: "completed", conclusion: name === changes.failed ? "failure" : "success",
      })) }],
      [`actions/runs/${runId}/artifacts?per_page=100`, { artifacts: [{ ...artifact(zip), name: candidateName, workflow_run: { ...workflowRun, head_branch: "master" } }] }],
      [`git/commits/${sha}`, { tree: { sha: meta.sourceTree } }],
    ]);
    const command = (program, args, options) => {
      if (program === "python3") return execFileSync(program, args, { ...options, stdio: "pipe" });
      const key = args[1].replace(`repos/${repository.full_name}/`, "");
      if (key === "actions/artifacts/500/zip") return zip;
      if (!lookup.has(key)) throw Error("Unexpected CI request");
      return JSON.stringify(lookup.get(key));
    };
    try {
      try { stageCiCandidate({ env, run: command, directory: dir }); }
      catch (error) {
        expect(existsSync(join(dir, file))).toBe(false);
        throw error;
      }
      const result = readFileSync(join(dir, file));
      expect(() => stageCiCandidate({ env: { ...env, RECOVERED: "true", RELEASE_CANDIDATE: `${runId}:${"d".repeat(64)}` }, run: command, directory: dir }))
        .toThrow(/differs from deployed/);
      return result;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  it("preserves the exact deployed package across promotion and rejects a different recovery digest", () => {
    expect(exercise()).toEqual(contents);
  });
  it.each([
    ["mismatched commit", { source: { head_sha: "b".repeat(40) } }, /successful CI run/],
    ["failed tests", { failed: "test" }, /Incomplete candidate gates/],
    ["skipped package", { failed: "candidate-package" }, /Incomplete candidate gates/],
    ["different build tree", { meta: { sourceTree: "d".repeat(40) } }, /unexpected CI package metadata/],
    ["modified tarball", { bytes: "different build" }, /differs from deployed/],
    ["extra ZIP entry", { extra: [["other", "file"]] }, /unexpected archive entries/],
  ])("refuses a %s before materializing release bytes", (_name, delta, message) => {
    expect(() => exercise(delta)).toThrow(message);
  });
});

describe("immutable recovery source", () => {
  it.each([
    ["repository", { GITHUB_REPOSITORY: "fixture/kitsune-router" }],
    ["event", { GITHUB_EVENT_NAME: "pull_request" }],
    ["branch", { GITHUB_REF: "refs/heads/other" }],
  ])("rejects an untrusted dispatch %s before any external command", (_label, overrides) => {
    const env = {
      GITHUB_REPOSITORY: repository.full_name,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/master",
      GITHUB_SHA: sha,
      RECOVERY_TAG: tag,
      ORIGINAL_RUN_ID: String(runId),
      ...overrides,
    };
    const commands = [];
    expect(() => recoverReleaseFiles({ env, run: (...args) => commands.push(args) })).toThrow();
    expect(commands).toEqual([]);
  });

  it("accepts the original tagged workflow and its artifact even when registry readback failed", () => {
    expect(() => validateOriginalRun(run, source)).not.toThrow();
    expect(() => validateArtifact(artifact(archive), { ...source, name })).not.toThrow();
  });

  it.each([
    ["another run", { id: runId + 1 }],
    ["another workflow", { workflow_id: workflowId + 1 }],
    ["a renamed workflow", { path: ".github/workflows/other.yml" }],
    ["a branch dispatch", { head_branch: "master" }],
    ["a different commit", { head_sha: "b".repeat(40) }],
    ["a pull request", { event: "pull_request" }],
    ["an unfinished run", { status: "in_progress", conclusion: null }],
    ["a fork", { head_repository: { id: 92, full_name: "fixture/kitsune-router" } }],
  ])("rejects release evidence from %s", (_label, overrides) => {
    expect(() => validateOriginalRun({ ...run, ...overrides }, source)).toThrow();
  });

  it.each(["push", "workflow_dispatch"])("binds successful %s CI jobs to their master commit and run", event => {
    const ci = { ...run, path: ".github/workflows/ci.yml", event, head_branch: "master", conclusion: "success" };
    const expected = { sha, event, workflowId };
    expect(eligibleCiRun(ci, expected)).toBe(true);
    for (const bad of [
      { head_sha: "b".repeat(40) },
      { event: "pull_request" },
      { workflow_id: workflowId + 1 },
      { path: ".github/workflows/release.yml" },
      { head_repository: { id: 92, full_name: "fixture/kitsune-router" } },
      { status: "completed", conclusion: "failure" },
    ]) {
      expect(eligibleCiRun({ ...ci, ...bad }, expected)).toBe(false);
    }

    const jobs = ["test", "docs", "dependency-security", "candidate-package"].map(job => ({
      name: job, run_id: runId, head_sha: sha, status: "completed",
      conclusion: event === "push" && job === "candidate-package" ? "skipped" : "success",
    }));
    const selector = { sha, event, runId };
    expect(verifiedCiJobs(jobs, selector)).toBe(true);
    expect(verifiedCiJobs(jobs.filter(job => job.name !== "docs"), selector)).toBe(false);
    for (const bad of [{ run_id: runId + 1 }, { head_sha: "b".repeat(40) }, { conclusion: "failure" }]) {
      const unrelated = jobs.map(job => job.name === "test" ? { ...job, ...bad } : job);
      expect(verifiedCiJobs(unrelated, selector)).toBe(false);
    }
    if (event === "workflow_dispatch") {
      expect(verifiedCiJobs(jobs.filter(job => job.name !== "candidate-package"), selector)).toBe(false);
    }
  });

  it.each([
    ["another name", { name: "candidate-package-" + sha }],
    ["expiration", { expired: true }],
    ["another release run", { workflow_run: { ...workflowRun, id: runId + 1 } }],
    ["another source", { workflow_run: { ...workflowRun, head_sha: "b".repeat(40) } }],
    ["a different tag", { workflow_run: { ...workflowRun, head_branch: "v1.2.2" } }],
    ["a fork", { workflow_run: { ...workflowRun, head_repository_id: repository.id + 1 } }],
  ])("rejects original artifact metadata with %s", (_label, overrides) => {
    expect(() => validateArtifact({ ...artifact(archive), ...overrides }, { ...source, name })).toThrow();
  });

  it("recovers the original bytes after checking the GitHub ZIP", () => {
    expect(extractReleaseArchive(archive, artifact(archive), file)).toEqual(contents);
  });

  it.each([
    ["size", { size_in_bytes: archive.length + 1 }],
    ["SHA-256", { digest: "sha256:" + "0".repeat(64) }],
  ])("rejects artifact bytes that differ from their recorded %s", (_label, overrides) => {
    expect(() => extractReleaseArchive(archive, { ...artifact(archive), ...overrides }, file)).toThrow();
  });

  it.each([
    ["a different tarball", [["another.tgz", "file"]]],
    ["a nested name", [["directory/" + file, "file"]]],
    ["an extra file", [[file, "file"], ["notes.txt", "file"]]],
    ["a link entry", [[file, "link"]]],
  ])("rejects a checksum-valid GitHub archive containing %s", (_label, entries) => {
    const zip = zipEntries(entries);
    expect(() => extractReleaseArchive(zip, artifact(zip), file)).toThrow();
  });
});
