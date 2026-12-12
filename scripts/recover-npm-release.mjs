import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { canPromote, command, githubCurrentVersion, promoteNpm, verifyIntegrity } from "./release-publication-helpers.mjs";
import { recoverReleaseFiles } from "./release-recovery-source.mjs";

const repo = "ByKitsune/kitsune-router";
const releases = `repos/${repo}/releases`;
const registry = "https://registry.npmjs.org";
const packageName = "@bykitsune/router";

function pages(path, run) {
  return JSON.parse(run("gh", ["api", "--paginate", "--slurp", path])).flat();
}

function writeRelease(path, method, data, run) {
  return JSON.parse(run("gh", ["api", path, "--method", method, "--input", "-"], { input: JSON.stringify(data) }));
}

function pendingNotes({ notes, version }) {
  return `**npm verification pending.** The tested tarball for \`${packageName}@${version}\` is available in the GitHub release assets below. The registry installation instructions apply once npm verification is complete.\n\n${notes}`;
}

function sameNotes(left, right) {
  return typeof left === "string" && left.replaceAll("\r\n", "\n").trimEnd() === right.replaceAll("\r\n", "\n").trimEnd();
}

function findRelease(bundle, run) {
  const matches = pages(`${releases}?per_page=100`, run).filter(r => r.tag_name === bundle.tag);
  assert(matches.length <= 1, "Ambiguous GitHub releases for this tag");
  const release = matches[0];
  if (release) {
    assert(Number.isSafeInteger(release.id) && release.id > 0 && release.prerelease === false, "Unexpected GitHub release identity");
    assert(sameNotes(release.body, bundle.notes) || sameNotes(release.body, pendingNotes(bundle)), "Existing GitHub release notes differ from the verified source");
  }
  return release;
}

function checkedAssets(id, files, run, requireAll = false) {
  const assets = pages(`${releases}/${id}/assets?per_page=100`, run);
  const names = new Set();
  for (const asset of assets) {
    const file = files.find(f => f.name === asset.name);
    assert(file && !names.has(asset.name), `Unexpected GitHub release asset: ${asset.name}`);
    assert(asset.state === "uploaded" && asset.size === file.size && asset.digest === `sha256:${file.sha256}`, `GitHub asset mismatch: ${asset.name}`);
    names.add(asset.name);
  }
  if (requireAll) assert.equal(names.size, files.length, "Missing verified GitHub release assets");
  return names;
}

export function stageRelease(bundle, run = command) {
  let release = findRelease(bundle, run);
  if (!release) {
    release = writeRelease(releases, "POST", {
      tag_name: bundle.tag, target_commitish: bundle.sha, name: `Kitsune Router ${bundle.tag}`,
      body: pendingNotes(bundle), draft: true, prerelease: false, make_latest: "false",
    }, run);
    assert(Number.isSafeInteger(release.id) && release.id > 0 && release.draft === true && release.tag_name === bundle.tag, "Unexpected GitHub draft creation response");
  }
  const present = checkedAssets(release.id, bundle.files, run);
  for (const file of bundle.files) {
    if (!present.has(file.name)) {
      run("gh", ["release", "upload", bundle.tag, file.path, "--repo", repo]);
    }
  }
  checkedAssets(release.id, bundle.files, run, true);
  if (release.draft) {
    writeRelease(`${releases}/${release.id}`, "PATCH", { draft: false, make_latest: "false", body: pendingNotes(bundle) }, run);
  }
  const published = findRelease(bundle, run);
  assert(published?.id === release.id && published.draft === false, "GitHub release publication was not confirmed");
}

async function publicResponse(url, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      redirect: "error", credentials: "omit", headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    // A temporary connection failure only delays a public read. Redirects are
    // also refused by fetch and can never receive credentials.
    if (error instanceof TypeError || error.name === "TimeoutError") return null;
    throw error;
  }
  if ([404, 408, 429, 500, 502, 503, 504].includes(response.status)) {
    await response.body?.cancel();
    return null;
  }
  assert.equal(response.status, 200, `Unexpected public npm response for ${url}`);
  return response;
}

async function publicPackageMatches(bundle, fetchImpl) {
  const file = bundle.files.find(f => f.name.endsWith(".tgz"));
  assert(file, "Missing trusted npm tarball");
  const metadata = await publicResponse(`${registry}/@bykitsune%2Frouter/${bundle.version}`, fetchImpl);
  if (!metadata) return false;
  const manifest = await metadata.json();
  assert(manifest.name === packageName && manifest.version === bundle.version, "Public npm package identity mismatch");
  const url = `${registry}/@bykitsune/router/-/router-${bundle.version}.tgz`;
  assert.equal(manifest.dist?.tarball, url, "Public npm registry returned a noncanonical tarball URL");
  verifyIntegrity(file.path, { "dist.integrity": manifest.dist.integrity });
  const response = await publicResponse(url, fetchImpl);
  if (!response) return false;
  assert(response.body, "Missing public npm tarball body");
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    assert(bytes <= file.size, "Public npm tarball exceeds the original size");
    hash.update(chunk);
  }
  assert.equal(bytes, file.size, "Public npm tarball size mismatch");
  assert.equal(hash.digest("hex"), file.sha256, "Public npm tarball SHA-256 mismatch");
  return true;
}

export async function finishRelease(bundle, { run = command, wait = sleep, attempts = 121, fetchImpl = fetch, token } = {}) {
  assert(Number.isSafeInteger(attempts) && attempts >= 1 && attempts <= 121, "Invalid registry observation limit");
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      if (await publicPackageMatches(bundle, fetchImpl)) break;
    } catch (error) {
      // A connection can go away after fetch has already delivered the headers.
      // Only retry a transport failure. Integrity and format errors stop recovery.
      const bodyInterrupted = error.name === "TimeoutError" || error.name === "AbortError" ||
        (error instanceof TypeError && ["UND_ERR_SOCKET", "UND_ERR_BODY_TIMEOUT", "ECONNRESET", "EPIPE", "ETIMEDOUT"].includes(error.cause?.code));
      if (!bodyInterrupted) throw error;
    }
    if (attempt >= attempts) throw new Error("Public npm package is still pending; the verified GitHub release remains available");
    if (attempt === 1 || attempt % 10 === 0) console.info(`Waiting for public npm ${packageName}@${bundle.version} (check ${attempt}/${attempts})`);
    await wait(45000);
  }
  const release = findRelease(bundle, run);
  assert(release && release.draft === false, "Verified public GitHub release missing");
  checkedAssets(release.id, bundle.files, run, true);
  const npmLatest = await promoteNpm(bundle.version, { wait, fetchImpl, token });
  const current = githubCurrentVersion(repo, run);
  const advance = npmLatest && canPromote(bundle.version, current) && current !== bundle.version;
  if (advance || !sameNotes(release.body, bundle.notes)) {
    const change = { body: bundle.notes, make_latest: String(advance || current === bundle.version) };
    writeRelease(`${releases}/${release.id}`, "PATCH", change, run);
    const updated = findRelease(bundle, run);
    assert(updated?.id === release.id && updated.draft === false && sameNotes(updated.body, bundle.notes), "Final GitHub release notes were not confirmed");
  }
  if (advance) {
    const latest = githubCurrentVersion(repo, run);
    assert(latest === bundle.version || !canPromote(bundle.version, latest), "GitHub latest promotion was not confirmed");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const phase = process.argv[2];
  assert(["stage", "finish"].includes(phase), "Expected stage or finish");
  const directory = mkdtempSync(join(process.env.RUNNER_TEMP, "npm-recovery-"));
  try {
    const bundle = recoverReleaseFiles({ directory });
    if (phase === "stage") stageRelease(bundle);
    else await finishRelease(bundle);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
