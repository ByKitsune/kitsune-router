use super::*;

fn resolve(input: Value) -> Value {
    plan(&input).expect("valid plan")
}

fn order(result: &Value) -> Vec<&str> {
    result["routes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["route"].as_str().unwrap())
        .collect()
}

#[test]
fn reserved_prefix_and_legacy_member_forms_resolve_without_dropping_namespaces() {
    let result = resolve(json!({
        "body":{"model":"dev[1M]"},
        "nodes":[{"prefix":"cx","id":"not-codex"},{"prefix":"lab","id":"custom-id"}],
        "combos":[{"name":"dev","models":["nested","my-alias",{"provider":"ds","model":"deepseek-flash"}]},
        {"name":"nested","models":[{"fullModel":"cx/gpt-5.4"}]}],
        "aliases":{"dev":"openai/wrong", "my-alias":"lab/org/model/v1"}
    }));
    assert_eq!(
        order(&result),
        ["cx/gpt-5.4", "my-alias", "ds/deepseek-flash"]
    );
    assert_eq!(result["routes"][0]["provider"], "codex");
    assert_eq!(result["routes"][1]["provider"], "custom-id");
    assert_eq!(result["routes"][1]["model"], "org/model/v1");
    assert_eq!(result["routes"][2]["provider"], "deepseek");
    assert_eq!(result["tree"]["members"][0]["members"][0]["index"], 0);
    assert_eq!(result["routes"][2]["status"], "unbound");
}

#[test]
fn default_bare_provider_mapping_is_compatible_with_v1() {
    for (name, expected) in [
        ("claude-opus-5", "anthropic"),
        ("codex-auto-review", "codex"),
        ("gemini-2.5-pro", "gemini"),
        ("deepseek-r1", "openrouter"),
        ("ds/my-private-id", "deepseek"),
        ("unknown", "openai"),
    ] {
        assert_eq!(
            resolve(json!({"model":name}))["routes"][0]["provider"],
            expected
        );
    }
}

#[test]
fn disabled_and_retired_are_resolved_before_accounts_with_a_test_clock() {
    let input = json!({"model":"all","combos":{"all":["cc/claude-opus-5","openai/gpt-4-turbo","cx/gpt-5.4"]},
        "disabledModels":{"claude":["claude-opus-5"]},"connections":[],"nowMs":1792843200000_i64});
    let r = resolve(input.clone());
    assert_eq!(r["routes"][0]["httpStatus"], 403);
    assert_eq!(r["routes"][1]["httpStatus"], 410);
    assert_eq!(r["routes"][2]["status"], "noCredentials");
    let mut earlier = input;
    earlier["nowMs"] = json!(1792843199999_i64);
    assert_eq!(resolve(earlier)["routes"][1]["status"], "noCredentials");
}

#[test]
fn repeated_subgraphs_are_valid_but_cycles_and_excessive_fanout_fail() {
    let mut input = json!({"model":"a","combos":{"a":["b","b"],"b":["cc/z"]}});
    assert_eq!(
        resolve(input.clone())["routes"].as_array().unwrap().len(),
        2
    );
    input["combos"]["b"] = json!(["a"]);
    assert!(plan(&input).is_err());
    assert!(plan(&json!({"model":"a","aliases":{"a":"b","b":"a"}})).is_err());
    assert!(plan(&json!({"model":"a","combos":{"a":{"strategy":"fusion","models":["ds/x","ds/y"],"judgeModel":"a"}}})).is_err());
    assert!(plan(&json!({"model":"a","combos":{"a":vec!["cc/z"; MAX_NODES+1]}})).is_err());
    for bad in [
        json!(null),
        json!({}),
        json!({"model":"[1m]"}),
        json!({"model":"cx/"}),
        json!({"model":"a","combos":{"a":[]}}),
    ] {
        assert!(plan(&bad).is_err());
    }
}

#[test]
fn combo_rotation_is_explicit_and_does_not_mutate_caller() {
    let mut input = json!({"model":"loop","combos":{"loop":["openai/a","cx/b","deepseek/c"]},
        "settings":{"comboStrategy":"round-robin","comboStickyRoundRobinLimit":"2"}});
    let origin = input.clone();
    for first in [
        "openai/a",
        "openai/a",
        "cx/b",
        "cx/b",
        "deepseek/c",
        "deepseek/c",
        "openai/a",
    ] {
        let next = plan(&input).unwrap();
        assert_eq!(order(&next)[0], first);
        input["state"] = next["state"].clone();
    }
    assert_eq!(input["combos"], origin["combos"]);
    let state = input["state"].clone();
    input["cancelled"] = json!(true);
    let cancelled = resolve(input);
    assert_eq!(cancelled["httpStatus"], 499);
    assert_eq!(cancelled["state"], state);
    assert!(array(&cancelled["routes"]).is_empty());
}

#[test]
fn old_tool_results_and_user_media_apply_hard_and_soft_capabilities() {
    let r = resolve(
        json!({"model":"all","combos":{"all":["q/partial","q/medium","q/full","q/full2"]},
        "body":{"messages":[
            {"role":"assistant","images":["avoid"]},{"role":"system","content":"data:video/mpeg"},
            {"role":"tool","content":[{"type":"tool_result","content":[{"type":"image"}]}]},
            {"role":"user","content":[{"type":"document","source":{"media_type":"application/pdf"}}]}],
            "tools":[{"type":"web_search"},{"type":"function"}]},
        "capabilities":{
            "q/partial":{"vision":true},
            "q/medium":{"vision":true,"pdf":true,"search":true},
            "q/full":{"vision":true,"pdf":true,"search":true,"tools":true},
            "q/full2":{"vision":true,"pdf":true,"search":true,"tools":true}
        }}),
    );
    assert_eq!(
        r["requiredCapabilities"],
        json!(["pdf", "search", "tools", "vision"])
    );
    assert_eq!(order(&r), ["q/full", "q/full2", "q/medium", "q/partial"]);
}

#[test]
fn adapter_is_prepended_only_for_relevant_uncovered_modalities() {
    let mut input = json!({"model":"q/text","body":{"input":[{"type":"function_call_output","output":"data:audio/mp3;base64,xyz"}]},
        "settings":{"capacityAdapter":{
            "audioInput":{"models":["q/audio","q/audio"],"enabled":true},
            "vision":{"models":["q/unwanted"],"enabled":true}}},
        "capabilities":{"q/audio":{"audioInput":true},"q/unwanted":{"audioInput":true}}});
    let r = resolve(input.clone());
    assert_eq!(order(&r), ["q/audio", "q/text"]);
    assert_eq!(r["routes"][0]["capacityAdapter"], true);
    input["capabilities"]["q/text"] = json!({"audioInput":true});
    assert_eq!(order(&resolve(input)), ["q/text"]);
}

#[test]
fn gemini_legacy_media_and_native_catalog_mediate_fusion_panel() {
    let r = resolve(
        json!({"model":"panel","combos":{"panel":["cx/gpt-5.4","cc/claude-opus-5","openai/gpt-5.4"]},
        "settings":{"comboStrategies":{"panel":{"fallbackStrategy":"fusion","judgeModel":"ds/judge","fusionTuning":{"minPanel":15,"stragglerGraceMs":0}}}},
        "body":{"request":{"contents":[{"role":"user","parts":[{"inline_data":{"mime_type":"application/pdf"}}]}]}}}),
    );
    assert_eq!(r["kind"], "fusion");
    assert_eq!(
        order(&r),
        ["cc/claude-opus-5", "openai/gpt-5.4", "ds/judge"]
    );
    assert_eq!(r["tree"]["judge"]["index"], 2);
    assert_eq!(r["tree"]["tuning"]["minPanel"], 2);
    assert_eq!(r["tree"]["tuning"]["stragglerGraceMs"], 0);
    assert_eq!(r["tree"]["tuning"]["panelHardTimeoutMs"], 90000);
}

#[test]
fn soft_pin_cannot_escape_pool_and_retry_does_not_advance_rotation() {
    let mut input = json!({"model":"openai/a","nowMs":100,"preferredConnectionId":"foreign",
        "connections":[{"id":"foreign","provider":"codex"},{"id":"locked","provider":"openai","modelLock___all":110},
        {"id":"x","provider":"openai","priority":1},{"id":"y","provider":"openai","priority":2}],
        "settings":{"fallbackStrategy":"round-robin","stickyRoundRobinLimit":2}});
    for id in ["x", "x", "y", "y", "x"] {
        let r = resolve(input.clone());
        assert_eq!(r["routes"][0]["connectionId"], id);
        input["state"] = r["state"].clone();
    }
    input["retryConnectionId"] = json!("y");
    let retry = resolve(input.clone());
    assert_eq!(retry["routes"][0]["connectionId"], "y");
    assert_eq!(retry["state"], input["state"]);
    input["excludeConnectionIds"] = json!(["y"]);
    assert_eq!(resolve(input)["routes"][0]["connectionId"], "x");
}

#[test]
fn quota_windows_use_latest_within_and_earliest_across_accounts() {
    let input = json!({"model":"cx/gpt-5.4","nowMs":100,"connections":[
        {"id":"a","provider":"codex","quotas":{"weekly":{"remaining":0,"resetAt":120},"monthly":{"used":8,"total":8,"resetAt":160}}},
        {"id":"b","provider":"codex","quotas":{"weekly":{"remainingPercentage":"0","resetAt":150}}}]});
    let r = resolve(input.clone());
    assert_eq!(r["routes"][0]["httpStatus"], 429);
    assert_eq!(r["routes"][0]["retryAtMs"], 150);
    let mut after = input;
    after["nowMs"] = json!(150);
    assert_eq!(resolve(after)["routes"][0]["connectionId"], "b");
}

#[test]
fn quota_family_and_lock_identity_are_scoped() {
    let mut input = json!({"model":"cx/gpt-5.4","nowMs":100,"connections":[
        {"id":"a","provider":"codex","quotas":{"session":{"remainingPercentage":99},"review_weekly":{"remaining":0}}},
        {"id":"b","provider":"codex","quotas":{"session":{"remainingPercentage":75}}},
        {"id":"c","provider":"codex","modelLock_gpt-5.4(high)":150}]});
    assert_eq!(
        resolve(input.clone())["routes"][0]["accountOrder"],
        json!(["a", "b"])
    );
    input["model"] = json!("cx/gpt-5.4-review");
    assert_eq!(
        resolve(input)["routes"][0]["accountOrder"],
        json!(["b", "c"])
    );
}

#[test]
fn claude_unknown_quota_and_unrelated_exhaustion_do_not_block() {
    let mut input = json!({"model":"cc/claude-sonnet-5","nowMs":1000,"connections":[
        {"id":"a","provider":"claude","quotas":{"session (5h)":{"remainingPercentage":0},"weekly opus (7d)":{"remaining":0}}},
        {"id":"b","provider":"claude","claudeAccessFailure":"claude_account_on_hold"},
        {"id":"c","provider":"claude","isActive":false}]});
    assert_eq!(
        resolve(input.clone())["routes"][0]["accountOrder"],
        json!(["a"])
    );
    input["model"] = json!("cc/claude-opus-5");
    assert_eq!(resolve(input.clone())["routes"][0]["status"], "blocked");
    input["settings"] = json!({"quotaAwareSelection":false});
    assert_eq!(resolve(input)["routes"][0]["connectionId"], "a");
}

#[test]
fn sessions_are_stable_and_quotas_honor_unknown_and_stale_snapshots() {
    let mut input = json!({"nowMs":400000,"sessionKey":"percobaan • 🦊","settings":{"fallbackStrategy":"session-sticky"},
        "connections":[{"id":"a","provider":"codex"},{"id":"b","provider":"codex"}],
        "quotaSnapshots":{"a":{"fetchedAt":1,"quotas":{"weekly":{"remaining":0}}}}});
    let a = select_accounts(&input, "cx", "gpt-5.4").unwrap();
    assert_eq!(array(&a["accountOrder"]).len(), 2);
    assert_eq!(a, select_accounts(&input, "cx", "gpt-5.4").unwrap());
    input["excludeConnectionIds"] = json!([a["connectionId"]]);
    let b = select_accounts(&input, "cx", "gpt-5.4").unwrap();
    assert_ne!(a["connectionId"], b["connectionId"]);
}

#[test]
fn noauth_proxy_never_downgrades_to_direct_when_required() {
    let mut input = json!({"model":"oc/private","settings":{"providerStrategies":{"opencode":{"rotateStrategy":"round-robin"}}}});
    assert_eq!(
        resolve(input.clone())["routes"][0]["status"],
        "noCredentials"
    );
    input["proxyPools"] = json!([{"id":"a","isActive":false},{"id":"b","isActive":true}]);
    let r = resolve(input.clone());
    assert_eq!(r["routes"][0]["connectionId"], "noauth:opencode:b");
    input["excludeConnectionIds"] = json!(["noauth:opencode:b"]);
    assert_eq!(resolve(input)["routes"][0]["status"], "noCredentials");
}

#[test]
fn dry_run_output_does_not_reflect_untrusted_bodies_or_credentials() {
    let secret = "do-not-echo-this-value";
    let input = json!({"model":"cx/gpt-5.4","body":{"messages":[{"role":"user","content":secret}]},
        "headers":{"authorization":secret},"connections":[{"provider":"codex","id":"x","apiKey":secret,"refreshToken":secret}],
        "settings":{"comboStrategies":{"unused":{"private":secret}}},"failure":{"status":403,"message":secret}});
    assert!(!resolve(input).to_string().contains(secret));
}

#[test]
fn cancellation_and_paid_attempts_never_replay() {
    for guard in [
        "cancelled",
        "committed",
        "usageIncurred",
        "acceptanceUncertain",
        "accepted",
        "localRoutingFailure",
        "credentialsSuperseded",
        "noRetry",
    ] {
        let mut failed = json!({"status":502});
        failed[guard] = json!(true);
        let decision = retry_decision(&failed).unwrap();
        assert_eq!(decision["action"], "stop", "{guard}");
        if guard == "cancelled" {
            assert_eq!(decision["status"], 499);
        }
    }
    for code in [
        "usage_acceptance_failed",
        "usage_accounting_uncertain",
        "upstream_incomplete_choices",
        "missing_thought_signature",
        "client_not_allowed",
    ] {
        assert_eq!(
            retry_decision(&json!({"status":503,"code":code})).unwrap()["action"],
            "stop"
        );
    }
    let paid =
        retry_decision(&json!({"status":429,"usage":{"input_tokens":15},"nowMs":100})).unwrap();
    assert_eq!(paid["action"], "stop");
    assert_eq!(paid["retryAtMs"], 2100);
}

#[test]
fn transient_budget_is_bounded_and_distinct_from_validation() {
    let cases = [
        (json!({"status":503}), "sameAccount"),
        (
            json!({"status":503,"sameAccountRetried":true}),
            "nextAccount",
        ),
        (
            json!({"status":503,"sameAccountRetried":true,"consecutiveSameErrors":3}),
            "nextModel",
        ),
        (json!({"status":502,"attempts":4,"maxAttempts":4}), "stop"),
        (
            json!({"status":400,"message":"invalid role 'quota exceeded'","retryAfter":1}),
            "stop",
        ),
        (
            json!({"status":400,"code":"context_length_exceeded"}),
            "nextModel",
        ),
        (
            json!({"status":400,"accountServiceTierDenied":true}),
            "stop",
        ),
        (json!({"status":401,"canRefresh":true}), "stop"),
        (
            json!({"status":403,"provider":"claude","canRefresh":true}),
            "stop",
        ),
        (
            json!({"status":401,"canRefresh":true,"refreshTried":true}),
            "stop",
        ),
        (
            json!({"status":401,"provider":"codex","code":"token_revoked","canRefresh":true}),
            "stop",
        ),
        (
            json!({"status":500,"headers":{"x-should-retry":"false"}}),
            "stop",
        ),
        (json!({"status":502,"nowMs":50,"deadlineMs":50}), "stop"),
    ];
    for (metadata, expected) in cases {
        assert_eq!(
            retry_decision(&metadata).unwrap()["action"],
            expected,
            "{metadata}"
        );
    }
}

#[test]
fn provider_reset_and_quota_backoff_preserve_scope() {
    for (level, expected) in [(0, 2000), (1, 4000), (15, 300000)] {
        let d = retry_decision(&json!({"status":429,"backoffLevel":level})).unwrap();
        assert_eq!(d["cooldownMs"], expected);
    }
    let d = retry_decision(
        &json!({"status":400,"code":"subscription_sharing_usage_limit_exceeded",
        "retryAfter":"Thu, 01 Jan 1970 00:01:00 GMT","nowMs":500}),
    )
    .unwrap();
    assert_eq!(d["cooldownMs"], 59500);
    assert_eq!(d["status"], 429);
    assert_eq!(d["lockScope"], "account");
    let d =
        retry_decision(&json!({"status":429,"retryAfter":"2.5","nowMs":1000,"resetsAtMs":5000}))
            .unwrap();
    assert_eq!(d["retryAtMs"], 5000);
    let d = retry_decision(&json!({"status":403,"code":"insufficient_balance"})).unwrap();
    assert_eq!(d["status"], 403);
    assert_eq!(d["reason"], "policy_denied");
}

#[test]
fn strict_native_profiles_allow_no_implicit_accounts_or_alias_bypass() {
    let mut cfg = json!({"model":"fast","configuredProfilesOnly":true,
        "aliases":{"fast":"opencode/allowed"},"preferredConnectionId":"wrong",
        "connections":[{"id":"wrong","provider":"opencode","models":["other"]},
        {"id":"actual","provider":"opencode","models":["allowed"]},
        {"id":"disabled","provider":"opencode","isActive":false}]});
    let route = &plan(&cfg).unwrap()["routes"][0];
    assert_eq!(route["status"], "ready");
    assert_eq!(route["accountOrder"], json!(["actual"]));
    cfg["model"] = json!("opencode/unknown");
    assert_eq!(plan(&cfg).unwrap()["routes"][0]["status"], "noCredentials");
    cfg["model"] = json!("edge-tts/voice");
    assert_eq!(plan(&cfg).unwrap()["routes"][0]["status"], "noCredentials");
    cfg["connections"] = Value::Null;
    assert_eq!(plan(&cfg).unwrap()["routes"][0]["status"], "noCredentials");
    cfg["configuredProfilesOnly"] = json!(false);
    assert_eq!(plan(&cfg).unwrap()["routes"][0]["connectionId"], "noauth");
}

fn assist_account(id: &str, tier: &str) -> Value {
    json!({"provider":"antigravity","id":id,"providerSpecificData":{"subscriptionInfo":{
        "currentTier":{"id":tier,"hasAcceptedTos":true},"cloudaicompanionProject":{"id":"private-binding"}
    }}})
}

#[test]
fn code_assist_uses_exact_active_tier_and_project_only() {
    let mut cfg = json!({"model":"ag/gemini-3.8-flash","connections":[assist_account("a","base")],
        "settings":{"providerStrategies":{"antigravity":{"requiredTierId":"paid"}}},
        "body":{"accountTier":"paid","projectId":"private-binding","service_tier":"priority","paidTier":{"id":"paid"}},
        "headers":{"x-goog-user-project":"private-binding"}});
    let row = &mut cfg["connections"][0]["providerSpecificData"]["subscriptionInfo"];
    row["allowedTiers"] = json!([{"isDefault":true,"id":"paid"}]);
    assert_eq!(resolve(cfg.clone())["status"], "policyDenied");
    cfg["connections"][0]["providerSpecificData"]["subscriptionInfo"]["paidTier"] =
        json!({"id":"paid"});
    let ready = resolve(cfg.clone());
    assert_eq!(ready["routes"][0]["connectionId"], "a");
    assert!(!ready.to_string().contains("private-binding"));
    cfg["connections"][0]["projectId"] = json!("different");
    assert_eq!(resolve(cfg.clone())["status"], "eligibilityUnavailable");
    cfg["connections"][0] = json!({"id":"a","provider":"antigravity","accountTier":"paid","projectId":"private-binding"});
    assert_eq!(resolve(cfg.clone())["status"], "eligibilityUnavailable");
    cfg["connections"][0] = json!({"id":"a","provider":"antigravity","currentTier":{"id":"paid"}});
    assert_eq!(resolve(cfg.clone())["httpStatus"], 503);
    cfg["connections"][0] = json!({"id":"a","provider":"antigravity","googleEligibility":{"state":"eligible","eligible":true,"tierId":"paid"}});
    assert_eq!(resolve(cfg.clone())["routes"][0]["status"], "ready");
    cfg["connections"][0]["googleEligibility"]["stale"] = true.into();
    assert_eq!(resolve(cfg)["httpStatus"], 503);
}

#[test]
fn google_tier_specific_restrictions_ignore_unrelated_offers_and_validate_active_id() {
    let mut input = json!({"model":"gemini-cli/gemini-2.5-pro","connections":[{
        "id":"one","provider":"gemini-cli","projectAvailable":true,
        "currentTier":{"id":"base"},"paidTier":{"id":"paid"},
        "ineligibleTiers":[{"tierId":"other","reasonCode":"VALIDATION_REQUIRED"}]
    }]});
    assert_eq!(resolve(input.clone())["routes"][0]["connectionId"], "one");
    input["connections"][0]["ineligibleTiers"][0]["tierId"] = "paid".into();
    assert_eq!(resolve(input.clone())["status"], "policyDenied");
    input["connections"][0]["ineligibleTiers"] = json!([]);
    input["connections"][0]["currentTier"]["hasAcceptedTos"] = false.into();
    assert_eq!(resolve(input)["status"], "policyDenied");
}

#[test]
fn gemini_api_key_no_automatic_code_assist_requirement() {
    let mut input = json!({"model":"gemini/gemini-2.5-pro","connections":[{"id":"key","provider":"gemini","authType":"apikey"}]});
    assert_eq!(resolve(input.clone())["routes"][0]["connectionId"], "key");
    input["settings"] = json!({"providerStrategies":{"gemini":{"allowedTiers":["alpha"]}}});
    assert_eq!(resolve(input.clone())["status"], "policyDenied");
    input["connections"][0]["accountTier"] = "alpha".into();
    assert_eq!(resolve(input.clone())["routes"][0]["connectionId"], "key");
    input["settings"]["providerStrategies"]["gemini"]["projectRequired"] = true.into();
    assert_eq!(resolve(input)["status"], "eligibilityUnavailable");
}

#[test]
fn ag_effort_selects_only_matching_account_before_pins_or_rotation() {
    let mut cfg = json!({"model":"smart","aliases":{"smart":"ag/gemini-3.8-flash"},
        "connections":[assist_account("base","standard"),assist_account("paid","premium")],
        "body":{"reasoning_effort":"high"},
        "settings":{"providerStrategies":{"antigravity":{
            "tierRequirements":{"gemini-3.8-flash-high":["premium"]}}}}});
    let planned = resolve(cfg.clone());
    assert_eq!(
        planned["routes"][0]["upstreamModel"],
        "gemini-3.8-flash-high(high)"
    );
    assert_eq!(planned["routes"][0]["accountOrder"], json!(["paid"]));
    cfg["preferredConnectionId"] = "base".into();
    assert_eq!(resolve(cfg.clone())["status"], "policyDenied");
    cfg["body"]["reasoning_effort"] = "medium".into();
    assert_eq!(resolve(cfg.clone())["routes"][0]["connectionId"], "base");
    cfg["model"] = "ag/gemini-3.8-flash-low(high)".into();
    assert_eq!(resolve(cfg.clone())["status"], "policyDenied");
    cfg["model"] = "ag/gemini-3.8-flash".into();
    cfg["body"]["reasoning_effort"] = "unsupported".into();
    assert_eq!(resolve(cfg)["status"], "policyDenied");
}

#[test]
fn google_quotas_apply_to_exact_tier_and_independent_family() {
    let mut cfg = json!({"model":"ag/gemini-3.8-flash","body":{"reasoning_effort":"high"},"nowMs":100,
        "connections":[assist_account("one","base")],
        "quotaSnapshots":{"one":{"quotas":{
          "gemini-3.8-flash-low":{"remainingPercentage":0,"resetAt":900},
          "gemini-3.8-flash":{"remainingPercentage":0,"resetAt":950},
          "claude_gpt_weekly":{"remainingPercentage":0,"resetAt":800},
          "gemini_session":{"remainingPercentage":0,"resetAt":99},
          "gemini_weekly":{"remainingPercentage":0}}}}});
    assert_eq!(resolve(cfg.clone())["routes"][0]["status"], "ready");
    cfg["quotaSnapshots"]["one"]["quotas"]["gemini-3.8-flash-high"] =
        json!({"remainingPercentage":0,"resetAt":150});
    cfg["quotaSnapshots"]["one"]["quotas"]["gemini_session"]["resetAt"] = 200.into();
    let decision = resolve(cfg.clone());
    assert_eq!(decision["routes"][0]["httpStatus"], 429);
    assert_eq!(decision["routes"][0]["retryAtMs"], 200);
    cfg["nowMs"] = 201.into();
    assert_eq!(resolve(cfg)["routes"][0]["status"], "ready");
}

#[test]
fn policy_denials_stop_the_entire_combo_and_preserve_rotation() {
    for patch in [
        json!({"suspended":true}),
        json!({"errorCode":403}),
        json!({"policyDenied":true}),
        json!({"googleEligibility":{"state":"validation_required","eligible":false}}),
    ] {
        let mut denied = assist_account("suspended", "base");
        denied
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let input = json!({"model":"fallback","combos":{"fallback":["lab/plain","ag/gemini-3.8-flash"]},
          "settings":{"comboStrategy":"round-robin","fallbackStrategy":"round-robin"},
          "connections":[{"id":"lab1","provider":"lab"},denied,assist_account("other","base")]});
        let result = resolve(input);
        assert_eq!(result["terminal"], true);
        assert_eq!(result["status"], "policyDenied");
        assert_eq!(result["state"]["combos"], json!({}));
        assert_eq!(result["state"]["accounts"], json!({}));
        assert!(array(&result["routes"])
            .iter()
            .all(|r| r["terminal"] == true
                && r["accountOrder"] == json!([])
                && r["connectionId"].is_null()));
    }
}

#[test]
fn policy_beats_quota_or_capacity_even_in_nested_google_error() {
    for (status, reason) in [
        (429, "TOS_VIOLATION"),
        (503, "SECURITY_POLICY_VIOLATED"),
        (500, "VALIDATION_REQUIRED"),
    ] {
        let f = json!({"status":status,"code":"quota_exceeded","message":"at capacity","retryAfter":1,
          "body":{"data":{"response":{"error":{"details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo",
            "domain":"cloudcode-pa.googleapis.com","reason":reason,"metadata":{"url":"private"}}]}}}}});
        assert!(policy_denied(&f));
        let outcome = retry_decision(&f).unwrap();
        assert_eq!(outcome["action"], "stop");
        assert_eq!(outcome["cooldownMs"], 0);
        assert!(!outcome.to_string().contains("private"));
    }
    for f in [
        json!({"status":403,"code":"quota_exceeded"}),
        json!({"status":429,"body":{"error":{"code":401}}}),
        json!({"status":429,"body":{"error":{"message":"Your account has been suspended."}}}),
        json!({"status":503,"body":{"error":{"status":"PERMISSION_DENIED"}}}),
    ] {
        assert!(policy_denied(&f));
        assert_eq!(retry_decision(&f).unwrap()["action"], "stop");
    }
    let real_quota = json!({"status":429,"body":{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"reason":"QUOTA_EXHAUSTED"}]}}});
    assert!(!policy_denied(&real_quota));
    assert_eq!(
        retry_decision(&real_quota).unwrap()["action"],
        "nextAccount"
    );
}

#[test]
fn denied_model_and_active_entitlement_are_hard_limits() {
    let mut cfg = json!({"model":"cx/gpt-5.4","nowMs":100,"connections":[{"id":"one","provider":"codex"}],
        "entitlementDenials":{"one":{"gpt-5.4":150}}});
    assert_eq!(resolve(cfg.clone())["status"], "policyDenied");
    cfg["nowMs"] = 150.into();
    assert_eq!(resolve(cfg.clone())["routes"][0]["connectionId"], "one");
    cfg["connections"][0]["deniedModels"] = json!(["cx/gpt-5.4"]);
    assert_eq!(resolve(cfg)["status"], "policyDenied");
}
