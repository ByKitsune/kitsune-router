//! Local v1 and Gemini discovery, Anthropic's v1 estimate and per-process
//! request budgets. No upstream access. Profile data is never serialized whole.
use crate::{
    catalog::{catalog, Model},
    http::{failure, limit},
    paths,
};
use axum::{
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::RandomState, HashMap, HashSet},
    hash::BuildHasher,
    sync::Mutex,
    time::{Duration, Instant},
};

fn values(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn name(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}

pub fn cors(headers: &mut HeaderMap) {
    for (key, val) in &paths::TABLE.cors {
        if let (Ok(key), Ok(val)) = (
            HeaderName::from_bytes(key.as_bytes()),
            HeaderValue::from_str(val),
        ) {
            headers.insert(key, val);
        }
    }
}

fn chars(value: &Value) -> usize {
    let mut pending = vec![value];
    let mut n = 0;
    while let Some(value) = pending.pop() {
        match value {
            Value::Null => {}
            Value::String(s) => n += s.encode_utf16().count(),
            Value::Bool(b) => n += if *b { 4 } else { 5 },
            Value::Number(num) => {
                // JS converts numeric JSON values to Number before counting.
                n += match num.as_f64() {
                    Some(0.0) => 1,
                    Some(v) if v.abs() >= 1e21 => format!("{v:e}").len() + 1,
                    Some(v) if v.abs() < 1e-6 => format!("{v:e}").len(),
                    Some(v) => v.to_string().len(),
                    None => num.to_string().len(),
                };
            }
            Value::Array(items) => pending.extend(items),
            Value::Object(o) => {
                for (k, v) in o {
                    n += k.encode_utf16().count();
                    pending.push(v);
                }
            }
        }
    }
    n
}

/// Preserve v1's UTF-16 heuristic. This is an estimate, never billable usage.
pub fn count_tokens(body: &Value) -> Value {
    let mut n = chars(&body["system"]) + chars(&body["tools"]);
    for msg in values(&body["messages"]) {
        let content = &msg["content"];
        if let Some(blocks) = content.as_array() {
            for block in blocks {
                n += match block["type"].as_str() {
                    Some("text") => chars(&block["text"]),
                    Some("tool_use") => chars(&block["name"]) + chars(&block["input"]),
                    Some("tool_result") => chars(&block["content"]),
                    Some("thinking") => chars(&block["thinking"]),
                    _ => chars(block),
                };
            }
        } else {
            n += chars(content);
        }
    }
    json!({"input_tokens":n.div_ceil(4)})
}

const MAX_KEYS: usize = 2000;
const MINUTE: Duration = Duration::from_secs(60);
const SECOND: Duration = Duration::from_secs(1);

#[derive(Clone, Copy)]
struct Window {
    minute: Instant,
    second: Instant,
    count: usize,
    burst: usize,
}
impl Window {
    fn new(now: Instant) -> Self {
        Self {
            minute: now,
            second: now,
            count: 0,
            burst: 0,
        }
    }
}

#[derive(Default)]
struct Counters {
    windows: HashMap<u64, Window>,
    overflow: Option<Window>,
    pruned: Option<Instant>,
}

impl Counters {
    fn window(&mut self, key: u64, now: Instant) -> &mut Window {
        if !self.windows.contains_key(&key) {
            if self
                .pruned
                .is_none_or(|last| now.duration_since(last) >= SECOND)
            {
                self.windows
                    .retain(|_, b| now.duration_since(b.minute) < MINUTE);
                self.pruned = Some(now);
            }
            if self
                .overflow
                .is_some_and(|b| now.duration_since(b.minute) >= MINUTE)
            {
                self.overflow = None;
            }
            // New callers share overflow until expiry, even if a slot opens.
            // An arbitrary stream of identities cannot evict an active budget.
            if self.overflow.is_some() || self.windows.len() >= MAX_KEYS {
                return self.overflow.get_or_insert_with(|| Window::new(now));
            }
        }
        self.windows.entry(key).or_insert_with(|| Window::new(now))
    }
}

/// Fixed windows per caller. The server supplies a validated API key or peer
/// identity. Only a process-randomized hash is retained in memory.
pub struct RateLimiter {
    rpm: usize,
    burst: usize,
    hash: RandomState,
    counters: Mutex<Counters>,
}
impl Default for RateLimiter {
    fn default() -> Self {
        Self::new(
            limit("V1_RATE_LIMIT_RPM", 600, 1, usize::MAX),
            limit("V1_RATE_LIMIT_BURST", 120, 1, usize::MAX),
        )
    }
}
impl RateLimiter {
    fn new(rpm: usize, burst: usize) -> Self {
        Self {
            rpm,
            burst,
            hash: RandomState::new(),
            counters: Mutex::default(),
        }
    }

    #[allow(clippy::result_large_err)]
    pub fn check(&self, key: &str) -> Result<HeaderMap, Response> {
        self.check_at(key, Instant::now())
    }

    #[allow(clippy::result_large_err)]
    fn check_at(&self, key: &str, now: Instant) -> Result<HeaderMap, Response> {
        let mut counters = self.counters.lock().unwrap_or_else(|p| p.into_inner());
        let w = counters.window(self.hash.hash_one(key), now);
        if now.duration_since(w.minute) >= MINUTE {
            w.minute = now;
            w.count = 0;
        }
        if now.duration_since(w.second) >= SECOND {
            w.second = now;
            w.burst = 0;
        }
        let reset = 60 - now.duration_since(w.minute).as_secs();
        let retry = if w.count >= self.rpm {
            reset
        } else if w.burst >= self.burst {
            1
        } else {
            w.count += 1;
            w.burst += 1;
            0
        };
        let remaining = self.rpm - w.count;
        drop(counters);
        let mut h = HeaderMap::new();
        h.insert("x-ratelimit-limit", self.rpm.into());
        h.insert("x-ratelimit-remaining", remaining.into());
        h.insert("x-ratelimit-reset", reset.into());
        if retry == 0 {
            return Ok(h);
        }
        let mut r = failure(
            429,
            "rate_limit_exceeded",
            "Rate limit exceeded. Please retry later.",
        );
        h.insert("retry-after", retry.into());
        r.headers_mut().extend(h);
        cors(r.headers_mut());
        Err(r)
    }
}

const LIMITS: [(&str, &str); 3] = [
    ("contextWindow", "context_length"),
    ("maxInput", "max_input_tokens"),
    ("maxOutput", "max_completion_tokens"),
];
const VOICE_PROVIDERS: [&str; 5] = [
    "elevenlabs",
    "edge-tts",
    "deepgram",
    "inworld",
    "local-device",
];

fn endpoint(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "llm" | "imageToText" => "/v1/chat/completions",
        "image" => "/v1/images/generations",
        "video" => "/v1/videos/generations",
        "music" => "/v1/audio/music",
        "tts" => "/v1/audio/speech",
        "stt" => "/v1/audio/transcriptions",
        "embedding" => "/v1/embeddings",
        "webSearch" => "/v1/search",
        "webFetch" => "/v1/web/fetch",
        _ => return None,
    })
}

fn matches_kind(filter: &str, kind: &str, caps: &Value) -> bool {
    match filter {
        "*" => true,
        "llm" => matches!(kind, "llm" | "imageToText"),
        "image-to-text" => matches!(kind, "imageToText" | "llm") && caps["vision"] == true,
        "web" => matches!(kind, "webSearch" | "webFetch"),
        "gemini" => matches!(kind, "llm" | "imageToText" | "image" | "tts"),
        _ => kind == filter,
    }
}

fn provider_id(prefix: &str) -> &str {
    catalog().get(prefix).map_or(prefix, |p| p.id.as_str())
}

fn add_limits(row: &mut Value) {
    for (key, public) in LIMITS {
        if let Some(n) = row["capabilities"][key].as_u64().filter(|&n| n > 0) {
            row[public] = n.into();
        }
    }
}

fn public_caps(source: Option<&Model>, custom: &Value, kind: &str) -> Value {
    let mut caps = source
        .map(|m| &m.capabilities)
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    if kind == "imageToText" {
        caps["vision"] = true.into();
    }
    // Custom declarations may come from credential-bearing profiles. Only
    // known public booleans and limits may pass through this projection.
    for overlay in [custom, &custom["capabilities"], &custom["caps"]] {
        for key in [
            "vision",
            "tools",
            "reasoning",
            "search",
            "audioInput",
            "audioOutput",
            "videoInput",
            "imageOutput",
            "pdf",
            "structuredOutput",
            "temperature",
        ] {
            if let Some(v) = overlay[key].as_bool() {
                caps[key] = v.into();
            }
        }
        for (key, public) in LIMITS {
            if let Some(v) = overlay[key]
                .as_u64()
                .or_else(|| overlay[public].as_u64())
                .filter(|&v| v > 0)
            {
                caps[key] = v.into();
            }
        }
    }
    caps
}

struct Discovery<'a> {
    config: &'a Value,
    filter: &'a str,
    lookup: Option<&'a str>,
    info: bool,
    now: i64,
    seen: HashSet<String>,
    rows: Vec<Value>,
}

impl Discovery<'_> {
    fn provider(&mut self, id: &str, conn: &Value, configured: bool) {
        let provider = catalog().get(id);
        let strict = self.config["configuredProfilesOnly"] == true;
        let protocol = name(&conn["format"]);
        let default = provider.map_or(id, |p| {
            if configured {
                &p.ui_alias
            } else if p.transport.is_some() {
                &p.alias
            } else {
                &p.id
            }
        });
        let node = values(&self.config["nodes"])
            .iter()
            .chain(values(&self.config["providerNodes"]))
            .find(|n| n["id"] == id);
        let prefix = node
            .and_then(|n| name(&n["prefix"]))
            .or_else(|| name(&conn["providerSpecificData"]["prefix"]))
            .or_else(|| name(&conn["prefix"]))
            .unwrap_or(default);
        let matches = |key: &str| prefix == key || provider_id(key) == id;
        if let Some(lookup) = self.lookup {
            if !lookup.split_once('/').is_some_and(|(k, _)| matches(k)) {
                return;
            }
        }
        let disabled: Vec<String> = self.config["disabledModels"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, _)| matches(key))
            .flat_map(|(_, list)| values(list))
            .filter_map(name)
            .map(str::to_owned)
            .collect();
        let models = values(&conn["models"]);
        let models = if models.is_empty() {
            values(&conn["providerSpecificData"]["enabledModels"])
        } else {
            models
        };
        let mut declared = HashMap::new();
        for custom in values(&self.config["customModels"]) {
            if name(&custom["providerAlias"]).is_some_and(matches) {
                if let Some(model) = name(&custom["id"]) {
                    declared.insert((model, name(&custom["kind"]).unwrap_or("llm")), custom);
                }
            }
        }
        let mut ids = Vec::new();
        if models.is_empty() {
            if let Some(p) = provider {
                for m in &p.models {
                    ids.push((m.id.as_str(), m.kind.as_str(), Some(m)));
                }
                if p.no_auth || id == "ollama-local" {
                    for m in &p.tts_models {
                        ids.push((m.id.as_str(), "tts", None));
                    }
                }
            }
        } else {
            for value in models {
                let Some(m) = name(value).or_else(|| name(&value["id"])) else {
                    continue;
                };
                let m = if strict || provider.is_some_and(|p| p.models.iter().any(|r| r.id == m)) {
                    m
                } else {
                    m.split_once('/')
                        .filter(|(k, _)| matches(k))
                        .map_or(m, |(_, m)| m)
                };
                let source = provider.and_then(|p| p.model(m));
                let kind = name(&value["kind"])
                    .or_else(|| source.map(|s| s.kind.as_str()))
                    .or_else(|| {
                        protocol.filter(|f| {
                            matches!(
                                *f,
                                "embedding"
                                    | "tts"
                                    | "stt"
                                    | "image"
                                    | "video"
                                    | "music"
                                    | "webSearch"
                                    | "webFetch"
                            )
                        })
                    })
                    .unwrap_or_else(|| default_kind(id, m));
                ids.push((m, kind, source));
                if value.is_object() {
                    declared.insert((m, kind), value);
                }
            }
        }
        for custom in values(&self.config["customModels"]) {
            if name(&custom["providerAlias"]).is_some_and(matches) {
                if let Some(m) = name(&custom["id"]) {
                    let k = name(&custom["kind"]).unwrap_or("llm");
                    ids.push((m, k, provider.and_then(|p| p.model_with_kind(m, k))));
                }
            }
        }
        for target in self.config["aliases"]
            .as_object()
            .into_iter()
            .flat_map(|o| o.values())
        {
            if let Some((_, m)) = name(target)
                .and_then(|v| v.split_once('/'))
                .filter(|(k, _)| matches(k))
            {
                let source = provider.and_then(|p| p.model(m));
                ids.push((
                    m,
                    source.map_or_else(|| default_kind(id, m), |r| r.kind.as_str()),
                    source,
                ));
            }
        }
        if let Some(p) = provider {
            if p.media.contains_key("webSearch") || p.search_model.is_some() {
                ids.push(("search", "webSearch", None));
            }
            if p.media.contains_key("webFetch") {
                ids.push(("fetch", "webFetch", None));
            }
        }
        for (m, kind, source) in ids {
            if strict {
                if !crate::routing::profile_allows(conn, m) {
                    continue;
                }
                if self.filter == "gemini"
                    && protocol.map_or_else(
                        || {
                            !provider.is_some_and(|p| {
                                p.endpoint("gemini", m)
                                    .is_some_and(|t| t.format == "gemini")
                            })
                        },
                        |f| f != "gemini",
                    )
                {
                    continue;
                }
                if let Some(f) = protocol {
                    let allowed = match f {
                        "gemini" => matches!(kind, "llm" | "imageToText" | "image" | "tts"),
                        "openai" | "claude" | "openai-responses" | "ollama" => {
                            matches!(kind, "llm" | "imageToText")
                        }
                        _ => f == kind,
                    };
                    if !allowed {
                        continue;
                    }
                }
            }
            let public_id = format!("{prefix}/{m}");
            if m.is_empty()
                || self.seen.contains(&public_id)
                || self.lookup.is_some_and(|s| s != public_id)
            {
                continue;
            }
            let custom = declared.get(&(m, kind)).copied().unwrap_or(&Value::Null);
            if custom["unlisted"] == true
                || custom["caps"]["unlisted"] == true
                || custom.is_null() && source.is_some_and(|r| r.deprecated || !r.route_available)
            {
                continue;
            }
            if disabled.iter().any(|s| s == m)
                || provider.is_some_and(|p| {
                    p.is_disabled(m, &disabled) || p.is_retired_at(m, kind, self.now)
                })
            {
                continue;
            }
            let caps = if custom.is_null() && kind != "imageToText" {
                source
                    .map(|s| &s.capabilities)
                    .cloned()
                    .unwrap_or_else(|| json!({}))
            } else {
                public_caps(source, custom, kind)
            };
            if !matches_kind(self.filter, kind, &caps) {
                continue;
            }
            self.seen.insert(public_id.clone());
            let mut row = json!({"id":public_id,"owned_by":prefix});
            if self.info {
                row["name"] = json!(source.map_or(m, |r| r.name.as_str()));
                row["kind"] = json!(kind);
                row["endpoint"] = json!(endpoint(kind));
                if let Some(model) = source {
                    if !model.params.is_empty() {
                        row["params"] = json!(model.params);
                    }
                    if let Some(d) = model.dimensions {
                        row["dimensions"] = d.into();
                    }
                    if let Some(opts) = &model.param_options {
                        row["options"] = opts.clone();
                    }
                }
                if let Some(n) = caps["contextWindow"].as_u64() {
                    row["contextWindow"] = n.into();
                }
                if kind == "tts" && VOICE_PROVIDERS.contains(&id) {
                    row["voicesUrl"] = json!(format!("/v1/audio/voices?provider={id}"));
                }
                if kind == "webSearch" {
                    row["params"] = json!([
                        "query",
                        "max_results",
                        "country",
                        "language",
                        "time_range",
                        "domain_filter",
                        "search_type"
                    ]);
                }
                if kind == "webFetch" {
                    row["params"] = json!(["url", "format", "max_characters"]);
                }
            } else {
                row["object"] = json!("model");
                if matches!(kind, "webSearch" | "webFetch") {
                    row["kind"] = json!(kind);
                }
            }
            if caps.as_object().is_some_and(|o| !o.is_empty()) {
                row["capabilities"] = caps;
            }
            if !self.info && matches!(kind, "llm" | "imageToText" | "embedding") {
                add_limits(&mut row);
            }
            self.rows.push(row);
        }
    }
}

fn default_kind(provider: &str, model: &str) -> &'static str {
    if provider.starts_with("embedding-") || model.contains("embed") {
        "embedding"
    } else {
        "llm"
    }
}

#[derive(Default)]
struct ComboMeta {
    retired: bool,
    listed: bool,
    limits: [Option<u64>; 3],
}

// Resolve token floors independently of account eligibility. An unknown member
// precludes claiming a safe minimum. A cycle or missing route can never prove
// that every member is retired.
struct GroupIndex<'a> {
    combos: HashMap<&'a str, &'a Value>,
    aliases: &'a Value,
    lookup: HashMap<&'a str, &'a Value>,
    now: i64,
}
impl GroupIndex<'_> {
    fn meta(&self, name_or_id: &str, kind: &str, budget: &mut usize, depth: usize) -> ComboMeta {
        if depth > 24 || *budget == 0 {
            return ComboMeta::default();
        }
        *budget -= 1;
        if let Some(group) = self.combos.get(name_or_id) {
            let members = if group.is_array() {
                values(group)
            } else {
                values(&group["models"])
            };
            let mut out = ComboMeta {
                retired: !members.is_empty(),
                listed: false,
                limits: [Some(u64::MAX); 3],
            };
            for member in members {
                let child = self.meta(
                    &route_name(member),
                    name(&group["kind"]).unwrap_or(kind),
                    budget,
                    depth + 1,
                );
                out.retired &= child.retired;
                out.listed |= child.listed;
                for (out, member) in out.limits.iter_mut().zip(child.limits) {
                    *out = out.zip(member).map(|(a, b)| a.min(b));
                }
                if *budget == 0 {
                    return ComboMeta::default();
                }
            }
            for (i, (internal, public)) in LIMITS.iter().enumerate() {
                let declared = group[*internal]
                    .as_u64()
                    .or_else(|| group[*public].as_u64())
                    .filter(|v| *v > 0);
                out.limits[i] = declared.or(out.limits[i].filter(|v| *v < u64::MAX));
            }
            return out;
        }
        if let Some(alias) = self.aliases.get(name_or_id) {
            return self.meta(&route_name(alias), kind, budget, depth + 1);
        }
        let resolved = name_or_id
            .split_once('/')
            .and_then(|(k, id)| Some((catalog().get(k)?, id)));
        let row = self.lookup.get(name_or_id).copied().or_else(|| {
            let (p, id) = resolved?;
            let key = p.public_model_id(id, true);
            self.lookup.get(key.as_str()).copied()
        });
        if resolved.is_some_and(|(p, id)| p.is_retired_at(id, kind, self.now)) {
            return ComboMeta {
                retired: true,
                ..Default::default()
            };
        }
        let model = resolved.and_then(|(p, id)| p.model(id));
        ComboMeta {
            retired: false,
            listed: row.is_some(),
            limits: LIMITS.map(|(internal, public)| {
                row.and_then(|r| r[public].as_u64())
                    .or_else(|| model.and_then(|m| m.capabilities[internal].as_u64()))
                    .filter(|v| *v > 0)
            }),
        }
    }
}

fn route_name(member: &Value) -> String {
    if let (Some(p), Some(m)) = (name(&member["provider"]), name(&member["model"])) {
        return format!("{p}/{m}");
    }
    name(member)
        .or_else(|| name(&member["fullModel"]))
        .or_else(|| name(&member["model"]))
        .or_else(|| name(&member["id"]))
        .unwrap_or("")
        .to_owned()
}

fn discover(config: &Value, filter: &str, lookup: Option<&str>, info: bool) -> Vec<Value> {
    let now = chrono::Utc::now().timestamp_millis();
    let groups: Vec<_> = match &config["combos"] {
        Value::Object(map) => map.iter().map(|(k, v)| (k.as_str(), v)).collect(),
        others => values(others)
            .iter()
            .filter_map(|v| Some((name(&v["name"])?, v)))
            .collect(),
    };
    let is_combo = lookup.is_some_and(|id| !info && groups.iter().any(|(k, _)| *k == id));
    let mut view = Discovery {
        config,
        filter,
        lookup: lookup.filter(|_| !is_combo),
        info,
        now,
        seen: HashSet::new(),
        rows: Vec::new(),
    };
    let strict = config["configuredProfilesOnly"] == true;
    let conns = values(&config["connections"]);
    let mut active = HashSet::new();
    for conn in conns {
        let Some(id) = name(&conn["provider"]).map(provider_id) else {
            continue;
        };
        if conn["isActive"] == false
            || conn["isActive"] == 0
            || conn["active"] == false
            || strict && name(&conn["id"]).is_none()
        {
            continue;
        }
        active.insert(id);
        view.provider(id, conn, true);
    }
    for p in &catalog().providers {
        if !strict && (conns.is_empty() || p.no_auth) && active.insert(&p.id) {
            view.provider(&p.id, &Value::Null, !conns.is_empty());
        }
    }
    if !strict && conns.is_empty() {
        for row in values(&config["customModels"]) {
            if let Some(provider) = name(&row["providerAlias"]).map(provider_id) {
                if active.insert(provider) {
                    view.provider(provider, &Value::Null, false);
                }
            }
        }
    }
    if info {
        return view.rows;
    }
    if groups.is_empty() {
        return view.rows;
    }
    let combos = groups.iter().copied().collect();
    let by_id = view
        .rows
        .iter()
        .filter_map(|v| Some((name(&v["id"])?, v)))
        .collect();
    let index = GroupIndex {
        combos,
        aliases: &config["aliases"],
        lookup: by_id,
        now,
    };
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for (id, row) in groups {
        let kind = name(&row["kind"]).unwrap_or("llm");
        if lookup.is_some_and(|val| val != id)
            || !(filter == "*"
                || filter == kind
                || filter == "image-to-text" && kind == "imageToText"
                || filter == "web" && matches!(kind, "webFetch" | "webSearch"))
        {
            continue;
        }
        let meta = index.meta(id, kind, &mut 512, 0);
        if meta.retired || (strict && !meta.listed) || !seen.insert(id) {
            continue;
        }
        let mut entry = json!({"id":id,"object":"model","owned_by":"combo"});
        if matches!(kind, "webFetch" | "webSearch") {
            entry["kind"] = kind.into();
        }
        if kind == "llm" {
            for ((_, field), n) in LIMITS.iter().zip(meta.limits) {
                if let Some(n) = n {
                    entry[*field] = n.into();
                }
            }
        }
        result.push(entry);
    }
    if is_combo {
        return result;
    }
    result.extend(
        view.rows
            .into_iter()
            .filter(|v| !seen.contains(v["id"].as_str().unwrap_or(""))),
    );
    result
}

fn gemini(lookup: Option<&str>, config: &Value) -> Response {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let now = chrono::Utc::now().timestamp_millis();
    if config["configuredProfilesOnly"] == true {
        for item in discover(config, "gemini", None, false) {
            let Some(full) = name(&item["id"]) else {
                continue;
            };
            let Some((prefix, m)) = full.split_once('/') else {
                continue;
            };
            let p = catalog().get(prefix);
            let label = p.and_then(|p| p.model(m)).map_or(m, |r| r.name.as_str());
            let is_gemini = p.is_some_and(|p| p.id == "gemini");
            for id in std::iter::once(full).chain(is_gemini.then_some(m)) {
                if lookup.is_some_and(|q| q != id) || !seen.insert(id.to_owned()) {
                    continue;
                }
                let mut row = json!({"name":format!("models/{id}"),"displayName":label,"description":format!("{prefix} model: {label}"),"supportedGenerationMethods":["generateContent","streamGenerateContent"]});
                for (src, dst) in [
                    ("maxInput", "inputTokenLimit"),
                    ("maxOutput", "outputTokenLimit"),
                ] {
                    if let Some(n) = item["capabilities"][src].as_u64().filter(|&n| n > 0) {
                        row[dst] = n.into();
                    }
                }
                if lookup.is_some() {
                    return Json(row).into_response();
                }
                result.push(row);
            }
        }
    } else {
        for p in &catalog().providers {
            let is_gemini = p.id == "gemini";
            for m in p.public_models_at(now) {
                if m.kind != "llm" && !(is_gemini && matches!(m.kind.as_str(), "image" | "tts")) {
                    continue;
                }
                let full = format!("{}/{}", p.alias, m.id);
                for id in std::iter::once(full.as_str()).chain(is_gemini.then_some(m.id.as_str())) {
                    if lookup.is_some_and(|q| q != id) || !seen.insert(id.to_owned()) {
                        continue;
                    }
                    let label = if is_gemini {
                        "Gemini"
                    } else {
                        p.alias.as_str()
                    };
                    let mut row = json!({"name":format!("models/{id}"),"displayName":m.name,"description":format!("{label} model: {}",m.name),"supportedGenerationMethods":["generateContent","streamGenerateContent"]});
                    for (field, key) in [
                        ("maxInput", "inputTokenLimit"),
                        ("maxOutput", "outputTokenLimit"),
                    ] {
                        if let Some(n) = m.capabilities[field].as_u64().filter(|&n| n > 0) {
                            row[key] = n.into();
                        }
                    }
                    if lookup.is_some() {
                        return Json(row).into_response();
                    }
                    result.push(row);
                }
            }
        }
    }
    if lookup.is_some() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error":{"code":404,"message":"Model not found","status":"NOT_FOUND"}})),
        )
            .into_response();
    }
    Json(json!({"models":result})).into_response()
}

fn decoded(identifier: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(identifier.len());
    let mut it = identifier.bytes();
    while let Some(b) = it.next() {
        bytes.push(if b == b'%' {
            ((it.next()? as char).to_digit(16)? * 16 + (it.next()? as char).to_digit(16)?) as u8
        } else {
            b
        });
    }
    String::from_utf8(bytes).ok()
}

fn query_arg(query: &str, key: &str) -> Option<String> {
    query
        .split('&')
        .filter_map(|s| s.split_once('='))
        .find(|(k, _)| *k == key)
        .and_then(|(_, v)| decoded(&v.replace('+', " ")))
        .filter(|s| !s.is_empty())
}

fn models(path: &str, query: &str, cfg: &Value) -> Response {
    let slug = path.strip_prefix("/api/v1/models/").unwrap_or("");
    let info = slug == "info";
    let filter = match slug {
        "" => "llm".to_owned(),
        "image" | "tts" | "stt" | "embedding" | "video" | "music" | "image-to-text" | "web" => {
            slug.to_owned()
        }
        "info" => query_arg(query, "kind").unwrap_or_else(|| "*".into()),
        _ => "*".to_owned(),
    };
    if !info && filter != "*" {
        let data = discover(cfg, &filter, None, false);
        return Json(json!({"object":"list","data":data})).into_response();
    }
    let id = if info {
        query_arg(query, "id")
    } else {
        decoded(slug)
    };
    let Some(id) = id else {
        return failure(
            400,
            "missing_model_id",
            "Missing required query param: id (e.g. ?id=openai/dall-e-3)",
        );
    };
    let mut data = discover(cfg, &filter, Some(&id), info);
    if data.is_empty() && !info && slug != id {
        data = discover(cfg, &filter, Some(slug), false);
    }
    match data.into_iter().next(){
        Some(row)=>Json(row).into_response(),
        None=>failure(404,"model_not_found","The requested model is not advertised. Select a model from /v1/models or check your custom declaration.")
    }
}

/// Accept either the canonical /api path or the public shortcut, with a query
/// string when present. Unhandled paths remain owned by the dispatch layer.
pub fn local(path: &str, method: &str, config: &Value) -> Option<Response> {
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let path = paths::canonical(path);
    let mut r = if method == "OPTIONS"
        && paths::lookup(&path).is_some_and(|route| route.methods.iter().any(|m| m == "OPTIONS"))
    {
        StatusCode::OK.into_response()
    } else if method != "GET" && method != "HEAD" {
        return None;
    } else if path == "/api/tags" {
        Json(&paths::TABLE.ollama).into_response()
    } else if path == "/api/v1" || paths::under(&path, "/api/v1/models") {
        models(&path, query, config)
    } else if path == "/api/v1beta/models" {
        gemini(None, config)
    } else {
        let id = path.strip_prefix("/api/v1beta/models/")?;
        gemini(Some(&decoded(id).unwrap_or_default()), config)
    };
    cors(r.headers_mut());
    if method == "HEAD" {
        *r.body_mut() = axum::body::Body::empty();
    }
    Some(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimator_counts_utf16_and_supported_blocks_only() {
        assert_eq!(count_tokens(&json!({}))["input_tokens"], 0);
        assert_eq!(
            count_tokens(&json!({"messages":[{"content":"😀😀a"}]}))["input_tokens"],
            2
        );
        // 2 system units, tool key + bool 5, text 1, tool name and input 4,
        // result 2, thinking 3, unknown text 1 = 18.
        let body = json!({"system":"hi","tools":[{"k":true}],"model":"ignored","messages":[
            {"role":"ignored","content":[{"type":"text","text":"a","meta":"ignored"},
            {"type":"tool_use","name":"go","input":{"x":1},"id":"ignored"},
            {"type":"tool_result","content":"ok","tool_use_id":"ignored"},
            {"type":"thinking","thinking":"abc","signature":"ignored"},"x"]}]});
        assert_eq!(count_tokens(&body), json!({"input_tokens":5}));
        assert_eq!(chars(&json!([1.0, -0.0, 1e-7, 1e21])), 11);
    }

    #[test]
    fn burst_and_minute_expire_independently_and_denials_are_free() {
        let r = RateLimiter::new(2, 1);
        let t = Instant::now();
        assert_eq!(r.check_at("key", t).unwrap()["x-ratelimit-remaining"], "1");
        let burst = r.check_at("key", t).unwrap_err();
        assert_eq!(burst.status(), 429);
        assert_eq!(burst.headers()["retry-after"], "1");
        assert_eq!(burst.headers()["x-ratelimit-remaining"], "1");
        assert!(r.check_at("other", t).is_ok());
        assert!(r.check_at("key", t + SECOND).is_ok());
        let denied = r.check_at("key", t + SECOND).unwrap_err();
        assert_eq!(denied.headers()["retry-after"], "59");
        assert!(r.check_at("key", t + MINUTE).is_ok());
    }

    #[test]
    fn overflow_shares_budget_without_evicting_active_keys() {
        let r = RateLimiter::new(1, 1);
        let t = Instant::now();
        for n in 0..MAX_KEYS {
            assert!(r.check_at(&n.to_string(), t).is_ok());
        }
        assert!(r.check_at("overflow", t).is_ok());
        assert!(r.check_at("another", t).is_err());
        assert!(r.check_at("0", t).is_err());
        assert_eq!(r.counters.lock().unwrap().windows.len(), MAX_KEYS);
        assert!(r.check_at("another", t + MINUTE).is_ok());
    }

    async fn read(url: &str, cfg: &Value, status: u16) -> Value {
        let r = local(url, "GET", cfg).unwrap();
        assert_eq!(r.status().as_u16(), status, "{url}");
        assert_eq!(r.headers()["access-control-allow-origin"], "*");
        let bytes = axum::body::to_bytes(r.into_body(), 32 * 1024 * 1024)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn config() -> Value {
        json!({
            "connections":[
                {"provider":"custom-openai","id":"private-id","apiKey":"private-token","url":"https://private-host",
                    "models":["org/a","org/b","disabled","hidden",{"id":"v","kind":"video","key_env":"private-name","caps":{"vision":true,"token":"private-secret"}}]},
                {"provider":"deepseek","isActive":false},
                {"provider":"codex","providerSpecificData":{"enabledModels":["cx/gpt-6-astra"]}}
            ],
            "nodes":[{"id":"custom-openai","prefix":"lab"}],
            "customModels":[
                {"id":"org/a","providerAlias":"lab","caps":{"vision":true,"contextWindow":500,"maxInput":420,"maxOutput":80}},
                {"id":"org/b","providerAlias":"lab","caps":{"contextWindow":400,"maxInput":360,"maxOutput":40}},
                {"id":"hidden","providerAlias":"lab","caps":{"unlisted":true}}
            ],
            "disabledModels":{"lab":["disabled"]},
            "aliases":{"quick":"lab/org/a","new":"lab/new"},
            "combos":[{"name":"best","models":["nested","quick"]},{"name":"nested","models":["lab/org/b"]}]
        })
    }
    #[tokio::test]
    async fn list_projects_public_metadata_and_nested_combo_limits() {
        let cfg = config();
        let data = read("/v1", &cfg, 200).await;
        assert!(!data.to_string().contains("private-"));
        assert_eq!(data["data"][0]["id"], "best");
        assert_eq!(data["data"][0]["context_length"], 400);
        assert_eq!(data["data"][0]["max_completion_tokens"], 40);
        let ids: Vec<_> = values(&data["data"])
            .iter()
            .filter_map(|r| name(&r["id"]))
            .collect();
        for id in ["lab/new", "lab/org/a", "lab/org/b", "cx/gpt-6-astra"] {
            assert!(ids.contains(&id), "{id}");
        }
        for id in ["lab/disabled", "lab/hidden", "lab/v", "ds/deepseek-flash"] {
            assert!(!ids.contains(&id), "{id}");
        }
        assert_eq!(data, read("/api/v1/models", &cfg, 200).await);
        let video = read("/v1/models/video", &cfg, 200).await;
        assert!(!video.to_string().contains("private-"));
        assert!(values(&video["data"]).iter().any(|v| v["id"] == "lab/v"));
        let vision = read("/v1/models/image-to-text", &cfg, 200).await;
        assert!(values(&vision["data"])
            .iter()
            .any(|v| v["id"] == "lab/org/a"));
        assert!(!values(&vision["data"])
            .iter()
            .any(|v| v["id"] == "lab/org/b"));
    }
    #[tokio::test]
    async fn lookup_handles_nested_ids_errors_and_explicit_kind() {
        let cfg = config();
        let row = read("/v1/v1/models/lab%2Forg%2Fa", &cfg, 200).await;
        assert_eq!(row["max_input_tokens"], 420);
        assert_eq!(
            read("/v1/models/best", &cfg, 200).await["context_length"],
            400
        );
        assert_eq!(
            read("/v1/models/lab/hidden", &cfg, 404).await["error"]["code"],
            "model_not_found"
        );
        assert_eq!(
            read("/api/v1/models/info", &cfg, 400).await["error"]["code"],
            "missing_model_id"
        );
        let info = read("/api/v1/models/info?id=lab%2Fv&kind=video", &cfg, 200).await;
        assert_eq!(info["kind"], "video");
        assert_eq!(info["endpoint"], "/v1/videos/generations");
        assert!(!info.to_string().contains("private-"));
    }
    #[tokio::test]
    async fn beta_uses_static_catalog_and_google_protocol() {
        let m = catalog()
            .get("gemini")
            .unwrap()
            .public_models()
            .find(|m| m.kind == "llm")
            .unwrap();
        let path = format!("/v1beta/models/{}", m.id);
        let info = read(&path, &json!({}), 200).await;
        assert_eq!(info["displayName"], m.name);
        assert_eq!(info["name"], format!("models/{}", m.id));
        assert_eq!(
            info["supportedGenerationMethods"][1],
            "streamGenerateContent"
        );
        assert_eq!(
            read("/v1beta/models/no-such-model", &json!({}), 404).await["error"]["status"],
            "NOT_FOUND"
        );
        assert_eq!(
            read("/api/tags", &json!({}), 200).await,
            paths::TABLE.ollama
        );
    }

    #[test]
    fn routing_methods_and_cors_do_not_consume_inference() {
        assert!(local("/v1beta/models/demo:generateContent", "POST", &Value::Null).is_none());
        assert!(local("/v1/chat/completions", "POST", &Value::Null).is_none());
        let preflight = local("/v1/chat/completions", "OPTIONS", &Value::Null).unwrap();
        let allow = preflight.headers()["access-control-allow-headers"]
            .to_str()
            .unwrap();
        assert!(allow.contains("X-Connection-Id") && !allow.contains('*'));
    }

    #[tokio::test]
    async fn strict_discovery_only_exposes_enabled_protocol_and_model_pairs() {
        let mut cfg = json!({"configuredProfilesOnly":true,"connections":[],
            "combos":{"visible":["alias"],"absent":["openai/disabled"]},
            "aliases":{"alias":"lab/org/a","forbidden":"lab/hidden"}});
        assert_eq!(read("/v1/models", &cfg, 200).await["data"], json!([]));
        cfg["connections"] = json!([
            {"id":"a","provider":"lab","format":"openai","models":["org/a"]},
            {"id":"b","provider":"lab","format":"openai","models":["other"],"isActive":false},
            {"id":"c","provider":"test","format":"gemini","models":["m"]},
            {"id":"d","provider":"test-voice","format":"tts","models":["voice"]}]);
        let rows = read("/v1/models", &cfg, 200).await;
        let ids = values(&rows["data"])
            .iter()
            .filter_map(|row| name(&row["id"]))
            .collect::<Vec<_>>();
        assert_eq!(ids, ["visible", "lab/org/a", "test/m"]);
        assert_eq!(
            read("/v1/models/tts", &cfg, 200).await["data"][0]["id"],
            "test-voice/voice"
        );
        let google = read("/v1beta/models", &cfg, 200).await;
        assert_eq!(values(&google["models"]).len(), 1);
        assert_eq!(google["models"][0]["name"], "models/test/m");
        read("/v1beta/models/lab/org/a", &cfg, 404).await;
        read("/v1/models/lab/hidden", &cfg, 404).await;
        read("/v1/models/openai/disabled", &cfg, 404).await;
        read("/v1/models/absent", &cfg, 404).await;
    }
}
