mod agent;
use anyhow::{ensure, Context, Result};
use clap::{Parser, Subcommand};
use kitsune_router::{catalog::catalog, compat, paths, routing, store::Store};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::BufReader,
    net::SocketAddr,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{net::TcpListener, process::Child, signal};

#[derive(Parser)]
#[command(
    version,
    about = "Local AI gateway, provider registry and offline routing diagnostics"
)]
struct Cli {
    #[command(subcommand)]
    command: Action,
}
#[derive(Subcommand)]
enum Action {
    /// Start an installed official agent in this terminal, outside the gateway
    Agent {
        #[command(subcommand)]
        agent: agent::Agent,
    },
    /// Run the gateway with a local v1 worker, or a standalone native config
    Serve {
        #[arg(long, default_value = "127.0.0.1:20128")]
        listen: SocketAddr,
        /// JSON config for native-only dispatch. Never falls back to a worker.
        #[arg(long,conflicts_with_all=["backend","worker"])]
        native: Option<PathBuf>,
        /// Write native usage events to an isolated SQLite file
        #[arg(long, requires = "native")]
        usage_db: Option<PathBuf>,
        /// Forward to an already-running loopback v1 instance
        #[arg(long, conflicts_with = "worker")]
        backend: Option<SocketAddr>,
        /// Built custom-server.js in target/worker or .next/standalone
        #[arg(long)]
        worker: Option<PathBuf>,
        #[arg(long, env = "KITSUNE_BUN", default_value = "bun")]
        bun: PathBuf,
    },
    /// Inspect the embedded provider registry, including hidden entries
    Providers { id: Option<String> },
    /// Check which registry transports can construct a sample request offline
    Matrix,
    /// List verified publisher releases, independent from protocol versions
    Releases,
    /// Print the complete route table or resolve an incoming path
    Routes { path: Option<String> },
    /// Compute a routing decision without contacting providers
    Plan {
        #[arg(default_value = "-")]
        file: PathBuf,
        #[arg(long)]
        database: Option<PathBuf>,
    },
    /// Classify a failure without issuing a retry
    Retry {
        #[arg(default_value = "-")]
        file: PathBuf,
    },
    /// Summarize a stopped v1 database without writing or returning credentials
    Inspect { database: PathBuf },
    /// Drain one batch of native usage events into the Rust-owned history
    ProjectUsage {
        database: PathBuf,
        #[arg(long, default_value_t = 128)]
        limit: usize,
    },
    /// Make a separate, private, writable copy of a stopped v1 database
    CopySnapshot {
        database: PathBuf,
        destination: PathBuf,
    },
}
fn read(path: &Path) -> Result<Value> {
    if path == Path::new("-") {
        return Ok(serde_json::from_reader(std::io::stdin().lock())?);
    }
    Ok(serde_json::from_reader(BufReader::new(File::open(path)?))?)
}
fn output(value: impl serde::Serialize) -> Result<()> {
    serde_json::to_writer_pretty(std::io::stdout().lock(), &value)?;
    println!();
    Ok(())
}
async fn shutdown() {
    #[cfg(unix)]
    {
        let mut terminate =
            signal::unix::signal(signal::unix::SignalKind::terminate()).expect("SIGTERM listener");
        tokio::select! { _=signal::ctrl_c()=>{}, _=terminate.recv()=>{} }
    }
    #[cfg(not(unix))]
    let _ = signal::ctrl_c().await;
}
async fn stop(worker: &mut Child) -> Result<()> {
    if worker.try_wait()?.is_some() {
        return Ok(());
    }
    #[cfg(unix)]
    if let Some(id) = worker.id() {
        let result = tokio::process::Command::new("/bin/kill")
            .args(["-TERM", &id.to_string()])
            .status()
            .await;
        if result.is_ok_and(|s| s.success())
            && tokio::time::timeout(Duration::from_secs(20), worker.wait())
                .await
                .is_ok()
        {
            return Ok(());
        }
    }
    worker.kill().await?;
    Ok(())
}
async fn serve(listener: TcpListener, app: axum::Router, mut child: Option<Child>) -> Result<()> {
    eprintln!(
        "Kitsune Router listening on http://{}",
        listener.local_addr()?
    );
    let done = tokio_util::sync::CancellationToken::new();
    let server = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(done.clone().cancelled_owned());
    let server = std::future::IntoFuture::into_future(server);
    tokio::pin!(server);
    let exited = async {
        match child.as_mut() {
            Some(worker) => worker.wait().await,
            None => std::future::pending().await,
        }
    };
    tokio::select! {
        result=&mut server=>{result?;},
        status=exited=>{anyhow::bail!("v1 worker stopped ({})",status?)},
        _=shutdown()=>{
            done.cancel();
            if let Ok(r)=tokio::time::timeout(Duration::from_secs(15),&mut server).await{r?}
        }
    };
    if let Some(worker) = child.as_mut() {
        stop(worker).await?
    }
    Ok(())
}
#[tokio::main]
async fn main() -> Result<()> {
    match Cli::parse().command {
        Action::Agent { agent } => agent.launch(),
        Action::Serve {
            listen,
            native,
            usage_db,
            backend,
            worker,
            bun,
        } => {
            let listener = TcpListener::bind(listen).await?;
            if let Some(file) = native {
                let config = read(&file)?;
                let store = match usage_db {
                    Some(db) => Store::create(&db)?,
                    None => Store::memory()?,
                };
                let app = kitsune_router::native::router(config, store)?;
                return serve(listener, app, None).await;
            }
            if let Some(addr) = backend {
                ensure!(
                    listener.local_addr()?.port() != addr.port(),
                    "Worker and gateway ports must differ"
                );
                return serve(listener, compat::router(addr)?, None).await;
            }
            let path = worker.unwrap_or_else(|| {
                let built = PathBuf::from("gateway/target/worker/custom-server.js");
                let local = PathBuf::from("target/worker/custom-server.js");
                if built.exists() {
                    built
                } else if local.exists() {
                    local
                } else {
                    PathBuf::from(".next/standalone/custom-server.js")
                }
            });
            ensure!(
                std::env::var_os("DATA_DIR").is_some_and(|v| Path::new(&v).is_absolute()),
                "Set DATA_DIR to an absolute, private worker directory"
            );
            let (child, addr) = compat::launch(&path, &bun).await?;
            serve(listener, compat::router(addr)?, Some(child)).await
        }
        Action::Providers { id: Some(id) } => {
            output(catalog().get(&id).context("Unknown provider")?)
        }
        Action::Providers { id: None } => {
            let summary = catalog()
                .providers
                .iter()
                .map(|p| {
                    json!({
                        "id":p.id,"name":p.name,"alias":p.alias,"auth":p.auth,
                        "hidden":p.hidden,"services":p.service_kinds,"models":p.models.len()
                    })
                })
                .collect::<Vec<_>>();
            output(summary)
        }
        Action::Releases => output(serde_json::from_str::<Value>(include_str!(
            "../catalog/releases.json"
        ))?),
        Action::Matrix => output(kitsune_router::native::matrix()?),
        Action::Routes { path: Some(path) } => {
            output(paths::lookup(&paths::canonical(&path)).context("Unknown API path")?)
        }
        Action::Routes { path: None } => output(&paths::TABLE.routes),
        Action::ProjectUsage { database, limit } => {
            ensure!(
                database.is_file(),
                "existing native usage database required"
            );
            let count = Store::create(&database)?.project_usage(limit)?;
            output(json!({"projected":count}))
        }
        Action::Inspect { database } => output(Store::open(&database)?.summary()?),
        Action::CopySnapshot {
            database,
            destination,
        } => output(Store::isolated_copy(&database, &destination)?.summary()?),
        Action::Retry { file } => output(routing::retry_decision(&read(&file)?)?),
        Action::Plan { file, database } => {
            let mut v = read(&file)?;
            if let Some(db) = database {
                let cfg = Store::open(&db)?.routing_snapshot()?;
                v.as_object_mut()
                    .context("Expected request object")?
                    .extend(cfg.as_object().context("Invalid snapshot")?.clone());
            }
            output(routing::plan(&v)?)
        }
    }
}
