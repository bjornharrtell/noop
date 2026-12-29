//! Channels on the agent side (`channels/<slug>.md`), ported from `backend/src/channels.ts`.
//!
//! Each channel is a work topic with front matter (`name`, `goal`, `status`, `created`). Owners edit a channel's goal
//! or archive/unarchive it from the app (`POST /api/channels` -> inbox `{"type": "channel", ...}`).

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::work::{chrono_like_now, read_doc, write_doc};
use crate::Ctx;

/// Valid channel slug: lowercase letters, digits, hyphens, 1..=60 chars.
pub fn valid_slug(s: &str) -> bool {
    (1..=60).contains(&s.len())
        && s.bytes().next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Convert a human channel name into a valid slug.
pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for c in name.trim().to_ascii_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out.truncate(60);
    if out.is_empty() { "channel".into() } else { out }
}

fn path_of(ctx: &Ctx, slug: &str) -> PathBuf {
    ctx.mirror().join("channels").join(format!("{slug}.md"))
}

/// Create `channels/<slug>.md` if it does not exist yet. Returns the slug.
pub fn create(ctx: &Ctx, name: &str, goal: &str) -> Result<String, String> {
    let slug = slugify(name);
    let path = path_of(ctx, &slug);
    if !path.is_file() {
        let mut meta = BTreeMap::new();
        meta.insert("name".into(), name.trim().chars().take(60).collect());
        meta.insert("goal".into(), goal.trim().chars().take(500).collect());
        meta.insert("status".into(), "active".into());
        meta.insert("created".into(), chrono_like_now());
        write_doc(&path, &meta, "")?;
    }
    Ok(slug)
}

/// Update an existing channel's goal, name, or archived state. Returns `Ok(true)` if the file changed.
pub fn update(ctx: &Ctx, slug: &str, goal: Option<&str>, archived: Option<bool>, name: Option<&str>) -> Result<bool, String> {
    if !valid_slug(slug) {
        return Ok(false);
    }
    let path = path_of(ctx, slug);
    if !path.is_file() {
        return Ok(false);
    }
    let doc = read_doc(&path)?;
    let mut meta = doc.meta.clone();
    let mut changed = false;
    if let Some(g) = goal {
        let g: String = g.trim().chars().take(500).collect();
        if meta.get("goal").map(String::as_str) != Some(g.as_str()) {
            meta.insert("goal".into(), g);
            changed = true;
        }
    }
    if let Some(n) = name.map(str::trim).filter(|n| !n.is_empty()) {
        let n: String = n.chars().take(60).collect();
        if meta.get("name").map(String::as_str) != Some(n.as_str()) {
            meta.insert("name".into(), n);
            changed = true;
        }
    }
    if let Some(arch) = archived {
        let want = if arch { "archived" } else { "active" };
        if meta.get("status").map(String::as_str) != Some(want) {
            meta.insert("status".into(), want.into());
            if arch {
                meta.insert("archived".into(), chrono_like_now());
            } else {
                meta.remove("archived");
            }
            changed = true;
        }
    }
    if changed {
        write_doc(&path, &meta, &doc.body)?;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_updates_and_archives_channels() {
        let d = std::env::temp_dir().join(format!("noop-channels-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = Ctx::new("http://x", "k", &d);
        let slug = create(&ctx, "Release Ops", "Coordinate releases").unwrap();
        assert_eq!(slug, "release-ops");
        assert!(update(&ctx, &slug, Some("Ship weekly"), Some(true), None).unwrap());
        let doc = read_doc(&path_of(&ctx, &slug)).unwrap();
        assert_eq!(doc.meta.get("goal").map(String::as_str), Some("Ship weekly"));
        assert_eq!(doc.meta.get("status").map(String::as_str), Some("archived"));
        assert!(doc.meta.contains_key("archived"));
        assert!(update(&ctx, &slug, None, Some(false), Some("Releases")).unwrap());
        let doc = read_doc(&path_of(&ctx, &slug)).unwrap();
        assert_eq!(doc.meta.get("status").map(String::as_str), Some("active"));
        assert_eq!(doc.meta.get("name").map(String::as_str), Some("Releases"));
        assert!(!doc.meta.contains_key("archived"));
        assert!(!update(&ctx, "missing", Some("x"), None, None).unwrap());
        let _ = std::fs::remove_dir_all(&d);
    }
}
