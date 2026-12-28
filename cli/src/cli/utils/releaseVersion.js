const fs = require("node:fs");
const path = require("node:path");

// npm's latest endpoint and the installed launcher must describe the same
// scoped package and a stable release, not an error document or a dist-tag.
function packageVersion(metadata, name) {
  const version = metadata?.version;
  return metadata?.name === name && typeof version === "string" &&
    /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version) ? version : null;
}

// A manual upgrade can replace the package while the prior server still
// runs. Never use the module cache to identify what is installed on disk.
function installedVersion(directory, name) {
  const file = path.join(directory, "package.json");
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024) return null;
    return packageVersion(JSON.parse(fs.readFileSync(file, "utf8")), name);
  } catch {
    return null;
  }
}

module.exports = { packageVersion, installedVersion };
