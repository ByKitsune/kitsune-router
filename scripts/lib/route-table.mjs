import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";

const root = fileURLToPath(new URL("../../src/app/api/", import.meta.url));
const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const rank = token => token.startsWith("[...") ? 2 : token.startsWith("[") ? 1 : 0;

export function canonicalPath(path) {
  path = path.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  if (path === "/responses" || /^\/codex(\/|$)/.test(path)) return "/api/v1/responses";
  if (/^\/v1\/v1(\/|$)/.test(path)) return "/api" + path.slice(3);
  if (/^\/v1(beta)?(\/|$)/.test(path)) return "/api" + path;
  return path || "/";
}

// Parse exports without running any route handlers, opening a database or
// importing dashboard integrations. File names never come from a request.
export async function routeTable({ inferenceOnly = false } = {}) {
  const parser = new Bun.Transpiler({ loader: "js" });
  const result = [];
  for (const relative of new Bun.Glob("**/route.js").scanSync({ cwd: root, onlyFiles: true })) {
    const path = "/api/" + relative.split(sep).slice(0, -1).join("/");
    if (inferenceOnly && !/^\/api\/v1(beta)?(\/|$)/.test(path)) continue;
    const file = join(root, relative);
    const verbs = parser.scan(await Bun.file(file).text()).exports.filter(v => methods.has(v)).sort();
    const tokens = path.split("/");
    result.push({ path, methods: verbs, allow: verbs.join(", "), tokens, file, order: tokens.map(rank).join("") });
  }
  return result.sort((a, b) => a.order.localeCompare(b.order) || a.path.localeCompare(b.path));
}

export function lookup(table, input) {
  const path = canonicalPath(input);
  const parts = path.split("/");
  if (parts.slice(1).some(p => !p)) return null;
  for (const row of table) {
    const params = {};
    const tokens = row.tokens;
    if (parts.length < tokens.length || (parts.length > tokens.length && rank(tokens.at(-1)) !== 2)) continue;
    if (tokens.every((token, index) => {
      if (!token.startsWith("[")) return token === parts[index];
      if (rank(token) === 2) params[token.slice(4, -1)] = parts.slice(index).map(decodeURIComponent);
      else params[token.slice(1, -1)] = decodeURIComponent(parts[index]);
      return true;
    })) return { row, params, path };
  }
  return null;
}

export async function describeRoutes(query) {
  const table = await routeTable();
  const describe = ({ path, methods, allow }) => ({ path, methods, allow });
  if (query === undefined) return table.map(describe).sort((a, b) => a.path.localeCompare(b.path));
  const match = lookup(table, query);
  if (!match) throw new Error("Unknown API path");
  return describe(match.row);
}
