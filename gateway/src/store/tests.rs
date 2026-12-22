use super::*;
use rusqlite::params;
use tempfile::tempdir;

fn setup(db: &Connection) -> Result<()> {
    db.execute_batch(r#"
        INSERT INTO settings VALUES(1,'{"requireApiKey":true, "password":"PRIVATE", "oidcClientSecret":"PRIVATE","fallbackStrategy":"round-robin","stickyRoundRobinLimit":1, "providerStrategies":{"openai":{"apiKey":"PRIVATE","fallbackStrategy":"round-robin"}}}');
        INSERT INTO apiKeys(id,key,isActive,createdAt) VALUES('a','PRIVATE',1,'now'),('b','revoked',0,'now');
        INSERT INTO kv VALUES('modelAliases','fast','"openai/test"'),('modelAliases','legacy','{"provider":"deepseek","model":"x/y"}'),('disabledModels','openai','["retired"]');
        INSERT INTO kv VALUES('customModels','openai|custom|llm','{"providerAlias":"openai","id":"custom","type":"llm","caps":{"vision":true,"token":"PRIVATE"}}'),
            ('customModels','deleted','{"id":"orphan","providerAlias":"openai-compatible-removed"}');
        INSERT INTO combos(id,name,kind,models,createdAt,updatedAt) VALUES ('c','pool','llm','["fast",{"provider":"openai","model":"test"},{"fullModel":"fast"}]','now','now');
        INSERT INTO providerNodes(id,type,name,data,createdAt,updatedAt) VALUES('node','openai-compatible','PRIVATE','{"prefix":"local","baseUrl":"PRIVATE"}','now','now');
        INSERT INTO proxyPools VALUES('pool',1,'ok','{"proxyUrl":"PRIVATE"}','now','now');
        INSERT INTO providerConnections(id,provider,authType,priority,isActive,data,createdAt,updatedAt) VALUES
            ('blocked','openai','apikey',1,1,'{"modelLock___all":"2099-01-01T00:00:00Z","apiKey":"PRIVATE"}','now','now'),
            ('off','openai','apikey',2,0,'{"apiKey":"PRIVATE"}','now','now'),
            ('one','openai','apikey',3,1,'{"apiKey":"PRIVATE","providerSpecificData":{"baseUrl":"PRIVATE","prefix":"oa","enabledModels":["test"]},"testStatus":"active"}','now','now'),
            ('two','openai','apikey',4,1,'{"apiKey":"OTHER_PRIVATE","quotas":{"daily":{"remaining":4,"token":"PRIVATE"}}}','now','now'),
            ('restricted','claude','oauth',1,1,'{"claudeAccessFailure":"claude_account_on_hold","accessToken":"PRIVATE"}','now','now');
    "#)?;
    Ok(())
}

fn usage() -> Value {
    json!({"eventId":"e1","timestamp":"2025-04-03T09:40:12.114+07:00","provider":"claude","model":"sample",
        "endpoint":"/v1/messages?key=PRIVATE","apiKey":"PRIVATE","tokens":{"input_tokens":10,
        "cache_read_input_tokens":4,"cache_creation_input_tokens":3,"output_tokens":7,"other":"PRIVATE"}})
}

#[test]
fn snapshot_is_immutable_and_copy_is_independent() -> Result<()> {
    let tmp = tempdir()?;
    let data = tmp.path().join("V1 ?#%");
    fs::create_dir_all(data.join("db"))?;
    let source = data.join("db/data.sqlite");
    {
        let db = Connection::open(&source)?;
        db.execute_batch(SCHEMA)?;
        setup(&db)?;
    }
    let bytes = fs::read(&source)?;
    let snapshot = Store::open(&data)?;
    assert_eq!(snapshot.summary()?["tables"]["providerConnections"], 5);
    assert!(snapshot.enqueue_usage(&usage()).is_err());
    assert!(Store::create(&source).is_err());
    let out = tmp.path().join("private.sqlite");
    let copy = Store::isolated_copy(&source, &out)?;
    assert!(Store::isolated_copy(&source, &out).is_err());
    assert!(copy.enqueue_usage(&usage())?);
    drop(copy);
    let reopened = Store::create(&out)?;
    assert_eq!(reopened.summary()?["tables"]["usageOutbox"], 1);
    assert_eq!(snapshot.summary()?["tables"]["usageOutbox"], 0);
    assert!(fs::read(&source)? == bytes);
    assert_eq!(fs::read_dir(data.join("db"))?.count(), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&out)?.permissions().mode() & 0o777, 0o600);
    }
    Ok(())
}

#[test]
fn inspect_rejects_unsupported_snapshots_without_creating_files() -> Result<()> {
    let temp = tempdir()?;
    let path = temp.path().join("db.sqlite");
    assert!(Store::open(&path).is_err());
    assert!(!path.exists());
    let db = Connection::open(&path)?;
    db.execute_batch(SCHEMA)?;
    db.execute_batch("UPDATE _meta SET value='999' WHERE key='schemaVersion';")?;
    assert!(Store::open(&path).is_err());
    db.execute_batch("UPDATE _meta SET value='4' WHERE key='schemaVersion'; ALTER TABLE apiKeys ADD COLUMN tokenLimit INTEGER DEFAULT 1;")?;
    setup(&db)?;
    assert!(Store::open(&path).is_err());
    db.execute_batch("DELETE FROM apiKeys;")?;
    drop(db);
    assert!(Store::open(&path).is_ok());
    fs::write(temp.path().join("db.sqlite-wal"), b"not checkpointed")?;
    assert!(Store::open(&path).is_err());
    Ok(())
}

#[test]
fn normalize_config_without_exposing_secret_fields() -> Result<()> {
    let store = Store::memory()?;
    assert!(store.require_api_key()?);
    store.write(setup)?;
    assert!(store.validate_api_key("PRIVATE")?);
    assert!(!store.validate_api_key("revoked")?);
    assert!(!store.validate_api_key("private")?);
    assert!(!store.validate_api_key("")?);
    let view = store.routing_snapshot()?;
    assert!(!view.to_string().contains("PRIVATE"));
    assert!(!store.summary()?.to_string().contains("PRIVATE"));
    assert_eq!(view["aliases"]["legacy"], "deepseek/x/y");
    assert_eq!(view["aliases"]["fast"], "openai/test");
    assert_eq!(
        view["combos"][0]["models"],
        json!(["fast", "openai/test", "fast"])
    );
    assert_eq!(view["nodes"][0]["prefix"], "local");
    assert_eq!(view["customModels"].as_array().unwrap().len(), 1);
    assert_eq!(view["customModels"][0]["caps"]["vision"], true);
    let account = view["connections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "one")
        .unwrap();
    assert_eq!(
        account["providerSpecificData"],
        json!({"prefix":"oa","enabledModels":["test"]})
    );
    assert_eq!(view["settings"]["stickyRoundRobinLimit"], 1);
    assert_eq!(view["disabledModels"]["openai"][0], "retired");
    store.write(|db| {
        db.execute("UPDATE apiKeys SET isActive=0", [])?;
        db.execute("UPDATE settings SET data='{}'", [])?;
        Ok(())
    })?;
    assert!(!store.validate_api_key("PRIVATE")?);
    assert!(store.require_api_key()?);
    Ok(())
}

#[test]
fn rotation_filters_accounts_and_commits_runtime_with_revisions() -> Result<()> {
    let store = Store::memory()?;
    store.write(setup)?;
    assert!(store.select_connection("claude", "test", &[])?.is_none());
    for id in ["one", "two", "one", "two"] {
        let account = store.select_connection("openai", "test", &[])?.unwrap();
        assert_eq!(account.id, id);
        assert!(account.api_key().is_some());
    }
    let account = store
        .select_connection("openai", "test", &["one".into()])?
        .unwrap();
    assert_eq!(account.id, "two");
    assert!(store
        .select_connection("openai", "test", &["one".into(), "two".into()])?
        .is_none());
    assert_eq!(store.summary()?["tables"]["connectionRuntime"], 2);
    let revision: String = store.lock()?.query_row(
        "SELECT value FROM _meta WHERE key='cacheRevision:connectionRuntime:openai'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(revision, "5");
    Ok(())
}

#[test]
fn outbox_is_atomic_and_sanitized() -> Result<()> {
    let store = Store::memory()?;
    let event = usage();
    assert!(store.enqueue_usage(&event)?);
    assert!(!store.enqueue_usage(&event)?);
    let row: String = store
        .lock()?
        .query_row("SELECT payload FROM usageOutbox", [], |r| r.get(0))?;
    assert!(!row.contains("PRIVATE"));
    let value: Value = serde_json::from_str(&row)?;
    assert_eq!(value["timestamp"], "2025-04-03T02:40:12.114Z");
    assert_eq!(value["sourceTimestamp"], event["timestamp"]);
    assert_eq!(value["tokens"]["prompt_tokens"], 17);
    assert_eq!(value["tokens"]["total_tokens"], 24);
    assert!(value["cost"].is_null());
    let size: String = store.lock()?.query_row(
        "SELECT value FROM _meta WHERE key='usageOutboxBytes'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(size, row.len().to_string());
    let err: Result<()> = store.write(|db| {
        db.execute("DELETE FROM usageOutbox", [])?;
        anyhow::bail!("simulated transaction abort")
    });
    assert!(err.is_err());
    assert_eq!(store.summary()?["tables"]["usageOutbox"], 1);
    store.write(|db| {
        db.execute("DELETE FROM usageOutbox", [])?;
        db.execute(
            "INSERT INTO usageHistory(eventId,timestamp) VALUES(?1,?2)",
            params!["e1", "now"],
        )?;
        Ok(())
    })?;
    assert!(!store.enqueue_usage(&event)?);
    let depth: String = store.lock()?.query_row(
        "SELECT value FROM _meta WHERE key='usageOutboxDepth'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(depth, "0");
    Ok(())
}

#[test]
fn simultaneous_acceptance_counts_once_and_fails_closed_at_capacity() -> Result<()> {
    let store = Store::memory()?;
    let mut handles = vec![];
    for _ in 0..12 {
        let store = store.clone();
        handles.push(std::thread::spawn(move || store.enqueue_usage(&usage())));
    }
    let mut accepted = 0;
    for h in handles {
        if h.join().unwrap()? {
            accepted += 1;
        }
    }
    assert_eq!(accepted, 1);
    let mut event = usage();
    event["eventId"] = json!("next");
    store.write(|db| {
        db.execute(
            "UPDATE _meta SET value='100000' WHERE key='usageOutboxDepth'",
            [],
        )?;
        Ok(())
    })?;
    assert!(store.enqueue_usage(&event).is_err());
    assert!(!store.enqueue_usage(&usage())?);
    assert_eq!(store.summary()?["tables"]["usageOutbox"], 1);
    Ok(())
}

fn current_event(store: &Store) -> Result<Value> {
    let row: String = store.lock()?.query_row(
        "SELECT json_object('status',status,'tokens',json(tokens),'cost',cost,'canonicalTokens',json_extract(meta,'$.canonicalTokens'))
            FROM usageHistory ORDER BY id DESC LIMIT 1",
        [],
        |r| r.get(0),
    )?;
    ensure!(!row.contains("PRIVATE"), "unexpected payload field");
    Ok(serde_json::from_str(&row)?)
}

fn upstream(body: reqwest::Body, content: &str, length: Option<usize>) -> reqwest::Response {
    let mut builder = axum::http::Response::builder()
        .status(201)
        .header("content-type", content)
        .header("connection", "x-hop")
        .header("x-hop", "PRIVATE")
        .header("x-request-id", "trace");
    if let Some(n) = length {
        builder = builder.header("content-length", n);
    }
    builder.body(body).unwrap().into()
}

fn measured(store: &Store, r: reqwest::Response) -> axum::response::Response {
    crate::meter::metered(
        r,
        store.clone(),
        "vendor".into(),
        "model".into(),
        "test-id".into(),
    )
}

async fn send_fragments(store: &Store, content: &str, body: &'static str) -> Result<Value> {
    use bytes::Bytes;
    let stream = futures_util::stream::iter(
        body.as_bytes()
            .chunks(1)
            .map(|c| Ok::<_, std::io::Error>(Bytes::from_static(c))),
    );
    let r = measured(
        store,
        upstream(reqwest::Body::wrap_stream(stream), content, None),
    );
    assert_eq!(r.status(), 201);
    assert!(!r.headers().contains_key("x-hop"));
    assert_eq!(r.headers()["x-request-id"], "trace");
    assert_eq!(
        axum::body::to_bytes(r.into_body(), 1 << 20).await?.as_ref(),
        body.as_bytes()
    );
    current_event(store)
}

#[tokio::test]
async fn meter_anthropic_delta_joins_input_and_cache_exactly_once() -> Result<()> {
    let store = Store::memory()?;
    let payload=send_fragments(&store,"text/event-stream; charset=utf-8",concat!(
        ": ping\r\nevent: message_start\r\n",
        "data: {\"type\":\"message_start\",\"message\":{\"content\":\"PRIVATE💻\",\r\n",
        "data: \"usage\":{\"input_tokens\":12,\"output_tokens\":1,\"cache_read_input_tokens\":3,\"cache_creation\":{\"ephemeral_5m_input_tokens\":2,\"ephemeral_1h_input_tokens\":4}}}}\r\n\r\n",
        "data:{\"type\":\"message_delta\",\"usage\":{\"output_tokens\":7}}\r\r",
        "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":9}}\n\n",
        "data: [DONE]\n\n")).await?;
    assert_eq!(payload["status"], "ok");
    let counts = &payload["canonicalTokens"];
    assert_eq!(counts["prompt_tokens"], 21);
    assert_eq!(counts["cached_tokens"], 3);
    assert_eq!(counts["cache_creation_input_tokens"], 6);
    assert_eq!(counts["completion_tokens"], 9);
    assert_eq!(counts["total_tokens"], 30);
    assert_eq!(store.summary()?["tables"]["usageHistory"], 1);
    Ok(())
}

#[tokio::test]
async fn meter_responses_gemini_ollama_and_malformed_counts() -> Result<()> {
    let store = Store::memory()?;
    let event=send_fragments(&store,"text/event-stream",concat!(
        "data: {\"type\":\"response.incomplete\",\"response\":{\"service_tier\":\"priority\",",
        "\"usage\":{\"input_tokens\":20,\"output_tokens\":8,\"input_tokens_details\":{\"cached_tokens\":6},",
        "\"output_tokens_details\":{\"reasoning_tokens\":5},\"sensitive\":\"PRIVATE\"}}}")).await?;
    assert_eq!(event["status"], "incomplete");
    assert_eq!(event["tokens"]["total_tokens"], 28);
    assert_eq!(event["tokens"]["cached_tokens"], 6);
    assert_eq!(event["tokens"]["reasoning_tokens"], 5);
    assert_eq!(event["tokens"]["actualServiceTier"], "priority");
    let event=send_fragments(&store,"application/json",
        r#"[{"usageMetadata":{"promptTokenCount":20}},{"usageMetadata":{"promptTokenCount":21,"candidatesTokenCount":10,"cachedContentTokenCount":4,"thoughtsTokenCount":2}}]"#).await?;
    assert_eq!(event["tokens"]["completion_tokens"], 12);
    assert_eq!(event["tokens"]["reasoning_tokens"], 2);
    assert_eq!(event["tokens"]["total_tokens"], 33);
    let event=send_fragments(&store,"application/json",
        r#"{"response":{"usage_metadata":{"prompt_token_count":14,"total_token_count":22,"thoughts_token_count":2}}}"#).await?;
    assert_eq!(event["tokens"]["completion_tokens"], 8);
    let event = send_fragments(
        &store,
        "application/x-ndjson",
        "{\"done\":false}\n{\"done\":true,\"prompt_eval_count\":10,\"eval_count\":0}\n",
    )
    .await?;
    assert_eq!(event["tokens"]["completion_tokens"], 0);
    assert_eq!(event["tokens"]["total_tokens"], 10);
    let event = send_fragments(
        &store,
        "application/json",
        r#"{"usage":{"prompt_tokens":-1,"completion_tokens":"PRIVATE"}}"#,
    )
    .await?;
    assert_eq!(event["tokens"]["token_counts_missing"], true);
    assert_eq!(event["tokens"]["usage_invalid"], true);
    assert_eq!(store.summary()?["tables"]["usageHistory"], 5);
    Ok(())
}

#[tokio::test]
async fn meter_accepts_before_last_declared_body_chunk_and_fails_when_full() -> Result<()> {
    use futures_util::StreamExt;
    let store = Store::memory()?;
    let body = r#"{"usage":{"prompt_tokens":3,"completion_tokens":2}}"#;
    let send = || {
        measured(
            &store,
            upstream(body.into(), "application/json", Some(body.len())),
        )
    };
    let mut stream = send().into_body().into_data_stream();
    assert_eq!(stream.next().await.unwrap()?.as_ref(), body.as_bytes());
    assert_eq!(current_event(&store)?["tokens"]["total_tokens"], 5);
    drop(stream);
    store.write(|db| {
        db.execute(
            "UPDATE _meta SET value='100000' WHERE key='usageOutboxDepth'",
            [],
        )?;
        Ok(())
    })?;
    assert!(axum::body::to_bytes(send().into_body(), 1 << 20)
        .await
        .is_err());
    assert_eq!(store.summary()?["tables"]["usageHistory"], 1);
    Ok(())
}

#[tokio::test]
async fn meter_records_observed_frames_on_disconnect_without_waiting_for_eof() -> Result<()> {
    use futures_util::{stream, StreamExt};
    let store = Store::memory()?;
    let body = bytes::Bytes::from_static(b"data: {\"usage\":{\"prompt_tokens\":7}}\n\n");
    let input = stream::iter(vec![Ok::<_, std::io::Error>(body.clone())]).chain(stream::pending());
    let r = measured(
        &store,
        upstream(reqwest::Body::wrap_stream(input), "text/event-stream", None),
    );
    let mut stream = r.into_body().into_data_stream();
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await?
            .unwrap()?,
        body
    );
    drop(stream);
    tokio::time::timeout(Duration::from_secs(2), async {
        while store.summary().unwrap()["tables"]["usageHistory"] == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    let event = current_event(&store)?;
    assert_eq!(event["status"], "cancelled");
    assert_eq!(event["tokens"]["token_counts_partial"], true);
    assert_eq!(event["tokens"]["prompt_tokens"], 7);
    Ok(())
}

#[tokio::test]
async fn meter_openai_inclusive_cache_and_write_ttl_validation() -> Result<()> {
    let store = Store::memory()?;
    let event=send_fragments(&store,"application/json",
        r#"{"usage":{"prompt_tokens":34,"completion_tokens":3,"prompt_tokens_details":{"cached_tokens":4,"cache_creation_tokens":5,"cache_write_tokens_details":{"ttl_30m_tokens":6,"ttl_12h_tokens":7}}}}"#).await?;
    assert_eq!(event["tokens"]["prompt_tokens"], 34);
    assert_eq!(event["tokens"]["cache_creation_input_tokens"], 5);
    assert_eq!(event["tokens"]["cache_write_tokens"], 13);
    assert_eq!(event["tokens"]["total_tokens"], 37);
    assert!(event["tokens"]["usage_invalid"].is_null());
    let event=send_fragments(&store,"application/json",
        r#"{"usage":{"input_tokens":34,"output_tokens":3,"cache_write_tokens":5,"input_tokens_details":{"cache_write_tokens":6}}}"#).await?;
    assert_eq!(event["tokens"]["cache_write_invalid"], true);
    assert!(event["cost"].is_null());
    Ok(())
}

#[tokio::test]
async fn meter_distinguishes_in_band_errors_from_eof_and_dropped_retry() -> Result<()> {
    let store = Store::memory()?;
    let partial = send_fragments(&store, "application/x-ndjson", "{\"done\":false}\n").await?;
    assert_eq!(partial["status"], "incomplete");
    let error = send_fragments(
        &store,
        "application/x-ndjson",
        "{\"done\":false}\n{\"error\":\"PRIVATE\"}",
    )
    .await?;
    assert_eq!(error["status"], "failed");
    let error = send_fragments(
        &store,
        "text/event-stream",
        "event: error\ndata: {\"error\":{\"message\":\"PRIVATE\"}}\n\n",
    )
    .await?;
    assert_eq!(error["status"], "failed");
    let limited = axum::http::Response::builder()
        .status(429)
        .body(reqwest::Body::from("PRIVATE"))?;
    drop(measured(&store, limited.into()));
    tokio::time::timeout(Duration::from_secs(2), async {
        while store.summary().unwrap()["tables"]["usageHistory"] != 4 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    assert_eq!(current_event(&store)?["status"], "failed");
    Ok(())
}

#[test]
fn projection_retains_unknown_costs_and_groups_v1_keys_across_restart() -> Result<()> {
    let tmp = tempdir()?;
    let path = tmp.path().join("usage.sqlite");
    let mut event = usage();
    event["connectionId"] = "account".into();
    event["latency"] = json!({"ttft":4.5,"total":120.2});
    {
        let store = Store::create(&path)?;
        store.enqueue_usage(&event)?;
        event["eventId"] = "known".into();
        event["cost"] = json!(0.35);
        event["cachedCost"] = json!(0.05);
        event["inputCost"] = json!(0.1);
        event["outputCost"] = json!(0.2);
        store.enqueue_usage(&event)?;
        assert_eq!(store.project_usage(1)?, 1);
        assert_eq!(store.summary()?["tables"]["usageOutbox"], 1);
    }
    let store = Store::create(&path)?;
    assert_eq!(store.project_usage(256)?, 1);
    assert_eq!(store.project_usage(256)?, 0);
    assert!(!store.enqueue_usage(&event)?);
    let db = store.lock()?;
    let history:(u64,u64,u64,u64,String,String,Option<f64>)=db.query_row(
        "SELECT promptTokens,completionTokens,ttftMs,totalMs,sourceTimestamp,meta,cost FROM usageHistory WHERE eventId='e1'",[],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)))?;
    assert_eq!(
        (history.0, history.1, history.2, history.3),
        (17, 7, 5, 120)
    );
    assert_eq!(history.4, event["timestamp"]);
    assert_eq!(
        serde_json::from_str::<Value>(&history.5)?["projectedCachedTokens"],
        4
    );
    assert_eq!(history.6, None);
    let text: String = db.query_row("SELECT data FROM usageDaily", [], |r| r.get(0))?;
    assert!(!text.contains("PRIVATE"));
    let day: Value = serde_json::from_str(&text)?;
    for bucket in [
        &day,
        &day["byProvider"]["claude"],
        &day["byModel"]["sample|claude"],
        &day["byAccount"][r#"["account","sample","claude"]"#],
        &day["byApiKey"]["local-no-key|sample|claude"],
        &day["byEndpoint"]["/v1/messages|sample|claude"],
    ] {
        assert_eq!(bucket["requests"], 2);
        assert_eq!(bucket["promptTokens"], 34);
        assert_eq!(bucket["completionTokens"], 14);
        assert_eq!(bucket["cachedTokens"], 8);
        assert!(bucket["cost"].is_null());
        assert_eq!(
            bucket["costCoverage"]["totalCost"],
            json!({"knownCost":0.35,"unknownRequests":1})
        );
        assert_eq!(bucket["costCoverage"]["cachedCost"]["knownCost"], 0.05);
    }
    let lifetime: String = db.query_row(
        "SELECT value FROM _meta WHERE key='totalRequestsLifetime'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(lifetime, "2");
    Ok(())
}

#[test]
fn projection_ignores_imported_unmarked_and_leased_events() -> Result<()> {
    let temp = tempdir()?;
    let path = temp.path().join("original.sqlite");
    {
        let store = Store::create(&path)?;
        store.enqueue_usage(&usage())?;
        store.write(|db|{
            db.execute("INSERT INTO usageOutbox(eventId,payload,bytes,acceptedAt) VALUES('legacy','{}',2,1)",[])?;
            db.execute("UPDATE usageOutbox SET leaseOwner='different' WHERE eventId='e1'",[])?;
            Ok(())
        })?;
        assert_eq!(store.project_usage(20)?, 0);
        store.write(|db| {
            db.execute("UPDATE usageOutbox SET leaseOwner=NULL", [])?;
            Ok(())
        })?;
    }
    let copy = Store::isolated_copy(&path, &temp.path().join("import.sqlite"))?;
    assert_eq!(copy.project_usage(20)?, 0);
    let mut event = usage();
    event["eventId"] = "unmarked".into();
    assert!(copy.record_usage(&event)?);
    assert_eq!(copy.summary()?["tables"]["usageOutbox"], 3);
    assert_eq!(copy.summary()?["tables"]["usageHistory"], 0);
    let source = Store::create(&path)?;
    assert_eq!(source.project_usage(20)?, 1);
    assert_eq!(source.summary()?["tables"]["usageOutbox"], 1);
    source.enqueue_usage(&event)?;
    source.write(|db| {
        db.execute("INSERT INTO _meta VALUES('appVersion','v1')", [])?;
        Ok(())
    })?;
    assert_eq!(source.project_usage(20)?, 0);
    assert_eq!(source.summary()?["tables"]["usageOutbox"], 2);
    Ok(())
}

#[test]
fn projection_failure_preserves_acceptance_and_rolls_back_whole_batch() -> Result<()> {
    let store = Store::memory()?;
    store.write(|db|{
        db.execute_batch("CREATE TRIGGER stop_projection BEFORE INSERT ON usageDaily BEGIN SELECT RAISE(ABORT,'fixture'); END;")?;
        Ok(())
    })?;
    assert!(store.record_usage(&usage())?);
    let mut event = usage();
    event["eventId"] = "more".into();
    store.enqueue_usage(&event)?;
    assert!(store.project_usage(5).is_err());
    let snapshot = store.summary()?;
    assert_eq!(snapshot["tables"]["usageOutbox"], 2);
    assert_eq!(snapshot["tables"]["usageHistory"], 0);
    assert_eq!(snapshot["tables"]["usageDaily"], 0);
    store.write(|db| {
        db.execute_batch("DROP TRIGGER stop_projection;")?;
        Ok(())
    })?;
    assert_eq!(store.project_usage(5)?, 2);
    assert_eq!(store.summary()?["tables"]["usageOutbox"], 0);
    assert_eq!(store.project_usage(5)?, 0);
    Ok(())
}
