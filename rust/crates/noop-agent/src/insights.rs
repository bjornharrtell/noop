//! The app's Insights page: finished work whose result says a part was not checked, grouped by what can check it, and
//! experiments whose keep-or-kill date is near. Ported from upstream src/insights.ts. Read from the shared files and
//! sent with the heartbeat.

use regex::Regex;
use serde_json::{json, Value};

use crate::supervisor::parse_stamp;
use crate::work::{read_doc, write_doc};
use crate::Ctx;

const DAY: i64 = 86_400_000;
/// Days of unchecked deliveries shown.
const WINDOW: i64 = 14;
/// An experiment is shown from this many days before its kill date.
const DUE: i64 = 7;

const UNVERIFIED: &str = r"(?i)没验证|未验证|还没验证|待验收|没在真|not verified|unverified";
/// What the check needs, most specific first. A result that names none of these has no machine to send it to.
const GROUPS: [(&str, &str); 5] = [
    ("ios", r"\biOS\b|iPhone|iPad|Catalyst"),
    ("android", r"(?i)Android|安卓"),
    ("windows", r"Windows"),
    ("macos", r"(?i)macOS|MacBook|Mac mini|macmini|Mac 上|Mac 真"),
    ("screenshot", r"(?i)截图|截屏|screenshot|录屏|真实窗口|真窗口|Linux|Wayland|sway"),
];

fn matches(pattern: &str, text: &str) -> bool {
    Regex::new(pattern).is_ok_and(|r| r.is_match(text))
}

/// The machine an unchecked result needs, or None when nothing is unchecked or it does not say.
pub fn verify_key(result: &str) -> Option<&'static str> {
    if !matches(UNVERIFIED, result) {
        return None;
    }
    GROUPS.iter().find(|(_, p)| matches(p, result)).map(|(k, _)| *k)
}

/// A dismissal covers one delivery: a task reopened and finished again has a new `finished`.
fn ignored(meta: &std::collections::BTreeMap<String, String>) -> bool {
    match (meta.get("verified"), meta.get("finished")) {
        (Some(v), Some(f)) => v.ends_with(&format!(" for {f}")),
        _ => false,
    }
}

/// Lines of memory/experiments.md: `- name · link · metric · kill date · checker · state[ · now: value]`.
fn experiments(text: &str, today_ms: i64) -> Vec<(i64, Value)> {
    let mut out = Vec::new();
    for line in text.lines().filter_map(|l| l.strip_prefix("- ")).filter(|l| l.contains(" · ")) {
        let mut parts: Vec<&str> = line.split(" · ").map(str::trim).collect();
        parts.resize(parts.len().max(5), "");
        let mut rest: Vec<&str> = parts.split_off(5);
        let current = rest
            .iter()
            .position(|s| s.to_lowercase().starts_with("now:") || s.starts_with("当前"))
            .map(|i| rest.remove(i).split_once([':', '：']).map(|(_, v)| v.trim()).unwrap_or(""))
            .unwrap_or("");
        let state = if rest.is_empty() { "running".to_string() } else { rest.join(" · ") };
        let Some(kill) = parse_stamp(&format!("{}T00:00:00Z", parts[3])) else { continue };
        let left = (kill - today_ms) / DAY;
        if state.starts_with("running") && left <= DUE {
            out.push((
                left,
                json!({ "name": parts[0], "link": parts[1], "metric": parts[2], "kill": parts[3], "checker": parts[4],
                        "state": state, "current": current, "daysLeft": left }),
            ));
        }
    }
    out.sort_by_key(|(left, _)| *left);
    out
}

/// What GET /api/insights returns.
pub fn compute(ctx: &Ctx, now_ms: i64, today: &str) -> Value {
    // (group, finished, id, title), newest first
    let mut found: Vec<(&str, i64, String, String)> = Vec::new();
    for e in std::fs::read_dir(ctx.mirror().join("tasks/done")).into_iter().flatten().flatten() {
        let Ok(doc) = read_doc(&e.path()) else { continue };
        let Some(finished) = doc.meta.get("finished").and_then(|s| parse_stamp(s)) else { continue };
        let routine = doc.meta.get("source").is_some_and(|s| s.starts_with("routine:"));
        if finished < now_ms - WINDOW * DAY || routine || ignored(&doc.meta) {
            continue;
        }
        let Some((_, result)) = doc.body.rsplit_once("\n## Result\n") else { continue };
        let Some(key) = verify_key(result) else { continue };
        let get = |k: &str| doc.meta.get(k).cloned().unwrap_or_default();
        found.push((key, finished, get("id"), get("title")));
    }
    found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));
    let mut groups: Vec<(usize, i64, Value)> = GROUPS
        .iter()
        .filter_map(|(key, _)| {
            let tasks: Vec<Value> = found
                .iter()
                .filter(|f| f.0 == *key)
                .map(|f| json!({ "id": f.2, "title": f.3, "days": (now_ms - f.1).max(0) / DAY }))
                .collect();
            let oldest_days = tasks.last()?["days"].as_i64().unwrap_or(0);
            let ids: Vec<Value> = tasks.iter().map(|t| t["id"].clone()).collect();
            let oldest: Vec<Value> = tasks.iter().rev().take(3).cloned().collect();
            Some((ids.len(), oldest_days, json!({ "key": key, "ids": ids, "oldestDays": oldest_days, "oldest": oldest, "tasks": tasks })))
        })
        .collect();
    groups.sort_by_key(|g| std::cmp::Reverse((g.0, g.1)));
    let ledger = std::fs::read_to_string(ctx.mirror().join("memory/experiments.md")).unwrap_or_default();
    let today_ms = parse_stamp(&format!("{today}T00:00:00Z")).unwrap_or(now_ms);
    json!({
        "generated": crate::work::chrono_like_now(),
        "verify": groups.into_iter().map(|g| g.2).collect::<Vec<_>>(),
        "experiments": experiments(&ledger, today_ms).into_iter().map(|e| e.1).collect::<Vec<_>>(),
    })
}

/// The owner says these deliveries need no check: noted in each task. Returns how many changed.
pub fn dismiss(ctx: &Ctx, ids: &[&str], today: &str) -> Result<usize, String> {
    let mut changed = 0;
    for id in ids.iter().filter(|id| id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')) {
        let path = ctx.mirror().join(format!("tasks/done/{id}.md"));
        let Ok(doc) = read_doc(&path) else { continue };
        let Some(finished) = doc.meta.get("finished").cloned() else { continue };
        if ignored(&doc.meta) {
            continue;
        }
        let mut meta = doc.meta.clone();
        meta.insert("verified".into(), format!("owner {today} for {finished}"));
        write_doc(&path, &meta, &doc.body)?;
        changed += 1;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchecked_deliveries_and_due_experiments_are_listed() {
        let d = std::env::temp_dir().join(format!("noop-insights-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = Ctx::new("http://x", "k", &d);
        let m = ctx.mirror();
        std::fs::create_dir_all(m.join("tasks/done")).unwrap();
        std::fs::create_dir_all(m.join("memory")).unwrap();
        let put = |id: &str, finished: &str, result: &str| {
            let meta = [("id", id), ("title", "t"), ("finished", finished)].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            write_doc(&m.join(format!("tasks/done/{id}.md")), &meta, &format!("ask\n\n---\n\n## Result\n\n{result}\n")).unwrap();
        };
        put("T-0001", "2026-12-09T10:00:00Z", "Done. Not verified on iPhone.");
        put("T-0002", "2026-12-10T10:00:00Z", "Done, the iOS part is unverified.");
        put("T-0003", "2026-12-10T10:00:00Z", "Done and tested on Linux.");
        put("T-0004", "2026-11-01T10:00:00Z", "Not verified on Windows.");
        std::fs::write(m.join("memory/experiments.md"), "- A · link · metric · 2026-12-13 · lead · running · now: 3\n- B · l · m · 2027-03-01 · lead · running\n").unwrap();
        let now = parse_stamp("2026-12-11T12:00:00Z").unwrap();

        let v = compute(&ctx, now, "2026-12-11");
        assert_eq!(v["verify"].as_array().unwrap().len(), 1, "{v}");
        assert_eq!(v["verify"][0]["key"], "ios");
        assert_eq!(v["verify"][0]["ids"], json!(["T-0002", "T-0001"]));
        assert_eq!(v["experiments"].as_array().unwrap().len(), 1);
        assert_eq!((v["experiments"][0]["daysLeft"].as_i64(), v["experiments"][0]["current"].as_str()), (Some(2), Some("3")));

        assert_eq!(dismiss(&ctx, &["T-0002", "../x"], "2026-12-11").unwrap(), 1);
        assert_eq!(compute(&ctx, now, "2026-12-11")["verify"][0]["ids"], json!(["T-0001"]));
        std::fs::remove_dir_all(&d).ok();
    }
}
