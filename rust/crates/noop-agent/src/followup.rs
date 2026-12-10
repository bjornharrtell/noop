//! A task is one conversation, ported from the TypeScript brain (`reopenTask`, `addFollowUp`, `duplicate`).
//!
//! What the owner adds to a task goes into that task under the same id: a queued or running one gets it on top of its
//! request (a running one runs again with it afterwards), a finished or blocked one is reopened, and a task waiting on
//! the owner's decision card takes the message as the answer to that card. A new request that looks like an open task
//! is added to that task instead of becoming a second one.

use std::collections::BTreeSet;
use std::path::PathBuf;

use crate::work::{chrono_like_now, read_doc, write_doc};
use crate::Ctx;

const STATES: [&str; 5] = ["inbox", "active", "blocked", "done", "failed"];
const OPEN: [&str; 3] = ["inbox", "active", "blocked"];

/// Where task `id` is: (state folder, file).
pub fn find(ctx: &Ctx, id: &str) -> Option<(&'static str, PathBuf)> {
    if id.is_empty() || id.contains('/') || id.contains("..") {
        return None;
    }
    STATES.iter().map(|s| (*s, ctx.mirror().join(format!("tasks/{s}/{id}.md")))).find(|(_, p)| p.is_file())
}

/// The section a follow-up adds to a task's body.
pub fn section(text: &str) -> String {
    format!("\n\n## Owner follow-up {}\n> {}\n", chrono_like_now(), text.trim().replace('\n', "\n> "))
}

/// What happened to a follow-up.
#[derive(Debug, PartialEq)]
pub enum Added {
    /// Appended to a queued or running task.
    Added,
    /// A finished, failed or blocked task went back to the inbox.
    Reopened,
    /// The task waits on this decision card, and the message answered it.
    Answered(String),
}

/// Add the owner's words to task `id`. `Ok(None)` when there is no such task. Returns the task's title too.
pub fn add(ctx: &Ctx, id: &str, text: &str) -> Result<Option<(Added, String)>, String> {
    let Some((state, path)) = find(ctx, id) else { return Ok(None) };
    let doc = read_doc(&path)?;
    let title = doc.meta.get("title").cloned().unwrap_or_else(|| id.to_string());
    if state == "blocked" {
        if let Some(card) = doc.meta.get("decision").filter(|c| ctx.mirror().join(format!("decisions/open/{c}.md")).is_file()) {
            let card = card.clone();
            crate::decisions::answer(ctx, &card, text.trim(), "owner", "")?;
            return Ok(Some((Added::Answered(card), title)));
        }
    }
    if state == "inbox" || state == "active" {
        write_doc(&path, &doc.meta, &format!("{}{}", doc.body.trim_end(), section(text)))?;
        return Ok(Some((Added::Added, title)));
    }
    let mut meta = doc.meta.clone();
    for k in ["claimed_by", "started", "status", "finished", "decision", "blocked_on", "failed", "failures"] {
        meta.remove(k);
    }
    meta.insert("resumed".into(), "yes".into());
    let body = format!(
        "{}{}\nReopened by the owner's message above: the earlier runs are your context, act on it now.\n",
        doc.body.trim_end(),
        section(text)
    );
    write_doc(&ctx.mirror().join(format!("tasks/inbox/{id}.md")), &meta, &body)?;
    std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(Some((Added::Reopened, title)))
}

/// Tasks in `states`, newest id first: (id, state, title).
fn tasks(ctx: &Ctx, states: &[&str]) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for s in states {
        let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks").join(s)) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Some(id) = name.strip_suffix(".md") else { continue };
            let title = read_doc(&e.path()).ok().and_then(|d| d.meta.get("title").cloned()).unwrap_or_default();
            out.push((id.to_string(), s.to_string(), title));
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out
}

fn words(s: &str) -> BTreeSet<String> {
    const SKIP: [&str; 12] = ["the", "and", "for", "with", "from", "into", "that", "this", "please", "fix", "add", "make"];
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3 && !SKIP.contains(w))
        .map(String::from)
        .collect()
}

/// An open task that is very likely the same work as `title` (most of their words in common): (id, title).
pub fn similar_open(ctx: &Ctx, title: &str) -> Option<(String, String)> {
    let a = words(title);
    if a.len() < 2 {
        return None;
    }
    tasks(ctx, &OPEN)
        .into_iter()
        .filter_map(|(id, _, t)| {
            let b = words(&t);
            let common = a.intersection(&b).count() as f64;
            let union = a.union(&b).count() as f64;
            (union > 0.0 && common / union >= 0.6).then_some((common / union, id, t))
        })
        .max_by(|x, y| x.0.total_cmp(&y.0))
        .map(|(_, id, t)| (id, t))
}

/// What the chat model sees before deciding: the open tasks and the newest finished ones.
pub fn context(ctx: &Ctx) -> String {
    let open = tasks(ctx, &OPEN);
    let done = tasks(ctx, &["done"]);
    let list = |v: &[(String, String, String)], n: usize, state: bool| {
        let lines: Vec<String> = v
            .iter()
            .take(n)
            .map(|(id, s, t)| if state { format!("- {id} [{s}] {t}") } else { format!("- {id} {t}") })
            .collect();
        if lines.is_empty() { "(none)".to_string() } else { lines.join("\n") }
    };
    format!("Open tasks:\n{}\nRecently finished:\n{}", list(&open, 30, true), list(&done, 8, false))
}

/// Give a task, open or closed, a new title. False when there is no such task or nothing changes.
pub fn rename(ctx: &Ctx, id: &str, title: &str) -> Result<bool, String> {
    if title.trim().is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
        return Ok(false);
    }
    for folder in ["proposed", "inbox", "active", "blocked", "done", "failed", "rejected"] {
        let path = ctx.mirror().join(format!("tasks/{folder}/{id}.md"));
        if !path.is_file() {
            continue;
        }
        let doc = crate::work::read_doc(&path)?;
        if doc.meta.get("title").map(String::as_str) == Some(title.trim()) {
            return Ok(false);
        }
        let mut meta = doc.meta.clone();
        meta.insert("title".into(), title.trim().to_string());
        crate::work::write_doc(&path, &meta, &doc.body)?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn task(ctx: &Ctx, state: &str, id: &str, title: &str, extra: &[(&str, &str)]) {
        let mut meta = BTreeMap::new();
        meta.insert("id".to_string(), id.to_string());
        meta.insert("title".to_string(), title.to_string());
        for (k, v) in extra {
            meta.insert(k.to_string(), v.to_string());
        }
        write_doc(&ctx.mirror().join(format!("tasks/{state}/{id}.md")), &meta, "the request").unwrap();
    }

    fn ctx(tag: &str) -> Ctx {
        let d = std::env::temp_dir().join(format!("noop-followup-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        Ctx::new("http://x", "k", d)
    }

    #[test]
    fn follow_ups_go_into_the_task() {
        let c = ctx("a");
        task(&c, "inbox", "T-0001", "write the report", &[]);
        task(&c, "active", "T-0002", "fix the build", &[("claimed_by", "m1")]);
        task(&c, "done", "T-0003", "ship 1.0", &[("status", "done"), ("finished", "x")]);

        assert_eq!(add(&c, "T-0001", "also the summary").unwrap().unwrap().0, Added::Added);
        assert!(std::fs::read_to_string(c.mirror().join("tasks/inbox/T-0001.md")).unwrap().contains("> also the summary"));
        assert_eq!(add(&c, "T-0002", "on linux too").unwrap().unwrap().0, Added::Added);
        let (what, title) = add(&c, "T-0003", "again, with notes").unwrap().unwrap();
        assert_eq!((what, title.as_str()), (Added::Reopened, "ship 1.0"));
        let doc = read_doc(&c.mirror().join("tasks/inbox/T-0003.md")).unwrap();
        assert!(!doc.meta.contains_key("status") && !doc.meta.contains_key("finished"));
        assert_eq!(doc.meta.get("resumed").map(String::as_str), Some("yes"));
        assert!(doc.body.contains("Reopened by the owner"));
        assert!(!c.mirror().join("tasks/done/T-0003.md").exists());
        assert_eq!(add(&c, "T-9999", "x").unwrap(), None);
        assert_eq!(add(&c, "../x", "x").unwrap(), None);
        let _ = std::fs::remove_dir_all(&c.home);
    }

    #[test]
    fn a_blocked_task_takes_the_message_as_its_cards_answer() {
        let c = ctx("b");
        task(&c, "blocked", "T-0004", "release", &[("decision", "D-0001")]);
        let mut meta = BTreeMap::new();
        for (k, v) in [("id", "D-0001"), ("task", "T-0004"), ("question", "Release now?")] {
            meta.insert(k.to_string(), v.to_string());
        }
        write_doc(&c.mirror().join("decisions/open/D-0001.md"), &meta, "Release now?").unwrap();
        assert_eq!(add(&c, "T-0004", "A, go").unwrap().unwrap().0, Added::Answered("D-0001".into()));
        assert!(c.mirror().join("decisions/closed/D-0001.md").is_file());
        assert!(std::fs::read_to_string(c.mirror().join("tasks/inbox/T-0004.md")).unwrap().contains("A, go"));
        // blocked without an open card: reopened
        task(&c, "blocked", "T-0005", "stuck", &[("blocked_on", "nothing")]);
        assert_eq!(add(&c, "T-0005", "try again").unwrap().unwrap().0, Added::Reopened);
        let _ = std::fs::remove_dir_all(&c.home);
    }

    #[test]
    fn duplicates_and_context() {
        let c = ctx("c");
        task(&c, "active", "T-0010", "Review the nsh release notes", &[]);
        task(&c, "done", "T-0009", "Review the nsh release notes", &[]);
        assert_eq!(similar_open(&c, "review nsh release notes").map(|x| x.0), Some("T-0010".into()));
        assert_eq!(similar_open(&c, "write the loom blog post"), None);
        assert_eq!(similar_open(&c, "review"), None, "one word is not enough to tell");
        let ctxt = context(&c);
        assert!(ctxt.contains("- T-0010 [active] Review the nsh release notes"), "{ctxt}");
        assert!(ctxt.contains("Recently finished:\n- T-0009"), "{ctxt}");
        let _ = std::fs::remove_dir_all(&c.home);
    }
}
