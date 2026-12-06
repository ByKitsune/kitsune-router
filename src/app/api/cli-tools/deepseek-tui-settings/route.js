"use server";

import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { buildCodewhaleProfile } from "@/shared/utils/codewhaleConfig.js";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";

const execAsync = promisify(execFile);
const LEGACY_DEFAULT = 'provider = "deepseek"\n';
const isLegacyDefault = (value) => value?.replaceAll("\r\n", "\n") === LEGACY_DEFAULT;

async function isAvailable(file) {
    try { await fs.access(file); return true; }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

async function hasBinary(name) {
    try {
        await execAsync(process.platform === "win32" ? "where" : "which", [name], { windowsHide: true });
        return true;
    } catch { return false; }
}

async function resolveLayout() {
    const explicit = process.env.CODEWHALE_HOME?.trim();
    const home = explicit || path.join(os.homedir(), ".codewhale");
    const profile = path.join(home, "kitsune-router.toml");
    const installed = await isAvailable(home) || await hasBinary("codewhale");
    if (installed || explicit) return { client: "codewhale", installed, configPath: profile };
    const legacyPath = path.join(os.homedir(), ".deepseek", "config.toml");
    if (await isAvailable(legacyPath) || await hasBinary("deepseek")) {
        return { client: "deepseek", installed: true, configPath: legacyPath };
    }
    return { client: "codewhale", installed: false, configPath: profile };
}

async function readProfile(file) {
    try { return await fs.readFile(file, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Only the exact router-generated layout can be replaced or reset. Additional
// settings or comments leave an independently managed TOML file in user control.
function managedSettings(text) {
    const match = text?.replaceAll("\r\n", "\n").match(
        /^provider = "openai"\n\n\[providers\.openai\]\nbase_url = ("(?:[^"\\]|\\.)*")\napi_key = ("(?:[^"\\]|\\.)*")\nmodel = ("(?:[^"\\]|\\.)*")\n$/
    );
    if (!match) return null;
    try {
        return { provider: "openai", "providers.openai": { base_url: JSON.parse(match[1]), model: JSON.parse(match[3]) } };
    } catch { return null; }
}

function visibleSettings(text) {
    if (!text) return null;
    const fields = {};
    let section = "";
    const settings = { "providers.openai": fields };
    for (const line of text.split(/\r?\n/)) {
        const heading = line.trim().match(/^\[([^\]]+)\]/);
        if (heading) { section = heading[1]; continue; }
        const entry = line.match(/^\s*(provider|base_url|model)\s*=\s*("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/);
        if (!entry) continue;
        try {
            const value = JSON.parse(entry[2]);
            if (!section && entry[1] === "provider") settings.provider = value;
            if (section === "providers.openai" && entry[1] !== "provider") fields[entry[1]] = value;
        } catch { /* Unrecognized TOML strings remain private. */ }
    }
    return settings;
}

async function saveProfile(file, content, existing) {
    const temp = `${file}.${randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
        await fs.writeFile(temp, content, { flag: "wx", mode: 0o600 });
        if (existing === null) await fs.link(temp, file);
        else await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
}

function unmanagedResponse() {
    return NextResponse.json({ error: "This profile contains independent settings. Use Manual Config to merge your changes." }, { status: 409 });
}

export async function GET() {
    try {
        const layout = await resolveLayout();
        const content = await readProfile(layout.configPath);
        const managed = managedSettings(content);
        return NextResponse.json({ ...layout, settings: managed || visibleSettings(content), hasKitsuneRouter: Boolean(managed) });
    } catch {
        return NextResponse.json({ error: "Failed to read coding client settings" }, { status: 500 });
    }
}

export async function POST(request) {
    try {
        const { baseUrl, apiKey, model } = await request.json();
        const endpoint = normalizeV1BaseUrl(baseUrl);
        if (!endpoint) return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
        if (typeof model !== "string" || !model.trim() ||
            (apiKey != null && typeof apiKey !== "string")) {
            return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
        }

        const { configPath, client } = await resolveLayout();
        const existing = await readProfile(configPath);
        if (existing !== null && !managedSettings(existing) && !(client === "deepseek" && isLegacyDefault(existing))) {
            return unmanagedResponse();
        }

        let keyToUse = apiKey;
        if (!keyToUse || keyToUse === "sk_kitsunerouter" || keyToUse === "sk_9router") {
          try {
            const { getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
            const keys = await getApiKeys();
            const active = keys?.filter(k => k.isActive);
            keyToUse = active?.length > 0 ? active[0].key : (keyToUse || "sk_kitsunerouter");
          } catch {
            keyToUse = keyToUse || "sk_kitsunerouter";
          }
        }

        await saveProfile(configPath, buildCodewhaleProfile(endpoint, keyToUse, model), existing);

        return NextResponse.json({
            success: true,
            configPath,
        });
    } catch (error) {
        console.log("Error updating deepseek-tui settings:", error);
        return NextResponse.json({ error: "Failed to update deepseek-tui settings" }, { status: 500 });
    }
}

export async function DELETE() {
    try {
        const { configPath, client } = await resolveLayout();
        const existing = await readProfile(configPath);
        if (existing === null || (client === "deepseek" && isLegacyDefault(existing))) {
            return NextResponse.json({ success: true });
        }
        if (!managedSettings(existing)) return unmanagedResponse();
        if (client === "codewhale") await fs.unlink(configPath);
        else await saveProfile(configPath, LEGACY_DEFAULT, existing);
        return NextResponse.json({ success: true });
    } catch {
        return NextResponse.json({ error: "Failed to reset coding client settings" }, { status: 500 });
    }
}
