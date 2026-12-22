//! Native mode can speak the public Gemini protocol with a configured key.
//! Code Assist is available only as an independent interactive CLI.
use super::{ContractViolation, HeaderMap, Url, Value};

fn host(url: &Url) -> &str {
    url.host_str().unwrap_or("").trim_end_matches('.')
}

pub(super) fn requires_code_assist(provider: &str, url: Option<&Url>) -> bool {
    if matches!(provider, "antigravity" | "gemini-cli") {
        return true;
    }
    let Some(url) = url else {
        return false;
    };
    let h = host(url);
    matches!(
        h,
        "aicode.googleapis.com"
            | "cloudcode-pa.googleapis.com"
            | "cloudcode-pa.sandbox.googleapis.com"
    ) || h.ends_with("-cloudcode-pa.googleapis.com")
        || h.ends_with("-cloudcode-pa.sandbox.googleapis.com")
}

pub(super) fn protected(provider: &str, wire: &str, url: &Url) -> bool {
    let h = host(url);
    wire == "gemini"
        || matches!(provider, "gemini" | "vertex")
        || matches!(
            h,
            "generativelanguage.googleapis.com" | "aiplatform.googleapis.com"
        )
        || h.ends_with("-aiplatform.googleapis.com")
}

fn normalized(key: &str) -> String {
    key.chars()
        .filter(|c| !matches!(c, '_' | '-'))
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

// Only inspect binding fields of the request envelope. Text, function
// arguments, tool schemas, labels and response schemas are user data.
fn override_present(value: &Value, depth: usize) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if depth > 4 {
        return true;
    }
    obj.iter()
        .any(|(field, v)| match normalized(field).as_str() {
            "project"
            | "projectid"
            | "projectnumber"
            | "googlecloudproject"
            | "cloudproject"
            | "cloudaicompanionproject"
            | "quotaproject"
            | "quotaprojectid"
            | "userproject"
            | "xgooguserproject"
            | "quotauser"
            | "billingproject"
            | "billingprojectid"
            | "billingaccount"
            | "billingaccountid"
            | "serviceaccount"
            | "serviceaccountemail"
            | "account"
            | "accountid"
            | "connectionid"
            | "preferredconnectionid"
            | "retryconnectionid"
            | "accesstoken"
            | "apikey"
            | "credentials"
            | "authorization"
            | "googletier"
            | "accounttier"
            | "googleeligibility"
            | "currenttier"
            | "paidtier"
            | "tierid" => true,
            "request"
            | "config"
            | "providerspecificdata"
            | "provideroptions"
            | "google"
            | "vertex" => override_present(v, depth + 1),
            _ => false,
        })
}

pub(super) fn binding_override(body: &Value, headers: &HeaderMap) -> bool {
    [
        "x-goog-user-project",
        "x-goog-quota-user",
        "x-goog-authuser",
        "x-goog-billing-project",
    ]
    .iter()
    .any(|h| headers.contains_key(*h))
        || override_present(body, 0)
}

pub(super) const BINDING_ERROR: ContractViolation =
    ContractViolation("Google account and project bindings must come from the configured profile.");

fn quota_code(value: &Value) -> bool {
    value.as_str().is_some_and(|code| {
        matches!(
            code.to_ascii_uppercase().as_str(),
            "QUOTA_EXCEEDED" | "QUOTA_EXHAUSTED" | "RATE_LIMIT_EXCEEDED"
        )
    })
}

fn google_domain(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|domain| domain == "googleapis.com" || domain.ends_with(".googleapis.com"))
}

/// A generic 429, Retry-After header or RESOURCE_EXHAUSTED status can also
/// indicate unknown capacity. Require an explicit machine-readable signal.
pub(super) fn explicit_quota(body: &Value) -> bool {
    let error = &body["error"];
    if !error.is_object()
        || !error["status"].is_null()
            && error["status"] != "RESOURCE_EXHAUSTED"
            && !quota_code(&error["status"])
    {
        return false;
    }
    let code = &error["code"];
    if !code.is_null() && code != 429 && code != "429" && code != 8 && !quota_code(code) {
        return false;
    }
    let mut explicit = quota_code(code)
        || quota_code(&error["status"])
        || quota_code(&error["reason"])
        || quota_code(&error["type"]);
    if let Some(details) = error.get("details") {
        let Some(details) = details.as_array().filter(|rows| rows.len() <= 32) else {
            return false;
        };
        for detail in details {
            match detail["@type"].as_str() {
                Some("type.googleapis.com/google.rpc.ErrorInfo") => {
                    if !google_domain(&detail["domain"]) || !quota_code(&detail["reason"]) {
                        return false;
                    }
                    explicit = true;
                }
                Some("type.googleapis.com/google.rpc.QuotaFailure") => {
                    if !detail["violations"].as_array().is_some_and(|rows| {
                        rows.iter().any(|row| {
                            ["quotaMetric", "quotaId", "subject"]
                                .iter()
                                .any(|k| row[*k].as_str().is_some_and(|s| !s.trim().is_empty()))
                        })
                    }) {
                        return false;
                    }
                    explicit = true;
                }
                Some(
                    "type.googleapis.com/google.rpc.RetryInfo"
                    | "type.googleapis.com/google.rpc.LocalizedMessage"
                    | "type.googleapis.com/google.rpc.Help",
                ) => {}
                _ => return false,
            }
        }
    }
    explicit
}
