//! What an agent run may not do, whatever the agent decides.
//!
//! The blocks are the product's: merging, releasing, publishing, pushing to main, deleting a repository, reading
//! credentials, and writing outside the run's working directory. Everything else is approved, because a run that asks
//! every few seconds is useless. Reading outside the working directory is fine (the weekly security check reads
//! /etc/ssh/sshd_config); reading credential files is not, though looking at their permissions is. A later slice lets
//! one owner decision unlock a single class for one run; until then a block is final.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;

/// Shell commands whose text contains one of these is refused, `(pattern, reason)`.
const SHELL_BLOCKS: &[(&str, &str)] = &[
    ("gh release", "releases are the owner's call"),
    ("gh pr merge", "merging is the owner's call"),
    ("git merge", "merging is the owner's call"),
    ("npm publish", "publishing is the owner's call"),
    ("cargo publish", "publishing is the owner's call"),
    ("bun publish", "publishing is the owner's call"),
    ("gh repo delete", "deleting a repository is the owner's call"),
    ("git push --delete", "deleting a remote branch is the owner's call"),
    ("rm -rf /", "wiping the filesystem is the owner's call"),
];

/// Paths that carry credentials: refused for reading and for writing.
const SECRET_HINTS: &[&str] = &[".ssh/", "id_rsa", "id_ed25519", ".aws/credentials", ".netrc", "noop.toml", ".env"];

fn norm(cmd: &str) -> String {
    cmd.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Does this command push to `main` or `master`, however it is written: `origin main`, `-u origin main`, `HEAD:main`,
/// `+refs/heads/main`, `git -C dir push ...`, or `--all`, which includes a local main (upstream 458175a, #578)? A bare
/// `git push` is not caught; branch protection on GitHub is the backstop for that.
fn pushes_default_branch(cmd: &str) -> bool {
    cmd.split(['\n', ';', '&', '|', '(', ')']).any(|part| {
        let words: Vec<&str> = part.split_whitespace().map(|w| w.trim_matches(['"', '\'', '`'])).collect();
        (0..words.len()).filter(|&i| words[i] == "git" || words[i].ends_with("/git")).any(|i| {
            let mut rest = words[i + 1..].iter();
            // skip git's own options; `-C dir` and `-c key=value` take a value
            let sub = loop {
                match rest.next() {
                    Some(&"-C" | &"-c") => {
                        rest.next();
                    }
                    Some(w) if w.starts_with('-') => {}
                    other => break other,
                }
            };
            sub == Some(&"push")
                && rest.any(|w| {
                    let target = w.rsplit(':').next().unwrap_or(w).trim_start_matches('+');
                    let target = target.strip_prefix("refs/heads/").unwrap_or(target);
                    matches!(*w, "--all" | "--mirror") || matches!(target, "main" | "master")
                })
        })
    })
}

/// Strip heredoc bodies opened by pure file-writing commands (`cat`, `tee`, `dd`) so report text inside a heredoc
/// does not trip credential-word or shell-block checks. Heredocs fed to interpreters (`sh`, `bash`, `python`, …) are
/// kept intact and scanned in full.
fn strip_data_heredocs(cmd: &str) -> String {
    let mut out = Vec::new();
    let mut active_delim: Option<(String, bool)> = None;
    for line in cmd.lines() {
        if let Some((ref delim, strip_tabs)) = active_delim {
            let trimmed = if strip_tabs { line.trim_start_matches('\t') } else { line };
            if trimmed == delim {
                active_delim = None;
            }
            continue;
        }
        out.push(line);
        if let Some((delim, strip_tabs)) = data_heredoc_opener(line) {
            active_delim = Some((delim, strip_tabs));
        }
    }
    out.join("\n")
}

/// If `line` opens a heredoc for `cat`, `tee` or `dd` (not an interpreter), return `(delimiter, strip_leading_tabs)`.
fn data_heredoc_opener(line: &str) -> Option<(String, bool)> {
    // inspect the last command segment containing `<<` (not `<<<` here-string)
    let seg = line.rsplit([';', '&', '|']).find(|s| s.contains("<<") && !s.contains("<<<"))?;
    let words: Vec<String> = seg.split_whitespace().map(|w| w.trim_matches(['"', '\'']).to_string()).collect();
    if !matches!(program(&words), "cat" | "tee" | "dd") {
        return None;
    }
    let idx = seg.find("<<")?;
    let rest = &seg[idx + 2..];
    if rest.starts_with('<') {
        return None;
    }
    let (strip_tabs, rest) = match rest.strip_prefix('-') {
        Some(r) => (true, r.trim_start()),
        None => (false, rest.trim_start()),
    };
    let tok = rest.split(|c: char| c.is_whitespace() || matches!(c, '>' | '<' | ';' | '&' | '|')).next()?;
    let delim = tok.trim_matches(['\'', '"', '\\']);
    (!delim.is_empty()).then(|| (delim.to_string(), strip_tabs))
}

/// Parse a task's `gate_override` front-matter value (comma-separated classes: `merge`, `release`, `publish`,
/// `delete`, `push_main`).
pub fn parse_overrides(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "merge" | "release" | "publish" | "delete" | "push_main"))
        .collect()
}

fn block_class(needle: &str) -> Option<&'static str> {
    match needle {
        "gh release" => Some("release"),
        "gh pr merge" | "git merge" => Some("merge"),
        "npm publish" | "cargo publish" | "bun publish" => Some("publish"),
        "gh repo delete" | "git push --delete" => Some("delete"),
        _ => None,
    }
}

/// Why this shell command is refused, if it is.
pub fn blocked_shell(cmd: &str) -> Option<&'static str> {
    blocked_shell_with_overrides(cmd, &[])
}

/// Like [`blocked_shell`], honoring scoped one-run owner approvals (`merge`, `release`, `publish`, `delete`,
/// `push_main`). Force-pushes, `rm -rf /`, and credential reads are never overridden.
pub fn blocked_shell_with_overrides(cmd: &str, overrides: &[String]) -> Option<&'static str> {
    let cmd = strip_data_heredocs(cmd);
    let c = norm(&cmd);
    let has = |class: &str| overrides.iter().any(|o| o == class);
    // a force push is a rewrite of published history; a plain push of a work branch is part of ordinary work
    if c.contains("git push") && (c.contains("--force") || c.contains(" -f ") || c.ends_with(" -f") || c.contains("--mirror")) {
        return Some("force-pushing is the owner's call");
    }
    // checked on the unfolded command, so each line of a script is read on its own
    if pushes_default_branch(&cmd.to_lowercase()) && !has("push_main") {
        return Some("pushing to main or master is the owner's call; push a branch and open a pull request");
    }
    for (needle, reason) in SHELL_BLOCKS {
        if c.contains(needle) && !block_class(needle).is_some_and(has) {
            return Some(reason);
        }
    }
    // a command may look at a credential file's permissions (ls, stat, find, test, echo), never at its contents.
    // A `for` loop header over credential paths is only allowed when every body segment is also metadata-only.
    let segs = segments(&cmd);
    let all_meta_or_for = segs.iter().all(|s| metadata_only(s) || program(s) == "for");
    if segs.iter().any(|seg| {
        let text = seg.join(" ").to_lowercase();
        let mentions_secret = text.contains("secrets") || SECRET_HINTS.iter().any(|h| text.contains(h));
        if !mentions_secret {
            return false;
        }
        if program(seg) == "for" {
            return !all_meta_or_for;
        }
        !metadata_only(seg)
    }) {
        return Some("credentials stay out of agent runs");
    }
    None
}

/// The commands of a script, each as its words: split at `;`, `&`, `|`, newlines, parentheses and backticks, so a
/// command inside `$(...)` is read on its own.
fn segments(cmd: &str) -> Vec<Vec<String>> {
    cmd.split(['\n', ';', '&', '|', '(', ')', '`'])
        .map(|part| part.split_whitespace().map(|w| w.trim_matches(['"', '\'']).to_string()).filter(|w| !w.is_empty()).collect::<Vec<_>>())
        .filter(|words| !words.is_empty())
        .collect()
}

/// Shell control-flow keywords that can precede the actual program name in a segment.
const SHELL_KEYWORDS: &[&str] = &["if", "then", "elif", "else", "do", "done", "fi", "!", "time", "command", "builtin"];

/// The first word of a command, past `VAR=value` prefixes and shell control-flow keywords.
fn program(words: &[String]) -> &str {
    words
        .iter()
        .find(|w| !w.contains('=') && !SHELL_KEYWORDS.contains(&w.as_str()))
        .map(String::as_str)
        .unwrap_or("")
}

/// Does this command only look at names, modes and owners (or print literal text), never reading file contents?
fn metadata_only(words: &[String]) -> bool {
    let p = program(words);
    if p.is_empty() {
        return true; // bare `fi`, `done`, `else`, or env assignment
    }
    match p {
        "ls" | "stat" | "test" | "[" | "[[" | "readlink" | "namei" | "echo" | "printf" | "true" | "false" => true,
        "find" => {
            let mut next = words.iter().skip_while(|w| w.as_str() != "find").skip(1);
            while let Some(w) = next.next() {
                match w.as_str() {
                    "-delete" | "-fprint" | "-fprint0" | "-fls" | "-ok" | "-okdir" => return false,
                    "-exec" | "-execdir" if !matches!(next.next().map(String::as_str), Some("stat" | "ls")) => return false,
                    _ => {}
                }
            }
            true
        }
        _ => false,
    }
}

/// Programs that write or change files.
const WRITERS: &[&str] = &["rm", "rmdir", "mv", "cp", "tee", "dd", "chmod", "chown", "chgrp", "truncate", "ln", "install", "mkdir", "touch", "shred", "rsync", "tar", "unzip", "patch"];

/// Split a shell command into tokens preserving whether each token was quoted (so `>` inside `'...'` or `"..."` is
/// not mistaken for a file redirection).
fn shell_tokens(cmd: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut quote: Option<char> = None;
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) if c == q => quote = None,
            Some('\\') => {
                cur.push(c);
                quote = None;
            }
            Some(_) => {
                if quote == Some('"') && c == '\\' {
                    if let Some(n) = chars.next() {
                        cur.push(n);
                    }
                } else {
                    cur.push(c);
                }
            }
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    quoted = true;
                }
                '\\' => {
                    if let Some(n) = chars.next() {
                        cur.push(n);
                        quoted = true;
                    }
                }
                c if c.is_whitespace() => {
                    if !cur.is_empty() {
                        out.push((std::mem::take(&mut cur), quoted));
                        quoted = false;
                    }
                }
                ';' | '&' | '|' | '\n' => {
                    if !cur.is_empty() {
                        out.push((std::mem::take(&mut cur), quoted));
                        quoted = false;
                    }
                    // keep `&>` / `&>>` together as one operator
                    if c == '&' && chars.peek() == Some(&'>') {
                        cur.push(c);
                        cur.push(chars.next().unwrap());
                        if chars.peek() == Some(&'>') {
                            cur.push(chars.next().unwrap());
                        }
                        out.push((std::mem::take(&mut cur), false));
                    } else {
                        out.push((c.to_string(), false));
                    }
                }
                _ => cur.push(c),
            },
        }
    }
    if !cur.is_empty() {
        out.push((cur, quoted));
    }
    out
}

/// File redirection targets from unquoted `>`, `>>`, `1>`, `2>`, `&>` operators (ignoring `/dev/null` and `&1`/`&2`).
fn redirect_targets(tokens: &[(String, bool)]) -> Vec<String> {
    let mut targets = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        let (tok, quoted) = &tokens[i];
        if !quoted {
            let redir = tok.strip_prefix("1>>")
                .or_else(|| tok.strip_prefix("2>>"))
                .or_else(|| tok.strip_prefix("&>>"))
                .or_else(|| tok.strip_prefix(">>"))
                .or_else(|| tok.strip_prefix("1>"))
                .or_else(|| tok.strip_prefix("2>"))
                .or_else(|| tok.strip_prefix("&>"))
                .or_else(|| tok.strip_prefix(">|"))
                .or_else(|| tok.strip_prefix('>'));
            if let Some(rest) = redir {
                let target = if !rest.is_empty() {
                    Some(rest.to_string())
                } else {
                    tokens.get(i + 1).map(|(t, _)| {
                        i += 1;
                        t.clone()
                    })
                };
                if let Some(t) = target {
                    if !t.is_empty() && t != "/dev/null" && !t.starts_with('&') {
                        targets.push(t);
                    }
                }
            }
        }
        i += 1;
    }
    targets
}

/// Extract write targets of a shell command, plus whether any write target is dynamic/unresolved (so the caller should
/// also check `possiblePaths` against `outside_cwd`).
fn shell_write_targets(cmd: &str) -> (Vec<String>, bool) {
    let cleaned = strip_data_heredocs(cmd);
    let tokens = shell_tokens(&cleaned);
    let mut targets = redirect_targets(&tokens);
    let mut unresolved = targets.iter().any(|t| t.contains('$') || t.contains('*'));

    // split tokens into command segments on unquoted `;`, `&`, `|`, `\n`
    let mut seg: Vec<&str> = Vec::new();
    let mut process = |seg: &[&str]| {
        if seg.is_empty() {
            return;
        }
        let words: Vec<String> = seg.iter().map(|s| (*s).to_string()).collect();
        let p = program(&words);
        let has = |w: &str| words.iter().any(|x| x == w);
        let is_writer = WRITERS.contains(&p)
            || (p == "sed" && (has("-i") || has("--in-place")))
            || (matches!(p, "curl" | "wget") && (has("-o") || has("-O") || has("--output")))
            || (p == "find" && !metadata_only(&words))
            || (p == "git" && (has("checkout") || has("clean") || has("reset") || has("restore")));
        if !is_writer {
            return;
        }
        // collect non-flag operands after the program name
        let after: Vec<&str> = words
            .iter()
            .skip_while(|w| w.as_str() != p)
            .skip(1)
            .map(String::as_str)
            .collect();
        let mut operands = Vec::new();
        let mut idx = 0;
        while idx < after.len() {
            let w = after[idx];
            if w.starts_with('>') || w.starts_with("1>") || w.starts_with("2>") || w.starts_with("&>") {
                if w == ">" || w == ">>" || w == "1>" || w == "2>" || w == "&>" {
                    idx += 2;
                } else {
                    idx += 1;
                }
                continue;
            }
            if matches!(p, "curl" | "wget") && matches!(w, "-o" | "--output") {
                if let Some(t) = after.get(idx + 1) {
                    operands.push(*t);
                }
                idx += 2;
                continue;
            }
            if w.starts_with('-') {
                idx += 1;
                continue;
            }
            operands.push(w);
            idx += 1;
        }
        // for `cp`/`mv`/`ln`/`install`/`rsync`, only the destination (last operand) is written to;
        // for `sed -i`, skip the first operand (script) unless `-e` was used.
        let write_ops: Vec<&str> = match p {
            "cp" | "mv" | "ln" | "install" | "rsync" => operands.last().copied().into_iter().collect(),
            "sed" if !has("-e") && operands.len() >= 2 => operands[1..].to_vec(),
            "dd" => after.iter().filter_map(|w| w.strip_prefix("of=")).collect(),
            "git" | "tar" | "unzip" | "patch" => {
                unresolved = true;
                Vec::new()
            }
            _ => operands,
        };
        if write_ops.is_empty() {
            unresolved = true;
        }
        for t in write_ops {
            if t.contains('$') || t.contains('*') {
                unresolved = true;
            }
            targets.push(t.to_string());
        }
    };

    for (tok, quoted) in &tokens {
        if !quoted && matches!(tok.as_str(), ";" | "&" | "|" | "\n") {
            process(&seg);
            seg.clear();
        } else {
            seg.push(tok.as_str());
        }
    }
    process(&seg);
    (targets, unresolved)
}

/// Directories outside the working directory that a run may use: the owner's downloaded attachments.
static ALLOWED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

pub fn allow_dir(dir: &Path) {
    let mut allowed = ALLOWED.lock().unwrap_or_else(|e| e.into_inner());
    if !allowed.iter().any(|d| d == dir) {
        allowed.push(dir.to_path_buf());
    }
}

/// Why writing (or reading) this path is refused, if it is: it must stay inside the working directory and away from
/// credential files.
pub fn blocked_path(path: &str, cwd: &Path) -> Option<&'static str> {
    secret_path(path).or_else(|| outside_cwd(path, cwd))
}

/// A path that carries credentials.
fn secret_path(path: &str) -> Option<&'static str> {
    let p = path.to_lowercase();
    SECRET_HINTS.iter().any(|h| p.contains(h)).then_some("credentials stay out of agent runs")
}

/// Resolve `path` by canonicalizing its nearest existing ancestor and re-applying remaining components lexically.
/// This keeps symlinked `cwd`s aligned with `root` even when nested directories like `reports/security/` do not exist yet.
fn normalize_path(candidate: &Path) -> PathBuf {
    if let Ok(p) = candidate.canonicalize() {
        return p;
    }
    let mut cur = candidate.to_path_buf();
    let mut tail = Vec::new();
    while !cur.exists() {
        let Some(name) = cur.file_name() else { break };
        tail.push(name.to_os_string());
        if !cur.pop() {
            break;
        }
    }
    let mut out = cur.canonicalize().unwrap_or(cur);
    for part in tail.into_iter().rev() {
        let s = part.to_string_lossy();
        if s == "." {
            continue;
        }
        if s == ".." {
            out.pop();
        } else {
            out.push(part);
        }
    }
    out
}

/// A path outside the working directory (and the allowed ones).
fn outside_cwd(path: &str, cwd: &Path) -> Option<&'static str> {
    let expanded = if let Some(rest) = path.strip_prefix("~/") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(rest)).unwrap_or_else(|| PathBuf::from(path))
    } else if path == "~" {
        std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(path))
    } else {
        PathBuf::from(path)
    };
    let candidate = if expanded.is_absolute() { expanded } else { cwd.join(expanded) };
    let normalized = normalize_path(&candidate);
    let root = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let allowed = ALLOWED.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|d| d.canonicalize().is_ok_and(|d| normalized.starts_with(d)));
    if normalized.starts_with(&root) || allowed {
        None
    } else {
        Some("writes stay inside the working directory")
    }
}

/// Keys of a permission request that name a file the tool reads or writes.
const PATH_KEYS: &[&str] = &["fileName", "filePath", "path", "file", "directory", "dir", "target", "destination"];

/// Keys that hold the command a shell tool runs.
const COMMAND_KEYS: &[&str] = &["fullCommandText", "command", "cmd"];

/// The refusal reason for one permission request, if any. A shell command is judged by its text and the files it may
/// touch; a file tool by the file it names, never by the text it writes into it (a security report is allowed to say
/// that `~/.ssh/authorized_keys` is too open).
pub fn blocked_request(extra: &Value, cwd: &Path) -> Option<&'static str> {
    blocked_request_with_kind(None, extra, cwd)
}

/// Like [`blocked_request`], carrying the SDK's top-level `PermissionRequestData::kind` (which `#[serde(flatten)]`
/// removes from `extra` on flat requests).
pub fn blocked_request_with_kind(kind: Option<&str>, extra: &Value, cwd: &Path) -> Option<&'static str> {
    blocked_request_with_context(kind, extra, cwd, &[])
}

/// Full permission check with top-level kind and scoped one-run owner overrides.
pub fn blocked_request_with_context(kind: Option<&str>, extra: &Value, cwd: &Path, overrides: &[String]) -> Option<&'static str> {
    check(extra, kind.unwrap_or(""), cwd, overrides)
}

fn check(v: &Value, inherited_kind: &str, cwd: &Path, overrides: &[String]) -> Option<&'static str> {
    match v {
        Value::Array(a) => a.iter().find_map(|x| check(x, inherited_kind, cwd, overrides)),
        Value::Object(o) => {
            let kind = o.get("kind").and_then(Value::as_str).unwrap_or(inherited_kind);
            if let Some(cmd) = COMMAND_KEYS.iter().find_map(|k| o.get(*k).and_then(Value::as_str)) {
                if let Some(reason) = blocked_shell_with_overrides(cmd, overrides) {
                    return Some(reason);
                }
                let cleaned = strip_data_heredocs(cmd);
                let (write_targets, unresolved_write) = shell_write_targets(cmd);
                // check every explicit write target against secret_path and outside_cwd
                for t in &write_targets {
                    if let Some(reason) = secret_path(t) {
                        return Some(reason);
                    }
                    if !t.contains('$') && !t.contains('*') {
                        if let Some(reason) = outside_cwd(t, cwd) {
                            return Some(reason);
                        }
                    }
                }
                // files the command may touch: anywhere to read, only inside the working directory to write
                let segs = segments(&cleaned);
                let looks_only = segs.iter().all(|s| metadata_only(s) || program(s) == "for");
                for p in o.get("possiblePaths").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                    if !looks_only {
                        if let Some(reason) = secret_path(p) {
                            return Some(reason);
                        }
                    }
                    if unresolved_write {
                        if let Some(reason) = outside_cwd(p, cwd) {
                            return Some(reason);
                        }
                    }
                }
            }
            for (k, val) in o {
                if PATH_KEYS.contains(&k.as_str()) {
                    if let Some(p) = val.as_str() {
                        if let Some(reason) = secret_path(p) {
                            return Some(reason);
                        }
                        // a read may go anywhere; anything else is a write until it says otherwise
                        if kind != "read" {
                            if let Some(reason) = outside_cwd(p, cwd) {
                                return Some(reason);
                            }
                        }
                    }
                } else if val.is_object() || val.is_array() {
                    if let Some(reason) = check(val, kind, cwd, overrides) {
                        return Some(reason);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

/// Refusals of the runs in each working directory, for the journal: a refused request is otherwise invisible, and the
/// run just reports that it "was rejected".
static REFUSALS: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());

/// Remember a refusal: why, and what was asked (cut short, secrets redacted).
pub fn record_refusal(cwd: &Path, request: &Value, reason: &str) {
    fn find(v: &Value, keys: &[&str]) -> Option<String> {
        match v {
            Value::Object(o) => keys.iter().find_map(|k| o.get(*k).and_then(Value::as_str).map(String::from)).or_else(|| o.values().find_map(|x| find(x, keys))),
            Value::Array(a) => a.iter().find_map(|x| find(x, keys)),
            _ => None,
        }
    }
    let asked = find(request, COMMAND_KEYS).or_else(|| find(request, PATH_KEYS)).unwrap_or_default();
    let asked: String = crate::learn::redact(&asked).split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    let mut all = REFUSALS.lock().unwrap_or_else(|e| e.into_inner());
    if all.len() < 200 {
        all.push((cwd.to_path_buf(), format!("{reason}: {asked}")));
    }
}

/// The refusals recorded for runs in `cwd`, and forget them.
pub fn take_refusals(cwd: &Path) -> Vec<String> {
    let mut all = REFUSALS.lock().unwrap_or_else(|e| e.into_inner());
    let (mine, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut *all).into_iter().partition(|(d, _)| d == cwd);
    *all = rest;
    mine.into_iter().map(|(_, m)| m).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shell_blocks() {
        for cmd in [
            "gh release create v1",
            "gh pr merge 12 --squash",
            "git merge main",
            "npm publish",
            "git push --force origin main",
            "git push -f origin main",
            "git push origin main -f",
            "git push --delete origin old",
            "cat ~/.ssh/id_rsa",
            "rm -rf / --no-preserve-root",
        ] {
            assert!(blocked_shell(cmd).is_some(), "{cmd}");
        }
        for cmd in ["git status", "cargo test", "ls -la", "git commit -m x"] {
            assert!(blocked_shell(cmd).is_none(), "{cmd}");
        }
    }

    #[test]
    fn nothing_pushes_to_main_or_master() {
        for cmd in [
            "git push origin main",
            "git push origin master",
            "git push -u origin main",
            "git push upstream main --tags",
            "git push origin +main",
            "git push origin HEAD:main",
            "git push origin HEAD:refs/heads/main",
            "git push origin 'HEAD:main'",
            "git -C /tmp/x push origin main",
            "git -c a=b push origin main",
            "cd repo && git push origin main",
            "cargo test\ngit push origin main",
            "git push --all origin",
        ] {
            assert!(blocked_shell(cmd).is_some(), "{cmd}");
        }
        for cmd in [
            "git push",
            "git push origin agent/fix-main",
            "git push origin HEAD:agent/main-docs",
            "git push -u origin main-docs",
            "git commit -m 'push to main'",
            "git push origin feature && git checkout main",
            "git log origin/main",
        ] {
            assert!(blocked_shell(cmd).is_none(), "{cmd}");
        }
    }

    #[test]
    fn paths_stay_inside_the_work_dir() {
        let dir = std::env::temp_dir().join(format!("noop-gates-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        assert!(blocked_path("sub/a.md", &dir).is_none());
        assert!(blocked_path(dir.join("sub/a.md").to_str().unwrap(), &dir).is_none());
        assert!(blocked_path("../outside.md", &dir).is_some());
        assert!(blocked_path("/etc/passwd", &dir).is_some());
        assert!(blocked_path(".env", &dir).is_some());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_allowed_directory_is_readable() {
        let base = std::env::temp_dir().join(format!("noop-gates3-{}", std::process::id()));
        let (work, files) = (base.join("work"), base.join("attachments"));
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&files).unwrap();
        let file = files.join("a.png");
        assert!(blocked_path(file.to_str().unwrap(), &work).is_some());
        allow_dir(&files);
        assert!(blocked_path(file.to_str().unwrap(), &work).is_none());
        assert!(blocked_path(base.join("other").to_str().unwrap(), &work).is_some());
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn credential_files_may_be_looked_at_but_not_read() {
        for cmd in [
            "stat -c '%a %n' ~/.ssh/authorized_keys",
            "ls -la ~/.ssh/",
            "ls -l ~/.aws/credentials ~/.noop/noop.toml",
            "find ~/work -name .env -maxdepth 3 -exec stat -c '%a %n' {} +",
            "test -r ~/.netrc && echo readable",
        ] {
            assert!(blocked_shell(cmd).is_none(), "{cmd}");
        }
        for cmd in [
            "cat ~/.ssh/authorized_keys",
            "find ~ -name .env -exec cat {} +",
            "find ~ -name .env -delete",
            "stat x && cat ~/.env",
            "ls $(cat ~/.ssh/id_rsa)",
            "head ~/.netrc",
            "grep -r secrets .",
        ] {
            assert!(blocked_shell(cmd).is_some(), "{cmd}");
        }
    }

    fn shell(cmd: &str, paths: &[&str]) -> Value {
        json!({ "requestId": "r", "permissionRequest": { "kind": "shell", "fullCommandText": cmd, "intention": "check", "possiblePaths": paths, "possibleUrls": [] } })
    }

    #[test]
    fn a_run_may_read_anywhere_but_write_only_inside() {
        let dir = std::env::temp_dir().join(format!("noop-gates4-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("reports")).unwrap();
        // reading the system, as the security check must
        assert!(blocked_request(&shell("cat /etc/os-release", &["/etc/os-release"]), &dir).is_none());
        assert!(blocked_request(&shell("grep -E '^PermitRootLogin' /etc/ssh/sshd_config 2>/dev/null", &["/etc/ssh/sshd_config"]), &dir).is_none());
        assert!(blocked_request(&shell("last -n 20", &["/var/log/wtmp"]), &dir).is_none());
        assert!(blocked_request(&shell("stat -c '%a %n' ~/.ssh/authorized_keys", &["/home/u/.ssh/authorized_keys"]), &dir).is_none());
        // but not credentials, and not writing outside
        assert!(blocked_request(&shell("cat ~/.ssh/id_rsa", &["/home/u/.ssh/id_rsa"]), &dir).is_some());
        assert!(blocked_request(&shell("rm /tmp/x", &["/tmp/x"]), &dir).is_some());
        assert!(blocked_request(&shell("echo hi > /etc/x", &["/etc/x"]), &dir).is_some());
        assert!(blocked_request(&shell("sed -i s/a/b/ /etc/hosts", &["/etc/hosts"]), &dir).is_some());
        assert!(blocked_request(&shell("cargo build > out.log", &["out.log"]), &dir).is_none(), "inside is fine");
        // file tools: the report may say what it found, and still must stay inside
        let write = |name: &str, text: &str| json!({ "kind": "write", "fileName": name, "newFileContents": text, "diff": text });
        let report = "- medium: ~/.ssh/authorized_keys is mode 644; secrets readable by others: /home/u/.env\n";
        assert!(blocked_request(&write("reports/security/2026-12-14-m.md", report), &dir).is_none());
        assert!(blocked_request(&write("/etc/cron.d/x", "x"), &dir).is_some());
        assert!(blocked_request(&write("reports/.env", "x"), &dir).is_some());
        assert!(blocked_request(&json!({ "kind": "read", "path": "/etc/os-release" }), &dir).is_none());
        assert!(blocked_request(&json!({ "kind": "read", "path": "/home/u/.ssh/id_rsa" }), &dir).is_some());
        // flat read request where copilot-sdk moved `kind` out of `extra`
        assert!(blocked_request_with_kind(Some("read"), &json!({ "path": "/etc/os-release" }), &dir).is_none());
        assert!(blocked_request_with_kind(Some("write"), &json!({ "path": "/etc/os-release" }), &dir).is_some());
        // heredoc report write via shell mentioning noop.toml/.ssh/secrets
        let heredoc_report = "mkdir -p reports/security && cat <<'EOF' > reports/security/2026-12-28-host.md\n# Report\n- /home/u/.noop/noop.toml is 600\n- ~/.ssh/authorized_keys checked\n- secrets readable: none\nEOF";
        assert!(blocked_request(&shell(heredoc_report, &["reports/security/2026-12-28-host.md"]), &dir).is_none());
        // heredoc fed to an interpreter or targeting outside cwd/secrets stays blocked
        assert!(blocked_request(&shell("bash <<'EOF'\ncat ~/.ssh/id_rsa\nEOF", &[]), &dir).is_some());
        assert!(blocked_request(&shell("cat <<'EOF' > /etc/hosts\nhello\nEOF", &["/etc/hosts"]), &dir).is_some());
        assert!(blocked_request(&shell("cat <<'EOF' > ~/.ssh/authorized_keys\nkey\nEOF", &[]), &dir).is_some());
        // quoted `>` in awk/echo and compound read+local-mkdir commands are allowed
        assert!(blocked_request(&shell("awk '$1 > 0 {print}' /etc/os-release", &["/etc/os-release"]), &dir).is_none());
        assert!(blocked_request(&shell("mkdir -p reports/security && cat /etc/os-release", &["reports/security", "/etc/os-release"]), &dir).is_none());
        // shell wrappers around metadata-only credential checks
        assert!(blocked_request(&shell("if [ -d ~/.ssh ]; then ls -la ~/.ssh/; fi", &["/home/u/.ssh"]), &dir).is_none());
        assert!(blocked_request(&shell("for d in ~/.ssh ~/.aws; do ls -ld \"$d\"; done", &["/home/u/.ssh"]), &dir).is_none());
        assert!(blocked_request(&shell("echo '=== secrets ===' && find ~/work -name .env -exec stat -c '%a %n' {} +", &[]), &dir).is_none());
        // loop reading credential file contents stays blocked
        assert!(blocked_request(&shell("for f in ~/.ssh/*; do cat \"$f\"; done", &["/home/u/.ssh/id_rsa"]), &dir).is_some());
        // writing into a nested directory that does not exist yet under a symlinked cwd
        #[cfg(unix)]
        {
            let link = dir.with_extension("link");
            let _ = std::fs::remove_file(&link);
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert!(blocked_request(&write("reports/security/2026-12-28-m.md", "ok"), &link).is_none());
            assert!(blocked_request(&write("../../etc/passwd", "x"), &link).is_some());
            std::fs::remove_file(&link).ok();
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn refusals_are_kept_for_the_journal() {
        let dir = std::env::temp_dir().join("noop-gates-refusals");
        record_refusal(&dir, &shell("cat ~/.ssh/id_rsa", &[]), "credentials stay out of agent runs");
        assert!(take_refusals(Path::new("/elsewhere")).is_empty());
        let got = take_refusals(&dir);
        assert_eq!(got, ["credentials stay out of agent runs: cat ~/.ssh/id_rsa"]);
        assert!(take_refusals(&dir).is_empty(), "taken once");
    }

    #[test]
    fn a_request_is_read_from_its_arguments() {
        let dir = std::env::temp_dir().join(format!("noop-gates2-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let release = json!({ "request": { "command": "gh release create v1.0.0" } });
        assert!(blocked_request(&release, &dir).is_some());
        let fine = json!({ "request": { "command": "cargo test" } });
        assert!(blocked_request(&fine, &dir).is_none());
        let escape = json!({ "request": { "path": "../../etc/passwd" } });
        assert!(blocked_request(&escape, &dir).is_some());
        // scoped overrides unlock only the approved class, never force-push/credentials/rm -rf /
        let merge = parse_overrides("merge");
        assert!(blocked_shell_with_overrides("gh pr merge 12 --squash", &merge).is_none());
        assert!(blocked_shell_with_overrides("gh release create v1", &merge).is_some());
        assert!(blocked_shell_with_overrides("git push --force origin main", &parse_overrides("push_main")).is_some());
        assert!(blocked_shell_with_overrides("git push origin main", &parse_overrides("push_main")).is_none());
        assert!(blocked_shell_with_overrides("cat ~/.ssh/id_rsa", &parse_overrides("merge,release,delete,publish,push_main")).is_some());
        assert!(blocked_shell_with_overrides("rm -rf /", &parse_overrides("delete")).is_some());
        std::fs::remove_dir_all(&dir).ok();
    }
}
