//! Per-task workspaces, ported from the TypeScript `workspaces.ts`.
//!
//! A task with a `repo` runs in its own git worktree under one Noop folder (`resources.workspace_dir`, default
//! `~/.noop/work`), so the owner's checkouts stay untouched and two tasks on one repo cannot trip over each other. A task
//! without a repo runs in the mirror, as before. A finished task's worktree is removed unless it still holds work that
//! exists nowhere else.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::Ctx;

fn expand(p: &str) -> PathBuf {
    match (p.strip_prefix('~'), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') => {
            PathBuf::from(home).join(rest.trim_start_matches('/'))
        }
        _ => PathBuf::from(p),
    }
}

/// The folder that holds every Noop working copy: `[resources].workspace_dir` in `config.toml`, else `<home>/work`
/// (`~/.noop/work` unless `NOOP_HOME` moves it).
pub fn workspace_root(ctx: &Ctx) -> PathBuf {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .and_then(|d| d.get("resources")?.get("workspace_dir")?.as_str().map(expand))
        .unwrap_or_else(|| ctx.home.join("work"))
}

/// Folder name of a task's worktree: `<repo>-<task id>`, e.g. `nsh-T-0012`.
pub fn workspace_name(repo: &Path, id: &str) -> String {
    let base = repo.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "repo".into());
    format!("{base}-{id}")
}

fn git(dir: &Path, args: &[&str]) -> Option<std::process::Output> {
    Command::new("git").arg("-C").arg(dir).args(args).output().ok()
}

/// The directory a task runs in, and a note for the journal when its worktree could not be made.
///
/// A repo task gets a worktree of that repo, detached at the remote's default branch (or the checkout's `HEAD` when there
/// is no remote), so the agent starts clean and makes its own branch. A task that runs again finds the worktree it
/// already had. When no worktree can be made the task still runs under the workspace root, never in the owner's
/// checkout. Blocking (git); call it from `spawn_blocking`.
pub fn task_workspace(ctx: &Ctx, id: &str, repo: Option<&str>) -> (PathBuf, Option<String>) {
    let Some(repo) = repo.map(str::trim).filter(|r| !r.is_empty()) else { return (ctx.mirror(), None) };
    let repo = expand(repo);
    let root = workspace_root(ctx);
    if repo.starts_with(&root) {
        return (repo, None); // already a Noop workspace
    }
    let dir = root.join(workspace_name(&repo, id));
    if dir.exists() {
        return (dir, None);
    }
    std::fs::create_dir_all(&root).ok();
    let note;
    if repo.join(".git").exists() {
        let _ = git(&repo, &["fetch", "--quiet", "origin"]);
        let remote = git(&repo, &["rev-parse", "--verify", "--quiet", "origin/HEAD"]).is_some_and(|o| o.status.success());
        let base = if remote { "origin/HEAD" } else { "HEAD" };
        match git(&repo, &["worktree", "add", "--detach", &dir.to_string_lossy(), base]) {
            Some(o) if o.status.success() => return (dir, None),
            Some(o) => {
                let err = String::from_utf8_lossy(&o.stderr);
                note = Some(format!("worktree add failed for {}: {}", repo.display(), err.trim().lines().last().unwrap_or("")));
            }
            None => note = Some(format!("worktree add failed for {}: git did not run", repo.display())),
        }
    } else {
        note = Some(format!("{} is not a git checkout; running in an empty workspace", repo.display()));
    }
    std::fs::create_dir_all(&dir).ok();
    (dir, note)
}

/// True when the directory holds work that exists nowhere else: not a git checkout at all, uncommitted changes (build
/// output aside), or commits no remote has. When git cannot tell, the answer is yes, so the directory is kept.
pub fn holds_unpushed_work(dir: &Path) -> bool {
    if !dir.join(".git").exists() {
        // an empty fallback folder holds nothing
        return std::fs::read_dir(dir).map(|mut d| d.next().is_some()).unwrap_or(false);
    }
    let Some(st) = git(dir, &["status", "--porcelain", "--untracked-files=normal"]) else { return true };
    if !st.status.success() {
        return true;
    }
    let build = |l: &str| {
        ["?? target", "?? node_modules", "?? dist", "?? build"].iter().any(|p| l.trim_end_matches('/') == *p)
    };
    if String::from_utf8_lossy(&st.stdout).lines().any(|l| !l.trim().is_empty() && !build(l.trim())) {
        return true;
    }
    match git(dir, &["log", "--oneline", "-1", "HEAD", "--not", "--remotes"]) {
        Some(o) if o.status.success() => !String::from_utf8_lossy(&o.stdout).trim().is_empty(),
        _ => true,
    }
}

/// Remove a finished task's workspace unless it holds unpushed work; a linked worktree is unregistered from its repo
/// too. The mirror and anything outside the workspace root are never touched. Returns whether it was removed.
pub fn release(ctx: &Ctx, dir: &Path) -> bool {
    let root = workspace_root(ctx);
    if dir == ctx.mirror() || !dir.starts_with(&root) || dir == root || !dir.exists() || holds_unpushed_work(dir) {
        return false;
    }
    let common = std::fs::read_to_string(dir.join(".git")).ok().and_then(|t| {
        let gitdir = t.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim().to_string();
        let p = PathBuf::from(gitdir);
        // <repo>/.git/worktrees/<name> -> <repo>/.git
        Some(p.parent()?.parent()?.to_path_buf())
    });
    if std::fs::remove_dir_all(dir).is_err() {
        return false;
    }
    if let Some(c) = common.filter(|c| c.exists()) {
        let _ = Command::new("git").arg("--git-dir").arg(c).args(["worktree", "prune"]).output();
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A scratch directory, removed when dropped.
    struct Tmp(PathBuf);

    impl Tmp {
        fn new() -> Self {
            static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let d = std::env::temp_dir().join(format!("noop-ws-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn sh(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    fn repo(at: &Path) {
        std::fs::create_dir_all(at).unwrap();
        sh(at, &["init", "-q"]);
        sh(at, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    }

    #[test]
    fn no_repo_runs_in_the_mirror() {
        let t = Tmp::new();
        let ctx = Ctx::new("http://x", "k", t.path().join("home"));
        assert_eq!(task_workspace(&ctx, "T-1", None).0, ctx.mirror());
        assert_eq!(task_workspace(&ctx, "T-1", Some("  ")).0, ctx.mirror());
    }

    #[test]
    fn repo_task_gets_its_own_worktree_and_it_is_removed_when_clean() {
        let t = Tmp::new();
        let ctx = Ctx::new("http://x", "k", t.path().join("home"));
        let src = t.path().join("src/nsh");
        repo(&src);
        let (dir, note) = task_workspace(&ctx, "T-7", Some(&src.to_string_lossy()));
        assert_eq!(note, None);
        assert_eq!(dir, t.path().join("home/work/nsh-T-7"));
        assert!(dir.join(".git").is_file(), "a linked worktree");
        // the owner's checkout keeps its branch; running again reuses the worktree
        assert_eq!(task_workspace(&ctx, "T-7", Some(&src.to_string_lossy())).0, dir);
        // a local commit no remote has is kept
        sh(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work"]);
        assert!(holds_unpushed_work(&dir));
        assert!(!release(&ctx, &dir));
        assert!(dir.exists());
    }

    #[test]
    fn clean_worktree_with_a_remote_is_removed() {
        let t = Tmp::new();
        let ctx = Ctx::new("http://x", "k", t.path().join("home"));
        let origin = t.path().join("origin");
        repo(&origin);
        let src = t.path().join("src/app");
        sh(t.path(), &["clone", "-q", &origin.to_string_lossy(), &src.to_string_lossy()]);
        let (dir, note) = task_workspace(&ctx, "T-8", Some(&src.to_string_lossy()));
        assert_eq!(note, None);
        std::fs::create_dir_all(dir.join("target")).unwrap();
        std::fs::write(dir.join("target/x"), "build output").unwrap();
        assert!(!holds_unpushed_work(&dir), "build output is not work");
        assert!(release(&ctx, &dir));
        assert!(!dir.exists());
        let list = git(&src, &["worktree", "list"]).unwrap();
        assert_eq!(String::from_utf8_lossy(&list.stdout).lines().count(), 1, "worktree pruned");
        // uncommitted edits keep a workspace
        let (dir, _) = task_workspace(&ctx, "T-9", Some(&src.to_string_lossy()));
        std::fs::write(dir.join("notes.txt"), "draft").unwrap();
        assert!(!release(&ctx, &dir));
    }

    #[test]
    fn not_a_checkout_still_avoids_the_owners_folder() {
        let t = Tmp::new();
        let ctx = Ctx::new("http://x", "k", t.path().join("home"));
        let plain = t.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let (dir, note) = task_workspace(&ctx, "T-3", Some(&plain.to_string_lossy()));
        assert_eq!(dir, t.path().join("home/work/plain-T-3"));
        assert!(note.is_some());
        assert!(release(&ctx, &dir), "an empty fallback folder goes");
        // the mirror is never removed
        std::fs::create_dir_all(ctx.mirror()).unwrap();
        assert!(!release(&ctx, &ctx.mirror()));
    }
}
