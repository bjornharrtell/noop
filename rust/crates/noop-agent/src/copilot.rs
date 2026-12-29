//! One GitHub Copilot session per run, with Noop's gates as its permission handler.
//!
//! The SDK hosts the Copilot runtime in this process (its own docs: no crash isolation, no sandbox), so every refusal
//! here is the only thing standing between an agent and a release, a merge or your credentials. Authentication is the
//! machine's own `copilot` login; nothing is read from the environment here.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use copilot_sdk::handler::{PermissionHandler, PermissionResult};
use copilot_sdk::types::{
    CreateSessionOptions, McpHttpServerConfig, McpServerConfig, McpStdioServerConfig, MessageOptions,
    PermissionRequestData, PermissionRequestKind, RequestId, SessionId,
};
use copilot_sdk::{
    CliProgram, Client, ClientMode, ClientOptions, IndexMap, RuntimeConnection, SpawnedProcessOptions,
};

/// Where the machine's own Copilot CLI is: `COPILOT_CLI_PATH`, else the first `copilot` on PATH.
///
/// The SDK is built without its bundled runtime, so the CLI the machine is logged in to is the one that runs; nothing is
/// downloaded and the binary stays small.
fn copilot_cli() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("COPILOT_CLI_PATH") {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Ok(p);
        }
        return Err(format!("COPILOT_CLI_PATH={} is not a file", p.display()));
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join("copilot");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err("the GitHub Copilot CLI was not found on PATH: install it (curl -fsSL https://gh.io/copilot-install | bash) and log in once by running `copilot`".into())
}

use crate::gates;

/// What one run produced.
#[derive(Debug, Default)]
pub struct Outcome {
    /// The assistant's final text.
    pub text: String,
    /// Refused requests, with the reason, for the journal.
    pub blocked: Vec<String>,
}

/// The permission handler: refuse what the gates refuse, approve the rest.
struct Gates {
    cwd: PathBuf,
    blocked: Arc<Mutex<Vec<String>>>,
    overrides: Vec<String>,
}

#[async_trait]
impl PermissionHandler for Gates {
    async fn handle(&self, _session: SessionId, _request: RequestId, data: PermissionRequestData) -> PermissionResult {
        let kind = data.kind.as_ref().and_then(|k| match k {
            PermissionRequestKind::Read => Some("read"),
            PermissionRequestKind::Write => Some("write"),
            PermissionRequestKind::Shell => Some("shell"),
            PermissionRequestKind::Url => Some("url"),
            PermissionRequestKind::Mcp => Some("mcp"),
            _ => None,
        });
        match gates::blocked_request_with_context(kind, &data.extra, &self.cwd, &self.overrides) {
            Some(reason) => {
                let what = data.tool_call_id.clone().unwrap_or_else(|| "a request".into());
                self.blocked.lock().map(|mut b| b.push(format!("{what}: {reason}"))).ok();
                gates::record_refusal(&self.cwd, &data.extra, reason);
                PermissionResult::reject(Some(reason.to_string()))
            }
            None => PermissionResult::approve_once(),
        }
    }
}

/// Extra runtime context for a task run: shared secrets, MCP servers, scoped gate overrides, and live-step tracking.
#[derive(Default)]
pub struct RunOptions {
    pub extra_env: HashMap<String, String>,
    pub mcp_servers: BTreeMap<String, crate::secrets::McpServer>,
    pub gate_overrides: Vec<String>,
    pub task_id: Option<String>,
}

/// The Copilot agent as the work loop sees it: a model, a timeout, and the machine's own login.
#[derive(Clone)]
pub struct Copilot {
    pub model: Option<String>,
    pub timeout: Duration,
}

impl crate::work::Agent for Copilot {
    fn run<'a>(
        &'a self,
        prompt: &'a str,
        cwd: &'a Path,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async move { run(prompt, cwd, self.model.as_deref(), self.timeout).await.map(|o| o.text) })
    }

    fn run_task<'a>(
        &'a self,
        prompt: &'a str,
        cwd: &'a Path,
        run_ctx: crate::work::RunContext<'a>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async move {
            let extra_env = crate::secrets::fetch(run_ctx.ctx).await;
            let mcp_servers = crate::secrets::mcp_servers(run_ctx.ctx, &extra_env);
            let opts = RunOptions {
                extra_env,
                mcp_servers,
                gate_overrides: run_ctx.gate_overrides.to_vec(),
                task_id: (!run_ctx.task_id.is_empty()).then(|| run_ctx.task_id.to_string()),
            };
            run_with_options(prompt, cwd, self.model.as_deref(), self.timeout, opts)
                .await
                .map(|o| o.text)
        })
    }
}

struct StepGuard(Option<String>);
impl Drop for StepGuard {
    fn drop(&mut self) {
        if let Some(ref id) = self.0 {
            crate::machine::clear_step(id);
        }
    }
}

/// Per-run temporary directory, removed when the run finishes or is dropped (upstream def4307, #720).
struct RunTmp(PathBuf);

impl RunTmp {
    fn new() -> Option<Self> {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("noop-task-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).ok()?;
        Some(Self(dir))
    }
}

impl Drop for RunTmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Run one prompt in `cwd` and return the assistant's answer.
pub async fn run(prompt: &str, cwd: &Path, model: Option<&str>, timeout: Duration) -> Result<Outcome, String> {
    run_with_options(prompt, cwd, model, timeout, RunOptions::default()).await
}

/// Run one prompt in `cwd` with shared secrets, MCP servers, scoped gate overrides, and live-step tracking.
pub async fn run_with_options(
    prompt: &str,
    cwd: &Path,
    model: Option<&str>,
    timeout: Duration,
    opts: RunOptions,
) -> Result<Outcome, String> {
    let program = copilot_cli()?;
    // the session's working directory must exist before the runtime is asked for it
    if !cwd.is_dir() {
        std::fs::create_dir_all(cwd).map_err(|e| format!("cannot create the working directory {}: {e}", cwd.display()))?;
    }
    let _step_guard = StepGuard(opts.task_id.clone());
    if let Some(ref tid) = opts.task_id {
        crate::machine::set_step(tid, "starting");
    }
    let tmp = RunTmp::new();
    let mut env: Vec<(std::ffi::OsString, std::ffi::OsString)> = std::env::vars_os()
        .filter(|(k, _)| {
            let ks = k.to_string_lossy();
            ks != "NOOP_AGENT"
                && !opts.extra_env.contains_key(ks.as_ref())
                && !(tmp.is_some() && matches!(ks.as_ref(), "TMPDIR" | "TMP" | "TEMP"))
        })
        .collect();
    for (k, v) in &opts.extra_env {
        if crate::secrets::is_safe_env_name(k) {
            env.push((k.into(), v.into()));
        }
    }
    // marks agent runs so `noop decide` refuses to approve its own card (upstream f5d1135, #702)
    env.push(("NOOP_AGENT".into(), "1".into()));
    if let Some(ref t) = tmp {
        env.push(("TMPDIR".into(), t.0.as_os_str().to_os_string()));
        env.push(("TMP".into(), t.0.as_os_str().to_os_string()));
        env.push(("TEMP".into(), t.0.as_os_str().to_os_string()));
    }
    let runtime = RuntimeConnection::SpawnedStdio(SpawnedProcessOptions {
        program: CliProgram::Path(program),
        working_directory: cwd.to_path_buf(),
        env: Some(env),
        ..Default::default()
    });
    let client = Client::start(ClientOptions::new(ClientMode::CodingAgent).with_runtime(runtime))
        .await
        .map_err(|e| format!("copilot could not start: {e}"))?;

    let blocked = Arc::new(Mutex::new(Vec::new()));
    let mut cfg = {
        let handler = Gates { cwd: cwd.to_path_buf(), blocked: blocked.clone(), overrides: opts.gate_overrides };
        let mut c = CreateSessionOptions::default().with_permissions(move |group| group.with_on_request(Arc::new(handler)));
        c.working_directory = Some(cwd.to_path_buf());
        c.model = model.map(str::to_string);
        c.events.streaming = Some(true);
        if !opts.mcp_servers.is_empty() {
            let mut servers = IndexMap::new();
            for (name, srv) in opts.mcp_servers {
                let mc = match srv {
                    crate::secrets::McpServer::Stdio { command, args, env } => McpServerConfig::Stdio(McpStdioServerConfig {
                        command,
                        args,
                        env,
                        ..Default::default()
                    }),
                    crate::secrets::McpServer::Http { url, headers } => McpServerConfig::Http(McpHttpServerConfig {
                        url,
                        headers,
                        ..Default::default()
                    }),
                };
                servers.insert(name, mc);
            }
            c.mcp.servers = Some(servers);
        }
        c
    };
    cfg.client_name = Some("noop".into());

    let session = client.create_session(cfg).await.map_err(|e| format!("copilot session: {e}"))?;

    // streaming deltas are the one shape the SDK documents for text; collect them while the turn runs
    let text = Arc::new(Mutex::new(String::new()));
    let mut events = session.subscribe();
    let sink = text.clone();
    let step_tid = opts.task_id.clone();
    let collector = tokio::spawn(async move {
        while let Ok(event) = events.recv().await {
            match event.event_type.as_str() {
                "assistant.message_delta" => {
                    if let Some(d) = event.data.get("deltaContent").and_then(|v| v.as_str()) {
                        if let Ok(mut t) = sink.lock() {
                            t.push_str(d);
                        }
                    }
                }
                "tool.execution_start" => {
                    if let Some(ref tid) = step_tid {
                        let step = event
                            .data
                            .get("toolTitle")
                            .or_else(|| event.data.get("toolName"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("working");
                        crate::machine::set_step(tid, step);
                    }
                }
                "session.idle" => break,
                _ => {}
            }
        }
    });

    let sent = session.send_and_wait(MessageOptions::new(prompt).with_wait_timeout(timeout)).await;
    let _ = tokio::time::timeout(Duration::from_secs(2), collector).await;
    session.disconnect().await.ok();
    client.stop().await.ok();
    sent.map_err(|e| format!("copilot run: {e}"))?;

    let text = text.lock().map(|t| t.clone()).unwrap_or_default();
    let blocked = blocked.lock().map(|b| b.clone()).unwrap_or_default();
    Ok(Outcome { text, blocked })
}
