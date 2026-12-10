//! The starting files of a fleet: member profiles, the owner's memory and the policies, seeded into the shared files on
//! `noop init` and by `noop seed`. Only files that do not exist yet are written, so nothing the owner or the apprentice
//! has evolved is overwritten. Ported from `seedTemplates` in upstream src/setup.ts; the templates are upstream's,
//! rewritten for this agent (GitHub Copilot, one task at a time). Upstream's architect, which edits the TypeScript
//! code, and chief-of-staff, whose idle menu routine is not ported, are left out; `ops-watcher` runs the built-in
//! security check.

use std::path::Path;

pub const TEMPLATES: &[(&str, &str)] = &[
    ("agents/apprentice/profile.md", include_str!("../templates/agents/apprentice/profile.md")),
    ("agents/lead/profile.md", include_str!("../templates/agents/lead/profile.md")),
    ("agents/ops-watcher/profile.md", include_str!("../templates/agents/ops-watcher/profile.md")),
    ("agents/reporter/profile.md", include_str!("../templates/agents/reporter/profile.md")),
    ("memory/experiments.md", include_str!("../templates/memory/experiments.md")),
    ("memory/focus.md", include_str!("../templates/memory/focus.md")),
    ("memory/lessons.md", include_str!("../templates/memory/lessons.md")),
    ("memory/owner.md", include_str!("../templates/memory/owner.md")),
    ("memory/principles.md", include_str!("../templates/memory/principles.md")),
    ("memory/projects.md", include_str!("../templates/memory/projects.md")),
    ("memory/review-evals.md", include_str!("../templates/memory/review-evals.md")),
    ("memory/taste.md", include_str!("../templates/memory/taste.md")),
    ("policies/autonomy.md", include_str!("../templates/policies/autonomy.md")),
    ("policies/experiments.md", include_str!("../templates/policies/experiments.md")),
    ("policies/orchestration.md", include_str!("../templates/policies/orchestration.md")),
    ("policies/review.md", include_str!("../templates/policies/review.md")),
    ("policies/verification.md", include_str!("../templates/policies/verification.md")),
];

/// Write every template missing from the mirror; returns the paths written.
pub fn seed(mirror: &Path) -> Result<Vec<String>, String> {
    let mut written = Vec::new();
    for (rel, text) in TEMPLATES {
        let p = mirror.join(rel);
        if p.exists() {
            continue;
        }
        if let Some(dir) = p.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        std::fs::write(&p, text).map_err(|e| format!("{}: {e}", p.display()))?;
        written.push(rel.to_string());
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_only_missing_files() {
        let d = std::env::temp_dir().join(format!("noop-seed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("memory")).unwrap();
        std::fs::write(d.join("memory/taste.md"), "mine").unwrap();
        let w = seed(&d).unwrap();
        assert_eq!(w.len(), TEMPLATES.len() - 1);
        assert!(!w.contains(&"memory/taste.md".to_string()));
        assert_eq!(std::fs::read_to_string(d.join("memory/taste.md")).unwrap(), "mine", "never overwritten");
        assert!(d.join("agents/lead/profile.md").is_file());
        assert!(d.join("agents/ops-watcher/profile.md").is_file(), "the security check's agent");
        assert!(seed(&d).unwrap().is_empty(), "a second run writes nothing");
        for (rel, text) in TEMPLATES {
            assert!(!text.contains("Claude Code subagents") && !text.contains("bun test"), "{rel} still describes the TypeScript client");
        }
        std::fs::remove_dir_all(&d).ok();
    }
}
