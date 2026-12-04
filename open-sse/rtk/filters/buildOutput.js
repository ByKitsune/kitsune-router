// Keep build diagnostics in order. Only summarize consecutive, recognizable
// progress and package-manager warning lines.
const COMPILING = {
  pattern: /^Compiling [\w-]+ v\d+\.\d+\.\d+[\w.+-]*(?: \([^\r\n]+\))?$/i,
  keep: 0,
  summary: count => `Compiled ${count} packages`,
};
const DOWNLOADING = {
  pattern: /^(?:Download(?:ing|ed) [\w-]+ v\d+\.\d+\.\d+[\w.+-]*|Fetching [\w-]+ from registry)$/i,
  keep: 0,
  summary: count => `Downloaded ${count} packages`,
};
const DEPRECATIONS = {
  pattern: /^npm warn deprecated\b/i,
  keep: 3,
  summary: count => `... +${count} more deprecated packages`,
};
const WARNINGS = {
  pattern: /^(?:npm|yarn) warn\b/i,
  keep: 5,
  summary: count => `... +${count} more warnings`,
};
const GROUPS = [COMPILING, DOWNLOADING, DEPRECATIONS, WARNINGS];

function lineEnding(line) {
  if (line.endsWith("\r\n")) return "\r\n";
  return line.endsWith("\n") ? "\n" : "";
}

export function buildOutput(input) {
  const output = [];
  let group;
  let count = 0;
  let lastLine;
  const flush = () => {
    if (!group) return;
    if (group.keep === 0 && count === 1) output.push(lastLine);
    else if (count > group.keep) output.push(group.summary(count - group.keep) + lineEnding(lastLine));
    count = 0;
  };

  for (const line of input.split(/(?<=\n)/)) {
    const trimmed = line.trim();
    const next = GROUPS.find(({ pattern }) => pattern.test(trimmed));
    if (next !== group) {
      flush();
      group = next;
    }
    if (!group || ++count <= group.keep) output.push(line);
    lastLine = line;
  }
  flush();
  return output.join("");
}

buildOutput.filterName = "build-output";
