//! Map v1 rows to a restricted routing view. Keep secrets in a separate type.
use super::{settings, Store};
use anyhow::{anyhow, ensure, Result};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Serialize)]
pub struct Combo {
    pub id: String,
    pub name: String,
    pub kind: Option<String>,
    pub models: Vec<Value>,
}

// Deliberately not Debug, Display or Serialize. A routing plan receives only
// the allowlisted projection, never this credential-bearing object.
pub struct ProviderConnection {
    pub id: String,
    pub provider: String,
    pub auth_type: String,
    data: Value,
    priority: Option<i64>,
    active: bool,
}

// Eligibility evidence is scoped to the credential row. Keep IDs for
// comparison, never copy the OAuth response, project ID or validation links.
fn policy_rules(src: &Value, dst: &mut Value, admin: bool) {
    copy_fields(
        src,
        dst,
        &["projectRequired", "requiredTierId", "requireKnownTier"],
    );
    for key in ["allowedModels", "deniedModels", "allowedTiers"] {
        if key == "allowedTiers" && !admin {
            continue;
        }
        if let Some(value) = src.get(key) {
            dst[key] = value.as_array().map_or(Value::Null, |list| {
                json!(list.iter().filter_map(Value::as_str).collect::<Vec<_>>())
            });
        }
    }
    if let Some(raw) = src.get("tierRequirements") {
        dst["tierRequirements"] = Value::Null;
        if let Some(rules) = raw.as_object() {
            let mut projected = json!({});
            for (model, tiers) in rules {
                projected[model] = if let Some(single) = tiers.as_str() {
                    single.into()
                } else {
                    json!(tiers
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>())
                };
            }
            dst["tierRequirements"] = projected;
        }
    }
}

fn account_evidence(src: &Value, dst: &mut Value) {
    copy_fields(
        src,
        dst,
        &[
            "accountTier",
            "tierStale",
            "projectAvailable",
            "projectMismatch",
            "accountStatus",
            "hasAcceptedTos",
            "policyDenied",
            "accountSuspended",
            "suspended",
            "unavailable",
            "stale",
        ],
    );
    if crate::routing::invalid_tier_evidence(src) {
        dst["unavailable"] = true.into();
    }
    if let Some(error) = src
        .get("error")
        .filter(|e| !e.is_null())
        .or_else(|| src["response"].get("error").filter(|e| !e.is_null()))
    {
        dst["unavailable"] = true.into();
        if crate::routing::policy_denied(error) {
            dst["policyDenied"] = true.into();
        }
    }
    for key in ["currentTier", "paidTier"] {
        if src[key].is_object() {
            let mut tier = json!({});
            copy_fields(&src[key], &mut tier, &["id", "hasAcceptedTos"]);
            dst[key] = tier;
        }
    }
    if let Some(rows) = src["ineligibleTiers"].as_array() {
        dst["ineligibleTiers"] = json!(rows
            .iter()
            .filter(|item| item.is_object())
            .map(|item| json!({"tierId":item["tierId"].as_str()}))
            .collect::<Vec<_>>());
    }
    if let Some(evidence) = src.get("googleEligibility").filter(|e| !e.is_null()) {
        let mut proof = json!({});
        copy_fields(
            evidence,
            &mut proof,
            &[
                "eligible",
                "state",
                "tierId",
                "stale",
                "expiresAt",
                "unavailable",
                "suspended",
                "policyDenied",
            ],
        );
        dst["googleEligibility"] = proof;
    }
}

fn project_account_policy(src: &Value, dst: &mut Value) {
    policy_rules(src, dst, false);
    account_evidence(src, dst);
    if src["subscriptionInfo"].is_object() {
        let mut subscription = json!({});
        account_evidence(&src["subscriptionInfo"], &mut subscription);
        dst["subscriptionInfo"] = subscription;
    }
}

impl ProviderConnection {
    pub fn api_key(&self) -> Option<&str> {
        self.data["apiKey"].as_str().filter(|s| !s.is_empty())
    }
    pub fn access_token(&self) -> Option<&str> {
        self.data["accessToken"].as_str().filter(|s| !s.is_empty())
    }
    pub fn base_url(&self) -> Option<&str> {
        self.data["providerSpecificData"]["baseUrl"].as_str()
    }

    fn routing_view(&self) -> Value {
        let mut safe = json!({
            "id":self.id, "provider":self.provider, "authType":self.auth_type,
            "priority":self.priority, "isActive":self.active
        });
        copy_fields(
            &self.data,
            &mut safe,
            &[
                "lastUsedAt",
                "consecutiveUseCount",
                "testStatus",
                "errorCode",
                "backoffLevel",
                "claudeAccessFailure",
                "rateLimitedUntil",
            ],
        );
        let source = &self.data["providerSpecificData"];
        let mut metadata = json!({});
        if let Some(prefix) = source["prefix"].as_str() {
            metadata["prefix"] = prefix.into();
        }
        if let Some(models) = source["enabledModels"].as_array() {
            metadata["enabledModels"] =
                json!(models.iter().filter_map(Value::as_str).collect::<Vec<_>>());
        }
        if let Some(models) = self.data["models"].as_array() {
            safe["models"] = json!(models.iter().filter_map(Value::as_str).collect::<Vec<_>>());
        }
        project_account_policy(&self.data, &mut safe);
        project_account_policy(source, &mut metadata);
        let (bound, conflicting) = crate::routing::project_state(&self.data);
        if bound && safe["projectAvailable"] != false {
            safe["projectAvailable"] = true.into();
        }
        if conflicting {
            safe["projectMismatch"] = true.into();
        }
        safe["providerSpecificData"] = metadata;
        if let Some(obj) = self.data.as_object() {
            for (k, v) in obj {
                if k.starts_with("modelLock_") && (v.is_number() || v.is_string()) {
                    safe[k] = v.clone();
                }
            }
        }
        if let Some(quotas) = self.data["quotas"].as_object() {
            let mut projected = json!({});
            for (name, window) in quotas {
                let mut quota = json!({});
                copy_fields(
                    window,
                    &mut quota,
                    &[
                        "used",
                        "total",
                        "remaining",
                        "remainingPercentage",
                        "resetAt",
                        "unlimited",
                    ],
                );
                projected[name] = quota;
            }
            safe["quotas"] = projected;
        }
        safe
    }
}

fn copy_fields(src: &Value, target: &mut Value, keys: &[&str]) {
    for &key in keys {
        if let Some(value) = src.get(key) {
            if !value.is_array() && !value.is_object() {
                target[key] = value.clone();
            }
        }
    }
}

fn routing_settings(raw: &Value) -> Value {
    let mut out = json!({
        "stickyRoundRobinLimit":3,"fallbackStrategy":"fill-first",
        "providerStrategies":{}, "comboStrategy":"fallback",
        "comboStickyRoundRobinLimit":1,"comboStrategies":{},
        "quotaAwareSelection":true,"quotaCacheTtlMs":45000,
        "quotaAwareProviders":["claude","codex","glm","glm-cn","ollama"],
        "capacityAdapter":{}
    });
    copy_fields(
        raw,
        &mut out,
        &[
            "stickyRoundRobinLimit",
            "fallbackStrategy",
            "comboStrategy",
            "comboStickyRoundRobinLimit",
            "quotaAwareSelection",
            "quotaCacheTtlMs",
        ],
    );
    if let Some(list) = raw["quotaAwareProviders"].as_array() {
        out["quotaAwareProviders"] =
            json!(list.iter().filter_map(Value::as_str).collect::<Vec<_>>());
    }
    for scope in ["providerStrategies", "comboStrategies"] {
        if let Some(strategies) = raw[scope].as_object() {
            for (name, values) in strategies {
                let mut fields = json!({});
                copy_fields(
                    values,
                    &mut fields,
                    &[
                        "fallbackStrategy",
                        "stickyRoundRobinLimit",
                        "rotateStrategy",
                        "proxyPoolId",
                        "judgeModel",
                    ],
                );
                if scope == "providerStrategies" {
                    policy_rules(values, &mut fields, true);
                }
                if values["fusionTuning"].is_object() {
                    let mut tuning = json!({});
                    copy_fields(
                        &values["fusionTuning"],
                        &mut tuning,
                        &[
                            "minPanel",
                            "stragglerGraceMs",
                            "panelHardTimeoutMs",
                            "panelSettlementMs",
                        ],
                    );
                    fields["fusionTuning"] = tuning;
                }
                out[scope][name] = fields;
            }
        }
    }
    for feature in ["vision", "pdf", "audioInput", "videoInput"] {
        let options = &raw["capacityAdapter"][feature];
        let mut feature_config = json!({"enabled":matches!(feature,"vision"|"audioInput"),"roundRobin":false,"models":[]});
        copy_fields(options, &mut feature_config, &["enabled", "roundRobin"]);
        if let Some(models) = options["models"].as_array() {
            feature_config["models"] =
                json!(models.iter().filter_map(Value::as_str).collect::<Vec<_>>());
        }
        out["capacityAdapter"][feature] = feature_config;
    }
    out
}

fn model_id(model: &Value) -> Result<String> {
    if let Some(value) = model.as_str().or_else(|| model["fullModel"].as_str()) {
        ensure!(!value.trim().is_empty(), "empty model route");
        return Ok(value.to_string());
    }
    match (model["provider"].as_str(), model["model"].as_str()) {
        (Some(provider), Some(model)) if !provider.is_empty() && !model.is_empty() => {
            Ok(format!("{provider}/{model}"))
        }
        _ => Err(anyhow!("invalid legacy model route")),
    }
}

fn parse(raw: &str) -> Result<Value> {
    serde_json::from_str(raw).map_err(|_| anyhow!("invalid stored JSON"))
}

fn aliases(db: &Connection) -> Result<BTreeMap<String, String>> {
    let mut stmt = db.prepare("SELECT key,value FROM kv WHERE scope='modelAliases'")?;
    let mut rows = stmt.query([])?;
    let mut aliases = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let target = parse(&row.get::<_, String>(1)?)?;
        aliases.insert(row.get(0)?, model_id(&target)?);
    }
    Ok(aliases)
}

fn disabled(db: &Connection) -> Result<BTreeMap<String, Vec<String>>> {
    let mut stmt = db.prepare("SELECT key,value FROM kv WHERE scope='disabledModels'")?;
    let mut rows = stmt.query([])?;
    let mut disabled = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let ids: Vec<String> = serde_json::from_str(&row.get::<_, String>(1)?)
            .map_err(|_| anyhow!("invalid disabledModels JSON"))?;
        disabled.insert(row.get(0)?, ids);
    }
    Ok(disabled)
}

fn custom_models(db: &Connection, nodes: &[Value]) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("SELECT value FROM kv WHERE scope='customModels' ORDER BY rowid")?;
    let mut rows = stmt.query([])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let data = parse(&row.get::<_, String>(0)?)?;
        let (Some(provider), Some(id)) = (data["providerAlias"].as_str(), data["id"].as_str())
        else {
            continue;
        };
        // Preserve old declarations on disk but hide those attached to a deleted node.
        if [
            "openai-compatible-",
            "anthropic-compatible-",
            "custom-embedding-",
        ]
        .iter()
        .any(|p| provider.starts_with(p))
            && !nodes.iter().any(|n| n["id"] == provider)
        {
            continue;
        }
        let mut model = json!({"providerAlias":provider,"id":id});
        copy_fields(
            &data,
            &mut model,
            &[
                "name",
                "type",
                "kind",
                "unlisted",
                "contextWindow",
                "contextLength",
                "context_length",
                "context_window",
                "maxInput",
                "maxInputTokens",
                "max_input_tokens",
                "maxOutput",
                "maxOutputTokens",
                "max_completion_tokens",
                "max_output_tokens",
            ],
        );
        if !model["kind"].is_string() {
            model["kind"] = data["type"].as_str().unwrap_or("llm").into();
        }
        for field in ["caps", "capabilities"] {
            if data[field].is_object() {
                let mut caps = json!({});
                copy_fields(
                    &data[field],
                    &mut caps,
                    &[
                        "vision",
                        "audioInput",
                        "videoInput",
                        "pdf",
                        "tools",
                        "toolCalling",
                        "search",
                        "temperature",
                        "audioOutput",
                        "imageOutput",
                        "reasoning",
                        "structuredOutput",
                        "contextWindow",
                        "maxInput",
                        "maxOutput",
                        "unlisted",
                    ],
                );
                model[field] = caps;
            }
        }
        result.push(model);
    }
    Ok(result)
}

fn combos(db: &Connection) -> Result<Vec<Combo>> {
    let mut stmt = db.prepare("SELECT id,name,kind,models FROM combos ORDER BY createdAt,rowid")?;
    let mut rows = stmt.query([])?;
    let mut combos = Vec::new();
    while let Some(row) = rows.next()? {
        let raw = parse(&row.get::<_, String>(3)?)?;
        let models = raw
            .as_array()
            .ok_or_else(|| anyhow!("invalid combo model list"))?
            .iter()
            .map(|m| model_id(m).map(Value::String))
            .collect::<Result<Vec<_>>>()?;
        combos.push(Combo {
            id: row.get(0)?,
            name: row.get(1)?,
            kind: row.get(2)?,
            models,
        });
    }
    Ok(combos)
}

fn nodes(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("SELECT id,type,data FROM providerNodes ORDER BY createdAt,rowid")?;
    let mut rows = stmt.query([])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let data = parse(&row.get::<_, String>(2)?)?;
        result.push(json!({"id":row.get::<_,String>(0)?,
            "type":row.get::<_,Option<String>>(1)?,"prefix":data["prefix"].as_str()}));
    }
    Ok(result)
}

fn proxy_pools(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("SELECT id,isActive FROM proxyPools ORDER BY createdAt,rowid")?;
    let rows = stmt.query_map([], |row| {
        Ok(json!({"id":row.get::<_,String>(0)?,
        "isActive":row.get::<_,Option<i64>>(1)?==Some(1)}))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn accounts(db: &Connection, provider: Option<&str>) -> Result<Vec<ProviderConnection>> {
    let mut stmt = db.prepare(
        "SELECT c.id,c.provider,c.authType,c.priority,c.isActive,c.data,r.data
         FROM providerConnections c LEFT JOIN connectionRuntime r
         ON r.connectionId=c.id AND r.provider=c.provider
         WHERE (?1 IS NULL OR c.provider=?1)
         ORDER BY COALESCE(NULLIF(c.priority,0),999), c.rowid",
    )?;
    let mut rows = stmt.query(params![provider])?;
    let mut accounts = Vec::new();
    while let Some(row) = rows.next()? {
        let mut data = parse(&row.get::<_, String>(5)?)?;
        ensure!(data.is_object(), "invalid account data");
        if let Some(runtime) = row.get::<_, Option<String>>(6)? {
            copy_fields(
                &parse(&runtime)?,
                &mut data,
                &["lastUsedAt", "consecutiveUseCount"],
            );
        }
        accounts.push(ProviderConnection {
            id: row.get(0)?,
            provider: row.get(1)?,
            auth_type: row.get(2)?,
            priority: row.get(3)?,
            active: row.get::<_, Option<i64>>(4)? == Some(1),
            data,
        });
    }
    Ok(accounts)
}

impl Store {
    pub fn aliases(&self) -> Result<BTreeMap<String, String>> {
        self.read(aliases)
    }
    pub fn disabled_models(&self) -> Result<BTreeMap<String, Vec<String>>> {
        self.read(disabled)
    }
    pub fn combos(&self) -> Result<Vec<Combo>> {
        self.read(combos)
    }

    /// One transaction prevents a plan mixing old credentials with a newer
    /// model configuration. The shape deliberately omits URLs and secrets.
    pub fn routing_snapshot(&self) -> Result<Value> {
        self.read(|db| {
            let connections = accounts(db, None)?
                .iter()
                .map(ProviderConnection::routing_view)
                .collect::<Vec<_>>();
            let nodes=nodes(db)?;
            let custom=custom_models(db,&nodes)?;
            Ok(json!({
                "settings":routing_settings(&settings(db)?),
                "aliases":aliases(db)?,"combos":combos(db)?,"disabledModels":disabled(db)?,
                "connections":connections,"nodes":nodes,"customModels":custom,"proxyPools":proxy_pools(db)?
            }))
        })
    }
}

impl Store {
    /// Select a stored account for an already-resolved provider and model.
    /// The caller remains responsible for route availability and egress rules.
    pub fn select_connection(
        &self,
        provider: &str,
        model: &str,
        excluded: &[String],
    ) -> Result<Option<ProviderConnection>> {
        self.select_with_hints(provider, model, excluded, None, None, None)
    }

    pub fn select_with_hints(
        &self,
        provider: &str,
        model: &str,
        excluded: &[String],
        session: Option<&str>,
        preferred: Option<&str>,
        retry: Option<&str>,
    ) -> Result<Option<ProviderConnection>> {
        self.write(|db| {
            let provider = crate::catalog::catalog()
                .get(provider)
                .map(|p| p.id.as_str())
                .unwrap_or(provider);
            let rows = accounts(db, Some(provider))?;
            let input = json!({
                "settings":routing_settings(&settings(db)?),
                "connections":rows.iter().map(ProviderConnection::routing_view).collect::<Vec<_>>(),
                "excludeConnectionIds":excluded, "sessionKey":session,
                "preferredConnectionId":preferred, "retryConnectionId":retry,
            });
            let selected = crate::routing::select_accounts(&input, provider, model)?;
            let Some(id) = selected["connectionId"].as_str() else {
                return Ok(None);
            };
            let Some(account) = rows.into_iter().find(|row| row.id == id) else {
                // The planner also has virtual accounts for public providers.
                return Ok(None);
            };
            let state = &selected["state"]["accounts"][id];
            if let Some(time) = state["lastUsedAt"].as_i64() {
                let stamp = chrono::DateTime::from_timestamp_millis(time)
                    .ok_or_else(|| anyhow!("invalid account rotation timestamp"))?
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                let patch =
                    json!({"lastUsedAt":stamp,"consecutiveUseCount":state["consecutiveUseCount"]});
                db.execute(
                    "INSERT INTO connectionRuntime(connectionId,provider,data,updatedAt)
                     VALUES(?1,?2,?3,?4) ON CONFLICT(connectionId) DO UPDATE SET
                     provider=excluded.provider, data=excluded.data, updatedAt=excluded.updatedAt",
                    params![id, provider, patch.to_string(), stamp],
                )?;
                for key in [
                    "cacheRevision:connectionRuntime".to_owned(),
                    format!("cacheRevision:connectionRuntime:{provider}"),
                ] {
                    db.execute(
                        "INSERT INTO _meta(key,value) VALUES(?1,'1') ON CONFLICT(key)
                        DO UPDATE SET value=CAST(value AS INTEGER)+1",
                        [key],
                    )?;
                }
            }
            Ok(Some(account))
        })
    }
}

#[cfg(test)]
mod eligibility_tests {
    use super::*;
    fn sample() -> ProviderConnection {
        ProviderConnection {
            id: "one".into(),
            provider: "antigravity".into(),
            auth_type: "oauth".into(),
            priority: None,
            active: true,
            data: json!({
                "accessToken":"SECRET","projectId":"SECRET-PROJECT",
                "providerSpecificData":{"subscriptionInfo":{
                    "cloudaicompanionProject":{"id":"SECRET-PROJECT"},
                    "paidTier":{"id":"verified","displayName":"SECRET"},
                    "allowedTiers":[{"id":"SECRET","isDefault":true}],
                    "ineligibleTiers":[{"tierId":"other","validationUrl":"SECRET"}],
                    "currentTier":{"id":"active","hasAcceptedTos":true}
                }}
            }),
        }
    }

    #[test]
    fn credential_projection_checks_project_equality_without_exporting_projects() {
        let mut account = sample();
        let metadata = account.routing_view();
        assert_eq!(metadata["projectAvailable"], true);
        assert!(!metadata.to_string().contains("SECRET"));
        let rules = routing_settings(
            &json!({"providerStrategies":{"antigravity":{"requiredTierId":"verified","tierRequirements":{"gemini-3.8-flash":["verified"]},"extra":"SECRET"}}}),
        );
        assert!(!rules.to_string().contains("SECRET"));
        let mut input = json!({"settings":rules,"connections":[metadata]});
        let choose = |input: &Value| {
            crate::routing::select_accounts(input, "ag", "gemini-3.8-flash").unwrap()
        };
        assert_eq!(choose(&input)["connectionId"], "one");
        account.data["projectId"] = "SECRET-OTHER".into();
        input["connections"][0] = account.routing_view();
        assert!(!input.to_string().contains("SECRET"));
        assert_eq!(choose(&input)["status"], "eligibilityUnavailable");
    }

    #[test]
    fn projection_fails_closed_on_invalid_tier_or_malformed_denials() {
        for patch in [
            json!({"paidTier":{"id":"NO_TIER"}}),
            json!({"paidTier":{"id":"public label"}}),
            json!({"ineligibleTiers":[false]}),
            json!({"currentTier":{"hasAcceptedTos":"yes"}}),
            json!({"paidTier":"invalid"}),
            json!({"ineligibleTiers":{"secret":"SECRET"}}),
        ] {
            let mut account = sample();
            account.data["providerSpecificData"]["subscriptionInfo"]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            let metadata = account.routing_view();
            assert!(!metadata.to_string().contains("SECRET"));
            let selected = crate::routing::select_accounts(
                &json!({"connections":[metadata]}),
                "ag",
                "gemini-3.8-flash",
            )
            .unwrap();
            assert_eq!(selected["status"], "eligibilityUnavailable");
            assert_eq!(selected["terminal"], true);
        }
    }
}
