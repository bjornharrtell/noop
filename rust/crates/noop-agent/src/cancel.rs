//! The owner cancels a task, or marks it done themselves, from the app. Ported from the TypeScript daemon's
//! `setCancelTask`.
//!
//! The task leaves the queue (`tasks/rejected/` or `tasks/done/`), its sub-tasks go with it, and its open decision
//! cards are closed: nothing is left to answer. A task that is running is moved all the same; the machine running it
//! sees its claim gone and stops the session (`work::work_once`).

use crate::work::{chrono_like_now, read_doc, write_doc};
use crate::Ctx;

const CANCELLABLE: [&str; 5] = ["inbox", "waiting", "blocked", "proposed", "active"];

/// Where an open task is: (state, file).
fn find(ctx: &Ctx, id: &str, states: &[&str]) -> Option<std::path::PathBuf> {
    if id.is_empty() || id.contains('/') || id.contains("..") {
        return None;
    }
    states.iter().map(|s| ctx.mirror().join(format!("tasks/{s}/{id}.md"))).find(|p| p.is_file())
}

fn close(ctx: &Ctx, path: &std::path::Path, id: &str, done: bool, why: &str) -> Result<(), String> {
    let doc = read_doc(path)?;
    let mut meta = doc.meta.clone();
    for k in ["claimed_by", "started", "wake_at"] {
        meta.remove(k);
    }
    let (dir, body) = if done {
        meta.insert("status".into(), "done".into());
        meta.insert("finished".into(), chrono_like_now());
        ("done", format!("{}\n\n## Done {}\n{why}\n", doc.body.trim_end(), chrono_like_now()))
    } else {
        meta.insert("cancelled".into(), chrono_like_now());
        ("rejected", format!("{}\n\n## Cancelled {}\n{why}\n", doc.body.trim_end(), chrono_like_now()))
    };
    write_doc(&ctx.mirror().join(format!("tasks/{dir}/{id}.md")), &meta, &body)?;
    std::fs::remove_file(path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Cancel task `id`, or with `done` record that the owner finished it. Returns `cancelled`, `done` or `not found`;
/// the caller commits.
pub fn apply(ctx: &Ctx, host: &str, id: &str, done: bool) -> Result<&'static str, String> {
    let Some(path) = find(ctx, id, &CANCELLABLE) else { return Ok("not found") };
    let meta = read_doc(&path)?.meta;
    let why = if done { "The owner marked this task done (finished it themselves)." } else { "The owner cancelled this task." };
    close(ctx, &path, id, done, why)?;
    // its sub-tasks go with it
    for kid in meta.get("children").map(String::as_str).unwrap_or("").split(',').map(str::trim).filter(|k| !k.is_empty()) {
        if let Some(p) = find(ctx, kid, &CANCELLABLE[..4]) {
            let why = if done { format!("Parent {id} was marked done by the owner.") } else { format!("Parent {id} was cancelled.") };
            close(ctx, &p, kid, done, &why)?;
        }
    }
    // its open cards close too
    let open = ctx.mirror().join("decisions/open");
    if let Ok(rd) = std::fs::read_dir(&open) {
        for e in rd.flatten() {
            let Ok(card) = read_doc(&e.path()) else { continue };
            if !crate::decisions::card_tasks(&card.meta).iter().any(|t| t == id) {
                continue;
            }
            let mut m = card.meta.clone();
            m.insert("answer".into(), if done { "Done" } else { "Cancelled" }.into());
            m.insert("answered_by".into(), "owner(app)".into());
            m.insert("answered".into(), crate::work::today());
            let what = if done { "marked done" } else { "cancelled" };
            let body = format!("{}\n## Closed (owner)\nTask {id} was {what} by the owner.\n", card.body.trim_end());
            write_doc(&ctx.mirror().join("decisions/closed").join(e.file_name()), &m, &body)?;
            std::fs::remove_file(e.path()).map_err(|err| format!("{}: {err}", e.path().display()))?;
        }
    }
    crate::work::journal(ctx, host, &if done { format!("✅ {id} marked done by the owner") } else { format!("🛑 {id} cancelled as the owner asked") });
    Ok(if done { "done" } else { "cancelled" })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn doc(ctx: &Ctx, rel: &str, kv: &[(&str, &str)]) {
        let meta: BTreeMap<String, String> = kv.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        write_doc(&ctx.mirror().join(rel), &meta, "body").unwrap();
    }

    #[test]
    fn cancel_moves_the_task_its_children_and_closes_its_cards() {
        let d = std::env::temp_dir().join(format!("noop-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let c = Ctx::new("http://x", "k", &d);
        doc(&c, "tasks/active/T-0001.md", &[("id", "T-0001"), ("claimed_by", "m2"), ("children", "T-0002")]);
        doc(&c, "tasks/inbox/T-0002.md", &[("id", "T-0002")]);
        doc(&c, "decisions/open/D-0001.md", &[("id", "D-0001"), ("task", "T-0001")]);
        doc(&c, "decisions/open/D-0002.md", &[("id", "D-0002"), ("task", "T-0009")]);

        assert_eq!(apply(&c, "m1", "T-0001", false).unwrap(), "cancelled");
        let t = read_doc(&c.mirror().join("tasks/rejected/T-0001.md")).unwrap();
        assert!(t.meta.contains_key("cancelled") && !t.meta.contains_key("claimed_by"));
        assert!(!c.mirror().join("tasks/active/T-0001.md").exists(), "the running machine sees its claim gone");
        assert!(c.mirror().join("tasks/rejected/T-0002.md").is_file(), "the sub-task goes with it");
        assert!(c.mirror().join("decisions/closed/D-0001.md").is_file());
        assert!(c.mirror().join("decisions/open/D-0002.md").is_file(), "another task's card stays");
        assert_eq!(apply(&c, "m1", "T-0001", false).unwrap(), "not found");

        doc(&c, "tasks/blocked/T-0003.md", &[("id", "T-0003")]);
        assert_eq!(apply(&c, "m1", "T-0003", true).unwrap(), "done");
        let t = read_doc(&c.mirror().join("tasks/done/T-0003.md")).unwrap();
        assert_eq!(t.meta.get("status").map(String::as_str), Some("done"));
        assert!(t.body.contains("finished it themselves"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
