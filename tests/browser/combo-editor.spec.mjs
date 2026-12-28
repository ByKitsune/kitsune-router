import { expect, test } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";
import { CLI_TOOLS } from "../../src/shared/constants/cliTools.js";

const group = (page, name) => page.getByRole("group", { name, exact: true });
const button = (parent, name) => parent.getByRole("button", { name, exact: true });
const dialog = (page, name) => page.getByRole("dialog", { name, exact: true });
const limits = { context_length: 1000000, max_completion_tokens: 200000 };

// Browser-local management snapshots. All credentials, catalogs, mutations
// and failures are synthetic; the fixture never contacts a provider.
async function fixture(page) {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const state = {
    errors: [], patches: [], writes: [], readCombos: 0,
    combos: [
      { id: 5, name: "tier", models: [{ fullModel: "openai/vision-a" }, "openai/text-b"] },
      { id: "parent", name: "combined", models: ["tier", "openai/disabled"] },
      { id: "media", name: "speech", kind: "stt", models: ["openai/whisper-1"] },
    ],
    settings: { comboStrategy: "round-robin", comboStrategies: {
      tier: { judgeModel: "openai/text-b", fusionTuning: { minPanel: 2 }, untouched: true },
      hidden: { fallbackStrategy: "fallback" },
    }, capacityAdapter: {
      vision: { enabled: true, roundRobin: false, models: ["openai/vision-a"], metadata: "keep" },
      audioInput: { enabled: true, models: [] }, pdf: { enabled: false, models: ["openai/doc"] }, future: ["hold"],
    } },
    data: [
      { id: "tier", owned_by: "combo", ...limits }, { id: "combined", owned_by: "combo", ...limits },
      { id: "openai/vision-a", owned_by: "openai", ...limits, capabilities: { vision: true } },
      { id: "openai/text-b", owned_by: "openai", context_length: 1050000, max_completion_tokens: 384000 },
      { id: "kc/vendor/free:free", owned_by: "kc", context_length: 940000 },
    ],
    disabled: { openai: ["disabled"], kc: ["vendor/blocked:free"] },
  };
  page.on("pageerror", error => state.errors.push(error.message));
  await page.route("**/api/combos/discovery", route => route.fulfill({ json: { data: state.data } }));
  await page.route("**/api/combos", route => {
    if (route.request().method() === "GET") {
      state.readCombos++;
      return route.fulfill({ json: { combos: state.combos } });
    }
    const body = route.request().postDataJSON();
    state.writes.push(body);
    const created = { id: `new-${body.name}`, ...body };
    state.combos.push(created);
    return route.fulfill({ status: 201, json: created });
  });
  await page.route("**/api/combos/5", route => {
    const body = route.request().postDataJSON();
    state.writes.push(body);
    state.combos[0] = { ...state.combos[0], ...body };
    return route.fulfill({ json: state.combos[0] });
  });
  await page.route("**/api/settings", route => {
    if (route.request().method() === "PATCH") {
      const patch = route.request().postDataJSON();
      state.patches.push(patch);
      if (state.conflict) return route.fulfill({ status: 409, json: { code: "COMBO_RULES_CHANGED" } });
      for (const key of ["comboStrategies", "capacityAdapter"]) {
        if (Object.hasOwn(patch, key)) state.settings[key] = patch[key];
      }
    }
    return route.fulfill({ json: state.settings });
  });
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [
    { id: "enabled-openai", provider: "openai" }, { id: "enabled-kilo", provider: "kilocode" },
    { id: "inactive", provider: "kilocode", isActive: false }, { id: "enabled-cursor", provider: "cursor" },
    { id: "enabled-claude", provider: "claude" },
  ] } }));
  await page.route("**/api/providers/*/models", route => route.fulfill({ json: { models: [
    { id: "disabled", name: "Forbidden model" }, { id: "text-b", name: "Panel judge" },
  ] } }));
  await page.route("**/api/providers/kilo/free-models", route => route.fulfill({ json: { models: [
    { id: "vendor/free:free", name: "Live Kilo free" }, { id: "vendor/blocked:free", name: "Disabled Kilo free" },
  ] } }));
  for (const [endpoint, json] of Object.entries({
    "/api/provider-nodes": { nodes: [] }, "/api/models/alias": { aliases: { alias: "openai/text-b" } },
    "/api/models/disabled": { disabled: state.disabled }, "/api/models": { models: [] },
    "/api/models/custom": { models: [
      { providerAlias: "openai", id: "vision-a", name: "Vision chat", type: "llm", caps: { vision: true } },
      { providerAlias: "openai", id: "audio-a", name: "Audio chat", type: "llm", caps: { audioInput: true } },
      { providerAlias: "openai", id: "audio-stt", name: "Audio transcription", type: "stt", caps: { audioInput: true } },
    ] },
  })) await page.route(`**${endpoint}`, route => route.fulfill({ json }));
  return state;
}

test("nested limits and disabled seats stay visible; reordering and editing keep the right draft and numeric ID", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await page.goto("/dashboard/combos");
  const parent = group(page, "combined");
  await expect(parent).toContainText(/Context window\s*1,000,000/);
  await expect(parent).toContainText(/Max output\s*200,000/);
  await expect(parent.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(parent.getByRole("img", { name: "Vision" }).first()).toBeVisible();
  await expect(group(page, "speech")).toHaveCount(0);
  expect(await parent.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const tier = group(page, "tier");
  await button(tier, "Edit").click();
  const editor = dialog(page, "Edit Combo");
  await editor.getByRole("combobox", { name: "Add saved combo" }).selectOption({ label: "combined" });
  await expect(editor.getByRole("alert")).toContainText("cannot refer to itself");
  await expect(button(editor, "Save")).toBeDisabled();
  await button(editor, "Remove").last().click();
  await button(editor, "Move down").first().click();
  await button(editor, "openai/text-b").click();
  const draft = editor.getByRole("textbox", { name: "Model ID" });
  await expect(draft).toHaveValue("openai/text-b");
  await draft.fill("openai/do-not-save");
  await draft.press("Escape");
  await expect(editor).toBeVisible();
  await button(editor, "Add Model").click();
  const picker = dialog(page, "Add Model to Combo");
  await picker.getByRole("button", { name: /Live Kilo free/ }).click();
  await expect(picker.getByRole("button", { name: /Disabled Kilo free/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(editor).toContainText(/Context window\s*940,000/);
  await expect(button(editor, "Add Model")).toBeFocused();
  await button(editor, "Save").click();
  await expect(editor).not.toBeVisible();
  expect(state.writes).toEqual([{ models: ["openai/text-b", "openai/vision-a", "kc/vendor/free:free"] }]);
  expect(state.readCombos).toBe(1);
  expect(state.errors).toEqual([]);
});

test("manual and duplicate seats remain ordered, with no additional disabled seats and one removal per picker action", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await page.goto("/dashboard/combos");
  await button(group(page, "tier"), "Edit").click();
  const editor = dialog(page, "Edit Combo");
  await button(editor, "Add by ID").click();
  const input = editor.getByRole("textbox", { name: "Model ID" });
  await expect(input).toBeFocused();
  await input.fill("openai/disabled");
  await input.press("Enter");
  await expect(button(editor, "Save")).toBeDisabled();
  await button(editor, "openai/disabled").click();
  await input.fill("openai/vendor/new");
  await input.press("Enter");
  await button(editor, "Duplicate model").first().click();
  await expect(button(editor, "openai/vision-a")).toHaveCount(2);
  await button(editor, "Add Model").click();
  const picker = dialog(page, "Add Model to Combo");
  await picker.getByRole("button", { name: /Vision chat/ }).click();
  await page.keyboard.press("Escape");
  await expect(button(editor, "openai/vision-a")).toHaveCount(1);
  await button(editor, "Duplicate model").last().click();
  await button(editor, "Save").click();
  await expect(editor).toBeHidden();
  expect(state.writes).toEqual([{ models: ["openai/vision-a", "openai/text-b", "openai/vendor/new", "openai/vendor/new"] }]);
  expect(state.errors).toEqual([]);
});

test("long drafts move selected occurrences to an exact position, persist their priority and remove a range only on Save", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  const models = Array.from({ length: 24 }, (_, index) => `openai/seat-${index + 1}`);
  models[18] = models[2];
  state.combos[0].models = models;
  await page.goto("/dashboard/combos");
  const editor = dialog(page, "Edit Combo");
  const seat = (index, model) => editor.getByRole("checkbox", { name: `Select model ${index}: ${model}`, exact: true });
  await button(group(page, "tier"), "Edit").click();
  await seat(9, models[8]).check();
  await seat(3, models[2]).check();
  const position = editor.getByRole("spinbutton", { name: "Move to position" });
  await position.fill("24");
  await position.press("Enter");
  await expect(seat(3, models[2])).toBeChecked();
  await position.fill("23");
  await position.press("Enter");
  await expect(seat(23, models[2])).toBeFocused();
  await expect(seat(24, models[8])).toBeChecked();
  await expect(seat(17, models[18])).not.toBeChecked();
  expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(state.writes).toEqual([]);
  const ordered = [...models.filter((_, index) => ![2, 8].includes(index)), models[2], models[8]];
  await button(editor, "Save").click();
  await expect(editor).toBeHidden();
  expect(state.writes).toEqual([{ models: ordered }]);
  await page.reload();
  await button(group(page, "tier"), "Edit").click();
  await expect(seat(23, models[2])).toBeVisible();
  await seat(1, ordered[0]).check();
  await seat(4, ordered[3]).click({ modifiers: ["Shift"] });
  await expect(editor.getByText("4 selected", { exact: true })).toBeVisible();
  await button(editor, "Remove selected models").click();
  await expect(seat(1, ordered[4])).toBeVisible();
  expect(state.writes).toHaveLength(1);
  await button(editor, "Save").click();
  await expect(editor).toBeHidden();
  expect(state.writes[1]).toEqual({ models: ordered.slice(4) });
  expect(state.errors).toEqual([]);
});

test("saved list order is local; selected tiers become linked members of a new group without rewriting children", async ({ page }) => {
  const state = await fixture(page);
  state.combos[0].kind = "llm";
  state.combos[1].kind = "fallback";
  await page.goto("/dashboard/combos");
  const list = page.getByRole("group", { name: /^(combined|tier)$/ });
  await expect(list.first()).toHaveAccessibleName("combined");
  await group(page, "tier").getByRole("checkbox").check();
  await page.getByRole("spinbutton", { name: "Move to position" }).fill("1");
  await button(page, "Move selected").click();
  await expect(list.first()).toHaveAccessibleName("tier");
  await page.reload();
  await expect(list.first()).toHaveAccessibleName("tier");
  await page.getByRole("checkbox", { name: "Select all shown" }).check();
  await button(page, "Group selected").click();
  const editor = dialog(page, "Create Combo");
  await expect(editor.getByRole("checkbox", { name: "Select model 1: tier" })).toBeVisible();
  await editor.getByText("Linked combo (2 models)", { exact: true }).first().click();
  await expect(editor.getByRole("listitem").first()).toContainText("openai/vision-a");
  await editor.getByRole("textbox", { name: "Combo Name" }).fill("alias");
  await expect(button(editor, "Create")).toBeDisabled();
  await editor.getByRole("textbox", { name: "Combo Name" }).fill("favorite-tiers");
  expect(state.writes).toEqual([]);
  await button(editor, "Create").click();
  await expect(group(page, "favorite-tiers")).toBeVisible();
  expect(state.writes).toEqual([{ name: "favorite-tiers", models: ["tier", "combined"] }]);
  expect(state.patches).toEqual([]);
  await button(page, "Reset list order").click();
  await expect(list.first()).toHaveAccessibleName("combined");
  expect(state.errors).toEqual([]);
});

test("a stale save keeps the operator's draft visible but cannot replace a changed combo", async ({ page }) => {
  const state = await fixture(page);
  state.combos[0].updatedAt = "reviewed";
  let revision;
  await page.route("**/api/combos/5", route => {
    revision = route.request().headers()["x-kitsune-router-combo-updated-at"];
    state.combos[0].models = ["openai/replacement"];
    return route.fulfill({ status: 409, json: { code: "COMBO_CHANGED" } });
  });
  await page.goto("/dashboard/combos");
  await button(group(page, "tier"), "Edit").click();
  const editor = dialog(page, "Edit Combo");
  await button(editor, "openai/text-b").click();
  const input = editor.getByRole("textbox", { name: "Model ID" });
  await input.fill("openai/my-draft");
  await input.press("Enter");
  await button(editor, "Save").click();
  await expect(editor.getByRole("alert")).toContainText("Close and reopen");
  await expect(button(editor, "openai/my-draft")).toBeVisible();
  await expect(button(editor, "Save")).toBeDisabled();
  expect(revision).toBe("reviewed");
  await button(editor, "Cancel").click();
  await expect(group(page, "tier")).toContainText("openai/replacement");
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("inherited rotation, explicit fallback and Fusion judges survive per-combo and filtered bulk changes", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/dashboard/combos");
  const tier = group(page, "tier");
  const strategy = tier.getByRole("combobox", { name: "Routing strategy" });
  await expect(strategy).toHaveValue("inherit");
  await expect(strategy.locator("option:checked")).toHaveText("Inherit — Round Robin");
  await strategy.selectOption("fallback");
  await expect(strategy).toHaveValue("fallback");
  expect(state.patches[0].expectedComboStrategies.tier).not.toHaveProperty("fallbackStrategy");
  await strategy.selectOption("fusion");
  await expect(tier.getByText("openai/text-b", { exact: true }).last()).toBeVisible();
  await button(tier, "Reset judge to Auto").click();
  await button(tier, "Auto — first eligible model").click();
  await dialog(page, "Select Judge Model").getByRole("button", { name: /Vision chat/ }).click();
  await expect.poll(() => state.settings.comboStrategies.tier.judgeModel).toBe("openai/vision-a");
  await page.getByRole("searchbox", { name: "Search combos and models" }).fill("TEXT-B");
  await page.getByRole("checkbox", { name: "Select all shown" }).check();
  await page.getByRole("combobox", { name: "Set strategy" }).selectOption("inherit");
  await expect(strategy).toHaveValue("inherit");
  expect(state.settings.comboStrategies).toEqual({ tier: { judgeModel: "openai/vision-a", fusionTuning: { minPanel: 2 }, untouched: true }, hidden: { fallbackStrategy: "fallback" } });
  state.conflict = true;
  state.settings.comboStrategies.tier.fallbackStrategy = "fusion";
  await strategy.selectOption("fallback");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("changed elsewhere");
  await expect(strategy).toHaveValue("fusion");
  expect(state.errors).toEqual([]);
});

test("adapter selections commit once, preserve hidden settings, and never silently refill the last model", async ({ page }) => {
  const state = await fixture(page);
  const before = structuredClone(state.settings.capacityAdapter);
  await page.goto("/dashboard/combos");
  await button(group(page, "Vision"), "Remove model").click();
  await expect(page.getByRole("switch", { name: "Enable Vision adapter" })).toHaveAttribute("aria-checked", "false");
  expect(state.patches[0].expectedCapacityAdapter).toEqual(before);
  expect(state.settings.capacityAdapter).toEqual({ ...before, vision: { ...before.vision, enabled: false, models: [] } });
  await button(group(page, "Audio"), "Add Model").click();
  const picker = dialog(page, "Add Audio Model");
  const audio = picker.getByRole("button", { name: /Audio chat/ });
  await audio.click();
  await expect(picker.getByRole("button", { name: /Audio transcription/ })).toHaveCount(0);
  await audio.click();
  await expect(audio).toHaveAttribute("aria-pressed", "false");
  await audio.click();
  await page.keyboard.press("Escape");
  await expect(group(page, "Audio")).toContainText("openai/audio-a");
  expect(state.patches).toHaveLength(2);
  expect(state.settings.capacityAdapter.audioInput.models).toEqual(["openai/audio-a"]);
  expect(state.settings.capacityAdapter.pdf).toEqual(before.pdf);
  expect(state.errors).toEqual([]);
});

test("partial settings failure does not invent a strategy or erase saved routes", async ({ page }) => {
  const state = await fixture(page);
  let unavailable = true;
  await page.route("**/api/settings", route => unavailable ? route.fulfill({ status: 503, json: { error: "Synthetic outage" } }) : route.fallback());
  await page.goto("/dashboard/combos");
  const failure = page.getByRole("alert").filter({ hasText: "Could not load routing settings" });
  await expect(failure).toBeVisible();
  const tier = group(page, "tier");
  await expect(button(tier, "Edit")).toBeVisible();
  await expect(tier.getByRole("combobox", { name: "Routing strategy" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Enable Audio adapter" })).toHaveCount(0);
  unavailable = false;
  await button(failure, "Retry").click();
  await expect(tier.getByRole("combobox", { name: "Routing strategy" })).toHaveValue("inherit");
  expect(state.patches).toEqual([]);
  expect(state.readCombos).toBe(1);
});

test("a rejected bulk deletion keeps the remaining rows selected and reports only committed work", async ({ page }) => {
  const state = await fixture(page);
  await page.route("**/api/combos/parent", route => {
    state.combos = state.combos.filter(combo => combo.id !== "parent");
    return route.fulfill({ json: { success: true } });
  });
  await page.route("**/api/combos/5", route => route.fulfill({ status: 409, json: { code: "COMBO_IN_USE" } }));
  await page.goto("/dashboard/combos");
  await page.getByRole("checkbox", { name: "Select all shown" }).check();
  await button(page, "Delete selected").click();
  await button(dialog(page, "Delete selected combos"), "Confirm").click();
  const outcome = page.getByRole("main").getByRole("alert");
  await expect(outcome).toContainText("Deleted 1 of 2 combos.");
  await expect(outcome).toContainText("still used");
  await expect(group(page, "combined")).toHaveCount(0);
  await expect(group(page, "tier").getByRole("checkbox")).toBeChecked();
  expect(state.errors).toEqual([]);
});

test("client presets use only observed Claude Code destinations and clear selection when filtering or switching providers", async ({ page }) => {
  const state = await fixture(page);
  const target = CLI_TOOLS.claude.defaultModels.find(model => model.alias === "opus").defaultValue;
  state.data.push({ id: target, owned_by: "cc", ...limits }, { id: "cu/other", owned_by: "cu" });
  await page.goto("/dashboard/combos");
  await button(page, "Use client model names").click();
  const preset = dialog(page, "Use client model names");
  await button(preset, "Cursor presets").click();
  await preset.getByRole("checkbox", { name: "Select all shown" }).check();
  await button(preset, "Claude Code presets").click();
  await expect(button(preset, "Create selected (0)")).toBeDisabled();
  await expect(preset.getByRole("checkbox", { name: /^(opusplan|default|sonnet) →/ })).toHaveCount(0);
  await preset.getByRole("checkbox", { name: "Select all shown" }).check();
  await expect(button(preset, "Create selected (2)")).toBeEnabled();
  await preset.getByRole("searchbox", { name: "Filter client names" }).fill("OPUS");
  await expect(button(preset, "Create selected (0)")).toBeDisabled();
  await preset.getByRole("checkbox", { name: /^opus →/ }).check();
  await button(preset, "Create selected (1)").click();
  await expect(group(page, "opus")).toContainText(target);
  expect(state.writes).toEqual([{ name: "opus", models: [target] }]);
  expect(state.errors).toEqual([]);
});

test("preset creation stops at a newly occupied name instead of replaying or continuing the batch", async ({ page }) => {
  const state = await fixture(page);
  const attempts = [];
  state.data.push(...["first", "conflict", "later"].map(name => ({ id: `cu/${name}`, owned_by: "cu" })));
  await page.route("**/api/combos", route => {
    if (route.request().method() !== "POST") return route.fallback();
    const name = route.request().postDataJSON().name;
    attempts.push([name, route.request().headers()["x-kitsune-router-combo-preset"]]);
    if (name !== "conflict") return route.fallback();
    return route.fulfill({ status: 409, json: { code: "COMBO_PRESET_CONFLICT" } });
  });
  await page.goto("/dashboard/combos");
  await button(page, "Use client model names").click();
  const preset = dialog(page, "Use client model names");
  await button(preset, "Cursor presets").click();
  await preset.getByRole("checkbox", { name: "Select all shown" }).check();
  await button(preset, "Create selected (3)").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Created 1 of 3 combos.");
  await expect(group(page, "first")).toBeVisible();
  expect(attempts).toEqual([["first", "1"], ["conflict", "1"]]);
  expect(state.writes).toEqual([{ name: "first", models: ["cu/first"] }]);
  expect(state.errors).toEqual([]);
});

test("a failed discovery leaves the list editable; client-native presets never overwrite existing names or aliases", async ({ page }) => {
  const state = await fixture(page);
  state.data.push(...["composer-qa", "tier", "alias", "speech", "vendor/native"].map(name => ({ id: `cu/${name}`, owned_by: "cu" })));
  await page.route("**/api/combos/discovery", route => route.fulfill({ status: 503, json: { error: "Synthetic outage" } }), { times: 1 });
  await page.goto("/dashboard/combos");
  const failure = page.getByRole("alert").filter({ hasText: "Could not load model limits" });
  await expect(failure).toBeVisible();
  await expect(button(group(page, "tier"), "Edit")).toBeEnabled();
  await button(failure, "Retry").click();
  await expect(group(page, "tier")).toContainText(/Context window\s*1,000,000/);
  await button(page, "Use client model names").click();
  const preset = dialog(page, "Use client model names");
  await preset.getByRole("combobox", { name: "Provider" }).selectOption("cu");
  await preset.getByRole("checkbox", { name: "Select all shown" }).check();
  await button(preset, "Create selected (1)").click();
  await expect(group(page, "composer-qa")).toContainText("cu/composer-qa");
  expect(state.writes).toEqual([{ name: "composer-qa", models: ["cu/composer-qa"] }]);
  expect(state.errors).toEqual([]);
});
