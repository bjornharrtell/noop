//! GitHub Pull Requests decision workspace (runs on the primary host).
//!
//! Ported from upstream `backend/src/prs.ts` and `src/state/prs.ts`:
//! - Batched GraphQL fetch across configured repos (from `[github].repos` or `memory/projects.md`) plus personal PRs.
//! - Authoritative review status from real GitHub reviews and trusted local `reviews/` ledger (never spoofable labels).
//! - On-demand detail hydration (discussions, CI checks, mergeable state).
//! - Owner actions from the app: merge (`--match-head-commit`), edit title, review override (ledger + GitHub), and
//!   dispatching agent tasks for conflicts, stale RC, review, CI fixes or custom instructions.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::work::{chrono_like_now, journal, queue_task, read_doc, today, write_doc};
use crate::Ctx;

const AUTO_REFRESH_MS: i64 = 10 * 60_000;
const REFRESH_COOLDOWN_MS: i64 = 15_000;
const MAX_OPS: usize = 20;
const STALE_RC_DAYS: i64 = 7;

static LAST_REFRESH_MS: AtomicI64 = AtomicI64::new(0);

static REPO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\w.-]+/[\w.-]+$").unwrap());
static TABLE_REPO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\|\s*([\w.-]+/[\w.-]+)\s*\|").unwrap());
static GH_LINK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)github\.com/([\w.-]+/[\w.-]+?)(?:[/?#)\s]|$)").unwrap());
static PR_URL_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)").unwrap());
static PR_REF_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b([\w.-]+/[\w.-]+)#(\d+)\b").unwrap());
static NO_API_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bno\s+(?:public\s+)?api(?:\s+change)?\b|api:\s*none").unwrap());
static API_CHANGE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bpublic\s+api\b|\bnew\s+pub\b|\bapi\s+(?:card|shape|change|addition|breaking)\b").unwrap());
static PERF_REGRESSION_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(?:regression|slower|zero\s+regression|not\s+accepted|costs?\s*\+|peak\s+memory|instructions\s*\+|could\s+not\s+measure)").unwrap());
static PERF_CLEAN_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b0\s+of\s+\d+\s+files?\s+slower\b|\ball\s+shapes\s*[≤<=]\s*main\b|no\s+(?:perf(?:ormance)?\s+)?regression").unwrap());
static HTML_COMMENT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").unwrap());
static CODE_BLOCK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```.*?```").unwrap());
static MD_LINK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[([^\]]+)\]\([^)]+\)").unwrap());
static DATE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d{4}-\d{2}-\d{2})").unwrap());
static TASK_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(T-[A-Z]?\d{3,})\b").unwrap());
static HEAD_SHA_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bhead\s+([0-9a-f]{7,40})\b").unwrap());
static ROUND_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bround\s+(\d+)\b").unwrap());
static REPORT_PATH_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b(reports/[\w./-]+\.m(?:arkdown|d))\b").unwrap());
static MEDIA_MD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(/media/[\w.-]+\.m(?:arkdown|d))\b").unwrap());

const PR_INDEX_FIELDS: &str = r#"
  url number state title body isDraft createdAt updatedAt
  baseRefName headRefName headRefOid maintainerCanModify
  additions deletions changedFiles
  reviewDecision mergeable mergeStateStatus
  author { login avatarUrl(size: 64) }
  headRepository { nameWithOwner }
  repository { nameWithOwner squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed }
  labels(first: 10) { nodes { name } }
  latestOpinionatedReviews(last: 5) { nodes { state submittedAt author { login } } }
"#;

const PR_DETAIL_FIELDS: &str = r#"
  state body mergeable mergeStateStatus
  reviewThreads(first: 25) { nodes { isResolved comments(last: 6) { nodes { body createdAt path author { login avatarUrl(size: 64) } } } } }
  reviews(last: 15) { nodes { state submittedAt body author { login avatarUrl(size: 64) } } }
  comments(last: 20) { nodes { body createdAt author { login avatarUrl(size: 64) } } }
  commits(last: 1) {
    nodes {
      commit {
        committedDate
        statusCheckRollup {
          state
          contexts(first: 40) {
            nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }
"#;

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn config_doc(ctx: &Ctx) -> toml::Value {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse().ok())
        .unwrap_or_else(|| toml::Value::Table(Default::default()))
}

/// Extract `owner/repo` pairs from `memory/projects.md` (table cells and explicit GitHub links).
pub fn parse_project_repos(md: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut add = |r: String| {
        let r = r.trim_end_matches(".git").to_ascii_lowercase();
        if REPO_RE.is_match(&r) && !r.starts_with("~/") && seen.insert(r.clone()) {
            out.push(r);
        }
    };
    for line in md.lines() {
        if let Some(c) = TABLE_REPO_RE.captures(line) {
            add(c[1].to_string());
        }
        for c in GH_LINK_RE.captures_iter(line) {
            add(c[1].to_string());
        }
    }
    out
}

/// Configured repositories to monitor for open PRs. Once `[github].repos` is explicitly set in `config.toml`
/// (even empty), it is authoritative so removed repos never reappear from `memory/projects.md`.
pub fn configured_pr_repos(ctx: &Ctx) -> Vec<String> {
    let doc = config_doc(ctx);
    if let Some(arr) = doc.get("github").and_then(|g| g.get("repos")).and_then(|v| v.as_array()) {
        let mut seen = HashSet::new();
        return arr
            .iter()
            .filter_map(|v| v.as_str())
            .map(|r| r.trim().to_ascii_lowercase())
            .filter(|r| REPO_RE.is_match(r) && seen.insert(r.clone()))
            .take(40)
            .collect();
    }
    let md = std::fs::read_to_string(ctx.mirror().join("memory/projects.md")).unwrap_or_default();
    parse_project_repos(&md)
}

/// Default merge method (`squash`, `merge`, `rebase`).
pub fn default_merge_method(ctx: &Ctx) -> String {
    let m = config_doc(ctx)
        .get("github")
        .and_then(|g| g.get("default_merge_method"))
        .and_then(|v| v.as_str())
        .unwrap_or("squash")
        .to_ascii_lowercase();
    if matches!(m.as_str(), "squash" | "merge" | "rebase") { m } else { "squash".into() }
}

/// Sanitize a `[github]` settings patch (`repos` and `default_merge_method`).
pub fn sanitize_github_patch(v: &Value) -> Value {
    let Some(obj) = v.as_object() else { return json!({}) };
    let mut out = Map::new();
    if let Some(arr) = obj.get("repos").and_then(Value::as_array) {
        let mut seen = HashSet::new();
        let repos: Vec<String> = arr
            .iter()
            .filter_map(Value::as_str)
            .map(|r| r.trim().to_ascii_lowercase())
            .filter(|r| REPO_RE.is_match(r) && seen.insert(r.clone()))
            .take(40)
            .collect();
        out.insert("repos".into(), json!(repos));
    }
    if let Some(m) = obj.get("default_merge_method").and_then(Value::as_str) {
        let m = m.to_ascii_lowercase();
        if matches!(m.as_str(), "squash" | "merge" | "rebase") {
            out.insert("default_merge_method".into(), json!(m));
        }
    }
    Value::Object(out)
}

/// Ledger file path for a PR: `reviews/<owner>__<repo>#<number>.md`.
pub fn ledger_path(ctx: &Ctx, repo: &str, number: u64) -> PathBuf {
    ctx.mirror().join("reviews").join(format!("{}#{number}.md", repo.replace('/', "__")))
}

fn sha_matches(recorded: Option<&str>, current: &str) -> bool {
    let Some(r) = recorded else { return false };
    let (a, b) = (r.to_ascii_lowercase(), current.to_ascii_lowercase());
    a.len() >= 7 && !b.is_empty() && (b.starts_with(&a) || a.starts_with(&b))
}

/// Clean short excerpt from a PR markdown body (2–3 readable lines, skipping comments and code fences).
pub fn pr_excerpt(body: &str, max_chars: usize) -> String {
    let no_comments = HTML_COMMENT_RE.replace_all(body, "");
    let no_code = CODE_BLOCK_RE.replace_all(&no_comments, "");
    let lines: Vec<String> = no_code
        .lines()
        .map(str::trim)
        .filter(|l| {
            if l.is_empty() || l.chars().all(|c| c == '-') {
                return false;
            }
            let low = l.trim_start_matches('#').trim().to_ascii_lowercase();
            if l.starts_with('#')
                && matches!(low.as_str(), "summary" | "description" | "what" | "overview" | "changes" | "testing" | "checklist")
            {
                return false;
            }
            if matches!(*l, "- [ ]" | "- [x]" | "- [X]" | "* [ ]" | "* [x]" | "* [X]") {
                return false;
            }
            true
        })
        .map(|l| {
            let l = l.trim_start_matches('#').trim();
            let l = l
                .strip_prefix("- [ ] ")
                .or_else(|| l.strip_prefix("- [x] "))
                .or_else(|| l.strip_prefix("- [X] "))
                .or_else(|| l.strip_prefix("- "))
                .or_else(|| l.strip_prefix("* "))
                .unwrap_or(l);
            let l = MD_LINK_RE.replace_all(l, "$1");
            l.replace(['*', '_', '`'], "")
        })
        .filter(|l| !l.trim().is_empty())
        .take(3)
        .collect();
    let joined = lines.join(" · ");
    if joined.chars().count() <= max_chars {
        joined
    } else {
        let mut s: String = joined.chars().take(max_chars.saturating_sub(1)).collect();
        while s.ends_with(char::is_whitespace) {
            s.pop();
        }
        s.push('…');
        s
    }
}

/// Parse `reviews/<owner>__<repo>#<n>.md` into latest entry, rounds, private report paths, and API/perf/security risks.
pub fn parse_review_ledger(content: &str, current_head_sha: &str) -> (Option<Value>, Vec<Value>, Vec<String>, Value) {
    let mut risks = json!({ "apiChange": false, "perfRegression": false });
    let mut report_paths = Vec::new();
    let mut seen_reports = HashSet::new();
    for c in REPORT_PATH_RE.captures_iter(content).chain(MEDIA_MD_RE.captures_iter(content)) {
        let p = c[1].to_string();
        if seen_reports.insert(p.clone()) {
            report_paths.push(p);
        }
    }
    let mut sections: Vec<&str> = Vec::new();
    let mut start = None;
    for (idx, line) in content.match_indices("\n## ") {
        if let Some(s) = start {
            sections.push(&content[s..idx]);
        }
        start = Some(idx + 1 + line.len() - 1);
    }
    if content.starts_with("## ") {
        let first_end = content.find("\n## ").unwrap_or(content.len());
        sections.insert(0, &content[3..first_end]);
    }
    if let Some(s) = start {
        sections.push(&content[s..]);
    }
    if sections.is_empty() {
        return (None, vec![], report_paths, risks);
    }

    let mut entries: Vec<(Value, String)> = Vec::new();
    for sec in sections {
        let mut lines = sec.lines();
        let head = lines.next().unwrap_or("").trim();
        let body_lines: Vec<&str> = lines.map(str::trim).filter(|l| !l.is_empty()).collect();
        let raw = format!("{head}\n{}", body_lines.join("\n"));
        let date = DATE_RE.captures(head).map(|c| c[1].to_string()).unwrap_or_default();
        let task_id = TASK_ID_RE.captures(head).map(|c| c[1].to_string());
        let head_sha = HEAD_SHA_RE.captures(head).map(|c| c[1].to_string());
        let round = ROUND_RE.captures(head).and_then(|c| c[1].parse::<u64>().ok());
        let low_head = head.to_ascii_lowercase();
        let owner_override = low_head.contains("owner override") || low_head.contains("owner:");

        let mut verdict = "note";
        if (head.contains('✅') || low_head.contains("approve"))
            && !low_head.contains("replaces the ✅")
            && !low_head.contains("request changes")
            && !head.contains('❌')
        {
            verdict = "approve";
        }
        if head.contains('❌') || low_head.contains("request changes") {
            verdict = "changes_requested";
        }
        if head.contains('💡') {
            verdict = "decision";
        }
        if head.contains("✅ Approve") && !low_head.contains("replaces the ✅") {
            verdict = "approve";
        }
        if head.contains("❌ Request Changes") {
            verdict = "changes_requested";
        }

        let bullets: Vec<&str> = body_lines
            .iter()
            .filter_map(|l| l.strip_prefix("- ").map(str::trim))
            .filter(|l| {
                let low = l.to_ascii_lowercase();
                !low.starts_with("security:") && !low.starts_with("probe") && !low.starts_with("bench:") && !low.starts_with("script:")
            })
            .collect();
        let important: Vec<&str> = bullets
            .iter()
            .copied()
            .filter(|b| {
                let low = b.to_ascii_lowercase();
                low.starts_with("important") || low.starts_with("public api") || low.starts_with("scope") || low.starts_with("fix ready")
            })
            .collect();
        let picked = if !important.is_empty() { important } else { bullets };
        let summary_src = if picked.is_empty() { head.to_string() } else { picked.into_iter().take(3).collect::<Vec<_>>().join(" ") };
        let summary: String = summary_src.chars().take(500).collect();

        if let Some(sec_line) = body_lines.iter().find(|l| l.to_ascii_lowercase().contains("security:")) {
            if let Some((_, rest)) = sec_line.split_once(':') {
                risks["security"] = json!(rest.trim().chars().take(120).collect::<String>());
            }
        }

        let mut obj = Map::new();
        obj.insert("date".into(), json!(date));
        if let Some(t) = task_id {
            obj.insert("taskId".into(), json!(t));
        }
        if let Some(ref s) = head_sha {
            obj.insert("headSha".into(), json!(s));
        }
        obj.insert("verdict".into(), json!(verdict));
        if let Some(r) = round {
            obj.insert("round".into(), json!(r));
        }
        obj.insert("summary".into(), json!(summary));
        if owner_override {
            obj.insert("ownerOverride".into(), json!(true));
        }
        obj.insert("matchesHead".into(), json!(sha_matches(head_sha.as_deref(), current_head_sha)));
        entries.push((Value::Object(obj), raw));
    }

    let latest = entries
        .iter()
        .rev()
        .find(|(e, _)| e.get("verdict").and_then(Value::as_str) != Some("note"))
        .or_else(|| entries.last());
    if let Some((_, raw)) = latest {
        if API_CHANGE_RE.is_match(raw) && !NO_API_RE.is_match(raw) {
            risks["apiChange"] = json!(true);
            if let Some(l) = raw.lines().find(|l| API_CHANGE_RE.is_match(l) && !NO_API_RE.is_match(l)) {
                risks["apiSummary"] = json!(l.trim_start_matches('-').trim().chars().take(140).collect::<String>());
            }
        }
        if PERF_REGRESSION_RE.is_match(raw) && !PERF_CLEAN_RE.is_match(raw) {
            risks["perfRegression"] = json!(true);
            if let Some(l) = raw.lines().find(|l| PERF_REGRESSION_RE.is_match(l) && !PERF_CLEAN_RE.is_match(l)) {
                risks["perfSummary"] = json!(l.trim_start_matches('-').trim().chars().take(140).collect::<String>());
            }
        }
    }
    let latest_val = latest.map(|(e, _)| e.clone());
    let rounds: Vec<Value> = entries.into_iter().rev().take(6).map(|(e, _)| e).collect();
    (latest_val, rounds, report_paths, risks)
}

/// Normalize GitHub `statusCheckRollup` into the app's `PrItem["ci"]` shape.
pub fn normalize_ci(rollup: Option<&Value>) -> Value {
    let nodes = rollup
        .and_then(|r| r.get("contexts"))
        .and_then(|c| c.get("nodes"))
        .and_then(Value::as_array);
    let mut checks = Vec::new();
    let (mut passed, mut failed, mut pending) = (0usize, 0usize, 0usize);
    for c in nodes.into_iter().flatten() {
        if !c.is_object() {
            continue;
        }
        let is_status = c.get("__typename").and_then(Value::as_str) == Some("StatusContext") || c.get("context").is_some();
        let name = if is_status {
            c.get("context").and_then(Value::as_str).unwrap_or("check")
        } else {
            c.get("name").and_then(Value::as_str).unwrap_or("check")
        };
        let url = if is_status { c.get("targetUrl") } else { c.get("detailsUrl") }.and_then(Value::as_str);
        let raw = if is_status {
            c.get("state").and_then(Value::as_str).unwrap_or("").to_ascii_uppercase()
        } else if c.get("status").and_then(Value::as_str).unwrap_or("").eq_ignore_ascii_case("COMPLETED") {
            c.get("conclusion").and_then(Value::as_str).unwrap_or("").to_ascii_uppercase()
        } else {
            "PENDING".into()
        };
        let status = match raw.as_str() {
            "SKIPPED" | "NEUTRAL" => "skipped",
            "SUCCESS" => {
                passed += 1;
                "passed"
            }
            "FAILURE" | "ERROR" | "TIMED_OUT" | "STARTUP_FAILURE" | "ACTION_REQUIRED" | "CANCELLED" | "STALE" => {
                failed += 1;
                "failed"
            }
            _ => {
                pending += 1;
                "pending"
            }
        };
        let mut item = json!({ "name": name, "status": status });
        if let Some(u) = url.filter(|u| !u.is_empty()) {
            item["url"] = json!(u);
        }
        checks.push(item);
    }
    let total = checks.len();
    let rollup_state = rollup.and_then(|r| r.get("state")).and_then(Value::as_str).unwrap_or("").to_ascii_uppercase();
    let state = if total == 0 && rollup_state.is_empty() {
        "none"
    } else if failed > 0 || matches!(rollup_state.as_str(), "FAILURE" | "ERROR") {
        "failed"
    } else if pending > 0 || matches!(rollup_state.as_str(), "PENDING" | "EXPECTED") {
        "pending"
    } else if total > 0 || rollup_state == "SUCCESS" {
        "passed"
    } else {
        "none"
    };
    json!({ "state": state, "total": total, "passed": passed, "failed": failed, "pending": pending, "checks": checks })
}

fn collect_discussions(node: &Value) -> (Vec<Value>, Option<Value>, usize) {
    let mut items: Vec<Value> = Vec::new();
    let mut latest_candidates: Vec<(String, Value)> = Vec::new();
    for (i, r) in node.pointer("/reviews/nodes").and_then(Value::as_array).into_iter().flatten().enumerate() {
        let body = r.get("body").and_then(Value::as_str).unwrap_or("").trim();
        let state = r.get("state").and_then(Value::as_str).unwrap_or("");
        let at = r.get("submittedAt").and_then(Value::as_str).unwrap_or("");
        let author = r.pointer("/author/login").and_then(Value::as_str).unwrap_or("");
        let avatar = r.pointer("/author/avatarUrl").and_then(Value::as_str);
        if body.is_empty() && state != "APPROVED" && state != "CHANGES_REQUESTED" {
            continue;
        }
        let body_clip: String = body.chars().take(1200).collect();
        latest_candidates.push((at.to_string(), json!({ "author": author, "state": state, "body": body_clip, "at": at })));
        let mut d = json!({ "id": format!("rev-{i}-{at}"), "kind": "review", "author": author, "state": state, "body": body_clip, "at": at });
        if let Some(av) = avatar {
            d["avatarUrl"] = json!(av);
        }
        items.push(d);
    }
    for (i, c) in node.pointer("/comments/nodes").and_then(Value::as_array).into_iter().flatten().enumerate() {
        let body = c.get("body").and_then(Value::as_str).unwrap_or("").trim();
        if body.is_empty() {
            continue;
        }
        let at = c.get("createdAt").and_then(Value::as_str).unwrap_or("");
        let author = c.pointer("/author/login").and_then(Value::as_str).unwrap_or("");
        let avatar = c.pointer("/author/avatarUrl").and_then(Value::as_str);
        let body_clip: String = body.chars().take(1200).collect();
        if body.starts_with('✅') || body.starts_with('❌') || body.starts_with('💡') {
            let state = if body.starts_with('✅') {
                "APPROVED_COMMENT"
            } else if body.starts_with('❌') {
                "CHANGES_REQUESTED_COMMENT"
            } else {
                "DECISION_COMMENT"
            };
            latest_candidates.push((at.to_string(), json!({ "author": author, "state": state, "body": body_clip, "at": at })));
        }
        let mut d = json!({ "id": format!("cmt-{i}-{at}"), "kind": "comment", "author": author, "body": body_clip, "at": at });
        if let Some(av) = avatar {
            d["avatarUrl"] = json!(av);
        }
        items.push(d);
    }
    let mut unresolved = 0usize;
    for (ti, th) in node.pointer("/reviewThreads/nodes").and_then(Value::as_array).into_iter().flatten().enumerate() {
        if th.get("isResolved").and_then(Value::as_bool) == Some(false) {
            unresolved += 1;
        }
        for (ci, c) in th.pointer("/comments/nodes").and_then(Value::as_array).into_iter().flatten().enumerate() {
            let body = c.get("body").and_then(Value::as_str).unwrap_or("").trim();
            if body.is_empty() {
                continue;
            }
            let at = c.get("createdAt").and_then(Value::as_str).unwrap_or("");
            let author = c.pointer("/author/login").and_then(Value::as_str).unwrap_or("");
            let avatar = c.pointer("/author/avatarUrl").and_then(Value::as_str);
            let path = c.get("path").and_then(Value::as_str);
            let body_clip: String = body.chars().take(1200).collect();
            let mut d = json!({ "id": format!("inl-{ti}-{ci}-{at}"), "kind": "inline", "author": author, "body": body_clip, "at": at });
            if let Some(av) = avatar {
                d["avatarUrl"] = json!(av);
            }
            if let Some(p) = path {
                d["path"] = json!(p);
            }
            items.push(d);
        }
    }
    items.sort_by(|a, b| b["at"].as_str().unwrap_or("").cmp(a["at"].as_str().unwrap_or("")));
    latest_candidates.sort_by(|a, b| b.0.cmp(&a.0));
    (items, latest_candidates.into_iter().next().map(|(_, v)| v), unresolved)
}

fn pr_ids_in_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for c in PR_URL_RE.captures_iter(text).chain(PR_REF_RE.captures_iter(text)) {
        let id = format!("{}#{}", c[1].to_ascii_lowercase(), &c[2]);
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

struct Links {
    tasks: HashMap<String, Vec<Value>>,
    decisions: HashMap<String, String>,
}

fn scan_links(ctx: &Ctx) -> Links {
    let mut tasks: HashMap<String, Vec<Value>> = HashMap::new();
    for state in ["active", "inbox", "blocked", "done", "failed"] {
        let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks").join(state)) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("md") {
                continue;
            }
            let Ok(doc) = read_doc(&p) else { continue };
            let id = doc.meta.get("id").cloned().unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let title = doc.meta.get("title").cloned().unwrap_or_default();
            let agent = doc.meta.get("agent").cloned().unwrap_or_else(|| "lead".into());
            let updated = doc
                .meta
                .get("finished")
                .or_else(|| doc.meta.get("started"))
                .or_else(|| doc.meta.get("created"))
                .cloned()
                .unwrap_or_default();
            let hay = format!("{title}\n{}", doc.body);
            for pr_id in pr_ids_in_text(&hay) {
                tasks.entry(pr_id).or_default().push(json!({
                    "id": id, "title": title, "state": state, "agent": agent, "updatedAt": updated,
                }));
            }
        }
    }
    for v in tasks.values_mut() {
        v.sort_by(|a, b| b["id"].as_str().unwrap_or("").cmp(a["id"].as_str().unwrap_or("")));
        v.truncate(6);
    }
    let mut decisions = HashMap::new();
    for c in crate::decisions::open(ctx) {
        let hay = format!("{}\n{}\n{}", c.question, c.options, c.body);
        for pr_id in pr_ids_in_text(&hay) {
            decisions.entry(pr_id).or_insert_with(|| c.id.clone());
        }
    }
    Links { tasks, decisions }
}

fn resolve_review_status(node: &Value, ledger: Option<&Value>) -> (&'static str, &'static str, bool, bool, Option<String>) {
    let labels: Vec<String> = node
        .pointer("/labels/nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|l| l.get("name").and_then(Value::as_str).map(|s| s.to_ascii_lowercase()))
        .collect();
    let has_approved_label = labels.iter().any(|l| l == "approved" || l == "lgtm");

    if let Some(entry) = ledger {
        let owner_override = entry.get("ownerOverride").and_then(Value::as_bool) == Some(true);
        let verdict = entry.get("verdict").and_then(Value::as_str).unwrap_or("note");
        let matches_head = entry.get("matchesHead").and_then(Value::as_bool) == Some(true);
        let date = entry.get("date").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        if owner_override && matches!(verdict, "approve" | "changes_requested") {
            let st = if verdict == "approve" { "approved" } else { "changes_requested" };
            return (st, "owner", !matches_head, false, date);
        }
        if matches!(verdict, "approve" | "changes_requested" | "decision") {
            let st = match verdict {
                "approve" => "approved",
                "changes_requested" => "changes_requested",
                _ => "needs_decision",
            };
            return (st, "ledger", !matches_head, false, date);
        }
    }

    let decision = node.get("reviewDecision").and_then(Value::as_str).unwrap_or("");
    let latest_rev = node.pointer("/latestOpinionatedReviews/nodes").and_then(Value::as_array);
    let rev_at = latest_rev
        .and_then(|arr| arr.last())
        .and_then(|r| r.get("submittedAt"))
        .and_then(Value::as_str)
        .map(String::from);
    if decision == "APPROVED" {
        return ("approved", "github", false, false, rev_at);
    }
    if decision == "CHANGES_REQUESTED" {
        return ("changes_requested", "github", false, false, rev_at);
    }
    if let Some(arr) = latest_rev {
        if let Some(last) = arr.last() {
            match last.get("state").and_then(Value::as_str) {
                Some("APPROVED") => return ("approved", "github", false, false, rev_at),
                Some("CHANGES_REQUESTED") => return ("changes_requested", "github", false, false, rev_at),
                _ => {}
            }
        }
    }
    ("pending", "none", false, has_approved_label, None)
}

fn normalize_pr_node(ctx: &Ctx, node: &Value, prev: Option<&Value>, links: &Links, involves_me: bool) -> Option<Value> {
    let state = node.get("state").and_then(Value::as_str).unwrap_or("OPEN");
    if state != "OPEN" {
        return None;
    }
    let repo = node.pointer("/repository/nameWithOwner").and_then(Value::as_str)?.to_ascii_lowercase();
    let number = node.get("number").and_then(Value::as_u64)?;
    let id = format!("{repo}#{number}");
    let head_sha = node.get("headRefOid").and_then(Value::as_str).unwrap_or("").to_string();
    let updated_at = node.get("updatedAt").and_then(Value::as_str).unwrap_or("").to_string();
    let body = node.get("body").and_then(Value::as_str).unwrap_or("");

    let lp = ledger_path(ctx, &repo, number);
    let ledger_raw = std::fs::read_to_string(&lp).unwrap_or_default();
    let (ledger_entry, ledger_rounds, report_paths, risks) = if ledger_raw.is_empty() {
        (None, vec![], vec![], json!({ "apiChange": false, "perfRegression": false }))
    } else {
        parse_review_ledger(&ledger_raw, &head_sha)
    };

    let (review_status, review_source, review_stale, label_unverified, reviewed_at) =
        resolve_review_status(node, ledger_entry.as_ref());

    let stale_rc_days = if review_status == "changes_requested" {
        let base_ms = crate::supervisor::parse_stamp(&updated_at).unwrap_or_else(now_ms);
        ((now_ms() - base_ms) / 86_400_000).max(0)
    } else {
        0
    };

    let mut allowed_methods = Vec::new();
    if node.pointer("/repository/squashMergeAllowed").and_then(Value::as_bool) != Some(false) {
        allowed_methods.push("squash");
    }
    if node.pointer("/repository/mergeCommitAllowed").and_then(Value::as_bool) == Some(true) {
        allowed_methods.push("merge");
    }
    if node.pointer("/repository/rebaseMergeAllowed").and_then(Value::as_bool) == Some(true) {
        allowed_methods.push("rebase");
    }
    if allowed_methods.is_empty() {
        allowed_methods.push("squash");
    }

    let prev_same_head = prev.is_some_and(|p| p.get("headSha").and_then(Value::as_str) == Some(head_sha.as_str()));
    let mergeable = node
        .get("mergeable")
        .and_then(Value::as_str)
        .filter(|m| matches!(*m, "MERGEABLE" | "CONFLICTING" | "UNKNOWN"))
        .or_else(|| prev_same_head.then(|| prev.and_then(|p| p.get("mergeable")?.as_str())).flatten())
        .unwrap_or("UNKNOWN");

    let ci = if node.pointer("/commits/nodes/0/commit/statusCheckRollup").is_some() {
        normalize_ci(node.pointer("/commits/nodes/0/commit/statusCheckRollup"))
    } else if let Some(p) = prev.filter(|_| prev_same_head) {
        p.get("ci").cloned().unwrap_or_else(|| normalize_ci(None))
    } else {
        normalize_ci(None)
    };

    let (discussions, latest_review, unresolved) = if node.get("reviews").is_some() || node.get("comments").is_some() {
        collect_discussions(node)
    } else if let Some(p) = prev.filter(|p| p.get("updatedAt").and_then(Value::as_str) == Some(updated_at.as_str())) {
        (
            p.get("discussions").and_then(Value::as_array).cloned().unwrap_or_default(),
            p.get("latestReview").cloned(),
            p.get("unresolvedThreads").and_then(Value::as_u64).unwrap_or(0) as usize,
        )
    } else {
        (vec![], None, 0)
    };

    let linked_tasks = links.tasks.get(&id).cloned().unwrap_or_default();
    let active_task = linked_tasks
        .iter()
        .find(|t| matches!(t["state"].as_str(), Some("active" | "inbox" | "blocked")))
        .cloned();

    let mut private_reports: Vec<Value> = report_paths
        .into_iter()
        .map(|p| {
            let kind = if p.starts_with("/media/") { "media" } else { "file" };
            let name = p.rsplit('/').next().unwrap_or(&p).to_string();
            json!({ "path": p, "name": name, "kind": kind })
        })
        .collect();
    let rel_ledger = format!("reviews/{}#{number}.md", repo.replace('/', "__"));
    if !ledger_raw.is_empty() {
        private_reports.insert(0, json!({ "path": rel_ledger, "name": format!("Review ledger #{number}"), "kind": "file" }));
    }

    let mut item = json!({
        "id": id,
        "repo": repo,
        "number": number,
        "url": node.get("url").and_then(Value::as_str).unwrap_or(""),
        "title": node.get("title").and_then(Value::as_str).unwrap_or(""),
        "body": body,
        "excerpt": pr_excerpt(body, 220),
        "author": node.pointer("/author/login").and_then(Value::as_str).unwrap_or("ghost"),
        "isDraft": node.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        "createdAt": node.get("createdAt").and_then(Value::as_str).unwrap_or(""),
        "updatedAt": updated_at,
        "baseRef": node.get("baseRefName").and_then(Value::as_str).unwrap_or("main"),
        "headRef": node.get("headRefName").and_then(Value::as_str).unwrap_or(""),
        "headSha": head_sha,
        "additions": node.get("additions").and_then(Value::as_u64).unwrap_or(0),
        "deletions": node.get("deletions").and_then(Value::as_u64).unwrap_or(0),
        "changedFiles": node.get("changedFiles").and_then(Value::as_u64).unwrap_or(0),
        "mergeable": mergeable,
        "allowedMethods": allowed_methods,
        "reviewStatus": review_status,
        "reviewSource": review_source,
        "reviewStale": review_stale,
        "staleRcDays": stale_rc_days,
        "risks": risks,
        "unresolvedThreads": unresolved,
        "ci": ci,
        "involvesMe": involves_me,
    });
    if let Some(av) = node.pointer("/author/avatarUrl").and_then(Value::as_str) {
        item["authorAvatar"] = json!(av);
    }
    if let Some(hr) = node.pointer("/headRepository/nameWithOwner").and_then(Value::as_str) {
        item["headRepo"] = json!(hr.to_ascii_lowercase());
    }
    if let Some(m) = node.get("maintainerCanModify").and_then(Value::as_bool) {
        item["maintainerCanModify"] = json!(m);
    }
    if let Some(ms) = node.get("mergeStateStatus").and_then(Value::as_str) {
        item["mergeStateStatus"] = json!(ms);
    }
    if label_unverified {
        item["labelUnverified"] = json!(true);
    }
    if let Some(ra) = reviewed_at {
        item["reviewedAt"] = json!(ra);
    }
    if let Some(le) = ledger_entry {
        item["ledger"] = le;
    }
    if !ledger_rounds.is_empty() {
        item["ledgerRounds"] = Value::Array(ledger_rounds);
    }
    if !ledger_raw.is_empty() {
        item["ledgerPath"] = json!(rel_ledger);
    }
    if let Some(lr) = latest_review {
        item["latestReview"] = lr;
    }
    if !discussions.is_empty() {
        item["discussions"] = Value::Array(discussions);
    }
    if let Some(df) = prev.filter(|_| prev_same_head).and_then(|p| p.get("detailFetchedAt")) {
        item["detailFetchedAt"] = df.clone();
    }
    if let Some(at) = active_task {
        item["activeTask"] = at;
    }
    if !linked_tasks.is_empty() {
        item["linkedTasks"] = Value::Array(linked_tasks);
    }
    if !private_reports.is_empty() {
        item["privateReports"] = Value::Array(private_reports);
    }
    if let Some(did) = links.decisions.get(&id) {
        item["decisionId"] = json!(did);
    }
    Some(item)
}

fn pr_sort_rank(pr: &Value) -> u8 {
    if pr.get("isDraft").and_then(Value::as_bool) == Some(true) {
        return 7;
    }
    let st = pr.get("reviewStatus").and_then(Value::as_str).unwrap_or("pending");
    let mergeable = pr.get("mergeable").and_then(Value::as_str).unwrap_or("UNKNOWN");
    let risk = pr.pointer("/risks/apiChange").and_then(Value::as_bool) == Some(true)
        || pr.pointer("/risks/perfRegression").and_then(Value::as_bool) == Some(true);
    let stale_rc = st == "changes_requested" && pr.get("staleRcDays").and_then(Value::as_i64).unwrap_or(0) >= STALE_RC_DAYS;
    if st == "approved" && mergeable != "CONFLICTING" {
        return if risk { 1 } else { 0 };
    }
    if st == "needs_decision" {
        return 2;
    }
    if mergeable == "CONFLICTING" {
        return 3;
    }
    if stale_rc {
        return 4;
    }
    if st == "changes_requested" {
        return 5;
    }
    6
}

fn sort_prs(items: &mut [Value]) {
    items.sort_by(|a, b| {
        pr_sort_rank(a)
            .cmp(&pr_sort_rank(b))
            .then_with(|| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or("")))
    });
}

// ------------------------------------------------------------------ local cache & push

fn cache_path(ctx: &Ctx) -> PathBuf {
    ctx.home.join("prs-cache.json")
}

pub fn load_cache(ctx: &Ctx) -> Value {
    std::fs::read_to_string(cache_path(ctx))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({ "items": [], "repos": configured_pr_repos(ctx), "updatedAt": "", "ops": [] }))
}

fn save_cache(ctx: &Ctx, snap: &Value) {
    std::fs::create_dir_all(&ctx.home).ok();
    if let Ok(text) = serde_json::to_string(snap) {
        std::fs::write(cache_path(ctx), text).ok();
    }
}

pub async fn push_snapshot(ctx: &Ctx, snap: &Value) -> Result<(), String> {
    save_cache(ctx, snap);
    let (code, _) = ctx.call("PUT", "/api/host/prs", Some(snap.clone())).await?;
    if code == 200 {
        Ok(())
    } else {
        Err(format!("host prs: server answered {code}"))
    }
}

fn record_op(snap: &mut Value, id: &str, pr_id: &str, kind: &str, state: &str, message: &str, task_id: Option<&str>) {
    let mut op = json!({
        "id": id,
        "prId": pr_id,
        "kind": kind,
        "state": state,
        "message": message,
        "at": chrono_like_now(),
    });
    if let Some(t) = task_id {
        op["taskId"] = json!(t);
    }
    let mut ops: Vec<Value> = snap
        .get("ops")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|o| o.get("id").and_then(Value::as_str) != Some(id))
        .collect();
    ops.insert(0, op);
    ops.truncate(MAX_OPS);
    snap["ops"] = Value::Array(ops);
}

/// Immediately filter cached PR snapshot when `[github]` settings change, save and push.
pub async fn sync_repos_with_config(ctx: &Ctx) -> Result<(), String> {
    let mut snap = load_cache(ctx);
    let repos = configured_pr_repos(ctx);
    let allowed: HashSet<&str> = repos.iter().map(String::as_str).collect();
    let items: Vec<Value> = snap
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|x| x.get("repo").and_then(Value::as_str).is_some_and(|r| allowed.contains(r)))
        .cloned()
        .collect();
    let mut next_updated = Map::new();
    if let Some(map) = snap.get("repoUpdatedAt").and_then(Value::as_object) {
        for (k, v) in map {
            if allowed.contains(k.as_str()) {
                next_updated.insert(k.clone(), v.clone());
            }
        }
    }
    snap["repos"] = json!(repos);
    snap["items"] = Value::Array(items);
    snap["repoUpdatedAt"] = Value::Object(next_updated);
    snap["defaultMergeMethod"] = json!(default_merge_method(ctx));
    push_snapshot(ctx, &snap).await
}

// ------------------------------------------------------------------ gh & GraphQL execution

fn run_gh_blocking(args: &[String]) -> Result<(i32, String, String), String> {
    let out = Command::new("gh").args(args).output().map_err(|e| format!("gh did not run: {e}"))?;
    Ok((
        out.status.code().unwrap_or(1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

async fn run_gh(args: Vec<String>) -> Result<(i32, String, String), String> {
    tokio::task::spawn_blocking(move || run_gh_blocking(&args))
        .await
        .map_err(|e| format!("gh task: {e}"))?
}

async fn run_graphql(query: String) -> Result<Value, String> {
    let (code, out, err) = run_gh(vec!["api".into(), "graphql".into(), "-f".into(), format!("query={query}")]).await?;
    if code != 0 {
        let msg = if !err.trim().is_empty() { err } else { out };
        return Err(msg.trim().chars().take(240).collect());
    }
    let parsed: Value = serde_json::from_str(&out).map_err(|e| format!("invalid GraphQL JSON: {e}"))?;
    Ok(parsed.get("data").cloned().unwrap_or_else(|| json!({})))
}

pub fn build_graphql_queries(repos: &[String], include_personal: bool) -> Vec<String> {
    let valid: Vec<&String> = repos.iter().filter(|r| REPO_RE.is_match(r)).collect();
    let chunks: Vec<&[&String]> = if valid.is_empty() { vec![&[]] } else { valid.chunks(4).collect() };
    let mut queries = Vec::new();
    for (idx, chunk) in chunks.iter().enumerate() {
        let mut parts = vec!["rateLimit { remaining cost resetAt }".to_string()];
        if idx == 0 && include_personal {
            parts.push(format!(
                "mine: search(query: \"is:pr is:open archived:false author:@me\", type: ISSUE, first: 30) {{ nodes {{ ... on PullRequest {{ {PR_INDEX_FIELDS} }} }} }}"
            ));
            parts.push(format!(
                "reviewRequested: search(query: \"is:pr is:open archived:false review-requested:@me\", type: ISSUE, first: 30) {{ nodes {{ ... on PullRequest {{ {PR_INDEX_FIELDS} }} }} }}"
            ));
        }
        for (i, r) in chunk.iter().enumerate() {
            if let Some((owner, name)) = r.split_once('/') {
                parts.push(format!(
                    "r{i}: repository(owner: {}, name: {}) {{ pullRequests(states: OPEN, first: 100, orderBy: {{ field: UPDATED_AT, direction: DESC }}) {{ nodes {{ {PR_INDEX_FIELDS} }} }} }}",
                    serde_json::to_string(owner).unwrap_or_default(),
                    serde_json::to_string(name).unwrap_or_default(),
                ));
            }
        }
        if parts.len() > 1 {
            queries.push(format!("query {{ {} }}", parts.join("\n")));
        }
    }
    queries
}

/// True when it is time for the periodic 10-minute background refresh on the primary machine.
pub fn should_auto_refresh(ctx: &Ctx) -> bool {
    if configured_pr_repos(ctx).is_empty() {
        return false;
    }
    let last = LAST_REFRESH_MS.load(Ordering::Relaxed);
    last == 0 || now_ms() - last >= AUTO_REFRESH_MS
}

/// Refresh open PRs from GitHub (all configured repos, or a single `repo_filter`), update local cache and push to server.
pub async fn refresh(ctx: &Ctx, force: bool, repo_filter: Option<&str>) -> Result<Value, String> {
    let now = now_ms();
    if !force && repo_filter.is_none() && now - LAST_REFRESH_MS.load(Ordering::Relaxed) < REFRESH_COOLDOWN_MS {
        return Ok(load_cache(ctx));
    }
    let repos = configured_pr_repos(ctx);
    let target_repos: Vec<String> = match repo_filter.map(|r| r.trim().to_ascii_lowercase()).filter(|r| REPO_RE.is_match(r)) {
        Some(r) => vec![r],
        None => repos.clone(),
    };
    let mut snap = load_cache(ctx);
    snap["repos"] = json!(repos);
    snap["defaultMergeMethod"] = json!(default_merge_method(ctx));
    snap["refreshing"] = json!(true);
    let _ = push_snapshot(ctx, &snap).await;

    let prev_map: HashMap<String, Value> = snap
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|x| Some((x.get("id")?.as_str()?.to_string(), x.clone())))
        .collect();
    let links = scan_links(ctx);
    let queries = build_graphql_queries(&target_repos, repo_filter.is_none());

    let mut fetched: HashMap<String, Value> = HashMap::new();
    let mut rate_limit: Option<Value> = None;
    let mut last_err: Option<String> = None;

    for q in queries {
        match run_graphql(q).await {
            Ok(data) => {
                if let Some(rl) = data.get("rateLimit").filter(|v| v.is_object()) {
                    rate_limit = Some(json!({
                        "remaining": rl.get("remaining").and_then(Value::as_i64).unwrap_or(0),
                        "resetAt": rl.get("resetAt").and_then(Value::as_str).unwrap_or(""),
                    }));
                }
                if let Some(obj) = data.as_object() {
                    for (k, v) in obj {
                        if k == "rateLimit" {
                            continue;
                        }
                        let personal = k == "mine" || k == "reviewRequested";
                        let nodes = v
                            .pointer("/pullRequests/nodes")
                            .or_else(|| v.get("nodes"))
                            .and_then(Value::as_array);
                        for node in nodes.into_iter().flatten() {
                            if let Some(item) = normalize_pr_node(ctx, node, node.get("number").and_then(Value::as_u64).and_then(|n| {
                                let r = node.pointer("/repository/nameWithOwner")?.as_str()?.to_ascii_lowercase();
                                prev_map.get(&format!("{r}#{n}"))
                            }), &links, personal) {
                                let id = item["id"].as_str().unwrap_or("").to_string();
                                fetched.insert(id, item);
                            }
                        }
                    }
                }
            }
            Err(e) => last_err = Some(e),
        }
    }

    let stamp = chrono_like_now();
    let mut items: Vec<Value> = if let Some(single) = repo_filter.map(|r| r.trim().to_ascii_lowercase()) {
        let mut kept: Vec<Value> = snap
            .get("items")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|x| x.get("repo").and_then(Value::as_str) != Some(single.as_str()))
            .cloned()
            .collect();
        kept.extend(fetched.into_values());
        kept
    } else if last_err.is_some() && fetched.is_empty() {
        snap.get("items").and_then(Value::as_array).cloned().unwrap_or_default()
    } else {
        let allowed: HashSet<&str> = repos.iter().map(String::as_str).collect();
        fetched
            .into_values()
            .filter(|x| allowed.is_empty() || x.get("involvesMe").and_then(Value::as_bool) == Some(true) || x.get("repo").and_then(Value::as_str).is_some_and(|r| allowed.contains(r)))
            .collect()
    };
    sort_prs(&mut items);

    let mut repo_updated = snap.get("repoUpdatedAt").and_then(Value::as_object).cloned().unwrap_or_default();
    if last_err.is_none() {
        for r in &target_repos {
            repo_updated.insert(r.clone(), json!(stamp));
        }
        LAST_REFRESH_MS.store(now_ms(), Ordering::Relaxed);
    }

    snap["items"] = Value::Array(items);
    snap["updatedAt"] = json!(stamp);
    snap["repoUpdatedAt"] = Value::Object(repo_updated);
    snap["refreshing"] = json!(false);
    if let Some(rl) = rate_limit {
        snap["rateLimit"] = rl;
    }
    if let Some(ref e) = last_err {
        snap["error"] = json!(e);
    } else if let Some(obj) = snap.as_object_mut() {
        obj.remove("error");
    }
    push_snapshot(ctx, &snap).await?;
    Ok(snap)
}

/// Hydrate full discussions, CI checks and mergeable state for one PR, then push updated snapshot.
pub async fn hydrate_detail(ctx: &Ctx, repo: &str, number: u64) -> Result<(), String> {
    let repo = repo.trim().to_ascii_lowercase();
    let Some((owner, name)) = repo.split_once('/') else { return Ok(()) };
    let query = format!(
        "query {{ repository(owner: {}, name: {}) {{ pullRequest(number: {number}) {{ url number state title isDraft createdAt updatedAt baseRefName headRefName headRefOid maintainerCanModify additions deletions changedFiles reviewDecision author {{ login avatarUrl(size: 64) }} headRepository {{ nameWithOwner }} repository {{ nameWithOwner squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed }} labels(first: 10) {{ nodes {{ name }} }} latestOpinionatedReviews(last: 5) {{ nodes {{ state submittedAt author {{ login }} }} }} {PR_DETAIL_FIELDS} }} }} }}",
        serde_json::to_string(owner).unwrap_or_default(),
        serde_json::to_string(name).unwrap_or_default(),
    );
    let data = run_graphql(query).await?;
    let Some(node) = data.pointer("/repository/pullRequest").filter(|v| v.is_object()) else { return Ok(()) };
    let mut snap = load_cache(ctx);
    let pr_id = format!("{repo}#{number}");
    let prev = snap.get("items").and_then(Value::as_array).and_then(|a| a.iter().find(|x| x["id"] == pr_id)).cloned();
    let links = scan_links(ctx);
    let involves = prev.as_ref().and_then(|p| p.get("involvesMe").and_then(Value::as_bool)).unwrap_or(false);
    let Some(mut item) = normalize_pr_node(ctx, node, prev.as_ref(), &links, involves) else {
        // closed or merged: remove from list
        if let Some(arr) = snap.get_mut("items").and_then(Value::as_array_mut) {
            arr.retain(|x| x["id"] != pr_id);
        }
        return push_snapshot(ctx, &snap).await;
    };
    item["detailFetchedAt"] = json!(chrono_like_now());
    let mut items = snap.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    if let Some(slot) = items.iter_mut().find(|x| x["id"] == pr_id) {
        *slot = item;
    } else {
        items.push(item);
    }
    sort_prs(&mut items);
    snap["items"] = Value::Array(items);
    push_snapshot(ctx, &snap).await
}

/// Owner explicit merge (`POST /api/prs/merge` -> inbox `pr_merge`).
pub async fn owner_merge(ctx: &Ctx, host: &str, item: &Value) -> Result<(), String> {
    let repo = item.get("repo").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    let number = item.get("number").and_then(Value::as_u64).unwrap_or(0);
    let head_sha = item.get("headSha").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let pr_id = format!("{repo}#{number}");
    let op_id = item.get("opId").and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("merge:{pr_id}:{}", now_ms()));
    let method = item
        .get("method")
        .and_then(Value::as_str)
        .filter(|m| matches!(*m, "squash" | "merge" | "rebase"))
        .map(String::from)
        .unwrap_or_else(|| default_merge_method(ctx));

    let mut snap = load_cache(ctx);
    record_op(&mut snap, &op_id, &pr_id, "merge", "running", "Merging…", None);
    let _ = push_snapshot(ctx, &snap).await;

    let fail = |snap: &mut Value, msg: &str| {
        record_op(snap, &op_id, &pr_id, "merge", "error", msg, None);
    };

    let (code, out, err) = run_gh(vec![
        "pr".into(), "view".into(), number.to_string(), "-R".into(), repo.clone(),
        "--json".into(), "state,isDraft,mergeable,headRefOid,title".into(),
    ])
    .await?;
    if code != 0 {
        let msg = format!("gh pr view {pr_id} failed: {}", if !err.trim().is_empty() { err.trim() } else { out.trim() });
        fail(&mut snap, &msg);
        let _ = push_snapshot(ctx, &snap).await;
        return Ok(());
    }
    let live: Value = match serde_json::from_str(&out) {
        Ok(v) => v,
        Err(_) => {
            fail(&mut snap, "Could not parse PR state from GitHub.");
            let _ = push_snapshot(ctx, &snap).await;
            return Ok(());
        }
    };
    let live_state = live.get("state").and_then(Value::as_str).unwrap_or("");
    if live_state != "OPEN" {
        if let Some(arr) = snap.get_mut("items").and_then(Value::as_array_mut) {
            arr.retain(|x| x["id"] != pr_id);
        }
        fail(&mut snap, &format!("PR is already {live_state}."));
        let _ = push_snapshot(ctx, &snap).await;
        return Ok(());
    }
    if live.get("isDraft").and_then(Value::as_bool) == Some(true) {
        fail(&mut snap, "PR is still a draft. Mark it ready for review first.");
        let _ = push_snapshot(ctx, &snap).await;
        return Ok(());
    }
    if live.get("mergeable").and_then(Value::as_str) == Some("CONFLICTING") {
        fail(&mut snap, "PR has merge conflicts. Ask an agent to resolve conflicts first.");
        let _ = push_snapshot(ctx, &snap).await;
        return Ok(());
    }
    let live_sha = live.get("headRefOid").and_then(Value::as_str).unwrap_or("");
    if !sha_matches(Some(&head_sha), live_sha) {
        fail(&mut snap, &format!("New commits arrived ({} vs {}). Refresh before merging.", &live_sha[..live_sha.len().min(9)], &head_sha[..head_sha.len().min(9)]));
        let _ = push_snapshot(ctx, &snap).await;
        return Ok(());
    }

    let subject = item.get("subject").and_then(Value::as_str).unwrap_or("").trim();
    let live_title = live.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let updated_title = item
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(String::from)
        .or_else(|| {
            (!subject.is_empty()).then(|| {
                let suf = format!("(#{number})");
                subject.strip_suffix(&suf).unwrap_or(subject).trim().to_string()
            })
        })
        .unwrap_or_default();
    if !updated_title.is_empty() && updated_title != live_title {
        let (pc, pout, perr) = run_gh(vec![
            "api".into(), "-X".into(), "PATCH".into(), format!("repos/{repo}/pulls/{number}"),
            "-f".into(), format!("title={updated_title}"),
        ])
        .await?;
        if pc != 0 {
            let msg = format!("Failed to update PR title before merge: {}", if !perr.trim().is_empty() { perr.trim() } else { pout.trim() });
            fail(&mut snap, &msg);
            let _ = push_snapshot(ctx, &snap).await;
            return Ok(());
        }
    }

    let mut args = vec![
        "pr".into(), "merge".into(), number.to_string(), "-R".into(), repo.clone(),
        format!("--{method}"), "--match-head-commit".into(), live_sha.to_string(),
    ];
    if method != "rebase" {
        if !subject.is_empty() {
            args.push("--subject".into());
            args.push(subject.to_string());
        }
        if let Some(body) = item.get("body").and_then(Value::as_str) {
            args.push("--body".into());
            args.push(body.trim().to_string());
        }
    }
    if item.get("deleteBranch").and_then(Value::as_bool) == Some(true) {
        args.push("--delete-branch".into());
    }
    let (mc, mout, merr) = run_gh(args).await?;
    if mc != 0 {
        let msg = if !merr.trim().is_empty() { merr.trim().to_string() } else { mout.trim().to_string() };
        fail(&mut snap, if msg.is_empty() { "gh pr merge failed" } else { &msg });
        let _ = push_snapshot(ctx, &snap).await;
        return Ok(());
    }

    if let Some(arr) = snap.get_mut("items").and_then(Value::as_array_mut) {
        arr.retain(|x| x["id"] != pr_id);
    }
    let msg = format!("Merged {pr_id} ({method})");
    record_op(&mut snap, &op_id, &pr_id, "merge", "done", &msg, None);
    let _ = push_snapshot(ctx, &snap).await;

    let display_title = if !updated_title.is_empty() { updated_title.as_str() } else { live_title };
    let notice = if display_title.is_empty() { format!("🔀 {msg}") } else { format!("🔀 {msg} — {display_title}") };
    let _ = ctx
        .call("POST", "/api/events", Some(json!({ "id": format!("pr-merge-{op_id}"), "from": host, "kind": "notice", "text": notice })))
        .await;

    // withdraw any open decision cards asking about merging this PR
    let mut withdrew = Vec::new();
    for card in crate::decisions::open(ctx) {
        let hay = format!("{}\n{}", card.question, card.options);
        let qlow = card.question.to_ascii_lowercase();
        if qlow.contains("merge")
            && pr_ids_in_text(&hay).iter().any(|p| p == &pr_id)
            && crate::decisions::withdraw(ctx, &card.id, &format!("{pr_id} merged by the owner")).is_ok()
        {
            let _ = crate::decisions::announce_withdrawn(ctx, host, &card.id, &format!("{pr_id} merged by the owner")).await;
            withdrew.push(card.id);
        }
    }
    journal(ctx, host, &format!("🔀 merged {pr_id} (--{method}, {})", &live_sha[..live_sha.len().min(9)]));
    let commit_msg = if withdrew.is_empty() {
        format!("[{host}] merged {pr_id}")
    } else {
        format!("[{host}] merged {pr_id}, withdrew {}", withdrew.join(","))
    };
    let _ = crate::commit(ctx, &commit_msg).await;
    Ok(())
}

/// Edit a PR's title on GitHub and update the cached snapshot.
pub async fn owner_edit_title(ctx: &Ctx, item: &Value) -> Result<(), String> {
    let repo = item.get("repo").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    let number = item.get("number").and_then(Value::as_u64).unwrap_or(0);
    let title = item.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let pr_id = format!("{repo}#{number}");
    let op_id = item.get("opId").and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("title:{pr_id}:{}", now_ms()));
    let mut snap = load_cache(ctx);
    record_op(&mut snap, &op_id, &pr_id, "action", "running", "Updating title…", None);
    let _ = push_snapshot(ctx, &snap).await;

    let (code, out, err) = run_gh(vec![
        "api".into(), "-X".into(), "PATCH".into(), format!("repos/{repo}/pulls/{number}"),
        "-f".into(), format!("title={title}"),
    ])
    .await?;
    if code != 0 {
        let msg = if !err.trim().is_empty() { err.trim().to_string() } else { out.trim().to_string() };
        record_op(&mut snap, &op_id, &pr_id, "action", "error", &msg, None);
        return push_snapshot(ctx, &snap).await;
    }
    if let Some(arr) = snap.get_mut("items").and_then(Value::as_array_mut) {
        for x in arr.iter_mut() {
            if x["id"] == pr_id {
                x["title"] = json!(title);
            }
        }
    }
    record_op(&mut snap, &op_id, &pr_id, "action", "done", "Updated PR title", None);
    push_snapshot(ctx, &snap).await
}

/// Owner review override (`approved` or `changes_requested`): writes local ledger, posts GitHub review/comment,
/// and optionally dispatches a fix task.
pub async fn owner_override(ctx: &Ctx, host: &str, item: &Value) -> Result<(), String> {
    let repo = item.get("repo").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    let number = item.get("number").and_then(Value::as_u64).unwrap_or(0);
    let status = item.get("status").and_then(Value::as_str).unwrap_or("");
    let reason = item.get("reason").and_then(Value::as_str).unwrap_or("").trim();
    let dispatch_fix = item.get("dispatchFix").and_then(Value::as_bool) == Some(true);
    let pr_id = format!("{repo}#{number}");
    let op_id = item.get("opId").and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("override:{pr_id}:{}", now_ms()));

    let mut snap = load_cache(ctx);
    let head_sha = snap
        .get("items")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|x| x["id"] == pr_id))
        .and_then(|x| x.get("headSha"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    record_op(&mut snap, &op_id, &pr_id, "override", "running", "Updating review…", None);
    let _ = push_snapshot(ctx, &snap).await;

    let (verdict_label, gh_flag, comment_prefix) = if status == "approved" {
        ("✅ Approve", "--approve", "✅ Approved by owner")
    } else {
        ("❌ Request Changes", "--request-changes", "❌ Changes requested by owner")
    };
    let body_text = if reason.is_empty() { comment_prefix.to_string() } else { format!("{comment_prefix}: {reason}") };

    // try real GitHub review first; fall back to comment if owner authored the PR
    let (rc, _, _) = run_gh(vec![
        "pr".into(), "review".into(), number.to_string(), "-R".into(), repo.clone(),
        gh_flag.into(), "--body".into(), body_text.clone(),
    ])
    .await?;
    if rc != 0 {
        let _ = run_gh(vec![
            "pr".into(), "comment".into(), number.to_string(), "-R".into(), repo.clone(),
            "--body".into(), body_text.clone(),
        ])
        .await;
    }

    // write local ledger entry so future sweeps respect the owner's decision
    let lp = ledger_path(ctx, &repo, number);
    if let Some(dir) = lp.parent() {
        std::fs::create_dir_all(dir).ok();
    }
    let mut existing = std::fs::read_to_string(&lp).unwrap_or_else(|_| format!("# Review ledger {pr_id}\n"));
    let sha_tag = if head_sha.is_empty() { String::new() } else { format!(" · head {}", &head_sha[..head_sha.len().min(12)]) };
    existing.push_str(&format!(
        "\n## {} · owner override · {verdict_label}{sha_tag}\n- {}\n",
        today(),
        if reason.is_empty() { verdict_label } else { reason }
    ));
    std::fs::write(&lp, existing).ok();

    let mut task_id = None;
    if status == "changes_requested" && dispatch_fix {
        let title = format!("Address owner feedback on {pr_id}");
        let details = format!("Owner requested changes on https://github.com/{repo}/pull/{number} ({pr_id}):\n\n{reason}\n\nInspect the PR branch in a fresh worktree, implement the requested changes, verify locally, and push.");
        let tid = queue_task_with_repo(ctx, &title, &details, "high", "lead", "owner", &repo)?;
        task_id = Some(tid);
    }

    if let Some(arr) = snap.get_mut("items").and_then(Value::as_array_mut) {
        for x in arr.iter_mut() {
            if x["id"] == pr_id {
                x["reviewStatus"] = json!(status);
                x["reviewSource"] = json!("owner");
                x["reviewStale"] = json!(false);
                if let Some(ref tid) = task_id {
                    x["activeTask"] = json!({ "id": tid, "title": format!("Address owner feedback on {pr_id}"), "state": "inbox", "agent": "lead" });
                }
            }
        }
        sort_prs(arr);
    }
    journal(ctx, host, &format!("📝 owner override on {pr_id}: {status}"));
    let _ = crate::commit(ctx, &format!("[{host}] pr override {pr_id}")).await;
    record_op(&mut snap, &op_id, &pr_id, "override", "done", &format!("Marked {pr_id} as {status}"), task_id.as_deref());
    push_snapshot(ctx, &snap).await
}

/// Dispatch an agent task for a PR (`resolve_conflict`, `resolve_conflict_and_merge`, `followup_stale`, `review`, `fix_ci`, `custom`).
pub async fn dispatch_action(ctx: &Ctx, host: &str, item: &Value) -> Result<(), String> {
    let repo = item.get("repo").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    let number = item.get("number").and_then(Value::as_u64).unwrap_or(0);
    let action = item.get("action").and_then(Value::as_str).unwrap_or("custom");
    let note = item.get("note").and_then(Value::as_str).unwrap_or("").trim();
    let pr_id = format!("{repo}#{number}");
    let op_id = item.get("opId").and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("action:{action}:{pr_id}:{}", now_ms()));

    let mut snap = load_cache(ctx);
    let cached = snap.get("items").and_then(Value::as_array).and_then(|a| a.iter().find(|x| x["id"] == pr_id)).cloned();
    let base_ref = cached.as_ref().and_then(|c| c.get("baseRef")).and_then(Value::as_str).unwrap_or("main");
    let head_sha = cached.as_ref().and_then(|c| c.get("headSha")).and_then(Value::as_str).unwrap_or("");
    let pr_title = cached.as_ref().and_then(|c| c.get("title")).and_then(Value::as_str).unwrap_or("");
    let suffix = if pr_title.is_empty() { String::new() } else { format!(" — {}", pr_title.chars().take(60).collect::<String>()) };
    let url = format!("https://github.com/{repo}/pull/{number}");
    let note_block = if note.is_empty() { String::new() } else { format!("\n\n## Owner note\n{note}") };

    let (title, body) = match action {
        "resolve_conflict" | "resolve_conflict_and_merge" => {
            let auto = action == "resolve_conflict_and_merge";
            let t = if auto {
                format!("Resolve conflicts & merge {pr_id}{suffix}")
            } else {
                format!("Resolve conflicts on {pr_id}{suffix}")
            };
            let b = format!(
                "Owner requested resolving merge conflicts on {url} ({pr_id}, base `{base_ref}`, head `{}`).\n\
                 1. Check out the PR branch in a fresh worktree and merge `origin/{base_ref}` cleanly (never force-push).\n\
                 2. Verify the build and tests pass locally.\n\
                 3. Push the conflict resolution and leave a concise comment.\n\
                 {}{note_block}",
                &head_sha[..head_sha.len().min(12)],
                if auto { "4. Once green and clean, ask or merge per owner approval." } else { "4. Stop after pushing so the owner can merge." }
            );
            (t, b)
        }
        "followup_stale" => (
            format!("Follow up stale RC {pr_id}{suffix}"),
            format!(
                "Owner requested follow-up on stale Request Changes PR {url} ({pr_id}).\n\
                 Inspect the PR diff, discussion, and `reviews/{}#{number}.md` against `{base_ref}`.\n\
                 If obsolete or superseded, ask via a decision card before closing; otherwise push clean fixes and update the review.{note_block}",
                repo.replace('/', "__")
            ),
        ),
        "review" => (
            format!("Review {pr_id}{suffix}"),
            format!(
                "Owner requested a thorough review of {url} ({pr_id}, head `{}`).\n\
                 Check public API changes and performance regressions, verify build/tests in a fresh worktree, update `reviews/{}#{number}.md`, and submit a GitHub review verdict.{note_block}",
                &head_sha[..head_sha.len().min(12)],
                repo.replace('/', "__")
            ),
        ),
        "fix_ci" => (
            format!("Fix CI on {pr_id}{suffix}"),
            format!(
                "Owner requested fixing failing CI on {url} ({pr_id}, head `{}`).\n\
                 Inspect failed workflow logs (`gh run view <id> -R {repo} --log-failed`), fix on the PR branch in a fresh worktree, verify locally, and push.{note_block}",
                &head_sha[..head_sha.len().min(12)]
            ),
        ),
        _ => (
            format!("Handle {pr_id}: {}", if note.is_empty() { "owner instruction".to_string() } else { note.chars().take(50).collect() }),
            format!("Owner instruction for {url} ({pr_id}):\n\n{}", if note.is_empty() { "Check this PR and take the appropriate next step." } else { note }),
        ),
    };

    let task_id = queue_task_with_repo(ctx, &title, &body, "high", "lead", "owner", &repo)?;
    journal(ctx, host, &format!("🤖 PR action {action} on {pr_id} → {task_id}"));
    let _ = crate::commit(ctx, &format!("[{host}] pr action {action} {pr_id} {task_id}")).await;

    if let Some(arr) = snap.get_mut("items").and_then(Value::as_array_mut) {
        for x in arr.iter_mut() {
            if x["id"] == pr_id {
                x["activeTask"] = json!({ "id": task_id, "title": title, "state": "inbox", "agent": "lead" });
            }
        }
    }
    record_op(&mut snap, &op_id, &pr_id, "action", "done", &format!("Dispatched {task_id}"), Some(&task_id));
    push_snapshot(ctx, &snap).await
}

fn queue_task_with_repo(ctx: &Ctx, title: &str, details: &str, priority: &str, agent: &str, source: &str, repo: &str) -> Result<String, String> {
    let id = queue_task(ctx, title, details, priority, agent, source)?;
    let path = ctx.mirror().join(format!("tasks/inbox/{id}.md"));
    let doc = read_doc(&path)?;
    let mut meta: BTreeMap<String, String> = doc.meta;
    meta.insert("repo".into(), repo.to_string());
    write_doc(&path, &meta, &doc.body)?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_project_repos_from_table_and_links() {
        let md = "| name | where | notes |\n| Loom | https://github.com/bearmuckle/loom | pre-1.0 |\n| bjornharrtell/noop | ~/code/noop | fork |\n";
        assert_eq!(parse_project_repos(md), vec!["bearmuckle/loom", "bjornharrtell/noop"]);
    }

    #[test]
    fn parses_review_ledger_and_risks() {
        let md = "# Review ledger a/b#5\n\n## 2026-12-20 · T-0010 · round 1 · head 1234567 · ❌ Request Changes\n- Public API change adds new_fn\n- 10% slower on bench\n- Security: clean\n\n## 2026-12-21 · owner override · ✅ Approve · head abcdef0123\n- Looks good, no public API change, no regression\n- See reports/review-5.md\n";
        let (entry, rounds, reports, risks) = parse_review_ledger(md, "abcdef0123456789");
        let e = entry.unwrap();
        assert_eq!(e["verdict"], "approve");
        assert_eq!(e["ownerOverride"], true);
        assert_eq!(e["matchesHead"], true);
        assert_eq!(rounds.len(), 2);
        assert_eq!(reports, vec!["reports/review-5.md"]);
        assert_eq!(risks["apiChange"], false);
        assert_eq!(risks["perfRegression"], false);
        assert_eq!(risks["security"], "clean");
    }

    #[test]
    fn normalizes_ci_checks() {
        let rollup = json!({
            "state": "FAILURE",
            "contexts": { "nodes": [
                { "__typename": "CheckRun", "name": "test", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "https://x/1" },
                { "__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "FAILURE" },
                { "__typename": "StatusContext", "context": "deploy", "state": "PENDING", "targetUrl": "https://x/2" }
            ]}
        });
        let ci = normalize_ci(Some(&rollup));
        assert_eq!((ci["state"].as_str(), ci["total"].as_u64(), ci["passed"].as_u64(), ci["failed"].as_u64(), ci["pending"].as_u64()), (Some("failed"), Some(3), Some(1), Some(1), Some(1)));
    }

    #[test]
    fn excerpts_strip_boilerplate() {
        let body = "<!-- note -->\n## Summary\n- [ ] \n- Fix the **parser** in [core](https://x)\n```rust\ncode();\n```\nSecond line\n";
        assert_eq!(pr_excerpt(body, 200), "Fix the parser in core · Second line");
    }

    #[test]
    fn builds_chunked_graphql_queries() {
        let repos: Vec<String> = (1..=5).map(|i| format!("o/r{i}")).collect();
        let qs = build_graphql_queries(&repos, true);
        assert_eq!(qs.len(), 2);
        assert!(qs[0].contains("mine: search") && qs[0].contains("r3: repository"));
        assert!(!qs[1].contains("mine: search") && qs[1].contains("r0: repository"));
    }

    #[test]
    fn configured_repos_respects_explicit_empty_config() {
        let d = std::env::temp_dir().join(format!("noop-prs-cfg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = Ctx::new("http://x", "k", &d);
        std::fs::create_dir_all(ctx.mirror().join("memory")).unwrap();
        std::fs::write(ctx.mirror().join("memory/projects.md"), "| Loom | https://github.com/bearmuckle/loom |\n").unwrap();
        assert_eq!(configured_pr_repos(&ctx), vec!["bearmuckle/loom"]);
        // once saved empty in config.toml, removed repos never come back from projects.md
        std::fs::write(ctx.mirror().join("config.toml"), "[github]\nrepos = []\ndefault_merge_method = \"rebase\"\n").unwrap();
        assert!(configured_pr_repos(&ctx).is_empty());
        assert_eq!(default_merge_method(&ctx), "rebase");
        let _ = std::fs::remove_dir_all(&d);
    }
}
