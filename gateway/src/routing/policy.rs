//! Denials are evaluated before quota, overload and any rotation. Only trusted
//! account metadata or a provider failure can establish access restrictions.
//! No client field can establish a subscription or project binding.
use super::{array, text, Value};

fn denied_code(v: &Value) -> bool {
    let Some(code) = text(v) else {
        return false;
    };
    matches!(
        code.to_ascii_uppercase().as_str(),
        "SECURITY_POLICY_VIOLATED"
            | "INELIGIBLE_ACCOUNT"
            | "PERMISSION_DENIED"
            | "UNAUTHENTICATED"
            | "FORBIDDEN"
            | "ACCESS_DENIED"
            | "TOS_VIOLATION"
            | "TOS_VIOLATION_CONTACT_SUPPORT"
            | "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT"
            | "ACCOUNT_SUSPENDED"
            | "ACCOUNT_DISABLED"
            | "ACCOUNT_BANNED"
            | "ACCOUNT_RESTRICTED"
            | "ACCOUNT_ON_HOLD"
            | "POLICY_DENIED"
            | "POLICY_VIOLATION"
            | "SERVICE_DISABLED"
            | "PROJECT_INVALID"
            | "USER_PROJECT_DENIED"
            | "API_KEY_INVALID"
            | "API_KEY_SERVICE_BLOCKED"
            | "API_KEY_HTTP_REFERRER_BLOCKED"
            | "API_KEY_IP_ADDRESS_BLOCKED"
            | "API_KEY_ANDROID_APP_BLOCKED"
            | "API_KEY_IOS_APP_BLOCKED"
            | "CONSUMER_SUSPENDED"
            | "CONSUMER_INVALID"
            | "VALIDATION_REQUIRED"
            | "VERIFICATION_REQUIRED"
            | "OAUTH_NOT_ALLOWED_FOR_ORGANIZATION"
            | "OAUTH_ORG_NOT_ALLOWED"
            | "UPSTREAM_ACCOUNT_POLICY_DENIED"
            | "UPSTREAM_ACCOUNT_RESTRICTED"
            | "UPSTREAM_REAUTHENTICATION_REQUIRED"
            | "UPSTREAM_OAUTH_ACCESS_DENIED"
            | "PROVIDER_PROJECT_REQUIRED"
            | "CLIENT_NOT_ALLOWED"
            | "UPSTREAM_REQUEST_REFUSED"
            | "TOKEN_REVOKED"
            | "REFRESH_TOKEN_REUSED"
            | "REFRESH_TOKEN_INVALIDATED"
            | "INSUFFICIENT_PERMISSIONS"
            | "INSUFFICIENT_AUTHENTICATION_SCOPES"
            | "TIER_NOT_ELIGIBLE"
            | "TIER_UNAVAILABLE"
            | "MODEL_NOT_ENTITLED"
            | "UNENTITLED"
    )
}

fn denied_message(v: &Value) -> bool {
    let Some(msg) = text(v) else {
        return false;
    };
    // A conservative match also applies if a proxy rewrites a 403 into a 429
    // or 5xx. A denial is never reclassified as capacity by retry hints.
    if msg.len() > 32 * 1024 {
        return true;
    }
    let diagnostic = msg.to_ascii_lowercase();
    [
        "permission_denied",
        "permission denied",
        "access denied",
        "access has been denied",
        "suspended",
        "account disabled",
        "account banned",
        "security policy",
        "credentials revoked",
        "invalidated oauth token",
        "account has been disabled",
        "account is disabled",
        "account has been restricted",
        "account is restricted",
        "account has been banned",
        "account is banned",
        "terms of service",
        "tos_violation",
        "policy violation",
        "violates our policies",
        "denied by policy",
        "usage policy",
        "organization policy",
        "service has been disabled",
        "verify your account",
        "verification required",
        "validation_required",
        "account verification",
        "not authorized",
        "unauthorized",
        "not entitled",
        "not eligible",
        "not permitted",
        "not allowed for this account",
        "does not have permission",
        "official clients only",
        "client_not_allowed",
        "token revoked",
        "token has been revoked",
        "not supported when using codex with a chatgpt account",
    ]
    .iter()
    .any(|m| diagnostic.contains(m))
}

fn denied_status(v: &Value) -> bool {
    matches!(v.as_u64(), Some(401 | 403)) || matches!(text(v), Some("401" | "403"))
}

fn envelope(v: &Value, depth: usize) -> bool {
    if v.is_string() {
        return denied_code(v) || denied_message(v);
    }
    if !v.is_object() {
        return false;
    }
    if depth > 6 {
        return true;
    }
    if v["code"] == 7
        || v["code"] == 16
        || ["status", "statusCode", "httpStatus", "code"]
            .iter()
            .any(|key| denied_status(&v[*key]))
        || [
            "status",
            "code",
            "type",
            "reason",
            "reasonCode",
            "errorCode",
        ]
        .iter()
        .any(|key| denied_code(&v[*key]))
        || ["message", "error_description"]
            .iter()
            .any(|key| denied_message(&v[*key]))
        || ["policyDenied", "suspended", "accountServiceTierDenied"]
            .iter()
            .any(|key| v[*key] == true)
        || v["hasAcceptedTos"] == false
    {
        return true;
    }
    // Inspect provider-defined error fields only. Do not search request
    // echoes, arbitrary nested metadata or the content of response choices.
    for key in ["body", "data", "response", "error", "cause"] {
        if let Some(value) = v.get(key) {
            if value.is_string() && key == "body" {
                if let Some(raw) = value.as_str() {
                    if raw.len() > 256 * 1024 {
                        return true;
                    }
                    if let Ok(body) = serde_json::from_str::<Value>(raw) {
                        if envelope(&body, depth + 1) {
                            return true;
                        }
                        continue;
                    }
                }
            }
            if envelope(value, depth + 1) {
                return true;
            }
        }
    }
    for key in ["details", "errors"] {
        let details = array(&v[key]);
        if details.len() > 32 || details.iter().any(|d| envelope(d, depth + 1)) {
            return true;
        }
    }
    false
}

/// Evaluate a trusted failure envelope with HTTP status and optional parsed
/// body. A positive result is terminal, including mixed policy/quota errors.
pub fn policy_denied(failure: &Value) -> bool {
    envelope(failure, 0)
}

use super::{bare_model, catalog, json, timestamp};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Access {
    Eligible,
    Mismatch,
    Restricted,
    Unavailable,
}

impl Access {
    pub(super) fn terminal(self) -> Value {
        let (status, http) = if self == Self::Unavailable {
            ("eligibilityUnavailable", 503)
        } else {
            ("policyDenied", 403)
        };
        json!({"status":status,"httpStatus":http,"terminal":true,"accountOrder":[]})
    }
}

fn identifier(v: &Value) -> Option<&str> {
    v.as_str()
        .filter(|s| !s.chars().any(char::is_control))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn project(v: &Value) -> Option<&str> {
    identifier(v)
        .or_else(|| identifier(&v["id"]))
        .filter(|s| !s.chars().any(char::is_whitespace))
}

fn tier_id(value: &Value) -> Option<&str> {
    identifier(value)
        .filter(|s| !s.eq_ignore_ascii_case("no_tier") && !s.chars().any(char::is_whitespace))
}

// Invalid evidence must not disappear during allowlisted SQLite projection.
pub(crate) fn invalid_tier_evidence(src: &Value) -> bool {
    for key in ["currentTier", "paidTier"] {
        let tier = &src[key];
        if !tier.is_null()
            && (!tier.is_object()
                || !tier["id"].is_null() && tier_id(&tier["id"]).is_none()
                || !tier["hasAcceptedTos"].is_null() && !tier["hasAcceptedTos"].is_boolean())
        {
            return true;
        }
    }
    if !src["ineligibleTiers"].is_null()
        && src["ineligibleTiers"]
            .as_array()
            .is_none_or(|list| list.iter().any(|v| !v.is_object()))
    {
        return true;
    }
    if !src["subscriptionInfo"].is_null() && !src["subscriptionInfo"].is_object() {
        return true;
    }
    if !src["hasAcceptedTos"].is_null() && !src["hasAcceptedTos"].is_boolean() {
        return true;
    }
    false
}

fn sources(row: &Value) -> [&Value; 4] {
    let extra = &row["providerSpecificData"];
    [
        row,
        extra,
        &row["subscriptionInfo"],
        &extra["subscriptionInfo"],
    ]
}

/// Compute a comparison locally. Never put project IDs, e-mail addresses,
/// credential data or a raw Google subscription response into a public plan.
pub(crate) fn project_state(row: &Value) -> (bool, bool) {
    let mut binding = None;
    let mut available = false;
    let mut mismatch = false;
    for source in sources(row) {
        if source["projectMismatch"] == true {
            mismatch = true;
        }
        if source["projectAvailable"] == true {
            available = true;
        }
        for field in ["projectId", "cloudaicompanionProject"] {
            if let Some(id) = project(&source[field]) {
                if binding.is_some_and(|previous| previous != id) {
                    mismatch = true;
                }
                binding = Some(id);
                available = true;
            }
        }
    }
    (available, mismatch)
}

pub(super) fn wire_model(provider: &str, model: &str, input: &Value) -> String {
    let body = input.get("body").unwrap_or(input);
    let effort = text(&body["reasoning_effort"]).or_else(|| text(&body["reasoning"]["effort"]));
    if provider == "antigravity" {
        return catalog().get(provider).map_or_else(
            || model.to_owned(),
            |p| p.upstream_model_with_effort(model, effort),
        );
    }
    catalog().get(provider).map_or_else(
        || bare_model(model).to_owned(),
        |p| p.upstream_model(bare_model(model)),
    )
}

pub(super) fn conflicting_effort(provider: &str, model: &str, input: &Value) -> bool {
    if provider != "antigravity" {
        return false;
    }
    let Some(p) = catalog().get(provider) else {
        return false;
    };
    let Some(record) = p.model(model) else {
        return false;
    };
    let body = input.get("body").unwrap_or(input);
    let explicit = if model != bare_model(model) {
        model
            .strip_suffix(')')
            .and_then(|s| s.rsplit_once('('))
            .map(|(_, t)| t)
    } else {
        None
    };
    let declared = record
        .upstream_model_id
        .as_deref()
        .and_then(|v| v.strip_suffix(')'))
        .and_then(|v| v.rsplit_once('('))
        .map(|(_, t)| t);
    let mut requested = None;
    for hint in [
        explicit,
        text(&body["reasoning_effort"]),
        text(&body["reasoning"]["effort"]),
        text(&body["generationConfig"]["thinkingConfig"]["thinkingLevel"]),
    ]
    .into_iter()
    .flatten()
    {
        if requested.is_some_and(|prev: &str| !prev.eq_ignore_ascii_case(hint)) {
            return true;
        }
        requested = Some(hint);
    }
    let Some(hint) = requested else {
        return false;
    };
    if record.resolve_thinking_tier {
        let key = format!("{}-{}", record.id, hint.to_ascii_lowercase());
        return !p.models.iter().any(|m| m.id == key);
    }
    declared.is_some_and(|tier| !tier.eq_ignore_ascii_case(hint))
}

fn unprefix<'a>(provider: &str, raw: &'a str) -> &'a str {
    raw.split_once('/')
        .filter(|(key, _)| *key == provider || catalog().get(key).is_some_and(|p| p.id == provider))
        .map_or(raw, |(_, id)| id)
}

// Preserve an effort-specific wire identity, including the parenthesized tier.
// A bare wire model can express a family-wide restriction, never a grant.
pub(super) fn matches_model(
    provider: &str,
    model: &str,
    wire: &str,
    key: &str,
    broad: bool,
) -> bool {
    let key = unprefix(provider, key);
    if key == wire
        || (key == model && (broad || provider != "antigravity"))
        || broad && (key == bare_model(model) || key == bare_model(wire))
    {
        return true;
    }
    catalog()
        .get(provider)
        .is_some_and(|p| p.upstream_model(key) == wire)
}

fn matches_tier(rule: &Value, tier: Option<&str>) -> bool {
    let Some(tier) = tier else {
        return false;
    };
    if let Some(allowed) = rule.as_array() {
        allowed.iter().any(|v| identifier(v) == Some(tier))
    } else {
        identifier(rule) == Some(tier)
    }
}

fn denied_account(source: &Value) -> bool {
    ["suspended", "policyDenied", "accountSuspended"]
        .iter()
        .any(|k| source[*k] == true)
        || source["hasAcceptedTos"] == false
        || source["currentTier"]["hasAcceptedTos"] == false
        || source["paidTier"]["hasAcceptedTos"] == false
        || denied_status(&source["errorCode"])
        || denied_code(&source["errorCode"])
        || ["accountStatus", "testStatus"].iter().any(|field| {
            text(&source[*field]).is_some_and(|status| {
                matches!(
                    status.to_ascii_lowercase().as_str(),
                    "suspended"
                        | "restricted"
                        | "denied"
                        | "banned"
                        | "validation_required"
                        | "policy_denied"
                        | "account_suspended"
                )
            })
        })
        || envelope(&source["error"], 0)
        || envelope(&source["response"]["error"], 0)
}

pub(super) fn eligibility(
    provider: &str,
    model: &str,
    wire: &str,
    row: &Value,
    config: &Value,
    now: i64,
) -> Access {
    let assist = matches!(provider, "antigravity" | "gemini-cli");
    let source = sources(row);
    let mut verified = None;
    let mut unavailable = false;
    for entry in source {
        if invalid_tier_evidence(entry) {
            unavailable = true;
        }
        if denied_account(entry) {
            return Access::Restricted;
        }
        let proof = &entry["googleEligibility"];
        if !proof.is_null() {
            let state = text(&proof["state"]);
            if matches!(state, Some("restricted" | "validation_required")) || denied_account(proof)
            {
                return Access::Restricted;
            }
            if state == Some("tier_mismatch") {
                return Access::Mismatch;
            }
            if proof["eligible"] != true
                || state != Some("eligible")
                || proof["stale"] == true
                || !proof["expiresAt"].is_null()
                    && timestamp(&proof["expiresAt"]).is_none_or(|ts| ts <= now)
                || proof["unavailable"] == true
            {
                unavailable = true;
            }
            if let Some(id) = tier_id(&proof["tierId"]) {
                if verified.is_some_and(|previous| previous != id) {
                    unavailable = true;
                }
                verified = Some(id);
            } else {
                unavailable = true;
            }
        }
        if entry["stale"] == true
            || entry["unavailable"] == true
            || entry["tierStale"] == true
            || !entry["error"].is_null()
            || !entry["response"]["error"].is_null()
        {
            unavailable = true;
        }
    }
    let field = |key: &str| source.iter().find_map(|entry| tier_id(&entry[key]["id"]));
    for key in ["paidTier", "currentTier"] {
        let first = field(key);
        if source
            .iter()
            .filter_map(|s| tier_id(&s[key]["id"]))
            .any(|tier| Some(tier) != first)
        {
            unavailable = true;
        }
    }
    let active = field("paidTier").or_else(|| field("currentTier"));
    // The display name, requested reasoning level and allowedTiers onboarding
    // options are not evidence that a subscription is active.
    let declared = source
        .iter()
        .find_map(|entry| tier_id(&entry["accountTier"]));
    let tier = verified.or(active).or(if assist { None } else { declared });
    if verified.zip(active).is_some_and(|(v, a)| v != a)
        || declared.zip(tier).is_some_and(|(v, a)| v != a)
    {
        unavailable = true;
    }
    let (bound, conflicting) = project_state(row);
    let needs_project = assist
        || config["projectRequired"] == true
        || source.iter().any(|s| s["projectRequired"] == true);
    if needs_project
        && (conflicting
            || (!bound && verified.is_none())
            || source.iter().any(|s| s["projectAvailable"] == false))
    {
        unavailable = true;
    }
    if (assist || config["requireKnownTier"] == true) && tier.is_none() {
        unavailable = true;
    }
    for entry in source {
        for ineligible in array(&entry["ineligibleTiers"]) {
            let denied = identifier(&ineligible["tierId"]);
            if tier.is_none()
                || tier == denied
                || denied.is_some() && denied == identifier(&config["requiredTierId"])
            {
                return Access::Restricted;
            }
        }
    }
    if unavailable {
        return Access::Unavailable;
    }
    if config.get("allowedTiers").is_some() && !matches_tier(&config["allowedTiers"], tier) {
        return Access::Mismatch;
    }
    for rules in [config, row, &row["providerSpecificData"]] {
        if let Some(expected) = rules.get("requiredTierId") {
            if identifier(expected).is_none() || identifier(expected) != tier {
                return Access::Mismatch;
            }
        }
        if let Some(expected) = rules.get("tierRequirements") {
            let Some(expected) = expected.as_object() else {
                return Access::Unavailable;
            };
            for (key, allowed) in expected {
                if (key == "*" || matches_model(provider, model, wire, key, true))
                    && !matches_tier(allowed, tier)
                {
                    return Access::Mismatch;
                }
            }
        }
        if let Some(models) = rules.get("allowedModels") {
            if !array(models)
                .iter()
                .filter_map(identifier)
                .any(|key| matches_model(provider, model, wire, key, false))
            {
                return Access::Mismatch;
            }
        }
        if let Some(models) = rules.get("deniedModels") {
            if !models.is_array() {
                return Access::Unavailable;
            }
            if array(models)
                .iter()
                .filter_map(identifier)
                .any(|key| matches_model(provider, model, wire, key, true))
            {
                return Access::Mismatch;
            }
        }
    }
    Access::Eligible
}
