//! Side-effect-free route planning. Input is a request plus one trusted snapshot of
//! routing policy and account metadata. No network calls, writes or secret-bearing
//! rows are returned. A plan is advisory: revalidate credentials before dispatch.
mod accounts;
mod capabilities;
mod policy;
mod retry;

use crate::catalog::catalog;
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub use policy::policy_denied;
pub(crate) use policy::{invalid_tier_evidence, project_state};
pub use retry::retry_decision;

const MAX_DEPTH: usize = 24;
const MAX_NODES: usize = 512;

// (route, capability tier, injected by capacity adapter)
type RankedRoute = (String, u8, bool);

fn now_ms(input: &Value) -> i64 {
    input["nowMs"]
        .as_i64()
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|v| !v.is_empty())
}

fn positive(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| text(value)?.parse().ok())
        .filter(|n| *n > 0)
}

/// Native profile model IDs are literal wire identifiers. An explicitly
/// configured allowlist also applies to aliases, pins and fallback routes.
pub(crate) fn profile_allows(row: &Value, model: &str) -> bool {
    let list = array(&row["models"]);
    list.is_empty() || list.iter().any(|v| v == model || v["id"] == model)
}

fn timestamp(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| {
        let s = text(value)?;
        s.parse().ok().or_else(|| {
            chrono::DateTime::parse_from_rfc3339(s)
                .ok()
                .map(|d| d.timestamp_millis())
        })
    })
}

fn clean_route(s: &str) -> Result<&str> {
    let s = s.trim();
    let s = s
        .strip_suffix("[1m]")
        .or_else(|| s.strip_suffix("[1M]"))
        .unwrap_or(s)
        .trim();
    ensure!(
        !s.is_empty() && s.len() <= 1024 && !s.chars().any(char::is_control),
        "invalid model identifier"
    );
    Ok(s)
}

/// Reasoning hints remain in the public route, but not in quota/lock identities.
fn bare_model(model: &str) -> &str {
    if let Some((base, suffix)) = model.strip_suffix(')').and_then(|s| s.rsplit_once('(')) {
        if !base.trim().is_empty() && !suffix.is_empty() && !suffix.contains(')') {
            return base.trim();
        }
    }
    model
}

fn member_id(v: &Value) -> Result<String> {
    if let Some(s) = text(v).or_else(|| text(&v["fullModel"])) {
        return Ok(clean_route(s)?.to_string());
    }
    let provider = text(&v["provider"]).context("combo member has no provider")?;
    let model = text(&v["model"]).context("combo member has no model")?;
    ensure!(!provider.contains('/'), "invalid provider prefix");
    Ok(clean_route(&format!("{provider}/{model}"))?.to_string())
}

fn infer_provider(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower == "codex-auto-review" {
        "codex"
    } else if lower.starts_with("claude-") {
        "anthropic"
    } else if lower.starts_with("gemini-") {
        "gemini"
    } else if lower.starts_with("deepseek-") {
        "openrouter"
    } else {
        "openai"
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Rotation {
    index: usize,
    consecutive_use_count: u64,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct AccountState {
    last_used_at: i64,
    consecutive_use_count: u64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct State {
    combos: BTreeMap<String, Rotation>,
    accounts: BTreeMap<String, AccountState>,
    proxies: BTreeMap<String, usize>,
}

impl State {
    fn rotate(&mut self, key: &str, count: usize, sticky: u64) -> usize {
        if count < 2 {
            return 0;
        }
        let rotation = self.combos.entry(key.to_owned()).or_default();
        let index = rotation.index % count;
        rotation.consecutive_use_count = rotation.consecutive_use_count.saturating_add(1);
        if rotation.consecutive_use_count >= sticky {
            rotation.index = (index + 1) % count;
            rotation.consecutive_use_count = 0;
        }
        index
    }
}

struct Planner<'a> {
    input: &'a Value,
    settings: &'a Value,
    combos: BTreeMap<&'a str, &'a Value>,
    nodes: BTreeMap<&'a str, &'a str>,
    required: BTreeSet<&'static str>,
    active: BTreeSet<String>,
    visits: usize,
    now: i64,
    state: State,
    routes: Vec<Value>,
}

impl<'a> Planner<'a> {
    fn new(input: &'a Value) -> Result<Self> {
        let mut combos = BTreeMap::new();
        match &input["combos"] {
            Value::Array(rows) => {
                for combo in rows {
                    let name = text(&combo["name"]).context("missing combo name")?;
                    ensure!(combos.insert(name, combo).is_none(), "duplicate combo name");
                }
            }
            Value::Object(map) => combos.extend(map.iter().map(|(k, v)| (k.as_str(), v))),
            Value::Null => (),
            _ => bail!("combos must be a list or map"),
        }
        let mut nodes = BTreeMap::new();
        // First match wins. Built-in aliases are reserved by provider_id().
        for node in array(&input["nodes"])
            .iter()
            .chain(array(&input["providerNodes"]))
        {
            if let (Some(prefix), Some(id)) = (text(&node["prefix"]), text(&node["id"])) {
                if let Some(previous) = nodes.insert(prefix, id) {
                    ensure!(previous == id, "ambiguous custom provider prefix");
                }
            }
        }
        ensure!(
            input["connections"].is_null() || input["connections"].is_array(),
            "connections must be an array"
        );
        let state = if input["state"].is_null() {
            State::default()
        } else {
            serde_json::from_value(input["state"].clone()).context("invalid rotation state")?
        };
        let body = input.get("body").unwrap_or(input);
        Ok(Self {
            input,
            settings: &input["settings"],
            combos,
            nodes,
            state,
            required: capabilities::required(body),
            now: now_ms(input),
            active: BTreeSet::new(),
            visits: 0,
            routes: vec![],
        })
    }

    fn provider_id(&self, prefix: &str) -> String {
        if let Some(p) = catalog().get(prefix) {
            return p.id.clone();
        }
        self.nodes
            .get(prefix)
            .copied()
            .unwrap_or(prefix)
            .to_string()
    }

    fn resolve(&self, name: &str) -> Result<(String, String)> {
        if let Some((p, m)) = name.split_once('/') {
            ensure!(
                !p.trim().is_empty() && !m.trim().is_empty(),
                "invalid provider/model"
            );
            return Ok((self.provider_id(p.trim()), m.trim().to_string()));
        }
        if name == "grok-build" {
            return Ok((self.provider_id("gcli"), name.to_owned()));
        }
        Ok((infer_provider(name).to_owned(), name.to_owned()))
    }

    fn alias_target(&self, name: &str) -> Option<&Value> {
        self.input["aliases"]
            .get(name)
            .or_else(|| self.input["modelAliases"].get(name))
    }

    // Evaluate the best reachable tier of a nested combo. This is separate
    // from expansion: no candidate may consume a rotation slot while sorting.
    fn tier(&self, name: &str, stack: &mut BTreeSet<String>, budget: &mut usize) -> Result<u8> {
        ensure!(
            *budget > 0 && stack.len() < MAX_DEPTH,
            "capability graph exceeds limits"
        );
        *budget -= 1;
        ensure!(stack.insert(name.to_string()), "cycle in model routing");
        let result = if !name.contains('/') && self.combos.contains_key(name) {
            let choices = combo_members(self.combos[name])?;
            let mut tier = 2;
            for item in choices {
                tier = tier.min(self.tier(&item, stack, budget)?);
            }
            tier
        } else if let Some(target) = self.alias_target(name).filter(|_| !name.contains('/')) {
            self.tier(&member_id(target)?, stack, budget)?
        } else {
            let (provider, model) = self.resolve(name)?;
            let canonical = format!("{provider}/{model}");
            let record = catalog()
                .get(&provider)
                .and_then(|p| p.model(bare_model(&model)));
            let matches = |key: &str| {
                self.input["capabilities"][name][key]
                    .as_bool()
                    .or_else(|| self.input["capabilities"][&canonical][key].as_bool())
                    .or_else(|| record.and_then(|m| m.capabilities[key].as_bool()))
                    .unwrap_or(false)
            };
            if !self
                .required
                .iter()
                .filter(|c| capabilities::HARD.contains(c))
                .all(|c| matches(c))
            {
                2
            } else if self.required.iter().all(|c| matches(c)) {
                0
            } else {
                1
            }
        };
        stack.remove(name);
        Ok(result)
    }

    fn rank(&self, name: &str) -> Result<u8> {
        if self.required.is_empty() {
            return Ok(0);
        }
        let mut budget = MAX_NODES;
        self.tier(name, &mut BTreeSet::new(), &mut budget)
    }

    fn visit(&mut self, name: &str, root: bool, selected: bool) -> Result<Value> {
        ensure!(
            self.visits < MAX_NODES && self.active.len() < MAX_DEPTH,
            "routing graph exceeds limits"
        );
        self.visits += 1;
        ensure!(
            self.active.insert(name.to_owned()),
            "cycle in model routing"
        );
        let group = self
            .combos
            .get(name)
            .copied()
            .filter(|_| !name.contains('/'));
        let result = if let Some(group) = group {
            self.combo(name, group, selected)?
        } else if root && self.rank(name)? == 2 {
            let (extra, strategy) = self.adapters(&[name.to_string()])?;
            if extra.is_empty() {
                self.single(name, selected)?
            } else {
                // The original route is already on the recursion stack. Expand
                // its actual target only, without applying another adapter.
                let mut entries = extra;
                entries.push((name.to_string(), 2, false));
                self.sequence(name, entries, strategy, selected, true)?
            }
        } else {
            self.single(name, selected)?
        };
        self.active.remove(name);
        Ok(result)
    }

    fn single(&mut self, name: &str, selected: bool) -> Result<Value> {
        if let Some(target) = self.alias_target(name).filter(|_| !name.contains('/')) {
            let target = member_id(target)?;
            let node = self.visit(&target, false, selected)?;
            if let Some(index) = node["index"].as_u64() {
                self.routes[index as usize]["route"] = json!(name);
            }
            return Ok(node);
        }
        let (provider, model) = self.resolve(name)?;
        let info = catalog().get(&provider);
        let mut disabled = Vec::new();
        if let Some(map) = self.input["disabledModels"].as_object() {
            for (key, values) in map {
                if self.provider_id(key) == provider {
                    disabled.extend(array(values).iter().filter_map(text).map(str::to_owned));
                }
            }
        }
        let kind = text(&self.input["kind"]).unwrap_or("llm");
        let bare = bare_model(&model);
        let is_disabled = disabled.iter().any(|m| m == bare || m == &model)
            || info.is_some_and(|p| p.is_disabled(bare, &disabled));
        let mut route = if is_disabled {
            json!({"status":"disabled","httpStatus":403})
        } else if info.is_some_and(|p| p.is_retired_at(&model, kind, self.now)) {
            json!({"status":"retired","httpStatus":410})
        } else {
            self.accounts(&provider, &model, selected)?
        };
        route["provider"] = json!(provider);
        route["route"] = json!(name);
        route["model"] = json!(model);
        route["upstreamModel"] = json!(policy::wire_model(&provider, &model, self.input));
        if route["accountOrder"].is_null() {
            route["accountOrder"] = json!([]);
        }
        let index = self.routes.len();
        self.routes.push(route);
        Ok(json!({"kind":"model","index":index}))
    }

    fn adapters(&self, original: &[String]) -> Result<(Vec<RankedRoute>, &'static str)> {
        let mut seen: BTreeSet<String> = original.iter().cloned().collect();
        let mut pool = Vec::new();
        let mut strategy = None;
        for key in capabilities::HARD {
            if !self.required.contains(key) {
                continue;
            }
            let config = &self.settings["capacityAdapter"][key];
            if !config.is_object() && !config.is_array() || config["enabled"] == false {
                continue;
            }
            strategy.get_or_insert(if config["roundRobin"] == true {
                "round-robin"
            } else {
                "fallback"
            });
            let rows = config
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_else(|| array(&config["models"]));
            ensure!(rows.len() <= MAX_NODES, "capacity pool exceeds limits");
            let models = if rows.is_empty() {
                vec!["oc/mimo-v2.5-free".to_string()]
            } else {
                rows.iter()
                    .map(|row| {
                        member_id(
                            row.get("model")
                                .filter(|_| row["provider"].is_null())
                                .unwrap_or(row),
                        )
                    })
                    .collect::<Result<Vec<_>>>()?
            };
            for target in models {
                if seen.insert(target.clone()) {
                    let tier = self.rank(&target)?;
                    if tier < 2 {
                        pool.push((target, tier, true));
                    }
                }
            }
        }
        Ok((pool, strategy.unwrap_or("fallback")))
    }

    fn combo(&mut self, name: &str, config: &Value, selected: bool) -> Result<Value> {
        let rows = combo_members(config)?;
        let rule = &self.settings["comboStrategies"][name];
        let strategy = text(&rule["fallbackStrategy"])
            .or_else(|| text(&config["strategy"]))
            .or_else(|| text(&self.settings["comboStrategy"]))
            .unwrap_or("fallback");
        let mut entries = Vec::with_capacity(rows.len());
        for model in &rows {
            entries.push((model.clone(), self.rank(model)?, false));
        }
        let has_match = entries.iter().any(|(_, tier, _)| *tier < 2);
        if strategy == "fusion" {
            if has_match {
                entries.retain(|(_, tier, _)| *tier < 2);
            }
            if entries.len() == 1 {
                return self.visit(&entries[0].0, false, selected);
            }
            let mut members = Vec::with_capacity(entries.len());
            for (id, _, _) in &entries {
                members.push(self.visit(id, false, selected)?);
            }
            let judge = text(&rule["judgeModel"])
                .or_else(|| text(&config["judgeModel"]))
                .unwrap_or(&entries[0].0);
            let judge = self.visit(clean_route(judge)?, false, false)?;
            let tuning = rule.get("fusionTuning").unwrap_or(&config["fusionTuning"]);
            return Ok(
                json!({"kind":"fusion", "name":name, "judge":judge, "members":members,
                "tuning":{
                    "minPanel":positive(&tuning["minPanel"]).unwrap_or(2).clamp(2,entries.len() as u64),
                    "stragglerGraceMs":tuning["stragglerGraceMs"].as_u64().unwrap_or(8000),
                    "panelHardTimeoutMs":positive(&tuning["panelHardTimeoutMs"]).unwrap_or(90000),
                    "panelSettlementMs":tuning["panelSettlementMs"].as_u64().unwrap_or(250)
                }}),
            );
        }
        if !has_match {
            let (mut extra, _) = self.adapters(&rows)?;
            extra.append(&mut entries);
            entries = extra;
        }
        self.sequence(name, entries, strategy, selected, false)
    }

    fn sequence(
        &mut self,
        name: &str,
        mut entries: Vec<RankedRoute>,
        strategy: &str,
        selected: bool,
        single: bool,
    ) -> Result<Value> {
        let strategy = if strategy == "round-robin" {
            "round-robin"
        } else {
            "fallback"
        };
        if strategy == "round-robin" && entries.len() > 1 {
            let sticky = if single {
                1
            } else {
                positive(&self.settings["comboStickyRoundRobinLimit"]).unwrap_or(1)
            };
            let start = if selected {
                self.state.rotate(name, entries.len(), sticky)
            } else {
                self.state
                    .combos
                    .get(name)
                    .map(|r| r.index % entries.len())
                    .unwrap_or(0)
            };
            entries.rotate_left(start);
        }
        entries.sort_by_key(|(_, tier, _)| *tier);
        let mut members = vec![];
        for (i, (member, _, adapter)) in entries.into_iter().enumerate() {
            let begin = self.routes.len();
            let mut node = if single && !adapter {
                self.single(&member, selected && i == 0)?
            } else {
                self.visit(&member, false, selected && i == 0)?
            };
            if adapter {
                node["capacityAdapter"] = json!(true);
                for route in &mut self.routes[begin..] {
                    route["capacityAdapter"] = json!(true);
                }
            }
            members.push(node);
        }
        Ok(json!({"kind":"combo","name":name,"strategy":strategy,"members":members}))
    }
}

fn combo_members(combo: &Value) -> Result<Vec<String>> {
    let rows = combo
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| array(&combo["models"]));
    ensure!(
        !rows.is_empty() && rows.len() <= MAX_NODES,
        "empty or oversized combo"
    );
    rows.iter().map(member_id).collect()
}

/// Compute an ordered route tree without sending inference or returning any
/// provider credentials. Reuse the returned state only if the plan is consumed.
pub fn plan(input: &Value) -> Result<Value> {
    ensure!(input.is_object(), "routing request must be an object");
    let mut planner = Planner::new(input)?;
    if input["cancelled"] == true {
        return Ok(json!({"kind":"cancelled","httpStatus":499,"routes":[],"state":planner.state}));
    }
    let model = clean_route(
        text(&input["model"])
            .or_else(|| text(&input["body"]["model"]))
            .context("missing model")?,
    )?;
    let tree = planner.visit(model, true, true)?;
    // A rejected plan is terminal for the logical request, including a
    // combo's alternatives. Do not commit any precomputed rotation.
    let denied = planner
        .routes
        .iter()
        .filter(|r| r["terminal"] == true)
        .min_by_key(|r| r["httpStatus"].as_u64().unwrap_or(503))
        .map(|r| (r["status"].clone(), r["httpStatus"].clone()));
    if let Some((status, http)) = &denied {
        planner.state = if input["state"].is_null() {
            State::default()
        } else {
            serde_json::from_value(input["state"].clone())?
        };
        for route in &mut planner.routes {
            route["terminal"] = true.into();
            route["status"] = status.clone();
            route["httpStatus"] = http.clone();
            route["accountOrder"] = json!([]);
            if let Some(o) = route.as_object_mut() {
                o.remove("connectionId");
                o.remove("proxyPoolId");
            }
        }
    }
    let mut result = json!({"model":model, "kind":tree["kind"], "tree":tree, "routes":planner.routes,
        "requiredCapabilities":planner.required,"state":planner.state});
    if let Some((status, http)) = denied {
        result["terminal"] = true.into();
        result["status"] = status;
        result["httpStatus"] = http;
    }
    if let Some(metadata) = input.get("failure") {
        let mut failure = metadata.clone();
        ensure!(failure.is_object(), "failure must be an object");
        if failure["nowMs"].is_null() {
            failure["nowMs"] = json!(planner.now);
        }
        result["retry"] = retry_decision(&failure)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests;

/// Select an account without expanding aliases or changing the caller's state.
/// Suitable for Store callers that already resolved a provider and model.
pub fn select_accounts(input: &Value, provider: &str, model: &str) -> Result<Value> {
    let mut planner = Planner::new(input)?;
    let mut result = if input["cancelled"] == true {
        json!({"status":"cancelled","httpStatus":499,"accountOrder":[]})
    } else {
        planner.accounts(&planner.provider_id(provider), model, true)?
    };
    result["state"] = serde_json::to_value(planner.state)?;
    Ok(result)
}
