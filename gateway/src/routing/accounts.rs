use super::policy::{self, Access};
use super::{
    array, bare_model, catalog, ensure, json, positive, text, timestamp, AccountState, BTreeSet,
    Planner, Result, Value,
};

struct Account<'a> {
    id: &'a str,
    priority: u64,
    last: i64,
    count: u64,
    backoff: u64,
    remaining: f64,
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| text(v)?.parse().ok())
        .filter(|n| n.is_finite())
}

fn fraction(q: &Value) -> Option<f64> {
    if q["unlimited"] == true {
        return Some(1.0);
    }
    if let Some(n) = number(&q["remainingPercentage"]) {
        return Some((n / 100.0).clamp(0.0, 1.0));
    }
    let total = number(&q["total"]).filter(|n| *n > 0.0);
    if let Some(n) = number(&q["remaining"]) {
        return Some((n / total.unwrap_or(100.0)).clamp(0.0, 1.0));
    }
    Some((1.0 - number(&q["used"])? / total?).clamp(0.0, 1.0))
}

#[derive(Default)]
struct Quota {
    exhausted: bool,
    latest: Option<i64>,
    score: Option<f64>,
}

fn identity(provider: &str, model: &str) -> (String, String) {
    let model = bare_model(model);
    let Some(info) = catalog().get(provider) else {
        return (String::new(), model.to_owned());
    };
    let upstream = info.upstream_model(model);
    let mut family = info
        .model(model)
        .map(|m| m.quota_family.clone())
        .unwrap_or_default();
    if provider == "codex" {
        if model.ends_with("-review") {
            family = "review".into();
        } else if upstream.split(['-', '/']).any(|s| s == "spark") {
            family = "spark".into();
        }
    }
    (family, upstream)
}

fn claude_window(name: &str, upstream: &str) -> bool {
    let Some(scope) = name
        .strip_prefix("weekly ")
        .and_then(|s| s.strip_suffix(" (7d)"))
    else {
        return true;
    };
    let tokens = |s: &str| {
        s.split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .collect::<Vec<_>>()
    };
    let mut target = tokens(scope);
    if target.first().is_some_and(|s| s == "claude") {
        target.remove(0);
    }
    !target.is_empty()
        && tokens(upstream)
            .windows(target.len())
            .any(|items| items == target)
}

fn evaluate_quota(provider: &str, family: &str, upstream: &str, quotas: &Value, now: i64) -> Quota {
    let mut result = Quota::default();
    let Some(windows) = quotas.as_object() else {
        return result;
    };
    let session = if provider == "claude" {
        "session (5h)".to_string()
    } else if provider == "codex"
        && !family.is_empty()
        && windows.contains_key(&format!("{family}_session"))
    {
        format!("{family}_session")
    } else {
        "session".to_string()
    };
    let mut first = true;
    for (key, q) in windows {
        if provider == "claude" && !claude_window(&key.to_ascii_lowercase(), upstream) {
            continue;
        }
        if provider == "codex"
            && ((key.starts_with("review_") && family != "review")
                || (key.starts_with("spark_") && family != "spark"))
        {
            continue;
        }
        let n = fraction(q);
        if first || key == &session {
            result.score = n;
            first = false;
        }
        let blocks = matches!(provider, "glm" | "glm-cn" | "ollama")
            || !key.to_ascii_lowercase().contains("session");
        let reset = timestamp(&q["resetAt"]);
        if blocks && n == Some(0.0) && !reset.is_some_and(|t| t <= now) {
            result.exhausted = true;
            result.latest = result.latest.max(reset);
        }
    }
    result
}

// Google Code Assist model limits are independent. A Gemini or Argon
// limit never blocks every other model of the same account.
fn google_quota(provider: &str, model: &str, wire: &str, quotas: &Value, now: i64) -> Quota {
    let mut result = Quota::default();
    let clean = bare_model(wire).to_ascii_lowercase();
    let family = if clean.contains("argon") {
        Some("argon")
    } else if clean.starts_with("gemini-") && !clean.contains("image") {
        Some("gemini")
    } else if clean.starts_with("claude-") || clean.starts_with("gpt-") {
        Some("claude_gpt")
    } else {
        None
    };
    for (key, window) in quotas.as_object().into_iter().flatten() {
        let group = provider == "antigravity"
            && family.is_some_and(|f| {
                key.strip_suffix("_session") == Some(f) || key.strip_suffix("_weekly") == Some(f)
            });
        // A base alias that normally resolves to medium does not describe
        // a high-effort wire target. A provider's bare wire key still does.
        let matches = policy::matches_model(provider, model, wire, key, false)
            || (provider == "antigravity" && key == bare_model(wire));
        if !group && !matches {
            continue;
        }
        let Some(n) = window["remainingPercentage"]
            .as_f64()
            .filter(|n| (0.0..=100.0).contains(n))
        else {
            continue;
        };
        if n == 0.0 {
            let Some(reset) = timestamp(&window["resetAt"]).filter(|ts| *ts > now) else {
                continue;
            };
            result.exhausted = true;
            result.latest = result.latest.max(Some(reset));
        }
        let ratio = n / 100.0;
        result.score = Some(result.score.map_or(ratio, |current| current.min(ratio)));
    }
    result
}

// JS charCodeAt iterates UTF-16 code units. Preserve account affinity for
// non-ASCII session identifiers as well as ASCII IDs.
fn stable_hash(key: &str) -> usize {
    key.encode_utf16().fold(5381u32, |hash, c| {
        hash.wrapping_mul(33).wrapping_add(c as u32)
    }) as usize
}

fn session_key(input: &Value) -> Option<String> {
    let body = input.get("body").unwrap_or(input);
    let headers = &input["headers"];
    if let Some(s) = text(&input["sessionKey"]) {
        return Some(s.to_owned());
    }
    let user = text(&body["metadata"]["user_id"]);
    let from_metadata = user
        .and_then(|s| s.rsplit_once("_session_"))
        .map(|(_, s)| s.to_owned())
        .or_else(|| {
            user.and_then(|s| serde_json::from_str::<Value>(s).ok())
                .and_then(|o| text(&o["session_id"]).map(str::to_owned))
        });
    if let Some(id) =
        from_metadata.or_else(|| text(&headers["x-claude-code-session-id"]).map(str::to_owned))
    {
        return Some(format!("claude:{id}"));
    }
    for name in [
        "x-session-id",
        "session-id",
        "session_id",
        "x-amp-thread-id",
        "x-opencode-session",
        "x-nara-session-id",
        "x-naracli-session-id",
        "x-cline-session-id",
        "x-roo-session-id",
        "x-client-request-id",
    ] {
        if let Some(s) = text(&headers[name]) {
            return Some(s.to_owned());
        }
    }
    text(&body["prompt_cache_key"])
        .or_else(|| text(&body["session_id"]))
        .or_else(|| text(&body["conversation_id"]))
        .or(user)
        .map(str::to_owned)
}

fn active(row: &Value) -> bool {
    row.get("isActive").is_none_or(|v| v == true || v == 1)
}

fn unavailable() -> Value {
    json!({"status":"noCredentials","httpStatus":503,"accountOrder":[]})
}

impl Planner<'_> {
    fn no_auth(&mut self, provider: &str, selected: bool, excluded: &BTreeSet<&str>) -> Value {
        let config = &self.settings["providerStrategies"][provider];
        let strategy = text(&config["rotateStrategy"]).unwrap_or("none");
        let pin = text(&config["proxyPoolId"]).filter(|s| *s != "__none__");
        if strategy == "none" && pin.is_none() {
            return if excluded.contains("noauth") {
                unavailable()
            } else {
                json!({"status":"ready","httpStatus":200,"connectionId":"noauth","accountOrder":["noauth"]})
            };
        }
        let mut pools: Vec<_> = array(&self.input["proxyPools"])
            .iter()
            .filter(|p| active(p))
            .filter_map(|p| text(&p["id"]))
            .filter(|id| strategy != "none" || pin == Some(id))
            .filter(|id| !excluded.contains(format!("noauth:{provider}:{id}").as_str()))
            .collect();
        if pools.is_empty() {
            return unavailable();
        }
        let len = pools.len();
        let index = match strategy {
            "round-robin" => {
                let rotation = self.state.proxies.entry(provider.to_string()).or_default();
                let index = *rotation % len;
                if selected {
                    *rotation = (index + 1) % len;
                }
                index
            }
            "random" => {
                stable_hash(&format!(
                    "{}:{provider}:{}",
                    self.now,
                    text(&self.input["requestId"]).unwrap_or("")
                )) % len
            }
            "none" => 0,
            _ => return unavailable(),
        };
        pools.rotate_left(index);
        let order: Vec<_> = pools
            .iter()
            .map(|id| format!("noauth:{provider}:{id}"))
            .collect();
        json!({"status":"ready","httpStatus":200,"connectionId":order[0],"accountOrder":order,"proxyPoolId":pools[0],"strictProxy":true})
    }

    pub(super) fn accounts(
        &mut self,
        provider: &str,
        model: &str,
        selected: bool,
    ) -> Result<Value> {
        let input = self.input;
        if policy::policy_denied(&input["failure"]) {
            return Ok(Access::Restricted.terminal());
        }
        let excluded: BTreeSet<_> = array(&input["excludeConnectionIds"])
            .iter()
            .filter_map(text)
            .collect();
        let strict = input["configuredProfilesOnly"] == true;
        if !strict && catalog().get(provider).is_some_and(|p| p.no_auth) {
            return Ok(self.no_auth(provider, selected, &excluded));
        }
        if !strict && input["connections"].is_null() {
            return Ok(json!({"status":"unbound","httpStatus":200,"accountOrder":[]}));
        }
        let settings = self.settings;
        let config = &settings["providerStrategies"][provider];
        let quota_enabled = settings["quotaAwareSelection"] != false
            && settings["quotaAwareProviders"].as_array().map_or_else(
                || matches!(provider, "claude" | "codex" | "glm" | "glm-cn" | "ollama"),
                |list| list.iter().any(|id| id == provider),
            );
        let scope = identity(provider, model);
        let google = matches!(provider, "antigravity" | "gemini-cli" | "gemini" | "vertex");
        let wire = policy::wire_model(provider, model, input);
        if policy::conflicting_effort(provider, model, input) {
            return Ok(Access::Mismatch.terminal());
        }
        let retry = text(&input["retryConnectionId"]);
        let preferred = text(&input["preferredConnectionId"])
            .or_else(|| text(&input["headers"]["x-connection-id"]));
        let mut ineligible = None;
        let mut accounts = vec![];
        let mut ids = BTreeSet::new();
        let mut blocked = false;
        let mut all_quota = true;
        let mut earliest = None::<i64>;
        let now = self.now;
        for row in array(&input["connections"]) {
            let (Some(id), Some(p)) = (text(&row["id"]), text(&row["provider"])) else {
                continue;
            };
            if !active(row)
                || self.provider_id(p) != provider
                || excluded.contains(id)
                || strict && (row["active"] == false || !super::profile_allows(row, model))
            {
                continue;
            }
            if provider == "claude"
                && matches!(
                    text(&row["claudeAccessFailure"]),
                    Some(
                        "claude_account_on_hold"
                            | "claude_oauth_policy_denied"
                            | "claude_reauth_required"
                    )
                )
            {
                continue;
            }
            ensure!(ids.insert(id), "duplicate provider connection ID");
            let mut access = policy::eligibility(provider, model, &wire, row, config, now);
            if access == Access::Eligible
                && input["entitlementDenials"][id]
                    .as_object()
                    .is_some_and(|map| {
                        map.iter().any(|(key, until)| {
                            (until == true || timestamp(until).is_some_and(|ts| ts > now))
                                && policy::matches_model(provider, model, &wire, key, true)
                        })
                    })
            {
                access = Access::Mismatch;
            }
            if access != Access::Eligible {
                if access == Access::Restricted || [retry, preferred].contains(&Some(id)) {
                    return Ok(access.terminal());
                }
                if ineligible.is_none() || access == Access::Mismatch {
                    ineligible = Some(access);
                }
                continue;
            }
            let lock = row
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(key, value)| {
                    let locked = key.strip_prefix("modelLock_")?;
                    let until = timestamp(value).filter(|t| *t > now)?;
                    (locked == "__all"
                        || locked == model
                        || if google {
                            policy::matches_model(provider, model, &wire, locked, true)
                        } else {
                            identity(provider, locked) == scope
                        })
                    .then_some(until)
                })
                .max();
            let snapshot = &input["quotaSnapshots"][id];
            let stale_limit = positive(&settings["quotaCacheTtlMs"])
                .unwrap_or(45_000)
                .max(300_000);
            let quota = if (quota_enabled || google)
                && timestamp(&snapshot["fetchedAt"])
                    .is_none_or(|t| t <= now && (now.saturating_sub(t) as u64) < stale_limit)
            {
                let quotas = snapshot["usage"]
                    .get("quotas")
                    .or_else(|| snapshot.get("quotas"))
                    .unwrap_or(&row["quotas"]);
                if google {
                    google_quota(provider, model, &wire, quotas, now)
                } else {
                    evaluate_quota(provider, &scope.0, &scope.1, quotas, now)
                }
            } else {
                Quota::default()
            };
            if lock.is_some() || quota.exhausted {
                blocked = true;
                if lock.is_some() && row["errorCode"] != 429 && row["errorCode"] != "429" {
                    all_quota = false;
                }
                if let Some(until) = lock.max(quota.latest) {
                    earliest = Some(earliest.map_or(until, |e| e.min(until)));
                }
                continue;
            }
            let last = timestamp(&row["lastUsedAt"]).unwrap_or(0);
            let state = self
                .state
                .accounts
                .get(id)
                .filter(|s| s.last_used_at >= last);
            accounts.push(Account {
                id,
                priority: positive(&row["priority"]).unwrap_or(999),
                last: state.map_or(last, |s| s.last_used_at),
                count: state.map_or_else(
                    || row["consecutiveUseCount"].as_u64().unwrap_or(0),
                    |s| s.consecutive_use_count,
                ),
                backoff: row["backoffLevel"].as_u64().unwrap_or(0),
                remaining: quota.score.unwrap_or(-1.0),
            });
        }
        if accounts.is_empty() {
            if let Some(denial) = ineligible {
                return Ok(denial.terminal());
            }
            return Ok(if blocked {
                json!({"status":"blocked","httpStatus":if all_quota {429} else {503},
                "retryAtMs":earliest, "accountOrder":[]})
            } else {
                unavailable()
            });
        }
        if quota_enabled {
            accounts.sort_by(|a, b| {
                b.remaining
                    .total_cmp(&a.remaining)
                    .then(a.backoff.cmp(&b.backoff))
                    .then(a.last.cmp(&b.last))
                    .then(a.id.cmp(b.id))
            });
        } else {
            accounts.sort_by_key(|a| a.priority);
        }
        let pinned = [retry, preferred]
            .into_iter()
            .flatten()
            .find_map(|id| accounts.iter().position(|row| row.id == id));
        let strategy = text(&config["fallbackStrategy"])
            .or_else(|| text(&settings["fallbackStrategy"]))
            .unwrap_or("fill-first");
        let mut count = 1;
        let index = if let Some(found) = pinned {
            found
        } else if strategy == "session-sticky" {
            session_key(input)
                .as_deref()
                .or(preferred)
                .map_or(0, |s| stable_hash(s) % accounts.len())
        } else if strategy == "round-robin" {
            let sticky = positive(&config["stickyRoundRobinLimit"])
                .or_else(|| positive(&settings["stickyRoundRobinLimit"]))
                .unwrap_or(3);
            let newest = accounts
                .iter()
                .enumerate()
                .min_by_key(|(_, a)| (std::cmp::Reverse(a.last), a.priority))
                .unwrap()
                .0;
            let current = &accounts[newest];
            if current.last > 0 && current.count < sticky {
                count = current.count + 1;
                newest
            } else {
                accounts
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, a)| (a.last, a.priority))
                    .unwrap()
                    .0
            }
        } else {
            0
        };
        let chosen = accounts.remove(index);
        if pinned.is_none() && selected && matches!(strategy, "session-sticky" | "round-robin") {
            let last_used_at = accounts
                .iter()
                .map(|a| a.last)
                .max()
                .unwrap_or(0)
                .max(chosen.last)
                .saturating_add(1)
                .max(now);
            self.state.accounts.insert(
                chosen.id.to_owned(),
                AccountState {
                    last_used_at,
                    consecutive_use_count: if strategy == "round-robin" {
                        count
                    } else {
                        chosen.count
                    },
                },
            );
        }
        let mut order = vec![chosen.id];
        order.extend(accounts.iter().map(|a| a.id));
        Ok(
            json!({"status":"ready","httpStatus":200,"connectionId":chosen.id,"accountOrder":order,
            "strategy":match strategy {"session-sticky"|"round-robin"=>strategy,_=>"fill-first"} }),
        )
    }
}
