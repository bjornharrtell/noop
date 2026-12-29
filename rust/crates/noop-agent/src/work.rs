//! Taking a task from the fleet and recording what came of it.
//!
//! A task is a Markdown file with front matter in `tasks/inbox/`. Claiming it is a move to `tasks/active/` committed with
//! the server's compare-and-swap, which is the lock between machines: the second machine to try loses the commit and puts
//! the file back. Finishing writes `tasks/done/`, a journal line and a feed event.

use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;

use crate::Ctx;

/// Context passed to a task run: the fleet handle, the task id (for live step reporting), and any one-run gate overrides.
pub struct RunContext<'a> {
    pub ctx: &'a Ctx,
    pub task_id: &'a str,
    pub gate_overrides: &'a [String],
}

/// Something that can work on a task: GitHub Copilot in the shipped build, a stand-in in tests.
pub trait Agent: Send + Sync {
    fn run<'a>(&'a self, prompt: &'a str, cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>>;

    fn run_task<'a>(
        &'a self,
        prompt: &'a str,
        cwd: &'a Path,
        _run_ctx: RunContext<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        self.run(prompt, cwd)
    }
}

/// A document with front matter, as every Noop file is written: `---` block, then the body.
#[derive(Debug, Clone, Default)]
pub struct Doc {
    pub meta: BTreeMap<String, String>,
    pub body: String,
}

pub fn read_doc(path: &Path) -> Result<Doc, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let Some(rest) = text.strip_prefix("---\n") else {
        return Ok(Doc { meta: BTreeMap::new(), body: text });
    };
    let Some(end) = rest.find("\n---") else {
        return Ok(Doc { meta: BTreeMap::new(), body: text });
    };
    let (head, tail) = rest.split_at(end);
    let body = tail.strip_prefix("\n---").unwrap_or("").strip_prefix('\n').unwrap_or(tail).to_string();
    let mut meta = BTreeMap::new();
    for line in head.lines() {
        if let Some((k, v)) = line.split_once(':') {
            meta.insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    Ok(Doc { meta, body })
}

pub fn write_doc(path: &Path, meta: &BTreeMap<String, String>, body: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut text = String::from("---\n");
    for (k, v) in meta {
        text.push_str(&format!("{k}: {}\n", v.replace('\n', " ")));
    }
    text.push_str("---\n");
    text.push_str(body.trim_end());
    text.push('\n');
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn tasks_dir(ctx: &Ctx, kind: &str) -> PathBuf {
    ctx.mirror().join("tasks").join(kind)
}

/// The next free task id, `T-0001` style, after whatever is in inbox, active, waiting, and done.
pub fn next_task_id(ctx: &Ctx) -> String {
    let mut max = 0u32;
    for kind in ["inbox", "active", "waiting", "done", "blocked", "rejected", "proposed", "failed"] {
        let Ok(rd) = std::fs::read_dir(tasks_dir(ctx, kind)) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(n) = name.strip_prefix("T-").and_then(|n| n.trim_end_matches(".md").parse::<u32>().ok()) {
                max = max.max(n);
            }
        }
    }
    format!("T-{:04}", max + 1)
}

/// Put a task the owner asked for into the inbox.
pub fn queue_task(ctx: &Ctx, title: &str, details: &str, priority: &str, agent: &str, source: &str) -> Result<String, String> {
    let id = next_task_id(ctx);
    let mut meta: BTreeMap<String, String> = BTreeMap::new();
    meta.insert("id".into(), id.clone());
    meta.insert("title".into(), title.to_string());
    meta.insert("agent".into(), if agent.is_empty() { "lead".into() } else { agent.to_string() });
    meta.insert("host".into(), "any".into());
    meta.insert("priority".into(), if priority.is_empty() { "normal".into() } else { priority.to_string() });
    meta.insert("source".into(), source.to_string());
    meta.insert("created".into(), today());
    write_doc(&tasks_dir(ctx, "inbox").join(format!("{id}.md")), &meta, if details.is_empty() { title } else { details })?;
    Ok(id)
}

/// Park a task on the question its run ended with: an earlier answer of the owner settles it, or the owner is asked.
async fn wait_for_answer(
    ctx: &Ctx,
    host: &str,
    agent: &dyn Agent,
    task: &BTreeMap<String, String>,
    body: &str,
    result: &str,
    ask: &crate::decisions::Ask,
) -> Result<(), String> {
    let id = task.get("id").cloned().unwrap_or_default();
    let mut meta = task.clone();
    meta.remove("claimed_by");
    meta.remove("started");
    let context = if ask.context.is_empty() { result.trim() } else { &ask.context };
    let next = format!("{}\n\n## Run {} on {host}\n{}\n\n## Context\n{context}\n", body.trim_end(), chrono_like_now(), result.trim());
    write_doc(&tasks_dir(ctx, "inbox").join(format!("{id}.md")), &meta, &next)?;
    std::fs::remove_file(tasks_dir(ctx, "active").join(format!("{id}.md"))).ok();
    let options: Vec<&str> = ask.options.iter().map(String::as_str).collect();
    let card = crate::decisions::open_card(ctx, &meta, &ask.question, &options, meta.get("agent").map(String::as_str).unwrap_or(""), &next)?;
    crate::decisions::recommend(ctx, &card.id, &ask.recommendation)?;
    journal(ctx, host, &format!("⏸ {id} asks the owner ({}): {}", card.id, ask.question));
    // once per task, so a run that keeps asking the same thing reaches the owner
    if !meta.contains_key("precedent") && !crate::decisions::only_the_owner(&ask.question, &ask.options) {
        // a judge that cannot run leaves the question to the owner
        if let Ok(crate::decisions::Judgement::Precedent(answer)) = crate::decisions::judge(ctx, &card.id, agent).await {
            let path = tasks_dir(ctx, "inbox").join(format!("{id}.md"));
            let resumed = read_doc(&path)?;
            let mut m = resumed.meta.clone();
            m.insert("precedent".into(), card.id.clone());
            write_doc(&path, &m, &resumed.body)?;
            journal(ctx, host, &format!("⚖️ {} answered from an earlier decision: {answer}", card.id));
            crate::commit(ctx, &format!("[{host}] {id} {} from precedent", card.id)).await?;
            let note = format!("{} Answered as you did before: {answer}", ask.question);
            return event_ref(ctx, host, "notice", &note, Some(&id)).await;
        }
    }
    crate::decisions::announce_pending(ctx, host).await?;
    crate::commit(ctx, &format!("[{host}] {id} waits for {}", card.id)).await.map(|_| ())
}

/// Note the channel a queued task was asked for in.
pub fn set_channel(ctx: &Ctx, id: &str, channel: &str) -> Result<(), String> {
    let path = tasks_dir(ctx, "inbox").join(format!("{id}.md"));
    let doc = read_doc(&path)?;
    let mut meta = doc.meta.clone();
    meta.insert("channel".into(), channel.to_string());
    write_doc(&path, &meta, &doc.body)
}

/// Task files waiting for a machine, most important first.
pub fn inbox(ctx: &Ctx) -> Vec<PathBuf> {
    let rank = |p: &str| match p {
        "urgent" => 0,
        "high" => 1,
        "low" => 3,
        _ => 2,
    };
    let mut files: Vec<(u8, PathBuf)> = std::fs::read_dir(tasks_dir(ctx, "inbox"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "md"))
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("T-")))
        .map(|p| {
            let prio = read_doc(&p).ok().and_then(|d| d.meta.get("priority").cloned()).unwrap_or_default();
            (rank(prio.trim()), p)
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    files.into_iter().map(|(_, p)| p).collect()
}

/// Claim one task by moving it, or report that another machine got there first.
pub async fn claim(ctx: &Ctx, path: &Path, host: &str) -> Result<Option<PathBuf>, String> {
    let raw = match std::fs::read(path) {
        Ok(b) => b,
        Err(_) => return Ok(None),
    };
    let doc = read_doc(path)?;
    let id = doc.meta.get("id").cloned().or_else(|| {
        path.file_stem().map(|s| s.to_string_lossy().to_string())
    }).unwrap_or_default();
    if id.is_empty() {
        return Err(format!("{}: no id", path.display()));
    }
    let dest = tasks_dir(ctx, "active").join(format!("{id}.md"));
    let mut meta = doc.meta.clone();
    meta.insert("claimed_by".into(), host.to_string());
    meta.insert("started".into(), chrono_like_now());
    write_doc(&dest, &meta, &doc.body)?;
    std::fs::remove_file(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let msg = format!("[{host}] claim {id}");
    match crate::commit_once(ctx, &msg).await? {
        Some(_) => {
            // verify the claim file still exists and names this machine (upstream 360c826, #729)
            let mine = dest.is_file()
                && read_doc(&dest).ok().and_then(|d| d.meta.get("claimed_by").cloned()).as_deref() == Some(host);
            if mine { Ok(Some(dest)) } else { Ok(None) }
        }
        None => {
            // lost the race: put the task back and drop our copy of the claim
            std::fs::remove_file(&dest).ok();
            std::fs::write(path, raw).map_err(|e| format!("{}: {e}", path.display()))?;
            Ok(None)
        }
    }
}

/// How often a running task checks whether it was cancelled (one pull). Tests shorten it.
pub static CANCEL_POLL_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(30_000);

const OUTAGE_WAIT_SECS: u64 = 600;
/// After an hour of outages the failure counts like any other, so the owner hears about it.
const MAX_OUTAGE_RETRIES: u32 = 6;

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Did the run die on a 5xx or dropped API connection from the model API or its gateway?
pub fn model_outage(error: &str) -> bool {
    let e = error.to_lowercase();
    [
        "internal server error",
        "bad gateway",
        "service unavailable",
        "gateway timeout",
        "overloaded_error",
        "api error: 5",
        "api error: connection dropped",
    ]
    .iter()
    .any(|p| e.contains(p))
}

/// A finished task.
#[derive(Debug, Clone)]
pub struct Done {
    pub id: String,
    pub result: String,
}

/// A wait request a run ended with (` ```wait\n{"waiting_on":"...","wait_minutes":15,"wait_check":"..."}\n``` `).
#[derive(Debug, PartialEq)]
pub struct WaitReq {
    pub waiting_on: String,
    pub wait_minutes: i64,
    pub wait_check: String,
}

pub const WAIT_PROMPT_NOTE: &str = "If the task cannot continue yet because it is waiting on CI, a deploy, or an external check (not an owner decision), end your answer with a fenced block whose info string is `wait`, holding JSON like {\"waiting_on\": \"<what it waits for>\", \"wait_minutes\": 15, \"wait_check\": \"<optional read-only shell command>\"}.";

pub fn parse_wait(answer: &str) -> Option<(WaitReq, String)> {
    const FENCE: &str = "```wait";
    let start = answer.rfind(FENCE)?;
    let rest = &answer[start + FENCE.len()..];
    let end = rest.find("\n```")?;
    let v: serde_json::Value = serde_json::from_str(rest[..end].trim()).ok()?;
    let waiting_on = v.get("waiting_on")?.as_str()?.trim().chars().take(200).collect::<String>();
    if waiting_on.is_empty() {
        return None;
    }
    let wait_minutes = v.get("wait_minutes").and_then(|n| n.as_i64()).unwrap_or(15).clamp(5, 24 * 60);
    let wait_check = v.get("wait_check").and_then(|s| s.as_str()).unwrap_or("").trim().chars().take(400).collect();
    let after = rest[end + 4..].trim();
    let text = format!("{}\n\n{after}", answer[..start].trim_end()).trim().to_string();
    Some((WaitReq { waiting_on, wait_minutes, wait_check }, text))
}

/// Claim the next eligible task from the inbox (skipping `skip_ids` already running on this host).
pub async fn claim_next(ctx: &Ctx, host: &str, skip_ids: &HashSet<String>) -> Result<Option<PathBuf>, String> {
    crate::pull(ctx).await?;
    if crate::machine::worker_disabled(ctx) {
        return Ok(None);
    }
    let caps = crate::machine::caps(ctx, host);
    let mine = |p: &PathBuf| {
        let Ok(d) = read_doc(p) else { return true };
        let id = d.meta.get("id").cloned().or_else(|| p.file_stem().map(|s| s.to_string_lossy().to_string())).unwrap_or_default();
        if skip_ids.contains(&id) {
            return false;
        }
        let waiting = d.meta.get("not_before").and_then(|t| t.parse::<u64>().ok()).is_some_and(|t| t > now_secs());
        !waiting && crate::machine::can_run(&d.meta, host, &caps)
    };
    let mut failed_claims = 0usize;
    for path in inbox(ctx).into_iter().filter(mine) {
        if let Some(a) = claim(ctx, &path, host).await? {
            return Ok(Some(a));
        }
        failed_claims += 1;
        if failed_claims >= 2 {
            break;
        }
    }
    Ok(None)
}

/// One round: claim the next task, run the agent on it, record the outcome. `Ok(None)` means nothing was waiting.
pub async fn work_once(ctx: &Ctx, host: &str, agent: &dyn Agent) -> Result<Option<Done>, String> {
    let Some(active) = claim_next(ctx, host, &HashSet::new()).await? else { return Ok(None) };
    run_claimed(ctx, host, agent, active).await.map(Some)
}

/// Run an already-claimed task file (`tasks/active/<id>.md`) and record its outcome.
pub async fn run_claimed(ctx: &Ctx, host: &str, agent: &dyn Agent, active: PathBuf) -> Result<Done, String> {
    let doc = read_doc(&active)?;
    let id = doc.meta.get("id").cloned().unwrap_or_else(|| "T-?".into());
    let title = doc.meta.get("title").cloned().unwrap_or_default();
    let agent_id = doc.meta.get("agent").cloned().unwrap_or_default();
    let gate_overrides = doc
        .meta
        .get("gate_override")
        .map(|s| crate::gates::parse_overrides(s))
        .unwrap_or_default();
    let mem = ctx.mirror().join("agents").join(if agent_id.is_empty() { "lead" } else { &agent_id }).join("memory.md");
    for f in crate::context::archive_agent_memory(&mem, &id, &today()) {
        journal(ctx, host, &format!("{id} archived old lessons to {}", f.strip_prefix(ctx.mirror()).unwrap_or(&f).display()));
    }
    let request = crate::attachments::localize(ctx, doc.body.trim()).await;
    let mut prompt = format!(
        "{title}\n\n{}\n\n{}\n\n{}",
        request,
        crate::context::prompt_context(ctx, &agent_id),
        crate::proposals::PROMPT_NOTE
    );
    prompt.push_str("\n\n");
    prompt.push_str(crate::decisions::PROMPT_NOTE);
    prompt.push_str("\n\n");
    prompt.push_str(WAIT_PROMPT_NOTE);
    if crate::proposals::at_followup_limit(ctx, &doc.meta) {
        prompt.push_str("\n\n");
        prompt.push_str(crate::proposals::LIMIT_NOTE);
    }
    // a repo task runs in its own worktree, never in the owner's checkout
    let repo = doc.meta.get("repo").cloned();
    let (c2, id2, repo2) = (ctx.clone(), id.clone(), repo.clone());
    let (cwd, note) = tokio::task::spawn_blocking(move || crate::workspaces::task_workspace(&c2, &id2, repo2.as_deref()))
        .await
        .map_err(|e| format!("workspace: {e}"))?;
    if let Some(n) = note {
        journal(ctx, host, &format!("⚠️ {id} {n}"));
    }
    if let Some(r) = repo.filter(|_| cwd != ctx.mirror() && cwd.join(".git").exists()) {
        prompt.push_str(&format!(
            "\n\nYou are in {}, this task's own git worktree of {r}, detached at its default branch: make your own branch, \
             commit and push it. Never work in {r} itself.",
            cwd.display()
        ));
    }

    // the run races a watch on its claim: when the owner cancels the task (on any machine) the claim file leaves
    // `tasks/active/`, the run future is dropped, and with it the Copilot process (it is spawned kill-on-drop)
    let watch = async {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(CANCEL_POLL_MS.load(std::sync::atomic::Ordering::Relaxed))).await;
            if crate::pull(ctx).await.is_ok() && !active.is_file() {
                return;
            }
        }
    };
    let run_ctx = RunContext { ctx, task_id: &id, gate_overrides: &gate_overrides };
    let ran = tokio::select! {
        r = agent.run_task(&prompt, &cwd, run_ctx) => r,
        () = watch => {
            journal(ctx, host, &format!("🛑 {id} stopped mid-run: the owner cancelled it"));
            let own = cwd.file_name().is_some_and(|n| n.to_string_lossy().ends_with(&format!("-{id}")));
            if cwd != ctx.mirror() && own {
                let c2 = ctx.clone();
                let _ = tokio::task::spawn_blocking(move || crate::workspaces::release(&c2, &cwd)).await;
            }
            crate::commit(ctx, &format!("[{host}] stopped {id}")).await?;
            return Ok(Done { id, result: "cancelled by the owner".into() });
        }
    };
    // what the gates refused, so a run that reports "rejected" can be understood
    let refused = crate::gates::take_refusals(&cwd);
    if !refused.is_empty() {
        let shown: Vec<&str> = refused.iter().take(5).map(String::as_str).collect();
        journal(ctx, host, &format!("🚫 {id}: {} request(s) refused: {}", refused.len(), shown.join(" | ")));
    }
    // the owner may have added to the task while it ran (on any machine): take the newest body, so their words survive
    let _ = crate::pull(ctx).await;
    if !active.is_file() {
        // cancelled after the watch last looked: the owner's cancel stands, the result is not recorded as done
        journal(ctx, host, &format!("🛑 {id} was cancelled while it finished; its result is dropped"));
        crate::commit(ctx, &format!("[{host}] stopped {id}")).await?;
        return Ok(Done { id, result: "cancelled by the owner".into() });
    }
    let current = read_doc(&active).ok();
    let body = current.as_ref().map(|d| d.body.clone()).unwrap_or_else(|| doc.body.clone());
    let followed_up = body.trim() != doc.body.trim();
    let mut doc = doc;
    // one-run gate override is consumed by this run and never leaks to later runs
    doc.meta.remove("gate_override");
    if let Some(title) = current.and_then(|d| d.meta.get("title").cloned()) {
        doc.meta.insert("title".into(), title);
    }
    let result = match ran {
        Ok(r) => r,
        Err(e) => {
            // the claim is released so the task runs again; the failure is in the feed, not lost
            std::fs::remove_file(&active).ok();
            let mut meta = doc.meta.clone();
            meta.insert("failed".into(), e.clone());
            meta.remove("claimed_by");
            meta.remove("started");
            meta.remove("not_before");
            // the model API being down says nothing about the task: wait and retry (upstream a8b854c, #606)
            let outages: u32 = meta.get("outages").and_then(|n| n.parse().ok()).unwrap_or(0);
            if model_outage(&e) && outages < MAX_OUTAGE_RETRIES {
                meta.insert("outages".into(), (outages + 1).to_string());
                meta.insert("not_before".into(), (now_secs() + OUTAGE_WAIT_SECS).to_string());
                write_doc(&tasks_dir(ctx, "inbox").join(format!("{id}.md")), &meta, &body)?;
                journal(ctx, host, &format!("↻ {id} model API outage; retrying in {} minutes", OUTAGE_WAIT_SECS / 60));
                crate::commit(ctx, &format!("[{host}] retry {id} later")).await?;
                return Err(e);
            }
            // a task that keeps failing stops looping and asks the owner how to go on
            let failures: u32 = meta.get("failures").and_then(|n| n.parse().ok()).unwrap_or(0) + 1;
            meta.insert("failures".into(), failures.to_string());
            write_doc(&tasks_dir(ctx, "inbox").join(format!("{id}.md")), &meta, &body)?;
            let msg = format!("[{host}] {id} failed: {}", first_line(&e));
            if failures >= 2 {
                let question = format!("{id} keeps failing after {failures} runs: {}", first_line(&e));
                let card = crate::decisions::open_card(
                    ctx,
                    &meta,
                    &question,
                    &["A: retry once more", "B: change the approach", "C: drop it"],
                    meta.get("agent").map(String::as_str).unwrap_or(""),
                    &format!("{}\n\n## Failure\n{e}\n", doc.body.trim()),
                )?;
                journal(ctx, host, &format!("⏸ {id} asks the owner ({})", card.id));
                crate::decisions::announce_pending(ctx, host).await?;
            }
            crate::commit(ctx, &msg).await?;
            event_ref(ctx, host, "result", &msg, Some(&id)).await?;
            return Err(e);
        }
    };

    // the run may end with a question for the owner or a wait condition instead of a final result
    let (ask, result) = match crate::decisions::parse_ask(&result) {
        Some((ask, rest)) => (Some(ask), rest),
        None => (None, result),
    };
    let (wait_req, result) = if ask.is_none() {
        match parse_wait(&result) {
            Some((w, rest)) => (Some(w), rest),
            None => (None, result),
        }
    } else {
        (None, result)
    };

    // work the run found but was not asked for: proposed to the owner (or queued, by the autonomy level)
    let followups = crate::proposals::parse_followups(&result);
    let mut result = crate::proposals::strip_followups(&result);
    let at_limit = crate::proposals::at_followup_limit(ctx, &doc.meta);
    if !followups.is_empty() && at_limit {
        // not dropped silently: the journal and the task say what was left
        let titles: Vec<&str> = followups.iter().take(5).map(|(t, _)| t.as_str()).collect();
        journal(ctx, host, &format!("⚠ {id}: {} followups not created (follow-up depth limit reached): {}", followups.len(), titles.join("; ")));
        let record: String = followups.iter().map(|(t, d)| format!("- {t}{}\n", if d.is_empty() { String::new() } else { format!(": {d}") })).collect();
        result = format!("{}\n\n### Followups not created (follow-up depth limit reached)\n{record}", result.trim_end());
    } else if !followups.is_empty() {
        let ids = crate::proposals::file_followups(ctx, &id, crate::proposals::depth_of(&doc.meta), &followups)?;
        let how = if crate::proposals::followups_need_approval(ctx) { "proposed" } else { "queued" };
        journal(ctx, host, &format!("↳ {id} {how} follow-ups {}", ids.join(", ")));
    }

    if followed_up {
        // not done yet: it runs again with the follow-up, this run's result as its context (the workspace stays)
        let mut meta = doc.meta.clone();
        meta.remove("claimed_by");
        meta.remove("started");
        meta.insert("resumed".into(), "yes".into());
        let next = format!(
            "{}\n\n## Run {} on {host}\n{}\n\nThe owner added to this task while that run was going: act on their follow-up now.\n",
            body.trim_end(),
            chrono_like_now(),
            result.trim()
        );
        write_doc(&tasks_dir(ctx, "inbox").join(format!("{id}.md")), &meta, &next)?;
        std::fs::remove_file(&active).ok();
        journal(ctx, host, &format!("{id} runs again with the owner's follow-up"));
        crate::commit(ctx, &format!("[{host}] {id} again with follow-up")).await?;
        return Ok(Done { id, result });
    }

    if let Some(ask) = ask {
        wait_for_answer(ctx, host, agent, &doc.meta, &body, &result, &ask).await?;
        return Ok(Done { id, result });
    }

    if let Some(w) = wait_req {
        let mut meta = doc.meta.clone();
        meta.remove("claimed_by");
        meta.remove("started");
        meta.insert("status".into(), "waiting".into());
        meta.insert("waiting_on".into(), w.waiting_on.clone());
        let wake_ts = chrono::Utc::now() + chrono::Duration::minutes(w.wait_minutes);
        meta.insert("wake_at".into(), wake_ts.format("%Y-%m-%dT%H:%M:%SZ").to_string());
        if !w.wait_check.is_empty() {
            meta.insert("wait_check".into(), w.wait_check.clone());
        }
        let next = format!("{}\n\n## Run {} on {host}\n{}\n", body.trim_end(), chrono_like_now(), result.trim());
        write_doc(&tasks_dir(ctx, "waiting").join(format!("{id}.md")), &meta, &next)?;
        std::fs::remove_file(&active).ok();
        journal(ctx, host, &format!("⏳ {id} waiting ({}m): {}", w.wait_minutes, w.waiting_on));
        crate::commit(ctx, &format!("[{host}] {id} waiting")).await?;
        return Ok(Done { id, result });
    }

    let done = tasks_dir(ctx, "done").join(format!("{id}.md"));
    let mut meta = doc.meta.clone();
    meta.insert("status".into(), "done".into());
    meta.insert("finished".into(), chrono_like_now());
    meta.remove("claimed_by");
    write_doc(&done, &meta, &format!("{}\n\n---\n\n## Result\n\n{}\n", doc.body.trim(), result.trim()))?;
    std::fs::remove_file(&active).ok();
    // the task is closed: its workspace goes unless it still holds unpushed work
    let own = cwd.file_name().is_some_and(|n| n.to_string_lossy().ends_with(&format!("-{id}")));
    if cwd != ctx.mirror() && own {
        let c2 = ctx.clone();
        let removed = tokio::task::spawn_blocking(move || crate::workspaces::release(&c2, &cwd)).await.unwrap_or(false);
        if !removed {
            journal(ctx, host, &format!("{id}: workspace kept, it holds unpushed work"));
        }
    }
    // the journal line goes into the same commit, so it reaches the other machines
    journal(ctx, host, &format!("done {id}: {}", first_line(&result)));
    crate::commit(ctx, &format!("[{host}] done {id}")).await?;
    // the whole result, linked to its task, as upstream posts it: the journal line above is only its first line
    let text = if doc.meta.get("source").map(String::as_str) == Some("owner@chat") {
        result.trim().to_string()
    } else {
        format!("{}\n{}", doc.meta.get("title").map(String::as_str).unwrap_or(&id), result.trim())
    };
    event_ref(ctx, host, "result", &clip(&text, RESULT_MAX), Some(&id)).await?;
    Ok(Done { id, result })
}

/// Add a line to today's journal, the fleet's running record.
pub fn journal(ctx: &Ctx, host: &str, line: &str) {
    let path = ctx.mirror().join("journal").join(format!("{}.md", today()));
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).ok();
    }
    let mut text = std::fs::read_to_string(&path).unwrap_or_else(|_| format!("# Journal {}\n\n", today()));
    text.push_str(&format!("- {} `{host}` {line}\n", hhmm()));
    std::fs::write(&path, text).ok();
}

/// The most of a result the chat carries; the task file keeps all of it.
const RESULT_MAX: usize = 8000;

/// A feed event of a given kind (`result`, `decision`, `notice`).
pub async fn event_kind(ctx: &Ctx, host: &str, kind: &str, text: &str) -> Result<(), String> {
    event_ref(ctx, host, kind, text, None).await
}

/// A feed event, linked to a task when `task` is given, so it shows in that task's conversation.
pub async fn event_ref(ctx: &Ctx, host: &str, kind: &str, text: &str, task: Option<&str>) -> Result<(), String> {
    let mut body = serde_json::json!({ "from": host, "kind": kind, "text": text });
    if let Some(t) = task {
        body["ref"] = t.into();
        // a task started in a channel reports there
        if let Some(c) = task_channel(ctx, t) {
            body["channel"] = c.into();
        }
    }
    let (code, _) = ctx.call("POST", "/api/events", Some(body)).await?;
    if code == 200 {
        Ok(())
    } else {
        Err(format!("event: server answered {code}"))
    }
}

/// The channel a task was asked for in.
pub fn task_channel(ctx: &Ctx, id: &str) -> Option<String> {
    ["active", "inbox", "blocked", "done"]
        .iter()
        .find_map(|k| read_doc(&tasks_dir(ctx, k).join(format!("{id}.md"))).ok())
        .and_then(|d| d.meta.get("channel").cloned())
        .filter(|c| !c.is_empty())
}

/// `s` cut to `max` characters, saying so.
fn clip(s: &str, max: usize) -> String {
    if s.chars().count() > max {
        s.chars().take(max).collect::<String>() + "\n\n… (cut; the full result is in tasks/done/ on the machines)"
    } else {
        s.to_string()
    }
}

fn first_line(s: &str) -> String {
    let line = s.lines().next().unwrap_or("").trim();
    if line.chars().count() > 160 {
        line.chars().take(160).collect::<String>() + "…"
    } else {
        line.to_string()
    }
}

/// Now in this machine's time zone: journal files, `created`/`ran` dates and journal times are read by people in local
/// time (upstream 1cf5820). Full time stamps (`chrono_like_now`) stay in UTC.
fn stamp(fmt: &str) -> String {
    chrono::Local::now().format(if fmt == "date" { "%Y-%m-%d" } else { "%H:%M" }).to_string()
}

/// Now in UTC, `YYYY-MM-DDTHH:MM:SSZ`.
pub fn chrono_like_now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Today in this machine's zone, `YYYY-MM-DD`, as the journal files are named.
pub fn today() -> String {
    stamp("date")
}

/// Now in this machine's zone, `HH:MM`, as journal lines are stamped.
pub fn hhmm() -> String {
    stamp("time")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_round_trip() {
        let dir = std::env::temp_dir().join(format!("noop-doc-{}", std::process::id()));
        let p = dir.join("T-1.md");
        let mut meta = BTreeMap::new();
        meta.insert("id".into(), "T-1".into());
        meta.insert("priority".into(), "high".into());
        write_doc(&p, &meta, "do the thing").unwrap();
        let d = read_doc(&p).unwrap();
        assert_eq!(d.meta.get("id").map(String::as_str), Some("T-1"));
        assert_eq!(d.body.trim(), "do the thing");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn priority_order() {
        let home = std::env::temp_dir().join(format!("noop-inbox-{}", std::process::id()));
        let ctx = Ctx::new("http://x", "k", &home);
        for (id, p) in [("T-3", "low"), ("T-1", "urgent"), ("T-2", "normal")] {
            let mut meta = BTreeMap::new();
            meta.insert("id".into(), id.to_string());
            meta.insert("priority".into(), p.to_string());
            write_doc(&tasks_dir(&ctx, "inbox").join(format!("{id}.md")), &meta, "x").unwrap();
        }
        let ids: Vec<String> = inbox(&ctx).iter().map(|p| p.file_stem().unwrap().to_string_lossy().to_string()).collect();
        assert_eq!(ids, ["T-1", "T-2", "T-3"]);
        std::fs::remove_dir_all(&home).ok();
    }
}

#[cfg(test)]
mod outage_tests {
    use super::model_outage;

    #[test]
    fn only_server_side_errors_are_outages() {
        assert!(model_outage("copilot run: 503 Service Unavailable"));
        assert!(model_outage("copilot run: API Error: 529 try later"));
        assert!(model_outage("copilot session: 502 Bad Gateway"));
        assert!(!model_outage("copilot run: 401 unauthorized"));
        assert!(!model_outage("the test suite failed with 500 errors"));
    }
}
