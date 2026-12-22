//! Project only events accepted here on a new, Rust-owned database. v1 and
//! imported snapshots keep their original accounting and lease semantics.
use super::Store;
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) fn origin(db: &Connection) -> Result<Option<String>> {
    let marker: Option<String> = db
        .query_row(
            "SELECT value FROM _meta WHERE key='nativeUsageStore'
         AND NOT EXISTS(SELECT 1 FROM _meta WHERE key='appVersion')",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(marker.filter(|id| uuid::Uuid::parse_str(id).is_ok()))
}

fn counter() -> Value {
    let mut v = json!({"requests":0,"promptTokens":0,"completionTokens":0,"cachedTokens":0,
        "cost":0,"inputCost":0,"cachedCost":0,"outputCost":0,"costCoverage":{}});
    for name in ["totalCost", "inputCost", "cachedCost", "outputCost"] {
        v["costCoverage"][name] = json!({"knownCost":0,"unknownRequests":0});
    }
    v
}

fn daily() -> Value {
    let mut day = counter();
    for name in [
        "byProvider",
        "byModel",
        "byAccount",
        "byApiKey",
        "byEndpoint",
    ] {
        day[name] = json!({});
    }
    day
}

fn add_count(target: &mut Value, n: u64) -> Result<()> {
    let value = target
        .as_u64()
        .and_then(|v| v.checked_add(n))
        .filter(|v| *v <= 9_007_199_254_740_991)
        .context("unsupported daily counter")?;
    *target = value.into();
    Ok(())
}

fn add_money(target: &mut Value, amount: f64) -> Result<()> {
    let total = target.as_f64().context("invalid daily cost")? + amount;
    ensure!(total.is_finite() && total >= 0.0, "daily cost overflow");
    *target = total.into();
    Ok(())
}

fn update(counter: &mut Value, event: &Value) -> Result<()> {
    ensure!(
        counter.is_object() && counter["costCoverage"].is_object(),
        "unsupported daily coverage"
    );
    add_count(&mut counter["requests"], 1)?;
    for (field, token) in [
        ("promptTokens", "prompt_tokens"),
        ("completionTokens", "completion_tokens"),
        ("cachedTokens", "cached_tokens"),
    ] {
        add_count(
            &mut counter[field],
            event["tokens"][token].as_u64().unwrap_or(0),
        )?;
    }
    for field in ["cost", "inputCost", "cachedCost", "outputCost"] {
        let coverage = if field == "cost" { "totalCost" } else { field };
        let tracked = &mut counter["costCoverage"][coverage];
        ensure!(tracked.is_object(), "missing daily coverage");
        if event[field].is_null() {
            add_count(&mut tracked["unknownRequests"], 1)?;
            counter[field] = Value::Null;
        } else {
            let amount = event[field].as_f64().context("invalid event cost")?;
            ensure!(amount >= 0.0, "invalid event cost");
            add_money(&mut tracked["knownCost"], amount)?;
            if !counter[field].is_null() {
                add_money(&mut counter[field], amount)?;
            }
        }
    }
    Ok(())
}

fn aggregate(day: &mut Value, event: &Value) -> Result<()> {
    let provider = event["provider"].as_str().context("missing provider")?;
    let model = event["model"].as_str().context("missing model")?;
    let endpoint = event["endpoint"]
        .as_str()
        .filter(|v| !v.is_empty())
        .unwrap_or("Unknown");
    update(day, event)?;
    let mut add = |group: &str, key: String, extra: Value| -> Result<()> {
        let values = day[group].as_object_mut().context("invalid daily group")?;
        let row = values.entry(key).or_insert_with(counter);
        update(row, event)?;
        if group != "byProvider" {
            row["provider"] = provider.into();
            row["rawModel"] = model.into();
        }
        if let Value::Object(attrs) = extra {
            for (k, v) in attrs {
                row[k] = v;
            }
        }
        Ok(())
    };
    add("byProvider", provider.into(), Value::Null)?;
    add("byModel", format!("{model}|{provider}"), Value::Null)?;
    if let Some(id) = event["connectionId"].as_str().filter(|v| !v.is_empty()) {
        add(
            "byAccount",
            serde_json::to_string(&[id, model, provider])?,
            json!({"connectionId":id}),
        )?;
    }
    add(
        "byApiKey",
        format!("local-no-key|{model}|{provider}"),
        json!({"apiKey":null}),
    )?;
    add(
        "byEndpoint",
        format!("{endpoint}|{model}|{provider}"),
        json!({"endpoint":endpoint}),
    )
}

fn history(db: &Connection, event: &Value) -> Result<bool> {
    let t = &event["tokens"];
    let meta = json!({"inputCost":event["inputCost"],"cachedCost":event["cachedCost"],"outputCost":event["outputCost"],
        "quote":event["quote"],"dateKey":event["dateKey"],"canonicalTokens":event["canonicalTokens"],
        "projectedCachedTokens":t["cached_tokens"].as_u64().unwrap_or(0)});
    let latency = |field: &str| {
        event["latency"][field]
            .as_f64()
            .filter(|v| *v > 0.0)
            .map(|v| v.round() as i64)
    };
    let rows = db.execute(
        "INSERT INTO usageHistory
        (eventId,timestamp,sourceTimestamp,provider,model,connectionId,apiKey,endpoint,promptTokens,
         completionTokens,cost,status,tokens,meta,ttftMs,totalMs)
        VALUES(?1,?2,?3,?4,?5,?6,NULL,?7,?8,?9,?10,?11,?12,?13,?14,?15)
        ON CONFLICT(eventId) DO NOTHING",
        params![
            event["eventId"].as_str(),
            event["timestamp"].as_str(),
            event["sourceTimestamp"].as_str(),
            event["provider"].as_str(),
            event["model"].as_str(),
            event["connectionId"].as_str(),
            event["endpoint"].as_str(),
            t["prompt_tokens"].as_u64().unwrap_or(0),
            t["completion_tokens"].as_u64().unwrap_or(0),
            event["cost"].as_f64(),
            event["status"].as_str(),
            t.to_string(),
            meta.to_string(),
            latency("ttft"),
            latency("total")
        ],
    )?;
    Ok(rows == 1)
}

fn load_day(db: &Connection, key: &str) -> Result<Value> {
    let data: Option<String> = db
        .query_row("SELECT data FROM usageDaily WHERE dateKey=?1", [key], |r| {
            r.get(0)
        })
        .optional()?;
    let previous: Option<String> = db
        .query_row(
            "SELECT value FROM _meta WHERE key=?1",
            [format!("nativeUsageDay:{key}")],
            |r| r.get(0),
        )
        .optional()?;
    match (data, previous) {
        (None, None) => Ok(daily()),
        (Some(raw), Some(count)) => {
            let day: Value = serde_json::from_str(&raw)?;
            ensure!(
                day["requests"].as_u64() == Some(count.parse::<u64>()?),
                "usage summary changed outside native gateway"
            );
            Ok(day)
        }
        _ => anyhow::bail!("refusing to alter unowned daily summary"),
    }
}

impl Store {
    /// A separate transaction makes acceptance durable even if projection
    /// fails. An accepted request must not be retried on a projection error.
    pub(crate) fn record_usage(&self, event: &Value) -> Result<bool> {
        let accepted = self.enqueue_usage(event)?;
        if self.project_usage(32).is_err() {
            eprintln!("Usage accepted. Native projection failed. Pending records retained.");
        }
        Ok(accepted)
    }

    /// Drain a bounded batch. A read-only snapshot cannot be projected. A
    /// writable import or pre-marker database returns zero without any writes.
    pub fn project_usage(&self, limit: usize) -> Result<usize> {
        ensure!(
            (1..=256).contains(&limit),
            "projection limit must be 1..256"
        );
        self.write(|db| project_batch(db, limit))
    }
}

fn project_batch(db: &Connection, limit: usize) -> Result<usize> {
    let Some(owner) = origin(db)? else {
        return Ok(0);
    };
    let items = {
        let mut stmt=db.prepare("SELECT eventId,payload FROM usageOutbox
                     WHERE attempts=0 AND nextAttemptAt=0 AND leaseOwner IS NULL AND leaseUntil=0
                     AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.rustStore')=?1 ELSE 0 END
                     ORDER BY acceptedAt,rowid LIMIT ?2")?;
        let rows = stmt.query_map(params![owner, limit], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut days = BTreeMap::new();
    let mut committed = 0;
    for (id, raw) in items {
        let event: Value = serde_json::from_str(&raw)?;
        ensure!(
            event["eventId"] == id
                && event["rustStore"] == owner
                && event["apiKey"].is_null()
                && event["tokens"].is_object(),
            "invalid native event"
        );
        if history(db, &event)? {
            let key = event["dateKey"].as_str().context("missing usage date")?;
            chrono::NaiveDate::parse_from_str(key, "%Y-%m-%d")?;
            let day = match days.entry(key.to_owned()) {
                std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::btree_map::Entry::Vacant(e) => e.insert(load_day(db, key)?),
            };
            aggregate(day, &event)?;
            committed += 1;
        }
        ensure!(
            db.execute("DELETE FROM usageOutbox WHERE eventId=?1", [id])? == 1,
            "event disappeared"
        );
    }
    for (key, day) in days {
        db.execute(
            "INSERT INTO usageDaily(dateKey,data) VALUES(?1,?2)
                    ON CONFLICT(dateKey) DO UPDATE SET data=excluded.data",
            params![key, day.to_string()],
        )?;
        db.execute(
            "INSERT INTO _meta(key,value) VALUES(?1,?2)
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![format!("nativeUsageDay:{key}"), day["requests"].to_string()],
        )?;
    }
    if committed > 0 {
        db.execute(
            "INSERT INTO _meta(key,value) VALUES('totalRequestsLifetime',?1)
                    ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+excluded.value",
            [committed],
        )?;
    }
    Ok(committed)
}
