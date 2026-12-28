//! Self-generated work waits for the owner, ported from the TypeScript `autonomy.ts`.
//!
//! A run may end with follow-up work nobody asked for (a fenced `followups` block). Under `[autonomy] level =
//! "onboarding"` (the default) such work goes to `tasks/proposed/`, and the primary gathers it into one numbered card
//! (`P-0001`): the owner answers `1,3`, `all` or `none`, picked tasks go to the inbox and the rest to
//! `tasks/rejected/`. `assisted` queues follow-ups directly unless `assisted_approve_followups = true`; `autonomous`
//! always does. Routines and the owner's own tasks are never gated here.

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::work::{chrono_like_now, read_doc, write_doc};
use crate::Ctx;

fn autonomy(ctx: &Ctx) -> Option<toml::Value> {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .and_then(|d| d.get("autonomy").cloned())
}

/// Should follow-up work proposed by a run wait for the owner's approval?
pub fn followups_need_approval(ctx: &Ctx) -> bool {
    let a = autonomy(ctx);
    let level = a.as_ref().and_then(|a| a.get("level")?.as_str().map(String::from)).unwrap_or_else(|| "onboarding".into());
    match level.as_str() {
        "autonomous" => false,
        "assisted" => a.as_ref().and_then(|a| a.get("assisted_approve_followups")?.as_bool()).unwrap_or(false),
        _ => true,
    }
}

/// What the run prompt asks for, so follow-ups come back in a shape this module reads.
pub const PROMPT_NOTE: &str = "If you find more work worth doing that this task did not ask for, do not start it: end your answer with a \
fenced block whose info string is `followups`, holding a JSON array like [{\"title\": \"<under 80 characters>\", \"details\": \"<why and what>\"}]. \
It is proposed to the owner. Leave the block out when there is nothing.";

/// Follow-ups at the end of a run's answer: (title, details). At most 5; anything unreadable is ignored.
pub fn parse_followups(answer: &str) -> Vec<(String, String)> {
    let Some(start) = answer.rfind("```followups") else { return Vec::new() };
    let rest = &answer[start + "```followups".len()..];
    let Some(end) = rest.find("```") else { return Vec::new() };
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(rest[..end].trim()) else { return Vec::new() };
    items
        .iter()
        .filter_map(|i| {
            let title = i.get("title")?.as_str()?.trim().chars().take(120).collect::<String>();
            let details = i.get("details").and_then(|d| d.as_str()).unwrap_or("").trim().to_string();
            (!title.is_empty()).then_some((title, details))
        })
        .take(5)
        .collect()
}

/// The answer without its follow-up block, for the task's result.
pub fn strip_followups(answer: &str) -> String {
    match answer.rfind("```followups") {
        Some(i) => answer[..i].trim_end().to_string(),
        None => answer.to_string(),
    }
}

/// `[fleet] max_followup_depth` (4): how many generations of follow-ups a task may start.
pub fn max_followup_depth(ctx: &Ctx) -> u32 {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .and_then(|d| d.get("fleet")?.get("max_followup_depth")?.as_integer())
        .map(|n| n.clamp(0, 50) as u32)
        .unwrap_or(4)
}

/// A task's generation: 0 for the owner's own, one more for each follow-up of a follow-up.
pub fn depth_of(meta: &BTreeMap<String, String>) -> u32 {
    meta.get("depth").and_then(|d| d.parse().ok()).unwrap_or(0)
}

/// Would a follow-up of this task be one generation too deep? Then none is created.
pub fn at_followup_limit(ctx: &Ctx, meta: &BTreeMap<String, String>) -> bool {
    depth_of(meta) + 1 > max_followup_depth(ctx)
}

/// Said to a run at the limit, so it does not report work as handed off that will not be.
pub const LIMIT_NOTE: &str = "This task is at the fleet's follow-up depth limit: followups you return are not created. Finish the work in \
this run, and name anything left that needs its own task in your answer instead of returning it as a followup. Never say that a follow-up task was created.";

/// File follow-ups of task `parent` (itself `depth` generations deep): proposed, or straight into the inbox when the
/// autonomy level allows. Returns the new task ids.
pub fn file_followups(ctx: &Ctx, parent: &str, depth: u32, items: &[(String, String)]) -> Result<Vec<String>, String> {
    let gated = followups_need_approval(ctx);
    let mut ids = Vec::new();
    for (title, details) in items {
        let id = crate::work::next_task_id(ctx);
        let mut meta = BTreeMap::new();
        meta.insert("id".to_string(), id.clone());
        meta.insert("title".to_string(), title.clone());
        meta.insert("priority".to_string(), "normal".to_string());
        meta.insert("agent".to_string(), "lead".to_string());
        meta.insert("source".to_string(), format!("followup:{parent}"));
        meta.insert("created".to_string(), chrono_like_now());
        meta.insert("depth".to_string(), (depth + 1).to_string());
        let body = format!("> {}\n\nProposed by the run of {parent}.\n", if details.is_empty() { title } else { details });
        let folder = if gated { "proposed" } else { "inbox" };
        write_doc(&ctx.mirror().join(format!("tasks/{folder}/{id}.md")), &meta, &body)?;
        ids.push(id);
    }
    Ok(ids)
}

fn proposed(ctx: &Ctx) -> Vec<(String, BTreeMap<String, String>)> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks/proposed")) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Some(id) = name.strip_prefix("T-").and(name.strip_suffix(".md")) else { continue };
            if let Ok(d) = read_doc(&e.path()) {
                // only real task files: a stub without front matter would show as an empty line forever
                if d.meta.get("id").map(String::as_str) == Some(id) {
                    out.push((id.to_string(), d.meta));
                }
            }
        }
    }
    out
}

fn card_path(ctx: &Ctx, state: &str, id: &str) -> PathBuf {
    ctx.mirror().join(format!("decisions/{state}/{id}.md"))
}

fn open_batch(ctx: &Ctx) -> Option<(PathBuf, crate::work::Doc)> {
    let rd = std::fs::read_dir(ctx.mirror().join("decisions/open")).ok()?;
    rd.flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("P-"))
        .find_map(|e| read_doc(&e.path()).ok().filter(|d| d.meta.get("kind").map(String::as_str) == Some("proposals")).map(|d| (e.path(), d)))
}

fn next_batch_id(ctx: &Ctx) -> String {
    let mut max = 0u32;
    for s in ["open", "closed"] {
        if let Ok(rd) = std::fs::read_dir(ctx.mirror().join("decisions").join(s)) {
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().to_string();
                if let Some(x) = n.strip_prefix("P-").and_then(|n| n.trim_end_matches(".md").parse::<u32>().ok()) {
                    max = max.max(x);
                }
            }
        }
    }
    format!("P-{:04}", max + 1)
}

fn close_batch(ctx: &Ctx, path: &PathBuf, doc: &crate::work::Doc, answer: &str, by: &str) -> Result<(), String> {
    let mut m = doc.meta.clone();
    m.insert("answer".into(), answer.to_string());
    m.insert("answered_by".into(), by.to_string());
    m.insert("answered".into(), chrono_like_now());
    let id = m.get("id").cloned().unwrap_or_default();
    write_doc(&card_path(ctx, "closed", &id), &m, &format!("{}\n## Answer\n{answer}\n", doc.body.trim_end()))?;
    std::fs::remove_file(path).map_err(|e| format!("{}: {e}", path.display()))
}

/// A batch card to send: (id, lines). The caller posts the event and commits.
#[derive(Debug, PartialEq)]
pub struct Batch {
    pub id: String,
    pub lines: Vec<String>,
}

/// When rebuilding an overflowing proposal card (>9 items), record the latest time each task was offered in a closed
/// proposal card so unseen and least-recently-offered tasks get their turn (upstream f69b6d4, #743).
fn last_offered_times(ctx: &Ctx) -> BTreeMap<String, i64> {
    let mut out = BTreeMap::new();
    let Ok(rd) = std::fs::read_dir(ctx.mirror().join("decisions/closed")) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !name.starts_with("P-") || !name.ends_with(".md") {
            continue;
        }
        let Ok(doc) = read_doc(&e.path()) else { continue };
        let at = doc
            .meta
            .get("created")
            .and_then(|s| crate::supervisor::parse_stamp(s))
            .or_else(|| doc.meta.get("answered").and_then(|s| crate::supervisor::parse_stamp(s)))
            .unwrap_or(1);
        for tid in doc.meta.get("items").map(|s| s.split(',')).into_iter().flatten().map(str::trim).filter(|s| !s.is_empty()) {
            let entry = out.entry(tid.to_string()).or_insert(0);
            if at > *entry {
                *entry = at;
            }
        }
    }
    out
}

/// Gather proposed tasks into one card. A first batch waits until the oldest proposal is 15 minutes old or five have
/// arrived, so a burst becomes one question. An open batch is rebuilt only when its tasks left `tasks/proposed` or new
/// ones arrived, and at most every `renotify_hours` (3), so the owner is not asked again and again.
pub fn propose_batch(ctx: &Ctx, host: &str, now_ms: i64) -> Result<Option<Batch>, String> {
    let all = proposed(ctx);
    let ms = |m: &BTreeMap<String, String>, k: &str| m.get(k).and_then(|s| crate::supervisor::parse_stamp(s));
    let mut replaced_listed: Vec<String> = Vec::new();
    if let Some((path, doc)) = open_batch(ctx) {
        let listed: Vec<String> = doc.meta.get("items").map(|s| s.split(',').map(String::from).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
        let stale = listed.iter().any(|t| !all.iter().any(|(id, _)| id == t));
        let arrived = all.iter().any(|(id, _)| !listed.contains(id));
        if !stale && !arrived {
            return Ok(None);
        }
        let hours = autonomy(ctx).and_then(|a| a.get("renotify_hours")?.as_integer()).unwrap_or(3);
        let alive = listed.iter().any(|t| all.iter().any(|(id, _)| id == t));
        let age = now_ms - ms(&doc.meta, "created").unwrap_or(0);
        if alive && age < hours * 3_600_000 {
            return Ok(None);
        }
        replaced_listed = listed;
        close_batch(ctx, &path, &doc, if all.is_empty() { "superseded (nothing left)" } else { "superseded (rebuilt)" }, "system")?;
    }
    if all.is_empty() {
        return Ok(None);
    }
    let oldest = all.iter().filter_map(|(_, m)| ms(m, "created")).min().unwrap_or(0);
    let wait = autonomy(ctx).and_then(|a| a.get("batch_minutes")?.as_integer()).unwrap_or(15) * 60_000;
    if replaced_listed.is_empty() && now_ms - oldest < wait && all.len() < 5 {
        return Ok(None);
    }
    let mut items = all;
    let rank = |m: &BTreeMap<String, String>| match m.get("priority").map(String::as_str) {
        Some("high") => 0,
        Some("low") => 2,
        _ => 1,
    };
    let unlisted_count = items.iter().filter(|(id, _)| !replaced_listed.contains(id)).count();
    if !replaced_listed.is_empty() && unlisted_count > 9 {
        let offered = last_offered_times(ctx);
        items.sort_by(|a, b| {
            let oa = offered.get(&a.0).copied().unwrap_or(0);
            let ob = offered.get(&b.0).copied().unwrap_or(0);
            oa.cmp(&ob).then_with(|| rank(&a.1).cmp(&rank(&b.1))).then_with(|| a.0.cmp(&b.0))
        });
    } else if !replaced_listed.is_empty() && items.len() > 9 {
        items.sort_by(|a, b| {
            let la = usize::from(replaced_listed.contains(&a.0));
            let lb = usize::from(replaced_listed.contains(&b.0));
            la.cmp(&lb).then_with(|| rank(&a.1).cmp(&rank(&b.1))).then_with(|| a.0.cmp(&b.0))
        });
    } else {
        items.sort_by(|a, b| rank(&a.1).cmp(&rank(&b.1)).then(a.0.cmp(&b.0)));
    }
    items.truncate(9);
    let id = next_batch_id(ctx);
    let lines: Vec<String> = items
        .iter()
        .enumerate()
        .map(|(i, (_, m))| format!("{}. {} ({})", i + 1, m.get("title").map(String::as_str).unwrap_or("?"), m.get("agent").map(String::as_str).unwrap_or("lead")))
        .collect();
    let mut meta = BTreeMap::new();
    for (k, v) in [
        ("id", id.clone()),
        ("kind", "proposals".into()),
        ("created", chrono_like_now()),
        ("host", host.to_string()),
        ("items", items.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>().join(",")),
        ("question", "Which of these should go ahead?".into()),
    ] {
        meta.insert(k.to_string(), v);
    }
    write_doc(&card_path(ctx, "open", &id), &meta, &format!("## To confirm\n{}\n", lines.join("\n")))?;
    crate::work::journal(ctx, host, &format!("{id} asked the owner to approve {} proposed tasks", items.len()));
    Ok(Some(Batch { id, lines }))
}

/// Post a batch to the owner as a card with one-tap answers.
pub async fn announce(ctx: &Ctx, host: &str, b: &Batch) -> Result<(), String> {
    let mut options = vec!["all".to_string(), "none".to_string()];
    options.extend((1..=b.lines.len()).map(|i| i.to_string()));
    let text = format!(
        "*{}* would like to do the following, please confirm:\n{}\nReply `{} 1,3`, `{} all` or `{} none`",
        b.id,
        b.lines.join("\n"),
        b.id,
        b.id,
        b.id
    );
    let body = serde_json::json!({ "from": host, "kind": "proposals", "ref": b.id, "text": text, "options": options });
    match ctx.call("POST", "/api/events", Some(body)).await? {
        (200, _) => Ok(()),
        (code, _) => Err(format!("event: server answered {code}")),
    }
}

/// One-based picks in a batch answer: `all`, `none`, or numbers (`1,3`, `1 3`). None for words without a pick.
pub fn picks(answer: &str, n: usize) -> Option<Vec<usize>> {
    let a = answer.trim().to_lowercase();
    if a.starts_with("all") {
        return Some((1..=n).collect());
    }
    if a.starts_with("none") {
        return Some(Vec::new());
    }
    let lead: String = a.chars().take_while(|c| c.is_ascii_digit() || matches!(c, ',' | ' ' | '，')).collect();
    let rest = a[lead.len()..].trim_start();
    if lead.trim().is_empty() || !(rest.is_empty() || rest.starts_with(':') || rest.starts_with('：')) {
        return None;
    }
    Some(lead.split([',', ' ', '，']).filter_map(|x| x.parse().ok()).collect())
}

/// The owner answered batch `id`: picked tasks go to the inbox (with the note after the picks), the rest to
/// `tasks/rejected/`. False when there is no such open batch or the answer picks nothing readable.
pub fn resolve(ctx: &Ctx, id: &str, answer: &str, by: &str) -> Result<bool, String> {
    let path = card_path(ctx, "open", id);
    let Ok(doc) = read_doc(&path) else { return Ok(false) };
    let items: Vec<String> = doc.meta.get("items").map(|s| s.split(',').map(String::from).collect()).unwrap_or_default();
    let Some(picked) = picks(answer, items.len()) else { return Ok(false) };
    // what follows the picks after a colon is the owner's note to the picked tasks
    let note = answer.split_once([':', '：']).map(|(_, n)| n.trim().to_string()).unwrap_or_default();
    let mut vanished = String::new();
    for (i, tid) in items.iter().enumerate() {
        let p = ctx.mirror().join(format!("tasks/proposed/{tid}.md"));
        let ok = picked.contains(&(i + 1));
        let Ok(t) = read_doc(&p) else {
            // picked, but approved elsewhere or finished before the answer arrived: say where it went
            if ok {
                vanished.push_str(&format!("- {tid} ({})\n", task_home(ctx, tid)));
            }
            continue;
        };
        let mut m = t.meta.clone();
        let src = m.get("source").cloned().unwrap_or_default();
        if ok {
            m.insert("source".into(), format!("approved:{src}"));
        }
        m.insert("approval".into(), if ok { id.to_string() } else { format!("rejected:{id}") });
        let body = if ok && !note.is_empty() { format!("{}\n\n## Owner note ({id})\n{note}\n", t.body.trim_end()) } else { t.body.clone() };
        write_doc(&ctx.mirror().join(format!("tasks/{}/{tid}.md", if ok { "inbox" } else { "rejected" })), &m, &body)?;
        std::fs::remove_file(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    close_batch(ctx, &path, &doc, answer.trim(), by)?;
    if !vanished.is_empty() {
        let closed = card_path(ctx, "closed", id);
        let c = read_doc(&closed)?;
        write_doc(&closed, &c.meta, &format!("{}\n\n## Picked but no longer proposed\n{vanished}", c.body.trim_end()))?;
    }
    Ok(true)
}

/// The queue folder a task sits in now.
fn task_home(ctx: &Ctx, id: &str) -> &'static str {
    ["inbox", "active", "blocked", "done", "rejected", "failed"]
        .into_iter()
        .find(|s| ctx.mirror().join(format!("tasks/{s}/{id}.md")).is_file())
        .unwrap_or("gone")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(tag: &str) -> Ctx {
        let d = std::env::temp_dir().join(format!("noop-proposals-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        Ctx::new("http://x", "k", d)
    }

    #[test]
    fn followups_are_read_from_the_answer() {
        let a = "Done: tests pass.\n\n```followups\n[{\"title\":\"Add a CI cache\",\"details\":\"builds take 9 min\"},{\"title\":\"\"}]\n```\n";
        assert_eq!(parse_followups(a), vec![("Add a CI cache".to_string(), "builds take 9 min".to_string())]);
        assert_eq!(strip_followups(a), "Done: tests pass.");
        assert!(parse_followups("no block").is_empty());
        assert!(parse_followups("```followups\nnot json\n```").is_empty());
    }

    #[test]
    fn a_pick_that_left_the_queue_is_recorded() {
        let c = ctx("gone");
        let put = |rel: &str, meta: &[(&str, &str)]| {
            let m = meta.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            let p = c.mirror().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            write_doc(&p, &m, "body").unwrap();
        };
        put("decisions/open/P-0001.md", &[("id", "P-0001"), ("items", "T-0001")]);
        put("tasks/done/T-0001.md", &[("id", "T-0001")]);
        assert!(resolve(&c, "P-0001", "1", "owner").unwrap());
        let closed = std::fs::read_to_string(c.mirror().join("decisions/closed/P-0001.md")).unwrap();
        assert!(closed.contains("## Picked but no longer proposed\n- T-0001 (done)"), "{closed}");
    }

    #[test]
    fn picks_in_an_answer() {
        assert_eq!(picks("1,3", 4), Some(vec![1, 3]));
        assert_eq!(picks("2 4: after the release", 4), Some(vec![2, 4]));
        assert_eq!(picks("all", 3), Some(vec![1, 2, 3]));
        assert_eq!(picks("none", 3), Some(vec![]));
        assert_eq!(picks("1 no 2 yes", 3), None, "words are not a pick");
        assert_eq!(picks("later", 3), None);
    }

    #[test]
    fn levels_gate_followups() {
        let c = ctx("lvl");
        assert!(followups_need_approval(&c), "onboarding by default");
        std::fs::create_dir_all(c.mirror()).unwrap();
        std::fs::write(c.mirror().join("config.toml"), "[autonomy]\nlevel = \"assisted\"\n").unwrap();
        assert!(!followups_need_approval(&c));
        std::fs::write(c.mirror().join("config.toml"), "[autonomy]\nlevel = \"assisted\"\nassisted_approve_followups = true\n").unwrap();
        assert!(followups_need_approval(&c));
        std::fs::write(c.mirror().join("config.toml"), "[autonomy]\nlevel = \"autonomous\"\n").unwrap();
        assert!(!followups_need_approval(&c));
        let _ = std::fs::remove_dir_all(&c.home);
    }

    #[test]
    fn a_batch_is_proposed_and_resolved() {
        let c = ctx("batch");
        let ids = file_followups(&c, "T-0001", 0, &[("Add a CI cache".into(), "slow".into()), ("Bump deps".into(), String::new())]).unwrap();
        assert_eq!(ids, vec!["T-0001".to_string(), "T-0002".to_string()]);
        assert!(c.mirror().join(format!("tasks/proposed/{}.md", ids[0])).is_file());
        let now = crate::supervisor::parse_stamp(&chrono_like_now()).unwrap();
        assert_eq!(propose_batch(&c, "m1", now).unwrap(), None, "a burst is given 15 minutes");
        let b = propose_batch(&c, "m1", now + 16 * 60_000).unwrap().expect("a batch");
        assert_eq!(b.id, "P-0001");
        assert_eq!(b.lines, vec!["1. Add a CI cache (lead)".to_string(), "2. Bump deps (lead)".to_string()]);
        assert_eq!(propose_batch(&c, "m1", now + 20 * 60_000).unwrap(), None, "asked once");

        assert!(!resolve(&c, "P-0001", "maybe later", "owner").unwrap(), "no pick, the card stays");
        assert!(resolve(&c, "P-0001", "2: after the release", "owner").unwrap());
        let picked = read_doc(&c.mirror().join(format!("tasks/inbox/{}.md", ids[1]))).unwrap();
        assert_eq!(picked.meta.get("source").map(String::as_str), Some("approved:followup:T-0001"));
        assert!(picked.body.contains("after the release"));
        assert!(c.mirror().join(format!("tasks/rejected/{}.md", ids[0])).is_file());
        assert!(c.mirror().join("decisions/closed/P-0001.md").is_file());
        assert_eq!(propose_batch(&c, "m1", now + 30 * 60_000).unwrap(), None);
        let _ = std::fs::remove_dir_all(&c.home);
    }

    #[test]
    fn twenty_proposals_all_get_a_turn_across_three_cards() {
        let c = ctx("rotate");
        for i in 1..=20 {
            let id = format!("T-{i:04}");
            let mut m = BTreeMap::new();
            m.insert("id".into(), id.clone());
            m.insert("title".into(), format!("Task {i}"));
            m.insert("priority".into(), if i <= 18 { "normal" } else { "low" }.into());
            m.insert("created".into(), "2026-12-01T00:00:00Z".into());
            write_doc(&c.mirror().join(format!("tasks/proposed/{id}.md")), &m, "body").unwrap();
        }
        let mut seen = std::collections::BTreeSet::new();
        let base = crate::supervisor::parse_stamp("2026-12-01T01:00:00Z").unwrap();
        for round in 0..3 {
            let b = propose_batch(&c, "m1", base + round * 4 * 3_600_000).unwrap().expect("card");
            // backdate card created stamp so the next round rebuilds
            let p = card_path(&c, "open", &b.id);
            let mut d = read_doc(&p).unwrap();
            let stamp = format!("2026-12-01T{:02}:00:00Z", 1 + round * 4);
            d.meta.insert("created".into(), stamp);
            for tid in d.meta["items"].split(',') {
                seen.insert(tid.to_string());
            }
            write_doc(&p, &d.meta, &d.body).unwrap();
        }
        assert_eq!(seen.len(), 20, "all 20 proposals offered in 3 cards: {seen:?}");
        let _ = std::fs::remove_dir_all(&c.home);
    }
}
