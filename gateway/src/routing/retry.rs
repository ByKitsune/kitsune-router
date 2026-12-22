use super::{ensure, json, now_ms, positive, text, timestamp, Result, Value};
use std::time::UNIX_EPOCH;

fn retry_after(v: &Value, now: i64) -> Option<i64> {
    if let Some(seconds) = v.as_f64().or_else(|| text(v)?.parse::<f64>().ok()) {
        if seconds.is_finite() && seconds > 0. && seconds <= i64::MAX as f64 / 1000.0 {
            return now.checked_add((seconds * 1000.0).ceil() as i64);
        }
        return None;
    }
    let epoch_ms = timestamp(v).or_else(|| {
        let dt = httpdate::parse_http_date(text(v)?).ok()?;
        i64::try_from(dt.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()
    })?;
    (epoch_ms > now).then_some(epoch_ms)
}

// Quoted user input is not quota or account evidence.
fn diagnostic(raw: &str) -> String {
    let mut quote = None;
    let mut escape = false;
    raw.chars()
        .take(8192)
        .filter(|c| {
            if escape {
                escape = false;
                return false;
            }
            if let Some(q) = quote {
                if *c == q {
                    quote = None;
                } else if *c == '\\' {
                    escape = true;
                }
                return false;
            }
            if matches!(c, '\'' | '"' | '\x60') {
                quote = Some(*c);
                return false;
            }
            true
        })
        .collect::<String>()
        .to_lowercase()
}

fn terminal(status: u64, reason: &str) -> Value {
    json!({"action":"stop","reason":reason,"status":status,"cooldownMs":0,
        "lockScope":"none","retryAtMs":null,"backoffLevel":0})
}

/// Classify the result of one attempted request. Evidence about delivery,
/// cancellation and local failures comes from the gateway, not the provider.
/// No upstream diagnostics or arbitrary response headers are reflected.
pub fn retry_decision(failure: &Value) -> Result<Value> {
    ensure!(failure.is_object(), "expected failure metadata");
    if failure["cancelled"] == true || failure["status"] == 499 {
        return Ok(terminal(499, "client_aborted"));
    }
    let status = failure["status"].as_u64().unwrap_or(502);
    ensure!((100..=599).contains(&status), "invalid failure status");
    if super::policy_denied(failure) {
        return Ok(terminal(
            if status == 401 { 401 } else { 403 },
            "policy_denied",
        ));
    }
    let now = now_ms(failure);
    let code = text(&failure["code"])
        .or_else(|| text(&failure["error"]["code"]))
        .unwrap_or("")
        .to_ascii_lowercase();
    let provider = text(&failure["provider"]).unwrap_or("");
    let claude = matches!(provider, "claude" | "cc");
    let message = diagnostic(
        text(&failure["message"])
            .or_else(|| text(&failure["error"]["message"]))
            .unwrap_or(""),
    );
    let has = |words: &[&str]| words.iter().any(|w| message.contains(w));
    let no_retry = failure["shouldRetry"] == false
        || failure["headers"]["x-should-retry"] == "false"
        || failure["x-should-retry"] == "false"
        || failure["noRetry"] == true;
    let local = failure["localRoutingFailure"] == true
        || failure["credentialsSuperseded"] == true
        || failure["localFailure"] == true;
    if local {
        return Ok(terminal(status, "local_failure"));
    }
    if no_retry
        || matches!(
            code.as_str(),
            "usage_acceptance_failed"
                | "usage_accounting_uncertain"
                | "upstream_incomplete_choices"
                | "upstream_account_policy_denied"
                | "invalid_thought_signature"
                | "missing_thought_signature"
                | "provider_project_required"
                | "client_not_allowed"
                | "client_aborted"
                | "upstream_account_restricted"
                | "upstream_oauth_access_denied"
                | "upstream_reauthentication_required"
                | "upstream_request_refused"
                | "account_on_hold"
                | "oauth_not_allowed_for_organization"
                | "oauth_org_not_allowed"
        )
        || has(&[
            "request blocked:",
            "official clients only",
            "client_not_allowed",
        ])
    {
        return Ok(terminal(status, "terminal"));
    }
    let incurred = failure["usageIncurred"] == true
        || [
            "prompt_tokens",
            "completion_tokens",
            "input_tokens",
            "output_tokens",
            "total_tokens",
            "cost",
        ]
        .iter()
        .any(|&key| failure["usage"][key].as_f64().is_some_and(|n| n > 0.0));
    let stop_replay = failure["committed"] == true
        || incurred
        || failure["acceptanceUncertain"] == true
        || failure["accepted"] == true
        || failure["usage"]["usage_invalid"] == true;
    let mut normalized = status;
    let explicit = timestamp(&failure["resetsAtMs"])
        .filter(|t| *t > now)
        .max(retry_after(
            failure
                .get("retryAfter")
                .unwrap_or(&failure["headers"]["retry-after"]),
            now,
        ));
    let mut backoff = failure["backoffLevel"].as_u64().unwrap_or(0).min(15);
    let mut cooldown: i64 = 0;
    let mut account_scope = false;
    let mut reason = "validation";
    let mut action = "stop";
    let validation = matches!(status, 400 | 422)
        && (matches!(
            code.as_str(),
            "invalid_parameter"
                | "invalid_value"
                | "invalid_argument"
                | "invalid_role"
                | "invalid_type"
                | "invalid_enum"
                | "missing_parameter"
                | "validation_error"
                | "malformed_request"
                | "invalid_thinking_budget"
                | "invalid_output_budget"
        ) || has(&[
            "invalid parameter",
            "invalid role",
            "invalid value",
            "invalid json",
            "malformed request",
            "improperly formed request",
        ]));
    let kind = text(&failure["type"])
        .or_else(|| text(&failure["error"]["type"]))
        .unwrap_or("");
    let billing = status == 402
        || matches!(
            code.as_str(),
            "insufficient_credits"
                | "insufficient_credit"
                | "insufficient_balance"
                | "insufficient_funds"
                | "credit_balance_exhausted"
                | "balance_zero"
                | "payment_required"
        )
        || kind == "billing_error"
        || has(&[
            "insufficient credit",
            "insufficient balance",
            "insufficient funds",
            "余额不足",
            "请充值",
        ]);
    let quota = status == 429
        || matches!(
            code.as_str(),
            "rate_limit"
                | "rate_limit_exceeded"
                | "quota_exceeded"
                | "quota_exhausted"
                | "insufficient_quota"
                | "usage_limit_reached"
                | "resource_exhausted"
                | "too_many_requests"
                | "subscription_sharing_usage_limit_exceeded"
        )
        || matches!(
            kind,
            "quota_error" | "rate_limit_error" | "resource_exhausted"
        )
        || has(&[
            "rate limit exceeded",
            "too many requests",
            "quota exceeded",
            "usage limit reached",
            "quota exhausted",
        ]);
    let capacity = status >= 500
        && has(&[
            "overload",
            "at capacity",
            "capacity exhausted",
            "capacity unavailable",
            "model is unavailable",
        ]);
    let destination = matches!(
        code.as_str(),
        "unsupported_parameter"
            | "context_length_exceeded"
            | "context_window_exceeded"
            | "request_token_budget_exceeded"
    ) || has(&[
        "maximum context length",
        "exceeds the context window",
        "context length exceeded",
        "does not support image",
        "does not support vision",
        "image input is not supported",
    ]);
    if validation {
        return Ok(terminal(status, reason));
    } else if destination || status == 410 {
        action = "nextModel";
        reason = "model_incompatible";
    } else if status != 401 && (billing || quota || capacity) {
        action = "nextAccount";
        reason = if billing {
            "billing"
        } else if quota {
            "quota"
        } else {
            "capacity"
        };
        normalized = if billing || !quota { 503 } else { 429 };
        account_scope =
            code == "subscription_sharing_usage_limit_exceeded" || failure["accountWide"] == true;
        if matches!(provider, "opencode" | "oc" | "opencode-go") && normalized == 429 {
            action = "nextModel";
        }
        if let Some(reset) = explicit {
            cooldown = reset.saturating_sub(now);
            if !matches!(
                provider,
                "opencode" | "oc" | "opencode-go" | "antigravity" | "ag"
            ) {
                cooldown = cooldown.min(21_600_000);
            }
            if (claude || provider == "anthropic") && status == 429 {
                if let Some(t) = timestamp(&failure["anthropicResetAtMs"]).filter(|t| *t <= reset) {
                    cooldown = cooldown.max(t.saturating_sub(now));
                }
            }
            backoff = 0;
        } else if billing {
            cooldown = 900_000;
        } else {
            backoff = (backoff + 1).min(15);
            cooldown = (2000_i64 << (backoff - 1)).min(300_000);
        }
    } else if status == 404
        || matches!(code.as_str(), "model_not_found" | "version_too_old")
        || has(&["no such model", "unknown model", "model has been retired"])
    {
        action = "nextAccount";
        reason = "model_not_found";
    } else if status >= 500 {
        reason = "transient";
        if matches!(status, 500 | 502 | 503 | 504)
            && explicit.is_none()
            && failure["sameAccountRetried"] != true
            && failure["noAuthProxy"] != true
            && !stop_replay
        {
            action = "sameAccount";
        } else {
            action = "nextAccount";
            cooldown = explicit.map_or(30_000, |t| t.saturating_sub(now).min(21_600_000));
        }
    }
    if failure["noAuthProxy"] == true {
        cooldown = 0;
        if reason != "transient" || explicit.is_some() {
            action = "stop";
        }
    }
    if action == "nextAccount"
        && (matches!(status, 400 | 402 | 403) || status >= 500)
        && positive(&failure["consecutiveSameErrors"]).unwrap_or(0) >= 3
    {
        action = "nextModel";
    }
    if action == "nextAccount" && failure["hasNextAccount"] == false {
        action = "nextModel";
    }
    if action == "nextModel" && failure["hasNextModel"] == false {
        action = "stop";
    }
    if stop_replay
        || timestamp(&failure["deadlineMs"]).is_some_and(|t| t <= now)
        || positive(&failure["maxAttempts"])
            .is_some_and(|n| failure["attempts"].as_u64().unwrap_or(0) >= n)
    {
        action = "stop";
    }
    let retry_at = (cooldown > 0).then(|| now.saturating_add(cooldown));
    let scope = if cooldown == 0 {
        "none"
    } else if account_scope {
        "account"
    } else {
        "model"
    };
    Ok(
        json!({"action":action,"reason":reason,"status":normalized,"cooldownMs":cooldown,
        "lockScope":scope,"retryAtMs":retry_at,"backoffLevel":backoff}),
    )
}
