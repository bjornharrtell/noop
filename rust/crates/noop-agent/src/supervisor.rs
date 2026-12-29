//! Keeping the queue honest. `reap` returns claims that were never finished to the inbox; `supervise` is the stall
//! supervisor ported from the TypeScript `supervisor.ts`: on the primary it moves work off offline or retired machines,
//! resumes blocked tasks whose decision was answered, requeues tasks blocked on nothing (a card the second time), and
//! raises one decision card per root cause. Model verdicts on finished runs stay in `decisions::judge`.

use std::collections::BTreeMap;

use crate::work::{read_doc, write_doc};
use crate::Ctx;

/// `fleet.reap_after_minutes`, default 20 as the template has it.
pub fn reap_after_minutes(ctx: &Ctx) -> i64 {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .and_then(|d| d.get("fleet")?.get("reap_after_minutes")?.as_integer())
        .unwrap_or(20)
}

/// `2026-11-26T09:14:00Z` (what a claim writes) to milliseconds since the epoch.
pub fn parse_stamp(s: &str) -> Option<i64> {
    let (date, rest) = s.split_once('T')?;
    let mut d = date.split('-');
    let (y, m, day) = (d.next()?.parse::<i64>().ok()?, d.next()?.parse::<i64>().ok()?, d.next()?.parse::<i64>().ok()?);
    let mut t = rest.trim_end_matches('Z').split(':');
    let (hh, mm) = (t.next()?.parse::<i64>().ok()?, t.next()?.parse::<i64>().ok()?);
    let y0 = if m <= 2 { y - 1 } else { y };
    let era = if y0 >= 0 { y0 } else { y0 - 399 } / 400;
    let yoe = y0 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + hh) * 60 + mm) * 60_000)
}

/// Move claims older than `reap_after_minutes` back to the inbox, and drop stale claims of tasks that are queued again.
/// Returns (released, dropped).
pub fn reap(ctx: &Ctx, host: &str, now_ms: i64) -> Result<(usize, usize), String> {
    let limit = reap_after_minutes(ctx).max(1) * 60_000;
    let dir = ctx.mirror().join("tasks/active");
    let Ok(rd) = std::fs::read_dir(&dir) else { return Ok((0, 0)) };
    let mut released = 0;
    let mut dropped = 0;
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Ok(doc) = read_doc(&path) else { continue };
        let started = doc.meta.get("started").and_then(|s| parse_stamp(s)).or_else(|| {
            let m = std::fs::metadata(&path).ok()?.modified().ok()?;
            let d = m.duration_since(std::time::UNIX_EPOCH).ok()?;
            Some(d.as_millis() as i64)
        });
        let Some(started) = started else { continue };
        if now_ms - started < limit {
            continue;
        }
        let id = doc.meta.get("id").cloned().or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string())).unwrap_or_default();
        if id.is_empty() {
            continue;
        }
        // The task is queued again already (a failed run or a crash put it back): this active copy is a stale claim,
        // restored from the server by an earlier pull. Requeueing it would overwrite the queued copy and reset its
        // failure count, so a task could retry forever — upstream saw 69 such lines in one day.
        if ctx.mirror().join(format!("tasks/inbox/{id}.md")).is_file() {
            std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            dropped += 1;
            continue;
        }
        let mut meta: BTreeMap<String, String> = doc.meta.clone();
        meta.remove("claimed_by");
        meta.remove("started");
        meta.insert("reaped".into(), format!("by {host}"));
        write_doc(&ctx.mirror().join(format!("tasks/inbox/{id}.md")), &meta, &doc.body)?;
        std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        released += 1;
    }
    Ok((released, dropped))
}

// ------------------------------------------------------------------ stall supervisor (src/supervisor.ts)
//
// Like a team lead chasing progress: every `supervisor.every_minutes` (30) the primary looks at claimed and blocked
// tasks, keeps them going where it can (a claim held by a retired or offline machine goes back to the inbox, a task
// whose card was answered but never resumed continues with that answer, a task blocked on nothing is requeued once),
// and only then raises ONE decision card per root cause for what is still stuck. A task a supervisor card already
// covered is never asked about again. Gates are never touched.
//
// Not ported, because the Rust task model has no such state: `waiting/` tasks with wait checks and wakes, host and
// platform pinning, delegated parents, next-step menus, and waking tasks on merged pull requests.

/// A claim held by a machine that stopped reporting is released after this long, well before `reap_after_minutes`.
const OFFLINE_GRACE_MS: i64 = 10 * 60_000;

/// What the supervisor knows about the machines.
#[derive(Debug, Default, Clone)]
pub struct Fleet {
    /// Machines reporting right now; `None` when the server could not say, so no claim is judged offline.
    pub online: Option<Vec<String>>,
    /// `fleet.retired_hosts` / `supervisor.retired_hosts`: machines that will not come back.
    pub retired: Vec<String>,
}

/// What one pass did.
#[derive(Debug, Default, PartialEq, Eq, Clone, Copy)]
pub struct Counts {
    pub released: usize,
    pub resumed: usize,
    pub requeued: usize,
    pub cards: usize,
}

impl Counts {
    pub fn any(&self) -> bool {
        self.released + self.resumed + self.requeued + self.cards > 0
    }
}

fn config(ctx: &Ctx) -> Option<toml::Value> {
    std::fs::read_to_string(ctx.mirror().join("config.toml")).ok()?.parse::<toml::Value>().ok()
}

/// `supervisor.every_minutes`, default 30 as upstream runs it.
pub fn every_minutes(ctx: &Ctx) -> i64 {
    config(ctx)
        .and_then(|d| d.get("supervisor")?.get("every_minutes")?.as_integer())
        .unwrap_or(30)
        .max(1)
}

/// Retired machines from `supervisor.retired_hosts`, else `fleet.retired_hosts`.
pub fn retired_hosts(ctx: &Ctx) -> Vec<String> {
    let Some(d) = config(ctx) else { return Vec::new() };
    let list = d
        .get("supervisor")
        .and_then(|s| s.get("retired_hosts"))
        .or_else(|| d.get("fleet").and_then(|f| f.get("retired_hosts")))
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    list.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()
}

/// The machines the server has heard from recently. One request per supervisor pass.
pub async fn online_hosts(ctx: &Ctx) -> Option<Vec<String>> {
    let (code, v) = ctx.call("GET", "/api/status", None).await.ok()?;
    if code != 200 {
        return None;
    }
    let hosts = v.get("hosts")?.as_array()?;
    if hosts.is_empty() {
        return None;
    }
    Some(
        hosts
            .iter()
            .filter(|h| h.get("online").and_then(|o| o.as_bool()) == Some(true))
            .filter_map(|h| h.get("host")?.as_str().map(str::to_string))
            .collect(),
    )
}

fn tasks_in(ctx: &Ctx, folder: &str) -> Vec<(std::path::PathBuf, crate::work::Doc)> {
    let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks").join(folder)) else { return Vec::new() };
    let mut out: Vec<_> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("md"))
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("T-")))
        .filter_map(|p| Some((p.clone(), read_doc(&p).ok()?)))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn task_id(path: &std::path::Path, doc: &crate::work::Doc) -> String {
    doc.meta
        .get("id")
        .cloned()
        .unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default())
}

/// Move a task back to the inbox with a supervisor note, dropping its claim and block.
fn back_to_inbox(ctx: &Ctx, path: &std::path::Path, doc: &crate::work::Doc, extra: &[(&str, &str)], note: &str) -> Result<(), String> {
    let id = task_id(path, doc);
    let inbox = ctx.mirror().join(format!("tasks/inbox/{id}.md"));
    if !inbox.is_file() {
        let mut meta = doc.meta.clone();
        for k in ["claimed_by", "started", "status", "blocked_on", "decision"] {
            meta.remove(k);
        }
        for (k, v) in extra {
            meta.insert((*k).into(), (*v).into());
        }
        let body = format!("{}\n\n> Supervisor ({}): {note}\n", doc.body.trim_end(), crate::work::chrono_like_now());
        write_doc(&inbox, &meta, &body)?;
    }
    // a queued copy already exists: this one is stale and only goes away (see `reap`)
    std::fs::remove_file(path).map_err(|e| format!("{}: {e}", path.display()))
}

#[derive(Debug, Clone)]
struct Stuck {
    id: String,
    title: String,
    reason: String,
}

fn cause_label(cause: &str) -> String {
    match cause {
        "no-card" => "blocked with no open decision".into(),
        c => c.into(),
    }
}

/// One pass. Pure over the mirror and `fleet`, so it is unit-tested; the caller pulls before and commits after.
pub fn supervise(ctx: &Ctx, host: &str, now_ms: i64, fleet: &Fleet) -> Result<Counts, String> {
    let mut n = Counts::default();

    // 1. claims held by a machine that will not finish them
    for (path, doc) in tasks_in(ctx, "active") {
        let Some(owner) = doc.meta.get("claimed_by").cloned() else { continue };
        if owner == host {
            continue;
        }
        let reason = if fleet.retired.contains(&owner) {
            format!("{owner} is retired")
        } else {
            let offline = fleet.online.as_ref().is_some_and(|on| !on.contains(&owner));
            let started = doc.meta.get("started").and_then(|s| parse_stamp(s)).unwrap_or(now_ms);
            if !offline || now_ms - started < OFFLINE_GRACE_MS {
                continue;
            }
            format!("{owner} is offline")
        };
        let id = task_id(&path, &doc);
        back_to_inbox(ctx, &path, &doc, &[("resumed", "yes"), ("rerouted", &owner)], &format!("{reason}; released to any machine. Local files on {owner} are not here, redo what is needed."))?;
        crate::work::journal(ctx, host, &format!("🧭 supervisor: {id} released ({reason})"));
        n.released += 1;
    }

    // 2. blocked tasks: on an open card is the owner's; anything else is a stall
    let mut stuck: Vec<Stuck> = Vec::new();
    for (path, doc) in tasks_in(ctx, "blocked") {
        let m = &doc.meta;
        let id = task_id(&path, &doc);
        let card = m.get("blocked_on").or_else(|| m.get("decision")).cloned().unwrap_or_default();
        let open = !card.is_empty() && ctx.mirror().join(format!("decisions/open/{card}.md")).is_file();
        if open {
            continue;
        }
        let closed = ctx.mirror().join(format!("decisions/closed/{card}.md"));
        if !card.is_empty() && closed.is_file() && m.get("resumes") != Some(&card) {
            // answered, but the answer never reached the task (answered on another machine, a lost commit)
            let c = read_doc(&closed)?;
            let answer = c.meta.get("answer").cloned().unwrap_or_default();
            let by = c.meta.get("answered_by").cloned().unwrap_or_else(|| "owner".into());
            let question = c.meta.get("question").cloned().unwrap_or_default();
            if crate::decisions::resume(ctx, &id, &card, &question, &answer, &by)? {
                crate::work::journal(ctx, host, &format!("🧭 supervisor: {id} resumed ({card} was answered but the task did not continue)"));
                n.resumed += 1;
            }
            continue;
        }
        let reason = if card.is_empty() { "nothing recorded as being waited on".to_string() } else { format!("its card {card} is gone or already used") };
        if m.get("supervisor_requeued").is_none() {
            // once: the agent re-decides; the second time it is a card
            back_to_inbox(ctx, &path, &doc, &[("supervisor_requeued", "yes"), ("resumed", "yes")], &format!("{reason}. Re-decide: finish what you can, or ask the owner with a concrete question."))?;
            crate::work::journal(ctx, host, &format!("🧭 supervisor: {id} requeued ({reason})"));
            n.requeued += 1;
        } else {
            stuck.push(Stuck { id, title: m.get("title").cloned().unwrap_or_default(), reason });
        }
    }

    // 3. one open card per cause: later stalls join it instead of opening another (upstream a6598fe, #452)
    let cause = "no-card";
    let of_cause = |c: &crate::decisions::Card| c.meta.get("supervisor_cause").map(String::as_str) == Some(cause);
    let open: Vec<_> = crate::decisions::open(ctx).into_iter().filter(of_cause).collect();
    let asked: std::collections::HashSet<String> = open
        .iter()
        .cloned()
        .chain(crate::decisions::closed(ctx).into_iter().filter(of_cause))
        .flat_map(|c| crate::decisions::card_tasks(&c.meta))
        .collect();
    let fresh: Vec<Stuck> = stuck.into_iter().filter(|s| !asked.contains(&s.id)).collect();
    if !fresh.is_empty() || open.len() > 1 {
        let did = open.first().map(|c| c.id.clone()).unwrap_or_else(|| crate::decisions::next_id(ctx));
        let mut ids: Vec<String> = Vec::new();
        let mut lines = String::new();
        for card in &open {
            ids.extend(crate::decisions::card_tasks(&card.meta));
            for l in card.body.lines().filter(|l| l.starts_with("- T-")) {
                lines.push_str(&format!("{l}\n"));
            }
        }
        for s in &fresh {
            ids.push(s.id.clone());
            lines.push_str(&format!("- {} {} ({})\n", s.id, s.title, s.reason));
        }
        let mut seen = std::collections::HashSet::new();
        ids.retain(|id| seen.insert(id.clone()));
        let options = [
            "A: Let each task's agent decide: finish what it can, record the state of the rest and end — nothing stays parked",
            "B: Wait one more round, then treat anything unfinished as A — at most a few more hours",
            "C: Cancel these tasks — no further follow-up",
        ];
        // the question and context are rewritten, so the card shows every task it holds (upstream cba4c57, #505)
        let question: String = format!("{}: what to do with {} task(s)?", cause_label(cause), ids.len()).chars().take(60).collect();
        let mut meta = open.first().map(|c| c.meta.clone()).unwrap_or_default();
        meta.insert("id".to_string(), did.clone());
        meta.insert("task".into(), ids.first().cloned().unwrap_or_default());
        meta.insert("tasks".into(), ids.join(","));
        meta.insert("agent".into(), "lead".into());
        meta.insert("host".into(), host.into());
        meta.entry("created".into()).or_insert_with(crate::work::chrono_like_now);
        meta.insert("supervisor_cause".into(), cause.into());
        meta.insert("question".into(), question);
        meta.insert("recommendation".into(), "A".into());
        meta.insert("options".into(), options.join(" | "));
        let body = format!(
            "## Context\n{}. These tasks are stuck (requeueing them was tried first):\n{lines}Merge, release and external-message gates are not affected by this card.\n\n## Options\n{}\n",
            cause_label(cause),
            options.iter().map(|o| format!("- {o}\n")).collect::<String>()
        );
        write_doc(&ctx.mirror().join(format!("decisions/open/{did}.md")), &meta, &body)?;
        for id in &ids {
            // parked under the card: answering it resumes every task (`decisions::answer` reads `tasks`)
            let p = ctx.mirror().join(format!("tasks/blocked/{id}.md"));
            let Ok(d) = read_doc(&p) else { continue };
            let mut tm = d.meta.clone();
            tm.insert("blocked_on".into(), did.clone());
            tm.insert("status".into(), "needs_decision".into());
            write_doc(&p, &tm, &d.body)?;
        }
        // extra cards of the same cause are folded in; closed without an answer, so they are never a precedent
        for extra in open.iter().skip(1) {
            let mut m = extra.meta.clone();
            m.insert("merged_into".into(), did.clone());
            write_doc(&ctx.mirror().join(format!("decisions/closed/{}.md", extra.id)), &m, &extra.body)?;
            let p = ctx.mirror().join(format!("decisions/open/{}.md", extra.id));
            std::fs::remove_file(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        }
        crate::work::journal(ctx, host, &format!("🧭 supervisor: {} → {did} ({})", cause_label(cause), ids.join(", ")));
        if open.is_empty() {
            n.cards += 1;
        }
    }

    Ok(n)
}

/// Extract `(owner/repo, pr_number)` pairs from an open pure-merge decision card. Returns empty if the card is not a
/// merge card, has no identifiable PR, or asks for more than merging (e.g. a release, revert, or post-merge work).
pub fn merge_card_prs(card: &crate::decisions::Card) -> Vec<(String, u64)> {
    if !card.id.starts_with("D-") || card.meta.contains_key("supervisor_cause") {
        return Vec::new();
    }
    let hay = format!("{}\n{}", card.question, card.options);
    let low = hay.to_ascii_lowercase();
    if !low.contains("merge") {
        return Vec::new();
    }
    // leave cards alone when they ask for more than the merge itself (upstream f5d1135)
    if ["release", "revert", "deploy", "publish", "afterward", "after merge", "then tag", "cherry-pick"]
        .iter()
        .any(|w| low.contains(w))
    {
        return Vec::new();
    }
    let url_re = regex::Regex::new(r"(?i)github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)").unwrap();
    let ref_re = regex::Regex::new(r"(?i)\b([\w.-]+/[\w.-]+)#(\d+)\b").unwrap();
    let mut out = Vec::new();
    for c in url_re.captures_iter(&hay).chain(ref_re.captures_iter(&hay)) {
        if let Ok(n) = c[2].parse::<u64>() {
            let pair = (c[1].to_ascii_lowercase(), n);
            if !out.contains(&pair) {
                out.push(pair);
            }
        }
    }
    out
}

/// Auto-withdraw open merge decision cards when every PR they name is already MERGED or CLOSED on GitHub (upstream f5d1135).
pub async fn withdraw_settled_merge_cards(ctx: &Ctx, host: &str) -> Vec<String> {
    let mut withdrawn = Vec::new();
    for card in crate::decisions::open(ctx) {
        let prs = merge_card_prs(&card);
        if prs.is_empty() {
            continue;
        }
        let mut states = Vec::new();
        let mut all_settled = true;
        for (repo, num) in &prs {
            let (r2, n2) = (repo.clone(), *num);
            let st = tokio::task::spawn_blocking(move || {
                let out = std::process::Command::new("gh")
                    .args(["pr", "view", &n2.to_string(), "-R", &r2, "--json", "state"])
                    .stdin(std::process::Stdio::null())
                    .output()
                    .ok()?;
                if !out.status.success() {
                    return None;
                }
                let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
                v.get("state").and_then(|s| s.as_str()).map(String::from)
            })
            .await
            .ok()
            .flatten();
            match st.as_deref() {
                Some("MERGED") => states.push(format!("{repo}#{num} merged")),
                Some("CLOSED") => states.push(format!("{repo}#{num} closed")),
                _ => {
                    all_settled = false;
                    break;
                }
            }
        }
        if all_settled && !states.is_empty() {
            let reason = format!("PR already settled ({})", states.join(", "));
            if crate::decisions::withdraw(ctx, &card.id, &reason).is_ok() {
                crate::work::journal(ctx, host, &format!("↩️ supervisor withdrew {}: {reason}", card.id));
                let _ = crate::decisions::announce_withdrawn(ctx, host, &card.id, &reason).await;
                withdrawn.push(card.id);
            }
        }
    }
    withdrawn
}

const MAX_WAKES: u32 = 6;

/// Wake tasks parked in `tasks/waiting/` whose `wake_at` timer elapsed or whose read-only `wait_check` command output
/// changed. After `MAX_WAKES` wake-ups without finishing, parks the task in `tasks/blocked/` so it stops cycling.
pub fn wake_waiting(ctx: &Ctx, host: &str, now_ms: i64) -> Result<usize, String> {
    let mut woken = 0usize;
    for (path, doc) in tasks_in(ctx, "waiting") {
        let id = task_id(&path, &doc);
        let due_clock = doc.meta.get("wake_at").and_then(|s| parse_stamp(s)).is_some_and(|t| now_ms >= t);
        let mut due_check = false;
        let mut updated_last: Option<String> = None;

        if !due_clock {
            if let Some(cmd) = doc.meta.get("wait_check").map(String::as_str).filter(|c| !c.trim().is_empty()) {
                if crate::gates::blocked_shell(cmd).is_none() {
                    if let Ok(out) = std::process::Command::new("sh")
                        .args(["-c", cmd])
                        .current_dir(ctx.mirror())
                        .stdin(std::process::Stdio::null())
                        .output()
                    {
                        let snap = format!(
                            "{}:{}",
                            out.status.code().unwrap_or(1),
                            String::from_utf8_lossy(&out.stdout).trim().chars().take(200).collect::<String>()
                        );
                        match doc.meta.get("wait_check_last") {
                            Some(prev) if prev != &snap => due_check = true,
                            None => updated_last = Some(snap),
                            _ => {}
                        }
                    }
                }
            }
        }

        if let Some(snap) = updated_last {
            let mut m = doc.meta.clone();
            m.insert("wait_check_last".into(), snap);
            write_doc(&path, &m, &doc.body)?;
            continue;
        }
        if !due_clock && !due_check {
            continue;
        }

        let wakes: u32 = doc.meta.get("wakes").and_then(|w| w.parse().ok()).unwrap_or(0) + 1;
        let why = if due_check { "wait_check changed" } else { "wait timer elapsed" };
        if wakes > MAX_WAKES {
            let mut m = doc.meta.clone();
            for k in ["wake_at", "wait_check", "wait_check_last"] {
                m.remove(k);
            }
            m.insert("wakes".into(), wakes.to_string());
            m.insert("status".into(), "blocked".into());
            let body = format!("{}\n\n> Supervisor ({}): exceeded {MAX_WAKES} wait cycles; parked for review.\n", doc.body.trim_end(), crate::work::chrono_like_now());
            write_doc(&ctx.mirror().join(format!("tasks/blocked/{id}.md")), &m, &body)?;
            std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            crate::work::journal(ctx, host, &format!("⏸ {id} parked after {MAX_WAKES} wait cycles"));
        } else {
            let mut m = doc.meta.clone();
            for k in ["wake_at", "status", "wait_check_last"] {
                m.remove(k);
            }
            m.insert("wakes".into(), wakes.to_string());
            m.insert("resumed".into(), "yes".into());
            let body = format!("{}\n\n> Woken ({}): {why} (wake {wakes}/{MAX_WAKES}).\n", doc.body.trim_end(), crate::work::chrono_like_now());
            write_doc(&ctx.mirror().join(format!("tasks/inbox/{id}.md")), &m, &body)?;
            std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            crate::work::journal(ctx, host, &format!("⏰ {id} woken ({why})"));
        }
        woken += 1;
    }
    Ok(woken)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("noop-sup-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("data/tasks/active")).unwrap();
        std::fs::create_dir_all(d.join("data/tasks/inbox")).unwrap();
        d
    }

    fn claim(ctx: &Ctx, id: &str, started: &str) {
        let mut meta = BTreeMap::new();
        meta.insert("id".into(), id.into());
        meta.insert("claimed_by".into(), "host-a".into());
        meta.insert("started".into(), started.into());
        write_doc(&ctx.mirror().join(format!("tasks/active/{id}.md")), &meta, "work").unwrap();
    }

    #[test]
    fn timestamps_parse() {
        assert_eq!(parse_stamp("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_stamp("2000-01-01T00:00:00Z"), Some(946_684_800_000), "a known epoch value");
        assert_eq!(parse_stamp("2026-11-26T10:00:00Z"), Some(498_802 * 3_600_000));
        assert_eq!(parse_stamp("nonsense"), None);
    }

    #[test]
    fn a_stale_claim_of_a_queued_task_is_dropped() {
        // upstream (7e14ce6): requeueing over the queued copy resets its attempt and stall counters, so a task could
        // retry forever; the stale active copy has to go instead
        let h = home("b");
        let ctx = Ctx::new("http://x", "k", &h);
        let now = parse_stamp("2026-11-26T12:00:00Z").unwrap();
        claim(&ctx, "T-0001", "2026-11-26T09:00:00Z");
        let mut meta = BTreeMap::new();
        meta.insert("id".into(), "T-0001".into());
        meta.insert("failures".into(), "3".into());
        write_doc(&ctx.mirror().join("tasks/inbox/T-0001.md"), &meta, "work").unwrap();

        let (released, dropped) = reap(&ctx, "host-b", now).unwrap();
        assert_eq!((released, dropped), (0, 1), "dropped, not requeued");
        assert!(!ctx.mirror().join("tasks/active/T-0001.md").exists());
        let queued = read_doc(&ctx.mirror().join("tasks/inbox/T-0001.md")).unwrap();
        assert_eq!(queued.meta.get("failures").map(String::as_str), Some("3"), "the queued copy keeps its count");

        std::fs::remove_dir_all(h).ok();
    }

    #[test]
    fn a_stale_claim_goes_back_and_a_fresh_one_stays() {
        let h = home("a");
        let ctx = Ctx::new("http://x", "k", &h);
        let now = parse_stamp("2026-11-26T12:00:00Z").unwrap();
        claim(&ctx, "T-0001", "2026-11-26T09:00:00Z");
        claim(&ctx, "T-0002", "2026-11-26T11:55:00Z");

        let (released, dropped) = reap(&ctx, "host-b", now).unwrap();
        assert_eq!((released, dropped), (1, 0));
        assert!(ctx.mirror().join("tasks/inbox/T-0001.md").is_file());
        assert!(!ctx.mirror().join("tasks/active/T-0001.md").exists());
        assert!(ctx.mirror().join("tasks/active/T-0002.md").is_file(), "the fresh claim stays");
        let doc = read_doc(&ctx.mirror().join("tasks/inbox/T-0001.md")).unwrap();
        assert!(!doc.meta.contains_key("claimed_by"), "the claim is dropped: {:?}", doc.meta);

        std::fs::remove_dir_all(h).ok();
    }

    fn put(ctx: &Ctx, rel: &str, pairs: &[(&str, &str)]) {
        let meta: BTreeMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        write_doc(&ctx.mirror().join(rel), &meta, "work").unwrap();
    }

    fn fleet(online: &[&str], retired: &[&str]) -> Fleet {
        Fleet { online: Some(online.iter().map(|s| s.to_string()).collect()), retired: retired.iter().map(|s| s.to_string()).collect() }
    }

    #[test]
    fn claims_of_retired_and_offline_machines_are_released() {
        let h = home("c");
        let ctx = Ctx::new("http://x", "k", &h);
        let now = parse_stamp("2026-11-26T12:00:00Z").unwrap();
        put(&ctx, "tasks/active/T-0001.md", &[("id", "T-0001"), ("claimed_by", "old"), ("started", "2026-11-26T11:59:00Z")]);
        put(&ctx, "tasks/active/T-0002.md", &[("id", "T-0002"), ("claimed_by", "laptop"), ("started", "2026-11-26T11:30:00Z")]);
        put(&ctx, "tasks/active/T-0003.md", &[("id", "T-0003"), ("claimed_by", "laptop"), ("started", "2026-11-26T11:55:00Z")]);
        put(&ctx, "tasks/active/T-0004.md", &[("id", "T-0004"), ("claimed_by", "vps"), ("started", "2026-11-26T09:00:00Z")]);

        let n = supervise(&ctx, "vps", now, &fleet(&["vps"], &["old"])).unwrap();
        assert_eq!(n.released, 2, "retired at once, offline after the grace period");
        let t1 = read_doc(&ctx.mirror().join("tasks/inbox/T-0001.md")).unwrap();
        assert_eq!(t1.meta.get("rerouted").map(String::as_str), Some("old"));
        assert!(!t1.meta.contains_key("claimed_by"));
        assert!(ctx.mirror().join("tasks/inbox/T-0002.md").is_file());
        assert!(ctx.mirror().join("tasks/active/T-0003.md").is_file(), "a fresh claim gets the grace period");
        assert!(ctx.mirror().join("tasks/active/T-0004.md").is_file(), "its own claims are the reaper's business");

        // the server could not say who is online: nothing is judged offline
        let n = supervise(&ctx, "vps", now + 3_600_000, &Fleet { online: None, retired: vec![] }).unwrap();
        assert_eq!(n.released, 0);
        std::fs::remove_dir_all(h).ok();
    }

    #[test]
    fn an_answer_that_never_arrived_resumes_the_task() {
        let h = home("d");
        let ctx = Ctx::new("http://x", "k", &h);
        put(&ctx, "tasks/blocked/T-0005.md", &[("id", "T-0005"), ("blocked_on", "D-0002")]);
        put(&ctx, "tasks/blocked/T-0006.md", &[("id", "T-0006"), ("blocked_on", "D-0003")]);
        put(&ctx, "decisions/closed/D-0002.md", &[("id", "D-0002"), ("question", "ship it?"), ("answer", "A"), ("answered_by", "owner")]);
        put(&ctx, "decisions/open/D-0003.md", &[("id", "D-0003"), ("task", "T-0006")]);

        let n = supervise(&ctx, "vps", 0, &Fleet::default()).unwrap();
        assert_eq!((n.resumed, n.requeued, n.cards), (1, 0, 0));
        let t = read_doc(&ctx.mirror().join("tasks/inbox/T-0005.md")).unwrap();
        assert_eq!(t.meta.get("resumes").map(String::as_str), Some("D-0002"));
        assert!(t.body.contains("A: **A**"), "{}", t.body);
        assert!(ctx.mirror().join("tasks/blocked/T-0006.md").is_file(), "an open card is the owner's");
        std::fs::remove_dir_all(h).ok();
    }

    #[test]
    fn later_stalls_join_the_open_card() {
        let h = home("join");
        let ctx = Ctx::new("http://x", "k", &h);
        let stuck = |id: &str| put(&ctx, &format!("tasks/blocked/{id}.md"), &[("id", id), ("title", "t"), ("supervisor_requeued", "yes")]);
        stuck("T-0001");
        assert_eq!(supervise(&ctx, "vps", 0, &Fleet::default()).unwrap().cards, 1);
        stuck("T-0002");
        assert_eq!(supervise(&ctx, "vps", 0, &Fleet::default()).unwrap().cards, 0);
        let open = crate::decisions::open(&ctx);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].meta.get("tasks").map(String::as_str), Some("T-0001,T-0002"));
        assert!(open[0].question.contains("2 task(s)"), "{}", open[0].question);
        assert!(open[0].body.contains("- T-0001") && open[0].body.contains("- T-0002"));

        // a second card of the same cause (an older agent made it) is folded into the first
        stuck("T-0003");
        put(&ctx, "decisions/open/D-0002.md", &[("id", "D-0002"), ("task", "T-0003"), ("supervisor_cause", "no-card")]);
        put(&ctx, "tasks/blocked/T-0003.md", &[("id", "T-0003"), ("blocked_on", "D-0002")]);
        supervise(&ctx, "vps", 0, &Fleet::default()).unwrap();
        assert_eq!(crate::decisions::open(&ctx).len(), 1);
        assert!(crate::decisions::answer(&ctx, "D-0001", "A", "owner", "").unwrap());
        for id in ["T-0001", "T-0002", "T-0003"] {
            let t = read_doc(&ctx.mirror().join(format!("tasks/inbox/{id}.md"))).unwrap();
            assert!(t.body.contains("> A: Let each task"), "{}", t.body);
        }
        std::fs::remove_dir_all(h).ok();
    }

    #[test]
    fn blocked_on_nothing_is_requeued_once_then_one_card_once() {
        let h = home("e");
        let ctx = Ctx::new("http://x", "k", &h);
        put(&ctx, "tasks/blocked/T-0007.md", &[("id", "T-0007"), ("title", "first")]);
        put(&ctx, "tasks/blocked/T-0008.md", &[("id", "T-0008"), ("title", "second"), ("blocked_on", "D-0099")]);

        let n = supervise(&ctx, "vps", 0, &Fleet::default()).unwrap();
        assert_eq!(n.requeued, 2);
        // both runs end blocked on nothing again
        for id in ["T-0007", "T-0008"] {
            let p = ctx.mirror().join(format!("tasks/inbox/{id}.md"));
            let d = read_doc(&p).unwrap();
            assert_eq!(d.meta.get("supervisor_requeued").map(String::as_str), Some("yes"));
            write_doc(&ctx.mirror().join(format!("tasks/blocked/{id}.md")), &d.meta, &d.body).unwrap();
            std::fs::remove_file(p).unwrap();
        }

        let n = supervise(&ctx, "vps", 0, &Fleet::default()).unwrap();
        assert_eq!((n.requeued, n.cards), (0, 1), "one card for the cause, not one per task");
        let card = read_doc(&ctx.mirror().join("decisions/open/D-0001.md")).unwrap();
        assert_eq!(card.meta.get("tasks").map(String::as_str), Some("T-0007,T-0008"));
        assert_eq!(card.meta.get("supervisor_cause").map(String::as_str), Some("no-card"));
        let t = read_doc(&ctx.mirror().join("tasks/blocked/T-0007.md")).unwrap();
        assert_eq!(t.meta.get("blocked_on").map(String::as_str), Some("D-0001"));

        // answering resumes both; when they block on nothing again nobody is asked a second time
        assert!(crate::decisions::answer(&ctx, "D-0001", "A", "owner", "").unwrap());
        for id in ["T-0007", "T-0008"] {
            let p = ctx.mirror().join(format!("tasks/inbox/{id}.md"));
            let d = read_doc(&p).unwrap();
            write_doc(&ctx.mirror().join(format!("tasks/blocked/{id}.md")), &d.meta, &d.body).unwrap();
            std::fs::remove_file(p).unwrap();
        }
        let n = supervise(&ctx, "vps", 0, &Fleet::default()).unwrap();
        assert!(!n.any(), "{n:?}");
        std::fs::remove_dir_all(h).ok();
    }

    #[test]
    fn merge_card_prs_identifies_pure_merge_cards_only() {
        let card = |q: &str, opts: &str| crate::decisions::Card {
            id: "D-0001".into(),
            question: q.into(),
            options: opts.into(),
            ..Default::default()
        };
        assert_eq!(merge_card_prs(&card("Merge owner/repo#42?", "A: yes\nB: wait")), vec![("owner/repo".into(), 42)]);
        assert_eq!(
            merge_card_prs(&card("Ready to merge?", "A: Merge https://github.com/Org/App/pull/7\nB: hold")),
            vec![("org/app".into(), 7)]
        );
        assert!(merge_card_prs(&card("Merge owner/repo#42 and cut release?", "A: yes")).is_empty());
        assert!(merge_card_prs(&card("Which color for owner/repo#42?", "A: blue")).is_empty());
    }

    #[test]
    fn wake_waiting_wakes_on_timer_and_parks_after_max_wakes() {
        let h = home("wait");
        let ctx = Ctx::new("http://x", "k", &h);
        let now = parse_stamp("2026-12-29T12:00:00Z").unwrap();
        put(&ctx, "tasks/waiting/T-0001.md", &[("id", "T-0001"), ("wake_at", "2026-12-29T11:50:00Z")]);
        put(&ctx, "tasks/waiting/T-0002.md", &[("id", "T-0002"), ("wake_at", "2026-12-29T12:30:00Z")]);
        put(&ctx, "tasks/waiting/T-0003.md", &[("id", "T-0003"), ("wake_at", "2026-12-29T11:00:00Z"), ("wakes", "6")]);

        assert_eq!(wake_waiting(&ctx, "vps", now).unwrap(), 2);
        assert!(ctx.mirror().join("tasks/inbox/T-0001.md").is_file());
        assert!(ctx.mirror().join("tasks/waiting/T-0002.md").is_file(), "not due yet");
        assert!(ctx.mirror().join("tasks/blocked/T-0003.md").is_file(), "exceeded max wakes");
        std::fs::remove_dir_all(h).ok();
    }
}
