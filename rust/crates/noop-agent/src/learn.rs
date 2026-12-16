//! Learn the owner, ported from the TypeScript `sessions.ts`.
//!
//! The owner's own words to AI coding agents on this machine (Copilot CLI, Claude Code, Codex: instructions,
//! corrections, vetoes, taste) are extracted, redacted, and written to a digest under `<home>/learn/` that never leaves
//! the machine. A `kind = "learn"` routine then queues a task pinned to this machine whose run distils the digest into
//! `memory/taste.md` and principles; only that distilled text is synced.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;

use crate::work::read_doc;
use crate::Ctx;

#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    pub ts: String,
    pub project: String,
    pub tool: &'static str,
    pub text: String,
    /// The end of what the AI said just before, so a correction keeps its meaning.
    pub prev: String,
}

// ---------------------------------------------------------------- redaction

static SECRETS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\bsk-(?:ant|proj|live|test)?-?[\w-]{16,}",
        r"\bgh[pousr]_[A-Za-z0-9]{20,}",
        r"\bxox[abpr]-[\w-]{10,}",
        r"\bgithub_pat_\w{20,}",
        r"\bglpat-[\w-]{15,}",
        r"\bnpm_[A-Za-z0-9]{30,}",
        r"\bhf_[A-Za-z0-9]{25,}",
        r"\b[rs]k_(?:live|test)_\w{10,}",
        r"\bAIza[\w-]{30,}",
        r"\bAQ\.[\w.-]{20,}",
        r"\bya29\.[\w.-]{20,}",
        r"\bGOCSPX-[\w-]{15,}",
        r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        r"\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}",
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----",
        r"\bBearer\s+[\w.~+/-]{16,}=*",
        r"(?i)\b[a-z][a-z0-9+.-]*://[^\s:/@]+:[^\s/@]+@",
        r"(?i)\b[0-9a-f]{32,}\b",
    ]
    .iter()
    .map(|p| Regex::new(p).expect("secret pattern"))
    .collect()
});
static ASSIGNED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)((?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\s*[:=：]\s*)(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\S+)"#)
        .expect("assignment pattern")
});
static EMAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\w.+-]+@[\w-]+\.[\w.]+").expect("email pattern"));
/// Runs of 2000+ word characters are not prose (and the patterns below get slow on them): replaced whole.
fn drop_long_tokens(s: &str) -> String {
    let word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '.' | '+' | '-');
    let mut out = String::with_capacity(s.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.chars().count() >= 2000 {
            out.push_str("[REDACTED]");
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in s.chars() {
        if word(c) {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    out
}

/// Secrets, keys and email addresses out of a text.
pub fn redact(s: &str) -> String {
    let mut out = drop_long_tokens(s);
    out = LOGIN_LINK.replace_all(&out, "${1}cli=[REDACTED]").into_owned();
    out = ASSIGNED.replace_all(&out, "${1}[REDACTED]").into_owned();
    for re in SECRETS.iter() {
        out = re.replace_all(&out, "[REDACTED]").into_owned();
    }
    EMAIL.replace_all(&out, "[email]").into_owned()
}

/// A CLI's login link: the `cli=` challenge in it is a credential.
static LOGIN_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(\bhttps?://(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?/login\?(?:[^\s"'`<>()\[\]#*&]*&)?)cli=[^&\s"'`<>()\[\]#*]+"#).unwrap()
});

// ---------------------------------------------------------------- filters

static FLEET_PROMPT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^You are \*\*[^*]+\*\*, a permanent member|You are the owner's JUDGE|^\[SYSTEM NOTIFICATION|^You place tasks for an AI agent fleet|^You are the Noop MEDIC|^You are Noop, the owner's chief of staff|fenced block whose info string is `followups`")
        .expect("fleet pattern")
});
static INJECTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(<environment_context>|<user_instructions>|# AGENTS\.md|<permissions instructions>|<local-command|<command-name>|<command-message>|<task-notification>|<bash-|<agent-message|Caveat:|\[Request interrupted|This session is being continued|<turn_aborted>|<current_datetime>|<reminder>)")
        .expect("injected pattern")
});
static REMINDER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<system-reminder>.*?</system-reminder>").expect("reminder"));
static PASTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<pasted_content.*?</pasted_content[^>]*>").expect("pasted"));
static CLAUDE_HOME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^-(home|Users)-[^-]+-").expect("claude home"));
static CLAUDE_WORKTREE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"--claude-worktrees-.*$").expect("claude worktree"));
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```.{600,}?```").expect("code"));

/// The owner's own words in a user turn, cleaned and redacted; None for injected context and fleet prompts.
pub fn owner_text(raw: &str) -> Option<String> {
    if raw.is_empty() || FLEET_PROMPT.is_match(raw) || INJECTED.is_match(raw.trim()) {
        return None;
    }
    let cleaned = REMINDER.replace_all(raw, "");
    let cleaned = PASTED.replace_all(&cleaned, "[pasted]");
    let cleaned = CODE.replace_all(&cleaned, "[long code block]");
    // redacted before it is cut: a cut secret no longer matches its pattern
    let t = redact(cleaned.trim());
    if t.chars().count() < 4 || t == "[pasted]" {
        return None;
    }
    Some(if t.chars().count() > 1500 { t.chars().take(1500).collect::<String>() + " …" } else { t })
}

fn tail(s: &str, n: usize) -> String {
    let r = redact(s);
    let skip = r.chars().count().saturating_sub(n);
    r.chars().skip(skip).collect()
}

fn text_of(content: &serde_json::Value) -> String {
    match content {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(items) => items
            .iter()
            .filter(|x| x.get("type").and_then(|t| t.as_str()).is_none_or(|t| t == "text" || t == "input_text" || t == "output_text"))
            .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

// ---------------------------------------------------------------- readers

/// A Copilot CLI session: `<session>/events.jsonl` (`user.message` / `assistant.message`, `data.content`). Sessions
/// Noop itself ran (`client_name: noop` in `workspace.yaml`) are the fleet's, not the owner's.
pub fn read_copilot(events: &Path) -> Vec<Turn> {
    let dir = events.parent().unwrap_or(Path::new("."));
    let ws = std::fs::read_to_string(dir.join("workspace.yaml")).unwrap_or_default();
    let field = |k: &str| ws.lines().find_map(|l| l.strip_prefix(k)).map(|v| v.trim().trim_matches('"').to_string()).unwrap_or_default();
    if field("client_name:") == "noop" {
        return Vec::new();
    }
    let cwd = field("cwd:");
    let project = Path::new(&cwd).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "copilot".into());
    let mut out = Vec::new();
    let mut last = String::new();
    for line in std::fs::read_to_string(events).unwrap_or_default().lines() {
        let Ok(l) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let data = l.get("data").cloned().unwrap_or_default();
        let content = data.get("content").map(text_of).unwrap_or_default();
        match l.get("type").and_then(|t| t.as_str()) {
            Some("assistant.message") => {
                if !content.is_empty() {
                    last = content;
                }
            }
            Some("user.message") => {
                let auto = ["agentAuthored", "isAutopilotContinuation"].iter().any(|k| data.get(*k).and_then(|v| v.as_bool()) == Some(true));
                if auto {
                    continue;
                }
                if FLEET_PROMPT.is_match(&content) {
                    return Vec::new();
                }
                if let Some(t) = owner_text(&content) {
                    let ts = l.get("timestamp").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    out.push(Turn { ts, project: project.clone(), tool: "copilot", text: t, prev: tail(&last, 400) });
                }
            }
            _ => {}
        }
    }
    out
}

/// A Claude Code session (`~/.claude/projects/<project>/<id>.jsonl`).
pub fn read_claude(file: &Path, project: &str) -> Vec<Turn> {
    let mut out = Vec::new();
    let mut last = String::new();
    for line in std::fs::read_to_string(file).unwrap_or_default().lines() {
        let Ok(l) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let content = l.get("message").and_then(|m| m.get("content")).map(text_of).unwrap_or_default();
        match l.get("type").and_then(|t| t.as_str()) {
            Some("assistant") => {
                if !content.is_empty() {
                    last = content;
                }
            }
            Some("user") => {
                if l.get("isMeta").and_then(|v| v.as_bool()) == Some(true) || l.get("isSidechain").and_then(|v| v.as_bool()) == Some(true) {
                    continue;
                }
                if FLEET_PROMPT.is_match(&content) {
                    return Vec::new(); // the whole session is a fleet agent's run
                }
                if let Some(t) = owner_text(&content) {
                    let ts = l.get("timestamp").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    out.push(Turn { ts, project: project.to_string(), tool: "claude", text: t, prev: tail(&last, 400) });
                }
            }
            _ => {}
        }
    }
    out
}

/// A Codex session (`~/.codex/sessions/**.jsonl`).
pub fn read_codex(file: &Path) -> Vec<Turn> {
    let mut out = Vec::new();
    let (mut project, mut last) = ("codex".to_string(), String::new());
    for line in std::fs::read_to_string(file).unwrap_or_default().lines() {
        let Ok(l) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let p = l.get("payload").cloned().unwrap_or_default();
        let kind = l.get("type").and_then(|t| t.as_str()).unwrap_or("");
        if matches!(kind, "session_meta" | "turn_context") {
            if let Some(cwd) = p.get("cwd").and_then(|c| c.as_str()) {
                project = Path::new(cwd).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or(project);
            }
        }
        if kind != "response_item" || p.get("type").and_then(|t| t.as_str()) != Some("message") {
            continue;
        }
        let txt = p.get("content").map(text_of).unwrap_or_default();
        match p.get("role").and_then(|r| r.as_str()) {
            Some("assistant") => last = txt,
            Some("user") => {
                if FLEET_PROMPT.is_match(&txt) {
                    return Vec::new();
                }
                if let Some(t) = owner_text(&txt) {
                    let ts = l.get("timestamp").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    out.push(Turn { ts, project: project.clone(), tool: "codex", text: t, prev: tail(&last, 400) });
                }
            }
            _ => {}
        }
    }
    out
}

fn walk(dir: &Path, want: &dyn Fn(&str) -> bool, acc: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(&p, want, acc),
            Ok(t) if t.is_file() && want(&e.file_name().to_string_lossy()) => acc.push(p),
            _ => {}
        }
    }
}

fn expand(p: &str) -> PathBuf {
    match (p.strip_prefix('~'), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') => PathBuf::from(home).join(rest.trim_start_matches('/')),
        _ => PathBuf::from(p),
    }
}

/// `[learn]` folders, with the tools' defaults.
fn roots(ctx: &Ctx) -> (PathBuf, PathBuf, PathBuf) {
    let cfg = std::fs::read_to_string(ctx.mirror().join("config.toml")).ok().and_then(|t| t.parse::<toml::Value>().ok());
    let get = |k: &str, d: &str| expand(cfg.as_ref().and_then(|c| c.get("learn")?.get(k)?.as_str()).unwrap_or(d));
    (get("copilot_dir", "~/.copilot/session-state"), get("claude_dir", "~/.claude/projects"), get("codex_dir", "~/.codex/sessions"))
}

/// What the owner did inside Noop: how they answered the fleet's cards and which proposals they declined.
fn hub_interactions(ctx: &Ctx, since: &str) -> String {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(ctx.mirror().join("decisions/closed")) {
        let mut cards: Vec<_> = rd.flatten().filter_map(|e| read_doc(&e.path()).ok()).collect();
        cards.sort_by(|a, b| a.meta.get("answered").cmp(&b.meta.get("answered")));
        for c in cards {
            let m = &c.meta;
            let answered = m.get("answered").cloned().unwrap_or_default();
            if answered.is_empty() || answered.as_str() < since || !m.get("answered_by").is_some_and(|b| b.starts_with("owner")) {
                continue;
            }
            let g = |k: &str| redact(m.get(k).map(String::as_str).unwrap_or(""));
            out.push(format!(
                "- [{} hub-decision {}] Q: {} · options: {} → owner: **{}**",
                answered.chars().take(16).collect::<String>(),
                g("id"),
                g("question"),
                if m.contains_key("options") { g("options") } else { g("items") },
                g("answer")
            ));
        }
    }
    if let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks/rejected")) {
        for e in rd.flatten() {
            let Ok(d) = read_doc(&e.path()) else { continue };
            if d.meta.get("approval").is_some_and(|a| a.starts_with("rejected:")) && d.meta.get("created").is_some_and(|c| c.as_str() >= since) {
                out.push(format!("- [hub-rejected] owner declined a proposed task: {}", redact(d.meta.get("title").map(String::as_str).unwrap_or(""))));
            }
        }
    }
    out.join("\n")
}

#[derive(Debug)]
pub struct Digest {
    pub file: Option<PathBuf>,
    pub turns: usize,
    pub sessions: usize,
}

/// Collect the owner's turns since the last run (or all, with `full`) into a redacted digest under `<home>/learn/`,
/// readable by this user only. Sessions written to in the last 10 minutes are still live and wait for the next run.
pub fn collect(ctx: &Ctx, full: bool) -> Result<Digest, String> {
    let out_dir = ctx.home.join("learn");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("{}: {e}", out_dir.display()))?;
    let state_path = out_dir.join("state.json");
    let mut state: BTreeMap<String, serde_json::Value> =
        if full { BTreeMap::new() } else { std::fs::read_to_string(&state_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() };
    let (copilot, claude, codex) = roots(ctx);
    let mut files: Vec<(&'static str, PathBuf)> = Vec::new();
    let mut acc = Vec::new();
    walk(&copilot, &|n| n == "events.jsonl", &mut acc);
    files.extend(acc.drain(..).map(|f| ("copilot", f)));
    walk(&claude, &|n| n.ends_with(".jsonl"), &mut acc);
    files.extend(acc.drain(..).map(|f| ("claude", f)));
    walk(&codex, &|n| n.ends_with(".jsonl"), &mut acc);
    files.extend(acc.drain(..).map(|f| ("codex", f)));

    let now = std::time::SystemTime::now();
    let mut turns = Vec::new();
    let mut sessions = 0;
    for (tool, f) in files {
        let Ok(mtime) = std::fs::metadata(&f).and_then(|m| m.modified()) else { continue };
        let m_ms = mtime.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let key = f.to_string_lossy().to_string();
        let seen = state.get(&key).and_then(|v| v.as_i64()).unwrap_or(0);
        if seen >= m_ms || now.duration_since(mtime).map(|d| d.as_secs() < 600).unwrap_or(true) {
            continue;
        }
        let read = match tool {
            "copilot" => read_copilot(&f),
            "claude" => {
                let project = f.parent().and_then(|p| p.file_name()).map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                let project = CLAUDE_HOME.replace(&project, "").to_string();
                let project = project.strip_prefix("work-").unwrap_or(&project).to_string();
                let project = CLAUDE_WORKTREE.replace(&project, "").to_string();
                read_claude(&f, &project)
            }
            _ => read_codex(&f),
        };
        // a file that grew since the last read: only turns written after that read are new
        let fresh: Vec<Turn> = read
            .into_iter()
            .filter(|t| seen == 0 || crate::supervisor::parse_stamp(&t.ts).is_none_or(|ms| ms > seen))
            .collect();
        state.insert(key, serde_json::json!(m_ms));
        if !fresh.is_empty() {
            sessions += 1;
            turns.extend(fresh);
        }
    }
    let since = if full { String::new() } else { state.get("__hub_since").and_then(|v| v.as_str()).unwrap_or("").to_string() };
    let hub = hub_interactions(ctx, &since);
    state.insert("__hub_since".into(), serde_json::json!(crate::work::chrono_like_now()));
    crate::integrity::write_durable(&state_path, &serde_json::to_vec(&state).unwrap_or_default()).map_err(|e| e.to_string())?;
    if turns.is_empty() && hub.is_empty() {
        return Ok(Digest { file: None, turns: 0, sessions });
    }
    turns.sort_by(|a, b| a.ts.cmp(&b.ts));
    let mut by_project: BTreeMap<String, Vec<&Turn>> = BTreeMap::new();
    for t in &turns {
        by_project.entry(t.project.clone()).or_default().push(t);
    }
    let mut body = String::new();
    for (proj, ts) in by_project {
        body.push_str(&format!("\n\n## {proj}\n"));
        for t in ts {
            body.push_str(&format!("\n- [{} {}] {}\n", t.ts.chars().take(16).collect::<String>(), t.tool, t.text.replace('\n', "\n  ")));
            if !t.prev.is_empty() {
                let prev: String = t.prev.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(220).collect();
                body.push_str(&format!("  ↳ (after AI said: {prev})\n"));
            }
        }
    }
    const MAX: usize = 400_000;
    if body.len() > MAX {
        // keep the most recent
        let mut cut = body.len() - MAX;
        while !body.is_char_boundary(cut) {
            cut += 1;
        }
        body = body[cut..].to_string();
    }
    let hub_part = if hub.is_empty() { String::new() } else { format!("\n\n## Noop (decisions: how the owner judges the fleet's questions)\n{hub}\n") };
    let stamp: String = crate::work::chrono_like_now().chars().take(16).map(|c| if c == ':' || c == 'T' { '-' } else { c }).collect();
    let file = out_dir.join(format!("digest-{stamp}.md"));
    let text = format!("# Owner's own words from {sessions} sessions ({} turns, redacted)\n{hub_part}{body}\n", turns.len());
    write_private(&file, text.as_bytes())?;
    Ok(Digest { file: Some(file), turns: turns.len(), sessions })
}

fn write_private(path: &Path, data: &[u8]) -> Result<(), String> {
    crate::integrity::write_durable(path, data).map_err(|e| format!("{}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The learning task's prompt, upstream's adapted to this fleet.
pub fn prompt(digest: &str) -> String {
    format!(
        "Learn the owner. Read the redacted digest of the owner's own messages to AI coding agents at:
{digest}
(local to this machine; never copy raw text or the file into the shared files, never quote anything that looks like a secret or a private person's data).
Distill durable, actionable knowledge — how the owner works, judges and decides — and update the shared memory files:
1. memory/taste.md — the owner's taste as concrete rules with an example each: UI/UX, code (naming, API shape, what to delete), product calls, quality bar, what they reject and why, phrases they use when unhappy.
2. memory/principles.md — decision principles (what they approve or decline, trade-offs they repeatedly pick, risk appetite, when they want to be asked and when not). Each entry: the rule, evidence count, latest date, source \"session:<project>/<date>\".
3. memory/focus.md — only if the digest clearly shows a shift in what they work on now (dated).
4. memory/projects.md / memory/owner.md — correct facts (repos, cadences, tools, people's roles) the digest reveals.
5. agents/<id>/memory.md — role-specific lessons (for example what the owner checks in pull requests).
6. From the Noop section: per kind of decision, how often did the owner pick the recommendation or reject proposals? Record per-kind rules in memory/principles.md.
Rules: merge with existing entries (strengthen counts and dates) instead of appending duplicates; keep each file under 200 lines; date everything; prefer patterns seen at least twice; mark single observations \"(weak)\". The owner's corrections of an AI (\"no\", \"revert\", \"too slow\") are the most valuable signal: capture what was wrong and what they wanted instead.
Your answer: the top 5 new or strengthened insights."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redaction() {
        let r = redact("token: abc123def and key ghp_abcdefghijklmnopqrstuvwxyz0123 mail me@example.com");
        assert!(!r.contains("abc123def") && !r.contains("ghp_") && !r.contains("me@example.com"), "{r}");
        assert!(r.contains("token: [REDACTED]") && r.contains("[email]"), "{r}");
        assert_eq!(redact("plain words"), "plain words");
        let link = redact("open http://192.168.1.5:8787/login?host=a&cli=SECRETCHALLENGE123 now");
        assert!(!link.contains("SECRETCHALLENGE123") && link.contains("host=a&cli=[REDACTED]"), "{link}");
        assert_eq!(redact(&format!("a {} b", "x".repeat(2500))), "a [REDACTED] b");
    }

    #[test]
    fn owner_words_only() {
        assert_eq!(owner_text("make the sidebar faster<system-reminder>x</system-reminder>"), Some("make the sidebar faster".into()));
        assert_eq!(owner_text("<environment_context>cwd</environment_context>"), None);
        assert_eq!(owner_text("You are Noop, the owner's chief of staff, ..."), None, "Noop's own prompts are not the owner's words");
        assert_eq!(owner_text("ok"), None);
    }

    #[test]
    fn copilot_sessions() {
        let d = std::env::temp_dir().join(format!("noop-learn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let s = d.join("one");
        std::fs::create_dir_all(&s).unwrap();
        std::fs::write(s.join("workspace.yaml"), "id: one\ncwd: /home/b/work/loom\nclient_name: github/cli\n").unwrap();
        let ev = [
            serde_json::json!({"type": "user.message", "timestamp": "2026-11-29T10:00:00Z", "data": {"content": "add a dark mode toggle"}}),
            serde_json::json!({"type": "assistant.message", "data": {"content": "Added it to the header."}}),
            serde_json::json!({"type": "user.message", "timestamp": "2026-11-29T10:05:00Z", "data": {"content": "no, put it in settings"}}),
            serde_json::json!({"type": "user.message", "data": {"content": "continue", "isAutopilotContinuation": true}}),
        ];
        std::fs::write(s.join("events.jsonl"), ev.iter().map(|e| e.to_string()).collect::<Vec<_>>().join("\n")).unwrap();
        let t = read_copilot(&s.join("events.jsonl"));
        assert_eq!(t.len(), 2, "{t:?}");
        assert_eq!((t[0].project.as_str(), t[0].tool), ("loom", "copilot"));
        assert_eq!(t[1].text, "no, put it in settings");
        assert_eq!(t[1].prev, "Added it to the header.");
        // Noop's own runs are skipped
        std::fs::write(s.join("workspace.yaml"), "id: one\ncwd: /x\nclient_name: noop\n").unwrap();
        assert!(read_copilot(&s.join("events.jsonl")).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_digest_stays_local_and_private() {
        let d = std::env::temp_dir().join(format!("noop-learn-c-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = Ctx::new("http://x", "k", d.join("home"));
        let s = d.join("copilot/abc");
        std::fs::create_dir_all(&s).unwrap();
        std::fs::create_dir_all(ctx.mirror()).unwrap();
        std::fs::write(ctx.mirror().join("config.toml"), format!("[learn]\ncopilot_dir = \"{}\"\nclaude_dir = \"/nonexistent\"\ncodex_dir = \"/nonexistent\"\n", d.join("copilot").display())).unwrap();
        std::fs::write(s.join("workspace.yaml"), "cwd: /w/noop\n").unwrap();
        std::fs::write(s.join("events.jsonl"), serde_json::json!({"type": "user.message", "timestamp": "2026-11-01T10:00:00Z", "data": {"content": "always run the tests first"}}).to_string()).unwrap();
        // make the session look finished (older than 10 minutes)
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        std::fs::File::options().write(true).open(s.join("events.jsonl")).unwrap().set_modified(old).unwrap();
        let dg = collect(&ctx, false).unwrap();
        let file = dg.file.expect("a digest");
        assert!(file.starts_with(ctx.home.join("learn")), "beside the mirror, never in it");
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("## noop") && text.contains("always run the tests first"), "{text}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(collect(&ctx, false).unwrap().file.is_none(), "nothing new the second time");
        let _ = std::fs::remove_dir_all(&d);
    }
}
