//! Torn-write protection for the mirror, ported from the TypeScript `integrity.ts`.
//!
//! A machine that loses power while a file is being written can come back with the file at its new length but
//! zero-filled. Left alone, sync would push that file as an ordinary edit and overwrite the good copy on the server.
//!   `is_damaged`       recognises such files (all NUL bytes, or a long run of them) so sync skips them;
//!   `write_durable`    writes and fsyncs, so the files sync writes survive the next power loss;
//!   `recover_memory`   restores damaged memory files from the newest good copy: `<home>/memory-base` (the last good
//!                      bytes each guard pass saw; upstream's sync-base, kept for memory files only), then the daily
//!                      snapshots;
//!   `snapshot_memory`  keeps one copy of the memory files per day outside the mirror (never synced).

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::Ctx;

/// Text never holds this many NULs in a row; a torn write leaves whole blocks (512 bytes and up) zeroed.
pub const NUL_RUN: usize = 64;

fn is_text(rel: &str) -> bool {
    let ext = rel.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    matches!(ext.as_str(), "md" | "json" | "jsonl" | "toml" | "txt" | "csv" | "yml" | "yaml")
}

/// True when `data` is a zero-filled (or partly zero-filled) text file. Empty files and binary formats are fine.
pub fn is_damaged(rel: &str, data: &[u8]) -> bool {
    if data.is_empty() || !is_text(rel) {
        return false;
    }
    let mut run = 0;
    for &b in data {
        if b == 0 {
            run += 1;
            if run >= NUL_RUN {
                return true;
            }
        } else {
            run = 0;
        }
    }
    run == data.len()
}

pub fn nul_count(data: &[u8]) -> usize {
    data.iter().filter(|&&b| b == 0).count()
}

/// Write and flush to disk. Rename-after-write alone is not enough: the rename can reach the disk before the data does.
pub fn write_durable(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::File::create(path)?;
    f.write_all(data)?;
    f.sync_all()
}

/// The files agents learn from: `memory/**` and `agents/<id>/memory.md`.
pub fn is_memory_path(rel: &str) -> bool {
    if rel.starts_with("memory/") {
        return true;
    }
    let p: Vec<&str> = rel.split('/').collect();
    p.len() == 3 && p[0] == "agents" && !p[1].is_empty() && p[2] == "memory.md"
}

fn list_memory(mirror: &Path) -> Vec<String> {
    let mut all = Vec::new();
    crate::walk_files(mirror, &mut all);
    let mut out: Vec<String> = all.into_iter().filter(|r| is_memory_path(r)).collect();
    out.sort();
    out
}

/// `<home>/memory-snapshots`: beside the mirror, never synced.
pub fn snapshot_dir(ctx: &Ctx) -> PathBuf {
    ctx.home.join("memory-snapshots")
}

fn snapshot_days(snap: &Path) -> Vec<String> {
    let mut days: Vec<String> = std::fs::read_dir(snap)
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    days.retain(|d| d.len() == 10 && d.as_bytes()[4] == b'-' && d.as_bytes()[7] == b'-' && d.chars().all(|c| c.is_ascii_digit() || c == '-'));
    days.sort();
    days.reverse();
    days
}

fn replace_durable(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("recover-{}.tmp", std::process::id()));
    write_durable(&tmp, data).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
}

#[derive(Debug, PartialEq)]
pub struct Restored {
    pub path: String,
    pub from: String,
    pub bytes: usize,
}

#[derive(Debug, PartialEq)]
pub struct Unrecovered {
    pub path: String,
    pub bytes: usize,
    pub nul: usize,
}

/// `<home>/memory-base`: the last good copy of each memory file, beside the mirror, never synced.
pub fn base_dir(ctx: &Ctx) -> PathBuf {
    ctx.home.join("memory-base")
}

/// Keep the base copy of every good memory file current. Writes only what changed.
pub fn remember_good(ctx: &Ctx) {
    let (mirror, base) = (ctx.mirror(), base_dir(ctx));
    for rel in list_memory(&mirror) {
        let Ok(cur) = std::fs::read(mirror.join(&rel)) else { continue };
        if cur.is_empty() || is_damaged(&rel, &cur) || std::fs::read(base.join(&rel)).is_ok_and(|b| b == cur) {
            continue;
        }
        let _ = replace_durable(&base.join(&rel), &cur);
    }
}

/// Restore damaged memory files from the newest good copy: the base copy, then the daily snapshots. Anything written after that copy is lost; a file with no good copy stays put and is reported.
pub fn recover_memory(ctx: &Ctx) -> (Vec<Restored>, Vec<Unrecovered>) {
    let (mut restored, mut unrecovered) = (Vec::new(), Vec::new());
    let mirror = ctx.mirror();
    for rel in list_memory(&mirror) {
        let Ok(cur) = std::fs::read(mirror.join(&rel)) else { continue };
        if !is_damaged(&rel, &cur) {
            continue;
        }
        let mut candidates: Vec<(String, Vec<u8>)> = Vec::new();
        if let Ok(b) = std::fs::read(base_dir(ctx).join(&rel)) {
            candidates.push(("the last good copy".to_string(), b));
        }
        let snap = snapshot_dir(ctx);
        for d in snapshot_days(&snap) {
            if let Ok(b) = std::fs::read(snap.join(&d).join(&rel)) {
                candidates.push((format!("snapshot {d}"), b));
            }
        }
        match candidates.into_iter().find(|(_, b)| !b.is_empty() && !is_damaged(&rel, b)) {
            Some((from, good)) if replace_durable(&mirror.join(&rel), &good).is_ok() => {
                restored.push(Restored { path: rel, from, bytes: good.len() })
            }
            _ => unrecovered.push(Unrecovered { nul: nul_count(&cur), bytes: cur.len(), path: rel }),
        }
    }
    (restored, unrecovered)
}

/// Copy the memory files into `<snap>/<day>/` once per day (a damaged file is never copied) and keep the newest `keep`
/// days. Returns whether a snapshot was taken and the damaged files it skipped.
pub fn snapshot_memory(mirror: &Path, snap: &Path, day: &str, keep: usize) -> Result<(bool, Vec<String>), String> {
    let target = snap.join(day);
    if target.exists() {
        return Ok((false, Vec::new()));
    }
    let tmp = snap.join(format!(".tmp-{day}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
    let mut skipped = Vec::new();
    for rel in list_memory(mirror) {
        let Ok(b) = std::fs::read(mirror.join(&rel)) else { continue };
        if is_damaged(&rel, &b) {
            skipped.push(rel);
            continue;
        }
        let to = tmp.join(&rel);
        if let Some(d) = to.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        write_durable(&to, &b).map_err(|e| format!("{}: {e}", to.display()))?;
    }
    std::fs::rename(&tmp, &target).map_err(|e| format!("{}: {e}", target.display()))?;
    for d in snapshot_days(snap).into_iter().skip(keep) {
        let _ = std::fs::remove_dir_all(snap.join(d));
    }
    Ok((true, skipped))
}

/// Damaged files sync met since the last guard pass: (path, side, bytes, nul).
static ALERTS: Mutex<Vec<(String, &'static str, usize, usize)>> = Mutex::new(Vec::new());
/// Paths already reported, so a damaged file is journaled once per process, not on every sync.
static REPORTED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Sync calls this when it skips a damaged file (`side` is `local` or `remote`).
pub fn note_damaged(rel: &str, data: &[u8], side: &'static str) {
    if let Ok(mut a) = ALERTS.lock() {
        a.push((rel.to_string(), side, data.len(), nul_count(data)));
    }
}

/// One pass: restore damaged memory files, journal every other damaged file once, take today's snapshot. Never fails:
/// it must not take the machine down.
pub fn guard(ctx: &Ctx, host: &str, day: &str) {
    let alerts: Vec<_> = ALERTS.lock().map(|mut a| std::mem::take(&mut *a)).unwrap_or_default();
    let (restored, unrecovered) = recover_memory(ctx);
    remember_good(ctx);
    let mut reported = REPORTED.lock().map(|r| r.clone()).unwrap_or_default();
    for r in &restored {
        crate::work::journal(
            ctx,
            host,
            &format!("🩹 {} was zero-filled by a crash; restored {} bytes from {} (edits after that copy are lost)", r.path, r.bytes, r.from),
        );
        reported.remove(&r.path);
    }
    for u in &unrecovered {
        if reported.insert(u.path.clone()) {
            crate::work::journal(
                ctx,
                host,
                &format!("⚠️ {} is damaged ({} of {} bytes are NUL) and no good copy exists; it is not synced", u.path, u.nul, u.bytes),
            );
        }
    }
    for (path, side, bytes, nul) in alerts {
        if restored.iter().any(|r| r.path == path) || !reported.insert(path.clone()) {
            continue;
        }
        let line = if side == "remote" {
            format!("⚠️ the server's copy of {path} is damaged ({nul} of {bytes} bytes are NUL); the local copy replaces it on the next sync")
        } else {
            format!("⚠️ {path} is damaged ({nul} of {bytes} bytes are NUL); it is not synced")
        };
        crate::work::journal(ctx, host, &line);
    }
    if let Ok(mut r) = REPORTED.lock() {
        *r = reported;
    }
    match snapshot_memory(&ctx.mirror(), &snapshot_dir(ctx), day, 14) {
        Ok((_, skipped)) if !skipped.is_empty() => {
            crate::work::journal(ctx, host, &format!("⚠️ memory snapshot skipped damaged files: {}", skipped.join(", ")))
        }
        Ok(_) => {}
        Err(e) => eprintln!("memory snapshot: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damage_is_a_run_of_nuls_in_text() {
        assert!(!is_damaged("a.md", b""));
        assert!(is_damaged("a.md", &[0u8; 10]), "all NUL");
        let mut torn = b"# notes\n".to_vec();
        torn.extend([0u8; 512]);
        assert!(is_damaged("memory/x.md", &torn));
        assert!(!is_damaged("a.md", b"a\0b\0c"), "a few NULs are not a torn write");
        assert!(!is_damaged("a.png", &[0u8; 1024]), "binary formats may hold NULs");
        assert!(is_damaged("A.JSON", &[0u8; 64]));
    }

    #[test]
    fn memory_paths() {
        assert!(is_memory_path("memory/taste.md"));
        assert!(is_memory_path("agents/lead/memory.md"));
        assert!(!is_memory_path("agents/lead/notes.md"));
        assert!(!is_memory_path("agents/a/b/memory.md"));
        assert!(!is_memory_path("tasks/inbox/T-1.md"));
    }

    #[test]
    fn snapshots_skip_damage_and_keep_the_newest() {
        let d = std::env::temp_dir().join(format!("noop-integrity-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (mirror, snap) = (d.join("data"), d.join("snap"));
        std::fs::create_dir_all(mirror.join("memory")).unwrap();
        std::fs::create_dir_all(mirror.join("agents/lead")).unwrap();
        std::fs::write(mirror.join("memory/taste.md"), "likes short answers\n").unwrap();
        std::fs::write(mirror.join("agents/lead/memory.md"), [0u8; 100]).unwrap();
        let (taken, skipped) = snapshot_memory(&mirror, &snap, "2026-11-01", 2).unwrap();
        assert!(taken);
        assert_eq!(skipped, vec!["agents/lead/memory.md".to_string()]);
        assert_eq!(std::fs::read_to_string(snap.join("2026-11-01/memory/taste.md")).unwrap(), "likes short answers\n");
        assert!(!snap.join("2026-11-01/agents/lead/memory.md").exists());
        assert!(!snapshot_memory(&mirror, &snap, "2026-11-01", 2).unwrap().0, "once per day");
        snapshot_memory(&mirror, &snap, "2026-11-02", 2).unwrap();
        snapshot_memory(&mirror, &snap, "2026-11-03", 2).unwrap();
        assert_eq!(snapshot_days(&snap), vec!["2026-11-03", "2026-11-02"]);
        let _ = std::fs::remove_dir_all(&d);
    }
}
