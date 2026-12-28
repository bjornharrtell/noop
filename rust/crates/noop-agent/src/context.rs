//! What every task prompt carries besides the task itself: the agent's profile and memory, the fleet's policies and the
//! owner's memory (principles, owner, focus, taste, ...). Ported from `readTail`, `readAll`, `archiveAgentMemory` in
//! upstream src/core.ts and the prompt sections of src/runner.ts, at upstream 74a2b35 (#422, #425, #437, #440, #445, #447).
//!
//! Sizes are in characters, as upstream's are (JavaScript string length).

use crate::Ctx;
use std::path::Path;

/// The memory files every prompt is built around; they go last, so a cut takes the other files first.
/// `principles.md` goes last so a large `focus.md` cannot cut it (upstream 1999942, #664).
pub const MEMORY_KEEP: [&str; 3] = ["owner.md", "focus.md", "principles.md"];
/// Policy files kept last so must-ask lists and hard limits are never cut (upstream 1999942, #664).
pub const POLICIES_KEEP: [&str; 1] = ["autonomy.md"];
/// Append-only logs: never inlined, only named.
pub const MEMORY_LOGS: [&str; 2] = ["lessons.md", "judge-feedback.md"];

/// Prompt windows widened so standing instructions and policies fit whole (upstream 812a892, #741).
pub const POLICIES_MAX: usize = 26_000;
pub const MEMORY_MAX: usize = 28_000;

pub const AGENT_MEMORY_BUDGET: usize = 7500;
pub const AGENT_MEMORY_KEEP: usize = 6000;
const ARCHIVE_LINES: usize = 140;

fn is_archive(name: &str) -> bool {
    name.to_lowercase().contains("archive")
}

fn chars(s: &str) -> usize {
    s.chars().count()
}

/// The last `n` characters of `s`.
fn last_chars(s: &str, n: usize) -> &str {
    let len = chars(s);
    if len <= n {
        return s;
    }
    let at = s.char_indices().nth(len - n).map(|(i, _)| i).unwrap_or(0);
    &s[at..]
}

/// The first `n` characters of `s`.
fn first_chars(s: &str, n: usize) -> &str {
    match s.char_indices().nth(n) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

/// The last `tail` characters of a file; a cut start is announced, since a file's opening usually holds its standing rules.
pub fn read_tail(p: &Path, tail: usize) -> String {
    let Ok(s) = std::fs::read_to_string(p) else { return String::new() };
    let len = chars(&s);
    if len <= tail {
        return s;
    }
    format!("[… the first {} of {len} characters are cut; read {} for them]\n{}", len - tail, p.display(), last_chars(&s, tail))
}

/// Every .md of a folder, joined, last `tail` characters. Files in `keep` go last, in that order; logs and archives are
/// named, not inlined; the files lost to a cut are named; a kept file that is cut loses its end, not its start.
pub fn read_all(dir: &Path, tail: usize, keep: &[&str]) -> String {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_file())
                .filter_map(|e| e.file_name().to_str().map(String::from))
                .filter(|n| n.ends_with(".md"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    let mut skipped = Vec::new();
    names.retain(|n| {
        let skip = !keep.contains(&n.as_str()) && (MEMORY_LOGS.contains(&n.as_str()) || is_archive(n));
        if skip {
            skipped.push(n.clone());
        }
        !skip
    });
    let rank = |n: &str| keep.iter().position(|k| *k == n).map(|i| i as i64).unwrap_or(-1);
    names.sort_by_key(|n| rank(n)); // stable: the rest stay first, in name order
    let parts: Vec<(String, String)> = names
        .iter()
        .map(|n| (n.clone(), format!("### {n}\n{}", std::fs::read_to_string(dir.join(n)).unwrap_or_default().trim())))
        .collect();
    let skip_note = if skipped.is_empty() {
        String::new()
    } else {
        format!("[not inlined (logs and archives): {}; read them in {}]\n", skipped.join(", "), dir.display())
    };
    let joined = parts.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n\n");
    let total = chars(&joined);
    if total <= tail {
        return skip_note + &joined;
    }
    let cut = total - tail;
    let (mut gone, mut partly, mut shown) = (Vec::new(), String::new(), String::new());
    let mut at = 0usize;
    for (i, (name, text)) in parts.iter().enumerate() {
        let end = at + chars(text);
        if end <= cut {
            gone.push(name.clone());
        } else if at < cut {
            partly = name.clone();
            let room = end - cut;
            if keep.contains(&name.as_str()) {
                let more = format!("\n[… the rest of {name} is cut; read {}]", dir.join(name).display());
                let head = first_chars(text, room.saturating_sub(chars(&more)));
                let whole = &head[..head.rfind('\n').unwrap_or(0)]; // end on a whole line
                shown = format!("{whole}{more}");
            } else {
                shown = last_chars(text, room).to_string();
            }
            let rest: Vec<&str> = parts[i + 1..].iter().map(|(_, t)| t.as_str()).collect();
            if !rest.is_empty() {
                shown.push_str("\n\n");
                shown.push_str(&rest.join("\n\n"));
            }
        }
        at = end + 2; // the blank line between two files
    }
    if partly.is_empty() {
        shown = last_chars(&joined, tail).to_string();
    }
    let gone = if gone.is_empty() { "none".to_string() } else { gone.join(", ") };
    let partly = if partly.is_empty() { String::new() } else { format!("; partly shown: {partly}") };
    format!(
        "{skip_note}[… cut to the last {tail} of {total} characters; not shown: {gone}{partly}; read them in {}]\n{shown}",
        dir.display()
    )
}

/// A lesson is a "- " line ending in the " _(source, date)_" tag; hand-curated "- " rules are not.
fn is_lesson(line: &str) -> bool {
    let t = line.trim_end();
    if !line.starts_with("- ") || !t.ends_with(")_") {
        return false;
    }
    match t[..t.len() - 2].rfind("_(") {
        Some(i) => !t[i + 2..t.len() - 2].contains(['(', ')']),
        None => false,
    }
}

/// Over AGENT_MEMORY_BUDGET characters, the unit of the prompt tail (upstream aba8c0e, #446), the oldest lessons of an agent's memory.md move verbatim to
/// memory-archive-<day>[-n].md beside it until it is back under AGENT_MEMORY_KEEP. Returns the archive files written.
pub fn archive_agent_memory(f: &Path, source: &str, day: &str) -> Vec<std::path::PathBuf> {
    let Ok(text) = std::fs::read_to_string(f) else { return vec![] };
    if chars(&text) <= AGENT_MEMORY_BUDGET {
        return vec![];
    }
    let lines: Vec<&str> = text.split('\n').collect();
    let mut moved = vec![false; lines.len()];
    let mut size = chars(&text);
    for (i, l) in lines.iter().enumerate() {
        if size <= AGENT_MEMORY_KEEP {
            break;
        }
        if is_lesson(l) {
            moved[i] = true;
            size = size.saturating_sub(chars(l) + 1);
        }
    }
    let old: Vec<&str> = lines.iter().zip(&moved).filter(|(_, m)| **m).map(|(l, _)| *l).collect();
    if old.is_empty() {
        return vec![];
    }
    let dir = f.parent().unwrap_or(Path::new("."));
    let mut written = Vec::new();
    let mut n = 0;
    for chunk in old.chunks(ARCHIVE_LINES) {
        let out = loop {
            let name = if n == 0 { format!("memory-archive-{day}.md") } else { format!("memory-archive-{day}-{}.md", n + 1) };
            n += 1;
            let out = dir.join(name);
            let full = std::fs::read_to_string(&out).map(|s| s.split('\n').count() + chunk.len() > ARCHIVE_LINES + 10).unwrap_or(false);
            if !full {
                break out;
            }
        };
        let body = chunk.join("\n") + "\n";
        let res = if out.exists() {
            std::fs::read_to_string(&out).and_then(|s| std::fs::write(&out, s + &body))
        } else {
            std::fs::write(&out, format!("# archived memory (oldest entries, moved verbatim; {source}, {day})\n\n{body}"))
        };
        if res.is_ok() {
            written.push(out);
        } else {
            return written; // never drop lessons from memory.md that did not reach an archive
        }
    }
    let kept: Vec<&str> = lines.iter().zip(&moved).filter(|(_, m)| !**m).map(|(l, _)| *l).collect();
    std::fs::write(f, kept.join("\n")).ok();
    written
}

/// The context sections of a task prompt for `agent`, read from the mirror (the agent may run in a worktree elsewhere).
pub fn prompt_context(ctx: &Ctx, agent: &str) -> String {
    let m = ctx.mirror();
    let agent = if agent.is_empty() || agent.contains(['/', '\\']) || agent.starts_with('.') { "lead" } else { agent };
    let memory = read_tail(&m.join("agents").join(agent).join("memory.md"), 8000);
    format!(
        "# Your role ({agent})\n{}\n\n# Your memory\n{}\n\n# Policies\n{}\n\n# Owner profile & principles\n{}\n\n\
         The fleet's shared files are in {}: write lessons to agents/{agent}/memory.md there, never in a repository.",
        read_tail(&m.join("agents").join(agent).join("profile.md"), 12000).trim(),
        if memory.trim().is_empty() { "(empty)".to_string() } else { memory.trim().to_string() },
        read_all(&m.join("policies"), POLICIES_MAX, &POLICIES_KEEP).trim(),
        read_all(&m.join("memory"), MEMORY_MAX, &MEMORY_KEEP).trim(),
        m.display()
    )
}

/// The words of a message that pick relevant memory: latin words of four letters or more, and CJK bigrams; 30 at most.
fn words(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    let mut out: Vec<String> = Vec::new();
    let mut push = |w: String| {
        if !out.contains(&w) {
            out.push(w);
        }
    };
    let cs: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i < cs.len() {
        if cs[i].is_ascii_lowercase() {
            let start = i;
            while i < cs.len() && (cs[i].is_ascii_lowercase() || cs[i].is_ascii_digit() || cs[i] == '-') {
                i += 1;
            }
            if i - start >= 4 {
                push(cs[start..i].iter().collect());
            }
        } else if ('\u{4e00}'..='\u{9fff}').contains(&cs[i]) {
            let start = i;
            while i < cs.len() && ('\u{4e00}'..='\u{9fff}').contains(&cs[i]) {
                i += 1;
            }
            for k in start..i.saturating_sub(1) {
                push(cs[k..k + 2].iter().collect());
            }
        } else {
            i += 1;
        }
    }
    out.truncate(30);
    out
}

/// Lines of memory/*.md (list items and table rows) that share a word with the owner's message, 12 at most, as the
/// chat model sees them upstream (brain.ts `context`).
pub fn relevant_memory(ctx: &Ctx, text: &str) -> Vec<String> {
    let ws = words(text);
    if ws.is_empty() {
        return vec![];
    }
    let dir = ctx.mirror().join("memory");
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .map(|rd| rd.flatten().filter_map(|e| e.file_name().to_str().map(String::from)).filter(|n| n.ends_with(".md")).collect())
        .unwrap_or_default();
    names.sort();
    let mut out = Vec::new();
    for n in names {
        let body = std::fs::read_to_string(dir.join(&n)).unwrap_or_default();
        for l in body.lines().filter(|l| l.starts_with('-') || l.starts_with('|')) {
            let low = l.to_lowercase();
            if ws.iter().any(|w| low.contains(w.as_str())) {
                out.push(format!("memory/{n}: {}", first_chars(l, 300)));
                if out.len() == 12 {
                    return out;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("noop-ctx-{tag}-{}", std::process::id()));
        std::fs::remove_dir_all(&d).ok();
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn memory_lines_that_share_a_word_with_the_message() {
        // "fix", "the", "ci" are under four letters
        assert_eq!(words("Fix the CI on arm64, and 发布版本 now"), ["arm64", "发布", "布版", "版本"]);
        let h = tmp("rel");
        let ctx = Ctx::new("http://127.0.0.1:9", "k", &h);
        std::fs::create_dir_all(ctx.mirror().join("memory")).unwrap();
        std::fs::write(ctx.mirror().join("memory/principles.md"), "# p\n- Releases wait for green arm64 builds\n- unrelated rule\nprose about arm64\n").unwrap();
        let got = relevant_memory(&ctx, "why is arm64 slow");
        assert_eq!(got, ["memory/principles.md: - Releases wait for green arm64 builds"]);
        assert!(relevant_memory(&ctx, "hi").is_empty());
    }

    #[test]
    fn read_tail_announces_a_cut() {
        let d = tmp("tail");
        let f = d.join("a.md");
        std::fs::write(&f, "héllo world").unwrap();
        assert_eq!(read_tail(&f, 100), "héllo world");
        let t = read_tail(&f, 5);
        assert!(t.starts_with("[… the first 6 of 11 characters are cut"), "{t}");
        assert!(t.ends_with("world"));
        assert_eq!(read_tail(&d.join("none.md"), 5), "");
    }

    #[test]
    fn read_all_orders_kept_files_last_and_skips_logs() {
        let d = tmp("all");
        for (n, t) in [("principles.md", "P"), ("aaa.md", "A"), ("owner.md", "O"), ("lessons.md", "L"), ("memory-archive-x.md", "X")] {
            std::fs::write(d.join(n), t).unwrap();
        }
        let s = read_all(&d, 12000, &MEMORY_KEEP);
        assert!(s.starts_with("[not inlined (logs and archives): lessons.md, memory-archive-x.md;"), "{s}");
        let body = s.split_once('\n').unwrap().1;
        assert_eq!(body, "### aaa.md\nA\n\n### owner.md\nO\n\n### principles.md\nP");
    }

    #[test]
    fn policies_keep_autonomy_last_when_cut() {
        let d = tmp("pol");
        std::fs::write(d.join("autonomy.md"), "# Autonomy\nNever push to main.\n").unwrap();
        std::fs::write(d.join("z-long.md"), "x".repeat(300)).unwrap();
        let s = read_all(&d, 120, &POLICIES_KEEP);
        assert!(s.contains("### autonomy.md\n# Autonomy\nNever push to main."), "{s}");
    }

    #[test]
    fn a_cut_names_lost_files_and_keeps_a_kept_files_start() {
        let d = tmp("cut");
        std::fs::write(d.join("aaa.md"), "x".repeat(200)).unwrap();
        let rules: String = (0..40).map(|i| format!("rule {i}\n")).collect();
        std::fs::write(d.join("principles.md"), &rules).unwrap();
        let s = read_all(&d, 150, &MEMORY_KEEP);
        assert!(s.contains("not shown: aaa.md; partly shown: principles.md"), "{s}");
        assert!(s.contains("### principles.md\nrule 0\n"), "kept file keeps its start: {s}");
        assert!(s.contains("[… the rest of principles.md is cut;"));
        assert!(!s.contains("rule 39"));
    }

    #[test]
    fn agent_memory_is_measured_in_characters() {
        let d = tmp("cjk");
        let f = d.join("memory.md");
        // 3000 characters, 9000 bytes: under budget
        std::fs::write(&f, format!("- {} _(T-1, 2026-11-01)_\n", "记".repeat(3000))).unwrap();
        assert!(archive_agent_memory(&f, "T-9", "2026-11-30").is_empty());
    }

    #[test]
    fn archive_moves_only_tagged_lessons() {
        let d = tmp("arch");
        let f = d.join("memory.md");
        let mut text = String::from("# lead memory\n\n- hand rule without tag\n");
        for i in 0..200 {
            text.push_str(&format!("- lesson {i} padded {} _(T-{i}, 2026-11-01)_\n", "y".repeat(20)));
        }
        std::fs::write(&f, &text).unwrap();
        let out = archive_agent_memory(&f, "T-9", "2026-11-30");
        assert_eq!(out.len(), 1);
        let left = std::fs::read_to_string(&f).unwrap();
        assert!(left.len() <= AGENT_MEMORY_KEEP);
        assert!(left.contains("- hand rule without tag"));
        assert!(left.contains("lesson 199"));
        assert!(!left.contains("lesson 0 "));
        let arch = std::fs::read_to_string(&out[0]).unwrap();
        assert!(arch.starts_with("# archived memory (oldest entries, moved verbatim; T-9, 2026-11-30)"));
        assert!(arch.contains("lesson 0 "));
        assert!(archive_agent_memory(&f, "T-9", "2026-11-30").is_empty(), "under budget now");
    }
}
