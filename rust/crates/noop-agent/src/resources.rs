//! Resource governor, ported from the TypeScript `resources.ts`: load and memory gate new work, finished tasks'
//! workspaces are reaped on a schedule, and a low disk triggers tiered cleanup and, if that is not enough, one
//! debounced notice. Everything here is deterministic code: agents never decide to delete things.
//!
//! Not ported: per-agent CPU budgets and parallelism levels (this agent runs one task at a time), and the macOS,
//! temp-file and package-cache cleanup steps.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::Ctx;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stats {
    /// One-minute load per core.
    pub load_ratio: f64,
    /// Available memory, percent. 100 when unknown.
    pub mem_free_pct: f64,
    /// Free disk at the mirror, GB and percent. Unknown is reported as plenty.
    pub disk_free_gb: f64,
    pub disk_free_pct: f64,
}

/// `[resources]` in `config.toml`, with upstream's defaults.
#[derive(Debug, Clone)]
pub struct Limits {
    pub load_high: f64,
    pub mem_min_pct: f64,
    pub disk_hard_min_gb: f64,
    pub disk_min_gb: f64,
    pub disk_min_pct: f64,
    pub stale_repo_days: f64,
    pub scratch_closed_task_days: f64,
    pub scratch_idle_days: f64,
    pub work_dirs: Vec<String>,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            load_high: 0.9,
            mem_min_pct: 10.0,
            disk_hard_min_gb: 5.0,
            disk_min_gb: 30.0,
            disk_min_pct: 10.0,
            stale_repo_days: 7.0,
            scratch_closed_task_days: 1.0,
            scratch_idle_days: 7.0,
            work_dirs: vec!["~/work".into()],
        }
    }
}

pub fn limits(ctx: &Ctx) -> Limits {
    let mut l = Limits::default();
    let doc = std::fs::read_to_string(ctx.mirror().join("config.toml")).ok().and_then(|t| t.parse::<toml::Value>().ok());
    let Some(r) = doc.as_ref().and_then(|d| d.get("resources")) else { return l };
    let f = |k: &str, d: f64| r.get(k).and_then(|v| v.as_float().or_else(|| v.as_integer().map(|i| i as f64))).unwrap_or(d);
    l.load_high = f("load_high", l.load_high);
    l.mem_min_pct = f("mem_min_pct", l.mem_min_pct);
    l.disk_hard_min_gb = f("disk_hard_min_gb", l.disk_hard_min_gb);
    l.disk_min_gb = f("disk_min_gb", l.disk_min_gb);
    l.disk_min_pct = f("disk_min_pct", l.disk_min_pct);
    l.stale_repo_days = f("stale_repo_days", l.stale_repo_days);
    l.scratch_closed_task_days = f("scratch_closed_task_days", l.scratch_closed_task_days);
    l.scratch_idle_days = f("scratch_idle_days", l.scratch_idle_days);
    if let Some(a) = r.get("work_dirs").and_then(|v| v.as_array()) {
        l.work_dirs = a.iter().filter_map(|v| v.as_str().map(String::from)).collect();
    }
    l
}

fn expand(p: &str) -> PathBuf {
    match (p.strip_prefix('~'), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') => {
            PathBuf::from(home).join(rest.trim_start_matches('/'))
        }
        _ => PathBuf::from(p),
    }
}

/// Free space of the filesystem holding `path`: (GB, percent), from `df -Pk`.
fn disk_free(path: &Path) -> Option<(f64, f64)> {
    let o = std::process::Command::new("df").arg("-Pk").arg(path).output().ok()?;
    let text = String::from_utf8_lossy(&o.stdout);
    let cols: Vec<&str> = text.lines().nth(1)?.split_whitespace().collect();
    let (total, avail) = (cols.get(1)?.parse::<f64>().ok()?, cols.get(3)?.parse::<f64>().ok()?);
    if total <= 0.0 {
        return None;
    }
    Some(((avail * 1024.0 / 1e9 * 10.0).round() / 10.0, (avail / total * 100.0).round()))
}

fn mem_free_pct() -> Option<f64> {
    let t = std::fs::read_to_string("/proc/meminfo").ok()?;
    let kb = |k: &str| t.lines().find(|l| l.starts_with(k))?.split_whitespace().nth(1)?.parse::<f64>().ok();
    let (avail, total) = (kb("MemAvailable:")?, kb("MemTotal:")?);
    (total > 0.0).then(|| (avail / total * 100.0).round())
}

pub fn sample(ctx: &Ctx) -> Stats {
    let load = std::fs::read_to_string("/proc/loadavg")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
        .unwrap_or(0.0);
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64;
    let (disk_free_gb, disk_free_pct) = disk_free(&ctx.home).unwrap_or((f64::MAX, 100.0));
    Stats { load_ratio: load / cores.max(1.0), mem_free_pct: mem_free_pct().unwrap_or(100.0), disk_free_gb, disk_free_pct }
}

/// Whether a new task may start now, and why not. Running work is never stopped; a busy machine just waits.
pub fn may_start(s: &Stats, l: &Limits) -> Result<(), String> {
    if s.mem_free_pct < l.mem_min_pct {
        return Err(format!("memory is low ({}% free)", s.mem_free_pct));
    }
    if s.disk_free_gb < l.disk_hard_min_gb {
        return Err(format!("disk is nearly full ({:.1}GB free)", s.disk_free_gb));
    }
    if s.load_ratio > l.load_high {
        return Err(format!("the machine is busy (load {:.2} per core)", s.load_ratio));
    }
    Ok(())
}

pub fn disk_low(s: &Stats, l: &Limits) -> bool {
    s.disk_free_gb < l.disk_min_gb || s.disk_free_pct < l.disk_min_pct
}

// ------------------------------------------------------------------ sizes and ages

fn size_of(p: &Path) -> u64 {
    let Ok(m) = std::fs::symlink_metadata(p) else { return 0 };
    if m.is_dir() {
        std::fs::read_dir(p).map(|rd| rd.flatten().map(|e| size_of(&e.path())).sum()).unwrap_or(0)
    } else {
        m.len()
    }
}

fn age_days(p: &Path, now: std::time::SystemTime) -> Option<f64> {
    let m = std::fs::metadata(p).ok()?.modified().ok()?;
    Some(now.duration_since(m).map(|d| d.as_secs_f64() / 86_400.0).unwrap_or(0.0))
}

fn remove(p: &Path) -> u64 {
    let n = size_of(p);
    if std::fs::remove_dir_all(p).or_else(|_| std::fs::remove_file(p)).is_ok() {
        n
    } else {
        0
    }
}

fn gb(b: u64) -> String {
    format!("{:.1}", b as f64 / 1e9)
}

// ------------------------------------------------------------------ workspaces of closed tasks

/// Task ids a workspace name refers to: `nsh-T-0012`, `t10829-prof`, `gf-10648` → T-0012, T-10829, T-10648.
pub fn task_ids_in_name(name: &str) -> Vec<String> {
    let lower = name.to_ascii_lowercase();
    let b = lower.as_bytes();
    let mut out = Vec::new();
    let mut push = |id: String| {
        if !out.contains(&id) {
            out.push(id)
        }
    };
    for i in 0..b.len() {
        if b[i] != b't' || (i > 0 && b[i - 1].is_ascii_alphanumeric()) {
            continue;
        }
        let mut j = i + 1;
        if j < b.len() && b[j] == b'-' {
            j += 1;
        }
        let start = j;
        if j < b.len() && b[j].is_ascii_lowercase() {
            j += 1;
        }
        let digits = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j - digits >= 3 {
            push(format!("T-{}", name[start..j].to_ascii_uppercase()));
        }
    }
    for (i, part) in lower.split(['-', '_']).enumerate() {
        if i > 0 && (4..=5).contains(&part.len()) && part.bytes().all(|c| c.is_ascii_digit()) {
            push(format!("T-{part}"));
        }
    }
    out
}

/// Tasks that may still use their workspace: in the inbox, active or blocked.
fn open_task_ids(ctx: &Ctx) -> Vec<String> {
    let mut ids = Vec::new();
    for st in ["inbox", "active", "blocked", "waiting"] {
        if let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks").join(st)) {
            ids.extend(rd.flatten().filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".md").map(String::from)));
        }
    }
    ids
}

#[derive(Debug, PartialEq)]
pub enum Verdict {
    KeepOpenTask,
    KeepRecent,
    KeepWork,
    Remove,
}

/// Decide one workspace. A folder named after a closed task goes after a short grace; an unnamed one must idle longer.
pub fn judge(name: &str, open: &[String], idle_days: f64, l: &Limits, holds_work: impl FnOnce() -> bool) -> Verdict {
    let ids = task_ids_in_name(name);
    if ids.iter().any(|id| open.contains(id)) {
        return Verdict::KeepOpenTask;
    }
    if idle_days < if ids.is_empty() { l.scratch_idle_days } else { l.scratch_closed_task_days } {
        return Verdict::KeepRecent;
    }
    if holds_work() {
        return Verdict::KeepWork;
    }
    Verdict::Remove
}

/// Remove workspaces of closed tasks under the workspace root, keeping anything that still holds work.
/// Returns (removed, bytes freed).
pub fn reap_workspaces(ctx: &Ctx, now: std::time::SystemTime) -> (usize, u64) {
    let root = crate::workspaces::workspace_root(ctx);
    let (l, open) = (limits(ctx), open_task_ids(ctx));
    let (mut removed, mut bytes) = (0, 0);
    let Ok(rd) = std::fs::read_dir(&root) else { return (0, 0) };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let dir = e.path();
        if name.starts_with('.') || !e.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let idle = [dir.clone(), dir.join(".git"), dir.join("target")]
            .iter()
            .filter_map(|p| age_days(p, now))
            .fold(f64::MAX, f64::min);
        if judge(&name, &open, idle, &l, || crate::workspaces::holds_unpushed_work(&dir)) != Verdict::Remove {
            continue;
        }
        let n = size_of(&dir);
        if crate::workspaces::release(ctx, &dir) {
            removed += 1;
            bytes += n;
        }
    }
    (removed, bytes)
}

// ------------------------------------------------------------------ low disk

fn work_repos(l: &Limits) -> Vec<PathBuf> {
    l.work_dirs
        .iter()
        .map(|d| expand(d))
        .filter_map(|r| std::fs::read_dir(r).ok())
        .flat_map(|rd| rd.flatten().map(|e| e.path()))
        .filter(|d| d.join("target").is_dir())
        .collect()
}

/// Last time a repo's sources were touched (git index or HEAD).
fn repo_idle_days(repo: &Path, now: std::time::SystemTime) -> f64 {
    [".git/index", ".git/HEAD", "Cargo.toml"].iter().filter_map(|f| age_days(&repo.join(f), now)).fold(9999.0, f64::min)
}

/// Tiered cleanup, cheapest loss first, stopping once the disk is no longer low. Returns (bytes freed, step lines).
fn cleanup(ctx: &Ctx, l: &Limits, now: std::time::SystemTime) -> (u64, Vec<String>) {
    let (mut total, mut lines) = (0u64, Vec::new());
    let mut note = |name: &str, n: u64, total: &mut u64| {
        *total += n;
        if n > 100_000_000 {
            lines.push(format!("{name}: {}GB", gb(n)));
        }
    };
    let still_low = |ctx: &Ctx| disk_low(&sample(ctx), l);

    let mut n = 0;
    if let Ok(rd) = std::fs::read_dir(ctx.mirror().join("logs/runs")) {
        for e in rd.flatten() {
            if age_days(&e.path(), now).is_some_and(|d| d > 14.0) {
                n += remove(&e.path());
            }
        }
    }
    note("run logs > 14d", n, &mut total);
    if !still_low(ctx) {
        return (total, lines);
    }
    let mut n = 0;
    for r in work_repos(l) {
        for prof in ["debug", "release"] {
            let inc = r.join("target").join(prof).join("incremental");
            if inc.is_dir() {
                n += remove(&inc);
            }
        }
    }
    note("rust incremental caches", n, &mut total);
    if !still_low(ctx) {
        return (total, lines);
    }
    let mut n = 0;
    for r in work_repos(l) {
        if repo_idle_days(&r, now) > l.stale_repo_days {
            n += remove(&r.join("target"));
        }
    }
    note(&format!("target/ of repos idle > {}d", l.stale_repo_days), n, &mut total);
    (total, lines)
}

/// Re-alert when never alerted, 6 h since the last one, or free space dropped another 5 GB.
pub fn alert_due(prev: Option<(i64, f64)>, now_ms: i64, free_gb: f64) -> bool {
    match prev {
        None => true,
        Some((at, was)) => now_ms - at >= 6 * 3_600_000 || free_gb <= was - 5.0,
    }
}

struct Pace {
    reaped: i64,
    cleaned: i64,
}

/// The last low-disk alert, kept on this machine so a restart does not alert again (upstream 4e8f129, #556).
fn read_alert(path: &std::path::Path) -> Option<(i64, f64)> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn write_alert(path: &std::path::Path, alert: (i64, f64)) {
    if let Ok(text) = serde_json::to_string(&alert) {
        let _ = std::fs::write(path, text);
    }
}

static PACE: Mutex<Pace> = Mutex::new(Pace { reaped: 0, cleaned: 0 });

/// One governor pass between tasks: reap closed tasks' workspaces every 6 h; on a low disk (checked at most every
/// 30 min) clean up in tiers and, if the disk stays low, send one debounced notice. Never fails.
pub async fn ensure_disk(ctx: &Ctx, host: &str, now_ms: i64) {
    let now = std::time::SystemTime::now();
    let (reap_due, clean_due) = {
        let p = PACE.lock().unwrap_or_else(|e| e.into_inner());
        (now_ms - p.reaped >= 6 * 3_600_000, now_ms - p.cleaned >= 30 * 60_000)
    };
    let l = limits(ctx);
    let low = disk_low(&sample(ctx), &l);
    if reap_due || (low && clean_due) {
        PACE.lock().unwrap_or_else(|e| e.into_inner()).reaped = now_ms;
        let (removed, bytes) = reap_workspaces(ctx, now);
        if removed > 0 {
            crate::work::journal(ctx, host, &format!("🧹 removed {removed} workspaces of closed tasks, freed {}GB", gb(bytes)));
        }
    }
    if !low || !clean_due {
        return;
    }
    PACE.lock().unwrap_or_else(|e| e.into_inner()).cleaned = now_ms;
    let (total, lines) = if disk_low(&sample(ctx), &l) { cleanup(ctx, &l, now) } else { (0, Vec::new()) };
    let s = sample(ctx);
    if total > 100_000_000 {
        crate::work::journal(
            ctx,
            host,
            &format!("🧹 disk cleanup freed {}GB → {:.1}GB free ({})", gb(total), s.disk_free_gb, lines.join("; ")),
        );
    }
    if !disk_low(&s, &l) {
        return;
    }
    let state = ctx.home.join("disk-alert.json");
    if alert_due(read_alert(&state), now_ms, s.disk_free_gb) {
        write_alert(&state, (now_ms, s.disk_free_gb));
        let text = format!(
            "⚠️ {host} is still low on disk: {:.1}GB free ({}%) after automatic cleanup freed {}GB. Needs your attention.",
            s.disk_free_gb, s.disk_free_pct, gb(total)
        );
        crate::work::journal(ctx, host, &text);
        let _ = crate::work::event_kind(ctx, host, "notice", &text).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_in_workspace_names() {
        assert_eq!(task_ids_in_name("nsh-T-0012"), vec!["T-0012"]);
        assert_eq!(task_ids_in_name("t10829-prof"), vec!["T-10829"]);
        assert_eq!(task_ids_in_name("gf-10648"), vec!["T-10648"]);
        assert_eq!(task_ids_in_name("nsh-T-H0057"), vec!["T-H0057"]);
        assert!(task_ids_in_name("noop").is_empty());
        assert!(task_ids_in_name("test-12").is_empty());
    }

    #[test]
    fn judging_workspaces() {
        let l = Limits::default();
        let open = vec!["T-0012".to_string()];
        assert_eq!(judge("nsh-T-0012", &open, 30.0, &l, || false), Verdict::KeepOpenTask);
        assert_eq!(judge("nsh-T-0013", &open, 0.5, &l, || false), Verdict::KeepRecent, "a day's grace");
        assert_eq!(judge("nsh-T-0013", &open, 2.0, &l, || true), Verdict::KeepWork);
        assert_eq!(judge("nsh-T-0013", &open, 2.0, &l, || false), Verdict::Remove);
        assert_eq!(judge("shared", &open, 2.0, &l, || false), Verdict::KeepRecent, "unnamed folders idle a week");
        assert_eq!(judge("shared", &open, 8.0, &l, || false), Verdict::Remove);
    }

    #[test]
    fn gating_new_work() {
        let l = Limits::default();
        let ok = Stats { load_ratio: 0.3, mem_free_pct: 50.0, disk_free_gb: 100.0, disk_free_pct: 50.0 };
        assert!(may_start(&ok, &l).is_ok());
        assert!(may_start(&Stats { load_ratio: 1.5, ..ok }, &l).is_err());
        assert!(may_start(&Stats { mem_free_pct: 5.0, ..ok }, &l).is_err());
        assert!(may_start(&Stats { disk_free_gb: 2.0, ..ok }, &l).is_err());
        assert!(!disk_low(&ok, &l));
        assert!(disk_low(&Stats { disk_free_gb: 20.0, ..ok }, &l));
        assert!(disk_low(&Stats { disk_free_pct: 5.0, ..ok }, &l));
    }

    #[test]
    fn the_last_alert_is_read_back_after_a_restart() {
        let f = std::env::temp_dir().join(format!("noop-alert-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&f);
        assert_eq!(read_alert(&f), None);
        write_alert(&f, (5, 9.5));
        assert_eq!(read_alert(&f), Some((5, 9.5)));
        std::fs::remove_file(&f).ok();
    }

    #[test]
    fn disk_alerts_are_debounced() {
        assert!(alert_due(None, 0, 10.0));
        assert!(!alert_due(Some((0, 10.0)), 3_600_000, 9.0), "an hour later, barely worse");
        assert!(alert_due(Some((0, 10.0)), 3_600_000, 4.0), "another 5 GB gone");
        assert!(alert_due(Some((0, 10.0)), 6 * 3_600_000, 10.0), "six hours later");
    }

    #[test]
    fn closed_tasks_lose_their_clean_workspaces() {
        let d = std::env::temp_dir().join(format!("noop-resources-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = Ctx::new("http://x", "k", &d);
        std::fs::create_dir_all(ctx.mirror().join("tasks/active")).unwrap();
        std::fs::write(ctx.mirror().join("tasks/active/T-0001.md"), "---\nid: T-0001\n---\n").unwrap();
        let root = d.join("work");
        for n in ["app-T-0001", "app-T-0002", "app-T-0003"] {
            std::fs::create_dir_all(root.join(n)).unwrap();
        }
        std::fs::write(root.join("app-T-0003/notes.txt"), "unpushed").unwrap();
        // two days on, every folder has idled past the closed-task grace
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(2 * 86_400);
        let (removed, _) = reap_workspaces(&ctx, later);
        assert_eq!(removed, 1);
        assert!(root.join("app-T-0001").exists(), "the active task keeps its workspace");
        assert!(!root.join("app-T-0002").exists(), "a closed, empty one goes");
        assert!(root.join("app-T-0003").exists(), "a folder with files that exist nowhere else stays");
        let _ = std::fs::remove_dir_all(&d);
    }
}
