use super::*;
use axum::{
    body::{to_bytes, Body},
    extract::Extension,
};
use std::sync::atomic::{AtomicUsize, Ordering};
use tower::ServiceExt;

const ACCESS: &str = "local-gateway-test-key";
const UPSTREAM: &str = "upstream-example";
fn setup(config: Value) -> Router {
    build(config, Store::memory().unwrap(), |name| {
        Ok(if name == "API_KEY" { UPSTREAM } else { ACCESS }.to_string())
    })
    .unwrap()
}
async fn post(app: &Router, path: &str, body: Value) -> Response {
    let req = Request::post(path)
        .header("authorization", format!("Bearer {ACCESS}"))
        .header("cookie", "private=cookie")
        .header("x-request-id", "ignore")
        .body(Body::from(body.to_string()))
        .unwrap();
    app.clone()
        .layer(Extension(ConnectInfo(
            "127.0.0.1:1000".parse::<SocketAddr>().unwrap(),
        )))
        .oneshot(req)
        .await
        .unwrap()
}
async fn data(res: Response) -> Value {
    let status = res.status();
    let raw = to_bytes(res.into_body(), 1 << 20).await.unwrap();
    assert!(
        status.is_success(),
        "{} {}",
        status,
        String::from_utf8_lossy(&raw)
    );
    serde_json::from_slice(&raw).unwrap()
}
async fn fixture() -> (String, Arc<AtomicUsize>) {
    let count = Arc::new(AtomicUsize::new(0));
    let got = count.clone();
    let server=Router::new().fallback(move|req:Request|{
        let got=got.clone();
        async move {
            got.fetch_add(1,Ordering::SeqCst);
            let headers=req.headers();
            assert!(!headers.contains_key("cookie"));
            assert!(!headers.contains_key("x-request-id"));
            let path=req.uri().path().to_owned();
            if path=="/chat"{
                assert_eq!(headers[header::AUTHORIZATION],format!("Bearer {UPSTREAM}"));
            }
            if path=="/busy"{return (StatusCode::TOO_MANY_REQUESTS,[("Retry-After","60")],"busy").into_response()}
            if path=="/uncertain"{return (StatusCode::BAD_GATEWAY,"unknown").into_response()}
            if path=="/messages"{
                assert_eq!(headers["x-api-key"],UPSTREAM);
                assert_eq!(headers["anthropic-version"],"2023-06-01");
                return Json(json!({"id":"msg_mock","type":"message","role":"assistant","model":"m","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":1,"output_tokens":2},"stop_reason":"end_turn"})).into_response()
            }
            if path=="/models/gemini-local:generateContent"{
                assert_eq!(headers["x-goog-api-key"],UPSTREAM);
            }
            let v:Value=serde_json::from_slice(&to_bytes(req.into_body(),1<<20).await.unwrap()).unwrap();
            Json(json!({"path":path,"received":v})).into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
    (url, count)
}
#[test]
fn reject_ambient_or_arbitrary_credentials() {
    for text in [
        "http://example.org",
        "https://a:b@example.org",
        "file:///foo",
        "https://example.org/?token=test",
        "http://127.0.0.1@public.example",
        "https://public.example/#x",
    ] {
        assert!(checked_url(text).is_err(), "{text}")
    }
    assert!(checked_url("http://[::1]:9999/api/chat").is_ok());
    let mut h = HeaderMap::new();
    assert!(!authenticated(&h, ACCESS));
    h.insert("x-api-key", HeaderValue::from_static(ACCESS));
    assert!(authenticated(&h, ACCESS));
    h.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer other"),
    );
    assert!(!authenticated(&h, ACCESS));
}
#[tokio::test]
async fn catalog_api_key_contracts() {
    for (id, format, model, expected, auth) in [
        (
            "openai",
            "openai",
            "gpt-4o",
            "https://api.openai.com/v1/chat/completions",
            "authorization",
        ),
        (
            "openai",
            "openai-responses",
            "gpt-4o",
            "https://api.openai.com/v1/responses",
            "authorization",
        ),
        (
            "anthropic",
            "claude",
            "claude-sonnet-4-5",
            "https://api.anthropic.com/v1/messages",
            "x-api-key",
        ),
        (
            "deepseek",
            "openai",
            "deepseek-chat",
            "https://api.deepseek.com/chat/completions",
            "authorization",
        ),
        (
            "gemini",
            "gemini",
            "gemini-test",
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent",
            "x-goog-api-key",
        ),
        (
            "openai",
            "embedding",
            "text-embedding-3-small",
            "https://api.openai.com/v1/embeddings",
            "authorization",
        ),
        (
            "openai",
            "image",
            "gpt-image-1",
            "https://api.openai.com/v1/images/generations",
            "authorization",
        ),
        (
            "openai",
            "tts",
            "tts-1",
            "https://api.openai.com/v1/audio/speech",
            "authorization",
        ),
    ] {
        let c = Connection {
            provider: id.into(),
            key: Some(UPSTREAM.into()),
            url: None,
            models: vec![],
            protocol: None,
        };
        let kind = if matches!(format, "embedding" | "image" | "tts") {
            format
        } else {
            "llm"
        };
        let req = prepare(
            &http::client().unwrap(),
            &c,
            format,
            kind,
            model,
            &json!({"messages":[]}),
            &HeaderMap::new(),
        )
        .unwrap()
        .request
        .build()
        .unwrap();
        assert_eq!(req.url().as_str(), expected);
        assert!(req.headers()[auth].is_sensitive());
    }
}
#[tokio::test]
async fn fallback_only_before_acceptance_and_uses_cooldown() {
    let (url, n) = fixture().await;
    let app = setup(json!({"aliases":{"fast":"local/m"},"connections":[
        {"id":"one","provider":"local","url":format!("{url}/busy"),"format":"openai","priority":1},
        {"id":"two","provider":"local","url":format!("{url}/chat"),"format":"openai","priority":2,"key_env":"API_KEY"}]}));
    for _ in 0..2 {
        let v = data(
            post(
                &app,
                "/v1/chat/completions",
                json!({"model":"fast","messages":[],"extra":{"thoughtSignature":"opaque"}}),
            )
            .await,
        )
        .await;
        assert_eq!(v["received"]["model"], "m");
        assert_eq!(v["received"]["extra"]["thoughtSignature"], "opaque");
    }
    assert_eq!(n.load(Ordering::SeqCst), 3);
    let app = setup(
        json!({"combos":[{"name":"pool","models":["local/m","backup/m"]}],"connections":[
        {"id":"one","provider":"local","url":format!("{url}/uncertain"),"format":"openai"},
        {"id":"two","provider":"backup","url":format!("{url}/chat"),"format":"openai","key_env":"API_KEY"}]}),
    );
    let result = post(
        &app,
        "/v1/chat/completions",
        json!({"model":"pool","messages":[]}),
    )
    .await;
    assert_eq!(result.status(), 502);
    assert_eq!(n.load(Ordering::SeqCst), 4);
}
#[tokio::test]
async fn cross_format_and_gemini_route() {
    let (url, n) = fixture().await;
    let app = setup(json!({"connections":[
        {"id":"one","provider":"local","url":format!("{url}/messages"),"format":"claude","key_env":"API_KEY"},
        {"id":"two","provider":"gemini","url":format!("{url}/models"),"format":"gemini","key_env":"API_KEY"}]}));
    let v = data(
        post(
            &app,
            "/v1/v1/chat/completions",
            json!({"model":"local/m","max_tokens":12,"messages":[{"role":"user","content":"hi"}]}),
        )
        .await,
    )
    .await;
    assert_eq!(v["choices"][0]["message"]["content"], "ok");
    let v = data(
        post(
            &app,
            "/v1beta/models/gemini-local:generateContent",
            json!({"contents":[{"parts":[{"text":"hi","thoughtSignature":"opaque"}]}]}),
        )
        .await,
    )
    .await;
    assert!(v["received"].get("model").is_none());
    assert_eq!(
        v["received"]["contents"][0]["parts"][0]["thoughtSignature"],
        "opaque"
    );
    assert_eq!(n.load(Ordering::SeqCst), 2);
}
#[tokio::test]
async fn bounded_encoding_and_local_count() {
    let app = setup(json!({"connections":[]}));
    let request = json!({"model":"local/m","messages":[{"role":"user","content":"🦊"}]});
    let compressed = zstd::encode_all(request.to_string().as_bytes(), 1).unwrap();
    let req = Request::post("/v1/messages/count_tokens")
        .header("x-api-key", ACCESS)
        .header("content-encoding", "zstd")
        .body(Body::from(compressed))
        .unwrap();
    let resp = app
        .layer(Extension(ConnectInfo(
            "127.0.0.1:1000".parse::<SocketAddr>().unwrap(),
        )))
        .oneshot(req)
        .await
        .unwrap();
    assert_eq!(data(resp).await, ingress::count_tokens(&request));
}

#[tokio::test]
async fn multipart_audio_preserves_binary_and_repeated_options() {
    let original=b"--upload\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nopenai/whisper-1\r\n--upload\r\nContent-Disposition: form-data; name=\"file\"; filename=\"sample.wav\"\r\nContent-Type: audio/wav\r\n\r\n\x00\xff\x80\r\n--upload\r\nContent-Disposition: form-data; name=\"timestamp_granularities[]\"\r\n\r\nword\r\n--upload\r\nContent-Disposition: form-data; name=\"timestamp_granularities[]\"\r\n\r\nsegment\r\n--upload--\r\n";
    let req = Request::post("/v1/audio/transcriptions")
        .header("content-type", "multipart/form-data; boundary=upload")
        .body(Body::from(&original[..]))
        .unwrap();
    let input = audio::Audio::read(req).await.unwrap();
    assert_eq!(input.model, "openai/whisper-1");
    let mut built = http::client()
        .unwrap()
        .post("http://localhost/test")
        .multipart(input.form("whisper-1").unwrap())
        .build()
        .unwrap();
    let wire = to_bytes(Body::new(built.body_mut().take().unwrap()), 1 << 20)
        .await
        .unwrap();
    assert!(wire.windows(3).any(|w| w == [0, 255, 128]));
    let text = String::from_utf8_lossy(&wire);
    assert_eq!(text.matches("timestamp_granularities").count(), 2);
    assert!(!text.contains("openai/"));
    assert!(text.contains("whisper-1"));
}
#[tokio::test]
async fn alias_is_resolved_before_translation_and_wrong_services_cannot_receive_chat() {
    let c = Connection {
        provider: "openai".into(),
        key: Some(UPSTREAM.into()),
        url: None,
        protocol: None,
        models: vec![],
    };
    let body =
        json!({"model":"fast","messages":[{"role":"user","content":"hello"}],"max_tokens":44});
    let req = prepare(
        &http::client().unwrap(),
        &c,
        "claude",
        "llm",
        "gpt-5.4",
        &body,
        &HeaderMap::new(),
    )
    .unwrap()
    .request
    .build()
    .unwrap();
    let data: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
    assert_eq!(data["model"], "gpt-5.4");
    assert_eq!(data["max_completion_tokens"], 44);
    let stt = Connection {
        provider: "assemblyai".to_owned(),
        ..c
    };
    assert!(prepare(
        &http::client().unwrap(),
        &stt,
        "openai",
        "llm",
        "x",
        &body,
        &HeaderMap::new()
    )
    .is_err());
}
#[tokio::test]
async fn custom_route_prefix_and_search_selector_roundtrip() {
    let (url, n) = fixture().await;
    let app = setup(
        json!({"connections":[{"id":"custom","provider":"local-test","prefix":"lab","url":format!("{url}/search"),"format":"webSearch"}]}),
    );
    let res = data(
        post(
            &app,
            "/v1/search",
            json!({"provider":"lab","query":"alpha"}),
        )
        .await,
    )
    .await;
    assert_eq!(res["received"]["query"], "alpha");
    assert_eq!(res["received"]["model"], "search");
    assert_eq!(n.load(Ordering::SeqCst), 1);
}
#[tokio::test]
async fn refuse_replay_after_usage_or_uncertain_rate_error() {
    for (body, ok) in [
        (r#"{"error":{"message":"rate limited"}}"#, true),
        (
            r#"{"error":{"message":"rate limited"},"usage":{"input_tokens":3}}"#,
            false,
        ),
        (
            r#"{"error":{"usageMetadata":{"promptTokenCount":2}}}"#,
            false,
        ),
        (r#"{"choices":[{}]}"#, false),
        ("truncated", false),
    ] {
        let mut r = Response::new(Body::from(body));
        r.headers_mut()
            .insert(header::CONTENT_LENGTH, body.len().into());
        assert_eq!(rate_rejection(r, false).await.is_ok(), ok);
    }
}
#[test]
fn claude_56_wire_guards() {
    for model in ["claude-sonnet-5-6", "claude-opus-5.6"] {
        for bad in [
            json!({"temperature":0.1}),
            json!({"top_k":1}),
            json!({"thinking":{"type":"disabled"}}),
            json!({"tool_choice":{"type":"any"}}),
            json!({"messages":[{"role":"assistant"}]}),
        ] {
            assert!(validate_messages(model, &bad).is_err());
        }
        assert!(validate_messages(
            model,
            &json!({"thinking":{"type":"adaptive"},"tool_choice":{"type":"auto"}})
        )
        .is_ok());
    }
    let reply=translate::response("claude","openai",&json!({"id":"msg_test","model":"claude-opus-5-6","role":"assistant","content":[{"type":"text","text":"partial"}],"stop_reason":"schema_enforcement_failed"})).unwrap();
    assert_eq!(
        reply["choices"][0]["finish_reason"],
        "schema_enforcement_failed"
    );
}
#[tokio::test]
async fn block_mixed_policy_and_quota_before_retry() {
    let b = r#"{"error":{"code":403,"status":"PERMISSION_DENIED","message":"quota"}}"#;
    let mut r = Response::new(Body::from(b));
    r.headers_mut()
        .insert(header::CONTENT_LENGTH, b.len().into());
    assert!(rate_rejection(r, false).await.is_err());
}

#[tokio::test]
async fn native_responses_preserve_typed_tools_and_replay_items() {
    let (url, n) = fixture().await;
    let app = setup(
        json!({"connections":[{"id":"custom","provider":"fixtures","url":format!("{url}/responses"),"format":"openai-responses"}]}),
    );
    let body = json!({"model":"fixtures/x","previous_response_id":"resp_01",
        "tools":[{"type":"function","name":"example","strict":true,"parameters":{"type":"object","additionalProperties":false,"properties":{}}}],
        "input":[{"type":"reasoning","id":"rs_01","encrypted_content":"opaque","summary":[]},
        {"type":"function_call_output","call_id":"call_01","output":[{"type":"input_audio","input_audio":{"data":"AA==","format":"wav"}}]}]});
    let got = data(post(&app, "/responses", body.clone()).await).await;
    for key in ["input", "tools", "previous_response_id"] {
        assert_eq!(got["received"][key], body[key]);
    }
    assert_eq!(n.load(Ordering::SeqCst), 1);
}

#[test]
fn claude_tool_versions_budgets_and_fallbacks() {
    for body in [
        json!({"tools":[{"type":"computer_20251124"}]}),
        json!({"tools":[{"type":"advisor_20260301","model":"claude-sonnet-5-6"}]}),
        json!({"fallbacks":[{"model":"unknown"}]}),
        json!({"thinking":{"type":"adaptive","budget_tokens":100}}),
        json!({"max_tokens":128001}),
        json!({"output_config":{"effort":"minimal"}}),
    ] {
        assert!(validate_messages("claude-opus-5-6", &body).is_err());
    }
    assert!(validate_messages("claude-sonnet-5-6",&json!({"tools":[{"type":"computer_toolset_20260801"}],"output_config":{"effort":"medium"},"max_tokens":128000})).is_ok());
}

#[test]
fn voyage_header_is_derived_from_wire_model() {
    let c = Connection {
        provider: "voyage-ai".into(),
        key: Some(UPSTREAM.into()),
        url: None,
        protocol: None,
        models: vec![],
    };
    let out = prepare(
        &http::client().unwrap(),
        &c,
        "embedding",
        "embedding",
        "voyage-4-large",
        &json!({"model":"alias","input":"text"}),
        &HeaderMap::new(),
    )
    .unwrap();
    let r = out.request.build().unwrap();
    let data: Value = serde_json::from_slice(r.body().unwrap().as_bytes().unwrap()).unwrap();
    assert_eq!(
        data["model"].as_str().unwrap(),
        r.headers()["x-voyage-model"].to_str().unwrap()
    );
}

#[test]
fn code_assist_always_requires_bound_oauth_but_custom_names_are_not_reserved() {
    let profile = |provider: &str, url: &str| {
        build(
            json!({"connections":[{"id":"one","provider":provider,"url":url,"format":"gemini"}]}),
            Store::memory().unwrap(),
            |_| Ok(ACCESS.to_string()),
        )
    };
    for provider in ["ag", "antigravity", "gc", "gemini-cli"] {
        let Err(error) = profile(provider, "http://127.0.0.1:8000/models") else {
            panic!("Code Assist preset was accepted in native mode");
        };
        assert!(error.to_string().contains("Code Assist"));
    }
    for url in [
        "https://cloudcode-pa.googleapis.com/v1internal",
        "https://daily-cloudcode-pa.googleapis.com/",
        "https://daily-cloudcode-pa.sandbox.googleapis.com./",
        "https://aicode.googleapis.com/",
    ] {
        assert!(profile("custom", url).is_err());
    }
    for provider in ["gemini", "gemini-team", "my-antigravity-test", "local-ag"] {
        assert!(profile(provider, "http://127.0.0.1:8000/models").is_ok());
    }
}

#[tokio::test]
async fn gemini_binding_overrides_are_rejected_before_dispatch_and_schema_data_is_untouched() {
    let (url, n) = fixture().await;
    let app = setup(json!({"connections":[
        {"id":"one","provider":"gemini","format":"gemini","url":format!("{url}/models"),"key_env":"API_KEY"},
        {"id":"two","provider":"local","format":"gemini","url":format!("{url}/models"),"key_env":"API_KEY"}]}));
    for body in [
        json!({"project":"private-project"}),
        json!({"request":{"project_id":"private-project"}}),
        json!({"config":{"quotaProjectId":"private-project"}}),
        json!({"account_id":"private-project"}),
        json!({"cloudaicompanionProject":{"id":"private-project"}}),
        json!({"providerOptions":{"google":{"userProject":"private-project"}}}),
        json!({"googleEligibility":{"tierId":"private-project"}}),
        json!({"connectionId":"private-project"}),
        json!({"x-goog-user-project":"private-project"}),
    ] {
        for path in [
            "/v1beta/models/gemini-local:generateContent",
            "/v1beta/models/local/gemini-local:streamGenerateContent",
        ] {
            let r = post(&app, path, body.clone()).await;
            assert_eq!(r.status(), 400);
            let raw = to_bytes(r.into_body(), 1 << 16).await.unwrap();
            assert!(!String::from_utf8_lossy(&raw).contains("private-project"));
        }
    }
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-goog-user-project",
        HeaderValue::from_static("client-project"),
    );
    assert!(google::binding_override(&json!({}), &headers));
    assert_eq!(n.load(Ordering::SeqCst), 0);
    let valid = json!({"contents":[{"parts":[{"functionCall":{"name":"lookup","args":{"account":"test","project":"test"}}}]}],
        "tools":[{"functionDeclarations":[{"name":"lookup","parameters":{"properties":{"project":{"type":"STRING"}}}}]}],
        "labels":{"project":"example"},"generationConfig":{"responseSchema":{"properties":{"projectId":{"type":"STRING"}}}}});
    let reply = data(
        post(
            &app,
            "/v1beta/models/gemini-local:generateContent",
            valid.clone(),
        )
        .await,
    )
    .await;
    assert_eq!(reply["received"], valid);
    assert_eq!(n.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn only_explicit_google_quota_evidence_allows_retry() {
    let rejection = |body: String| {
        Response::builder()
            .status(429)
            .header(header::CONTENT_LENGTH, body.len())
            .header(header::RETRY_AFTER, "30")
            .body(Body::from(body))
            .unwrap()
    };
    let quota = json!({"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[
        {"@type":"type.googleapis.com/google.rpc.ErrorInfo","domain":"generativelanguage.googleapis.com","reason":"QUOTA_EXCEEDED"},
        {"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"30s"}]}});
    let failure = json!({"error":{"code":429,"details":[{"@type":"type.googleapis.com/google.rpc.QuotaFailure",
        "violations":[{"quotaMetric":"requests","quotaId":"per-minute"}]}]}});
    for body in [
        quota.clone(),
        failure,
        json!({"error":{"code":"rate_limit_exceeded"}}),
    ] {
        assert!(rate_rejection(rejection(body.to_string()), true)
            .await
            .is_ok());
    }
    let mut mixed = quota.clone();
    mixed["error"]["message"] = "Account has been suspended".into();
    let mut charged = quota.clone();
    charged["usageMetadata"] = json!({"promptTokenCount":2});
    let mut unrelated = quota.clone();
    unrelated["error"]["details"][0]["domain"] = "notgoogleapis.com".into();
    for body in [
        mixed,
        charged,
        unrelated,
        json!({"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}),
        json!({"error":{"code":429,"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"3s"}]}}),
        json!({"error":{"message":"busy"}}),
        json!({"error":{"code":403,"type":"quota_exhausted"}}),
    ] {
        assert!(
            rate_rejection(rejection(body.to_string()), true)
                .await
                .is_err(),
            "{body}"
        );
    }
    for google in [false, true] {
        let mut r = rejection(quota.to_string());
        r.headers_mut()
            .append("x-should-retry", HeaderValue::from_static("true"));
        r.headers_mut()
            .append("x-should-retry", HeaderValue::from_static("FALSE"));
        assert!(rate_rejection(r, google).await.is_err());
    }
    for plain in ["", "busy", "rate limit exceeded"] {
        let mut r = rejection(plain.into());
        r.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
        assert!(rate_rejection(r, true).await.is_err());
    }
}

#[tokio::test]
async fn ambiguous_google_429_stops_before_any_account_or_combo_fallback() {
    let count = Arc::new(AtomicUsize::new(0));
    let observed = count.clone();
    let server=Router::new().fallback(move|req:Request|{
        let observed=observed.clone();
        async move{
            observed.fetch_add(1,Ordering::SeqCst);
            if req.uri().path().starts_with("/busy/"){
                (StatusCode::TOO_MANY_REQUESTS,Json(json!({"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"busy"}}))).into_response()
            }else{ Json(json!({"ok":true})).into_response() }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
    let app = setup(json!({"connections":[
        {"provider":"gemini","id":"first","priority":1,"url":format!("{url}/busy"),"format":"gemini"},
        {"provider":"gemini","id":"second","priority":2,"url":format!("{url}/backup"),"format":"gemini"}
    ]}));
    let r = post(
        &app,
        "/v1beta/models/gemini-local:generateContent",
        json!({"contents":[]}),
    )
    .await;
    assert_eq!(r.status(), 429);
    assert_eq!(r.headers()["x-should-retry"], "false");
    assert_eq!(count.load(Ordering::SeqCst), 1);
}
