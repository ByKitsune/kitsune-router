//! Provider metadata generated offline by tools/export_providers.mjs.
//! The catalog contains no account settings. Resolve credentials, configured
//! endpoint overrides and any custom model prefix at the connection boundary.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::OnceLock};

#[derive(Debug, Deserialize, Serialize)]
#[serde(try_from = "CatalogFile")]
pub struct Catalog {
    pub providers: Vec<Provider>,
    #[serde(skip)]
    by_identity: BTreeMap<String, usize>,
}

#[derive(Deserialize)]
struct CatalogFile {
    providers: Vec<Provider>,
}

impl TryFrom<CatalogFile> for Catalog {
    type Error = String;

    fn try_from(file: CatalogFile) -> Result<Self, Self::Error> {
        let mut by_identity = BTreeMap::new();
        for (i, p) in file.providers.iter().enumerate() {
            for key in p.identities() {
                if by_identity.insert(key.to_owned(), i).is_some() {
                    return Err(format!("duplicate identity {key}"));
                }
            }
        }
        Ok(Self {
            providers: file.providers,
            by_identity,
        })
    }
}

pub fn catalog() -> &'static Catalog {
    static INSTANCE: OnceLock<Catalog> = OnceLock::new();
    INSTANCE.get_or_init(|| {
        serde_json::from_str(include_str!("../catalog/providers.json"))
            .expect("embedded provider catalog must match its schema")
    })
}

impl Catalog {
    /// Preserve case and opaque custom names. Never canonicalize a wire model ID.
    pub fn get(&self, id_or_alias: &str) -> Option<&Provider> {
        self.by_identity
            .get(id_or_alias)
            .map(|i| &self.providers[*i])
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Provider {
    pub id: String,
    /// Storage key, distinct from the dashboard prefix on e.g. DeepSeek.
    pub alias: String,
    pub ui_alias: String,
    pub aliases: Vec<String>,
    pub route_aliases: Vec<String>,
    pub name: String,
    pub category: String,
    pub hidden: bool,
    pub auth: String,
    pub auth_modes: Vec<String>,
    pub no_auth: bool,
    pub credential_fallback: Option<String>,
    pub service_kinds: Vec<String>,
    pub hidden_kinds: Vec<String>,
    pub passthrough_models: bool,
    pub usage: bool,
    pub usage_apikey: bool,
    pub transport: Option<Endpoint>,
    pub transports: Vec<Endpoint>,
    #[serde(default)]
    pub executor_transports: Vec<Endpoint>,
    pub media: BTreeMap<String, Endpoint>,
    pub models_url: Option<String>,
    pub validate_url: Option<String>,
    pub search_model: Option<String>,
    pub models: Vec<Model>,
    pub tts_models: Vec<TtsModel>,
    pub retirements: Vec<Retirement>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Endpoint {
    pub base_url: String,
    pub format: String,
    pub method: String,
    pub headers: BTreeMap<String, String>,
    pub auth_header: String,
    pub auth_scheme: String,
    pub force_stream: bool,
    #[serde(default)]
    pub url_suffix: String,
    #[serde(default)]
    pub chat_path: String,
    #[serde(default)]
    pub base_urls: Vec<String>,
    #[serde(default)]
    pub model_ids: Vec<String>,
    #[serde(default)]
    pub model_urls: BTreeMap<String, String>,
    #[serde(default)]
    pub regions: BTreeMap<String, String>,
    pub default_region: Option<String>,
    #[serde(default)]
    pub honor_client_stream_for: Vec<String>,
    #[serde(default)]
    pub auth_hooks: Vec<String>,
    pub poll_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub capabilities: Value,
    pub deprecated: bool,
    pub deprecation_date: Option<String>,
    pub route_available: bool,
    pub upstream_model_id: Option<String>,
    pub target_format: Option<String>,
    #[serde(default)]
    pub supported_formats: Vec<String>,
    pub quota_family: String,
    #[serde(default)]
    pub strip: Vec<String>,
    #[serde(default)]
    pub resolve_thinking_tier: bool,
    #[serde(default)]
    pub params: Vec<String>,
    pub param_options: Option<Value>,
    pub dimensions: Option<u32>,
    #[serde(default)]
    pub media_capabilities: Vec<String>,
    #[serde(default)]
    pub catalog_fallback: bool,
    #[serde(default)]
    pub image_gen: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TtsModel {
    pub id: String,
    pub name: String,
    pub voices: Vec<Voice>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Voice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Retirement {
    pub model: String,
    pub kind: String,
    pub effective_at_ms: i64,
    pub date: String,
    pub source: String,
}

fn strip_context(model: &str) -> &str {
    let model = model.trim();
    model
        .strip_suffix("[1m]")
        .or_else(|| model.strip_suffix("[1M]"))
        .unwrap_or(model)
}

/// Preserve the suffix for the thinking translator. A client may put the
/// context annotation either before or after its effort suffix.
fn split_model(model: &str) -> (&str, &str) {
    let model = strip_context(model).trim();
    if let Some((base, level)) = model.strip_suffix(')').and_then(|id| id.rsplit_once('(')) {
        if !level.is_empty() && !level.contains(')') {
            return (strip_context(base), &model[base.len()..]);
        }
    }
    (model, "")
}

// Match non-overlapping digit-separator-digit triples, as in v1's global regexp.
fn version_variant(id: &str, from: u8, to: char) -> Option<String> {
    let mut rest = id;
    let mut out = String::new();
    while let Some(i) = rest
        .as_bytes()
        .windows(3)
        .position(|v| v[0].is_ascii_digit() && v[1] == from && v[2].is_ascii_digit())
    {
        out.push_str(&rest[..i + 1]);
        out.push(to);
        out.push_str(&rest[i + 2..i + 3]);
        rest = &rest[i + 3..];
    }
    if out.is_empty() {
        return None;
    }
    out.push_str(rest);
    Some(out)
}

fn includes(values: &[String], value: &str) -> bool {
    values.iter().any(|v| v == value)
}

impl Provider {
    pub fn identities(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.id.as_str()).chain(self.aliases.iter().map(String::as_str))
    }

    pub fn public_model_id(&self, id: &str, configured: bool) -> String {
        let prefix = if configured {
            &self.ui_alias
        } else if self.transport.is_some() {
            &self.alias
        } else {
            &self.id
        };
        format!("{prefix}/{id}")
    }

    fn declaration(&self, id: &str, kind: Option<&str>) -> Option<&Model> {
        let find = |key: &str| {
            self.models
                .iter()
                .find(|m| m.id == key && kind.is_none_or(|k| m.kind == k))
        };
        find(id)
            .or_else(|| version_variant(id, b'-', '.').as_deref().and_then(find))
            .or_else(|| version_variant(id, b'.', '-').as_deref().and_then(find))
    }

    pub fn model(&self, model: &str) -> Option<&Model> {
        self.declaration(split_model(model).0, None)
    }

    pub fn model_with_kind(&self, model: &str, kind: &str) -> Option<&Model> {
        self.declaration(split_model(model).0, Some(kind))
    }

    pub fn upstream_model(&self, model: &str) -> String {
        self.upstream_model_with_effort(model, None)
    }

    /// Resolve a single declared rewrite. Some destinations are also public
    /// names, so recursively following rewrites would change their semantics.
    pub fn upstream_model_with_effort(&self, model: &str, effort: Option<&str>) -> String {
        let (base, suffix) = split_model(model);
        let Some(mut found) = self.declaration(base, None) else {
            let wire = if self.id == "codex" {
                base.strip_suffix("-review").unwrap_or(base)
            } else {
                base
            };
            return format!("{wire}{suffix}");
        };
        if found.resolve_thinking_tier {
            let tier = if suffix.is_empty() {
                effort.unwrap_or("")
            } else {
                &suffix[1..suffix.len() - 1]
            };
            if !tier.is_empty() {
                let tier_id = format!("{}-{}", found.id, tier.trim().to_ascii_lowercase());
                if let Some(entry) = self.models.iter().find(|m| m.id == tier_id) {
                    found = entry;
                }
            }
        }
        let (wire, preset) = split_model(found.upstream_model_id.as_deref().unwrap_or(&found.id));
        format!("{wire}{}", if suffix.is_empty() { preset } else { suffix })
    }

    /// Disable all aliases targeting one wire ID. Codex review-only blocks
    /// leave the ordinary model available. The inverse blocks both.
    pub fn is_disabled(&self, model: &str, ids: &[String]) -> bool {
        let route = split_model(model).0;
        if route.is_empty() || ids.is_empty() {
            return false;
        }
        let review = |id: &str| {
            self.id == "codex"
                && (id.ends_with("-review")
                    || self.model(id).is_some_and(|m| m.quota_family == "review"))
        };
        let wire = self.upstream_model(route);
        let selected_review = review(route);
        ids.iter().filter(|s| !s.trim().is_empty()).any(|id| {
            let disabled = split_model(id).0;
            disabled == route
                || ((selected_review || !review(disabled))
                    && split_model(&self.upstream_model(disabled)).0 == split_model(&wire).0)
        })
    }

    pub fn retirement(&self, model: &str, kind: &str) -> Option<&Retirement> {
        if self.retirements.is_empty() {
            return None;
        }
        let kind = if kind == "imageToText" { "llm" } else { kind };
        let (base, suffix) = split_model(model);
        // Lifecycle allows only known effort annotations. Opaque hosted IDs
        // with other parenthesized suffixes are independent models.
        let base = if !suffix.is_empty() && !known_level(&suffix[1..suffix.len() - 1]) {
            strip_context(model)
        } else {
            base
        };
        let row = self.declaration(base, None);
        let declared = row.map_or(base, |m| m.id.as_str());
        let upstream = row
            .and_then(|m| m.upstream_model_id.as_deref())
            .unwrap_or(declared);
        [model, base, declared, split_model(upstream).0]
            .into_iter()
            .find_map(|name| {
                self.retirements
                    .iter()
                    .find(|r| r.model == name && (kind.is_empty() || r.kind == kind))
            })
    }

    pub fn is_retired_at(&self, model: &str, kind: &str, now_ms: i64) -> bool {
        self.retirement(model, kind)
            .is_some_and(|r| now_ms >= r.effective_at_ms)
    }

    pub fn is_retired(&self, model: &str, kind: &str) -> bool {
        self.is_retired_at(model, kind, chrono::Utc::now().timestamp_millis())
    }

    pub fn public_models_at(&self, now_ms: i64) -> impl Iterator<Item = &Model> {
        self.models.iter().filter(move |m| {
            m.route_available && !m.deprecated && !self.is_retired_at(&m.id, &m.kind, now_ms)
        })
    }

    pub fn public_models(&self) -> impl Iterator<Item = &Model> {
        self.public_models_at(chrono::Utc::now().timestamp_millis())
    }

    pub fn endpoint(&self, source_format: &str, model: &str) -> Option<&Endpoint> {
        self.endpoint_for_request(source_format, model, false, false)
    }

    /// Select wire format and transport together. Model-specific transports
    /// take precedence over the default for the same protocol.
    pub fn endpoint_for_request(
        &self,
        source_format: &str,
        model: &str,
        requires_responses: bool,
        has_tools: bool,
    ) -> Option<&Endpoint> {
        let base = split_model(model).0;
        if self.id == "opencode" {
            return self
                .executor_transports
                .iter()
                .find(|t| includes(&t.model_ids, base))
                .or_else(|| {
                    let format = if base.to_ascii_lowercase().contains("muse") {
                        "openai-responses"
                    } else {
                        "openai"
                    };
                    self.executor_transports
                        .iter()
                        .find(|t| t.format == format && t.model_ids.is_empty())
                });
        }
        let matching = |format: &str| {
            self.transports
                .iter()
                .find(|t| t.format == format && includes(&t.model_ids, base))
                .or_else(|| {
                    self.transports
                        .iter()
                        .find(|t| t.format == format && t.model_ids.is_empty())
                })
        };
        let row = self.model(base);
        let astra_tools = has_tools
            && self.id == "openai"
            && source_format == "openai"
            && base == "gpt-6.3-astra";
        let native = if requires_responses || astra_tools {
            matching("openai-responses")
        } else if row.is_none_or(|m| {
            m.supported_formats.is_empty() || includes(&m.supported_formats, source_format)
        }) {
            matching(source_format)
        } else {
            None
        };
        native
            .or_else(|| {
                row.and_then(|m| m.target_format.as_deref())
                    .and_then(matching)
            })
            .or(self.transport.as_ref())
    }
}

fn known_level(level: &str) -> bool {
    matches!(
        level.to_ascii_lowercase().as_str(),
        "none"
            | "off"
            | "auto"
            | "thinking"
            | "on"
            | "ultra"
            | "minimal"
            | "low"
            | "medium"
            | "high"
            | "xhigh"
            | "max"
    ) || (!level.is_empty() && level.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn provider(token: &str) -> &'static Provider {
        catalog().get(token).unwrap()
    }

    #[test]
    fn every_identity_resolves_to_exactly_one_provider() {
        let entries = &catalog().providers;
        assert_eq!(entries.len(), 123);
        assert_eq!(entries.iter().filter(|p| p.hidden).count(), 11);
        let mut identities = BTreeSet::new();
        for p in entries {
            assert!(!p.name.is_empty() && !p.category.is_empty());
            assert!(!p.service_kinds.is_empty() && !p.auth_modes.is_empty());
            for token in p.identities() {
                assert!(identities.insert(token));
                assert_eq!(provider(token).id, p.id);
            }
        }
        assert_eq!(identities.len(), 201);
        assert_eq!(provider("mmf").id, "mmf");
        assert_eq!(provider("mimo-free").alias, "mmf");
        assert_eq!(provider("voyage").id, "voyage-ai");
        assert_eq!(provider("pplx-responses").id, provider("pa").id);
        assert!(catalog().get("CC").is_none());
        assert!(catalog().get("openai-compatible-custom").is_none());
    }

    #[test]
    fn every_model_has_a_public_id_and_resolves_to_the_exported_wire_name() {
        let mut total = 0;
        let mut rewrites = 0;
        let mut deprecated = 0;
        let mut advertised = 0;
        for p in &catalog().providers {
            let mut keys = BTreeSet::new();
            for m in &p.models {
                total += 1;
                rewrites += usize::from(m.upstream_model_id.is_some());
                deprecated += usize::from(m.deprecated);
                assert!(keys.insert((&m.id, &m.kind)), "{}/{}", p.id, m.id);
                assert!(std::ptr::eq(p.model_with_kind(&m.id, &m.kind).unwrap(), m));
                assert_eq!(
                    p.upstream_model(&m.id),
                    m.upstream_model_id.as_deref().unwrap_or(&m.id),
                    "{}/{}",
                    p.id,
                    m.id
                );
                assert_eq!(
                    p.public_model_id(&m.id, true),
                    format!("{}/{}", p.ui_alias, m.id)
                );
                assert!(p.is_disabled(&m.id, std::slice::from_ref(&m.id)));
            }
            advertised += p.public_models_at(0).count();
            for m in p.public_models_at(i64::MAX) {
                assert!(m.route_available && !m.deprecated);
                assert!(p.retirement(&m.id, &m.kind).is_none());
            }
        }
        assert_eq!(
            (total, rewrites, deprecated, advertised),
            (2982, 91, 195, 2776)
        );
        let ds = provider("ds");
        assert_eq!(
            ds.public_model_id("test/org/model", true),
            "ds/test/org/model"
        );
        assert_eq!(
            ds.public_model_id("test/org/model", false),
            "deepseek/test/org/model"
        );
        assert!(provider("gemini")
            .model_with_kind("gemini-2.5-pro", "stt")
            .is_some());
        assert!(provider("gemini")
            .model_with_kind("gemini-2.5-pro", "llm")
            .is_some());
    }

    #[test]
    fn every_retirement_honors_kind_and_exact_boundary() {
        let mut count = 0;
        for p in &catalog().providers {
            for r in &p.retirements {
                count += 1;
                assert!(!p.is_retired_at(&r.model, &r.kind, r.effective_at_ms - 1));
                assert!(p.is_retired_at(&r.model, &r.kind, r.effective_at_ms));
                assert!(p.is_retired_at(
                    &format!("{}(high)[1M]", r.model),
                    &r.kind,
                    r.effective_at_ms
                ));
                assert!(!p.is_retired_at(&r.model, "unknown", i64::MAX));
            }
        }
        assert_eq!(count, 120);
        assert!(provider("openai").is_retired_at("gpt-4", "imageToText", i64::MAX));
        assert!(!provider("openai").is_retired_at("gpt-4", "image", i64::MAX));
    }

    #[test]
    fn model_markers_and_effort_preserve_only_declared_rewrites() {
        assert_eq!(
            provider("cc").upstream_model("claude-opus-5.5[1m]"),
            "claude-opus-5-5"
        );
        assert_eq!(
            provider("cc").upstream_model("claude-opus-5.5[1M](max)"),
            "claude-opus-5-5(max)"
        );
        assert_eq!(
            provider("ds").upstream_model("deepseek-v4-1-flash"),
            "deepseek-flash"
        );
        assert_eq!(
            provider("bb").upstream_model("gpt-5.4"),
            "blackboxai/openai/gpt-5.4"
        );
        assert_eq!(
            provider("ag").upstream_model("gemini-3.8-flash"),
            "gemini-3.8-flash-medium(medium)"
        );
        assert_eq!(
            provider("ag").upstream_model_with_effort("gemini-3.8-flash", Some("high")),
            "gemini-3.8-flash-high(high)"
        );
        assert_eq!(
            provider("ag").upstream_model_with_effort("gemini-3.8-flash(low)", Some("high")),
            "gemini-3.8-flash-low(low)"
        );
        assert_eq!(
            provider("ag").upstream_model("gemini-3.8-flash(custom)"),
            "gemini-3.8-flash-medium(custom)"
        );
        assert_eq!(
            provider("cx").upstream_model("future-review(max)"),
            "future(max)"
        );
        assert_eq!(
            provider("cx").upstream_model("codex-auto-review"),
            "codex-auto-review"
        );
        assert_eq!(
            provider("openai").upstream_model("組織/id-v3-9-review"),
            "組織/id-v3-9-review"
        );
    }

    #[test]
    fn disabled_routes_follow_wire_identity_and_codex_review_scope() {
        let cx = provider("cx");
        assert!(cx.is_disabled("gpt-5.4-review(max)[1m]", &["gpt-5.4".into()]));
        assert!(!cx.is_disabled("gpt-5.4", &["gpt-5.4-review".into()]));
        assert!(cx.is_disabled("gpt-5.4-review", &["gpt-5.4-review".into()]));
        assert!(!cx.is_disabled("gpt-5.4", &["  ".into()]));
        assert!(provider("ds").is_disabled("deepseek-v4.1-flash", &["deepseek-v4-flash".into()]));
        assert!(provider("cc").is_disabled("claude-opus-5-5", &["claude-opus-5.5[1m]".into()]));
    }

    #[test]
    fn every_registered_endpoint_is_account_independent() {
        let mut counts = (0, 0, 0);
        for p in &catalog().providers {
            counts.0 += usize::from(p.transport.is_some());
            counts.1 += p.transports.len();
            counts.2 += p.media.len();
            for t in p
                .transport
                .iter()
                .chain(&p.transports)
                .chain(&p.executor_transports)
                .chain(p.media.values())
            {
                assert!(matches!(t.method.as_str(), "GET" | "POST"));
                assert!(!t.format.is_empty() && !t.auth_scheme.is_empty());
                for (k, v) in &t.headers {
                    assert!(!matches!(
                        k.to_ascii_lowercase().as_str(),
                        "authorization"
                            | "proxy-authorization"
                            | "cookie"
                            | "x-api-key"
                            | "api-key"
                    ));
                    assert!(!v.contains(['\r', '\n']));
                }
            }
            for t in &p.transports {
                for id in &t.model_ids {
                    assert!(
                        std::ptr::eq(p.endpoint(&t.format, id).unwrap(), t),
                        "{}/{id}",
                        p.id
                    );
                }
            }
        }
        assert_eq!(counts, (85, 30, 86));
        let brave = &provider("brave").media["webSearch"];
        assert_eq!(brave.method, "GET");
        assert_eq!(brave.auth_header, "x-subscription-token");
        assert!(provider("brave").endpoint("openai", "test").is_none());
        assert_eq!(provider("anthropic").auth, "apikey");
        assert_eq!(provider("cc").auth, "oauth");
        assert_eq!(
            provider("cx").endpoint("openai", "gpt-5.4").unwrap().format,
            "openai-responses"
        );
        assert!(provider("cx").transport.as_ref().unwrap().force_stream);
    }

    #[test]
    fn source_format_and_model_specific_guards_select_wire_endpoint() {
        let api = provider("openai");
        let astra = "gpt-6.3-astra";
        assert_eq!(api.endpoint("openai", astra).unwrap().format, "openai");
        assert_eq!(
            api.endpoint_for_request("openai", astra, false, true)
                .unwrap()
                .format,
            "openai-responses"
        );
        assert_eq!(
            api.endpoint_for_request("openai", "gpt-5.4", true, false)
                .unwrap()
                .format,
            "openai-responses"
        );
        let ds = provider("ds");
        assert_eq!(
            ds.endpoint("claude", "deepseek-v4-pro")
                .unwrap()
                .auth_header,
            "x-api-key"
        );
        assert_eq!(
            ds.endpoint("openai", "deepseek-v4-pro")
                .unwrap()
                .auth_scheme,
            "bearer"
        );
        let go = provider("opencode-go");
        assert_eq!(go.endpoint("claude", "glm-5.3").unwrap().format, "openai");
        assert_eq!(
            go.endpoint("claude", "deepseek-v4-pro").unwrap().format,
            "claude"
        );
        assert_eq!(
            go.endpoint("openai", "gpt-6-luna").unwrap().format,
            "openai-responses"
        );
        let free = provider("oc");
        assert!(free
            .endpoint("openai", "muse-spark-1.3-contributor-free")
            .unwrap()
            .base_url
            .ends_with("/zen/v1/responses"));
        assert!(free
            .endpoint("openai", "flint-v1.1-free")
            .unwrap()
            .base_url
            .ends_with("/inference/openai/v1/chat/completions"));
        assert!(free
            .endpoint("openai", "subq-savant-1.4-free")
            .unwrap()
            .base_url
            .ends_with("/inference/openai/v1/responses"));
    }
}
