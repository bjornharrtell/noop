//! What this machine is and can do: the capabilities a task's `requires` is matched against, and what the app shows on
//! the machine's page. Ported from `hostCaps`, `capOk` and `matches` in upstream src/core.ts.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use crate::Ctx;

pub fn os() -> &'static str {
    match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    }
}

pub fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        a => a,
    }
}

fn on_path(program: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(program).is_file()))
}

/// `os:`, `host:`, `arch:`, the tools found on PATH (`cli:`), then the owner's tags: `[host] caps` and
/// `[fleet.host_tags] <host>` in config.toml, where `-tag` hides one.
pub fn caps(ctx: &Ctx, host: &str) -> Vec<String> {
    let config: toml::Value = std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse().ok())
        .unwrap_or_else(|| toml::Value::Table(Default::default()));
    let strings = |v: Option<&toml::Value>| -> Vec<String> {
        v.and_then(|v| v.as_array()).into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect()
    };
    let owner = strings(config.get("fleet").and_then(|f| f.get("host_tags")).and_then(|t| t.get(host)));
    let mut out = vec![format!("os:{}", os()), format!("host:{host}"), format!("arch:{}", arch())];
    out.extend(["copilot", "gh", "cargo", "bun", "node"].iter().filter(|c| on_path(c)).map(|c| format!("cli:{c}")));
    out.extend(strings(config.get("host").and_then(|h| h.get("caps"))));
    out.extend(owner.iter().filter(|t| !t.starts_with('-')).cloned());
    let hidden: Vec<&str> = owner.iter().filter_map(|t| t.strip_prefix('-')).collect();
    let mut seen = std::collections::HashSet::new();
    out.retain(|c| !hidden.contains(&c.as_str()) && seen.insert(c.clone()));
    out
}

/// May a machine with `caps` named `host` run a task with this front matter? Every comma-separated requirement must be
/// met; `a|b` means either. A `host:` pin names one machine.
pub fn can_run(meta: &BTreeMap<String, String>, host: &str, caps: &[String]) -> bool {
    let pin = meta.get("host").map(String::as_str).unwrap_or("");
    if !(pin.is_empty() || pin == "any" || pin == host) {
        return false;
    }
    meta.get("requires")
        .map(String::as_str)
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .all(|r| r.split('|').any(|alt| caps.iter().any(|c| c == alt.trim())))
}

/// `[host] max_parallel`: maximum concurrent tasks this machine runs (default `1`, `0` = coordinator-only).
pub fn max_parallel(ctx: &Ctx) -> usize {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .and_then(|d| d.get("host")?.get("max_parallel")?.as_integer())
        .map(|n| n.clamp(0, 16) as usize)
        .unwrap_or(1)
}

/// `[host] max_parallel = 0`: this machine keeps answering, scheduling and judging but takes no tasks.
pub fn worker_disabled(ctx: &Ctx) -> bool {
    max_parallel(ctx) == 0
}

static LIVE_STEPS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// Record the current tool/step a running task is executing, shown on the machine & task views.
pub fn set_step(task_id: &str, step: impl Into<String>) {
    if task_id.is_empty() {
        return;
    }
    let s: String = step.into().split_whitespace().collect::<Vec<_>>().join(" ").chars().take(100).collect();
    if let Ok(mut map) = LIVE_STEPS.lock() {
        map.insert(task_id.to_string(), s);
    }
}

/// Clear a task's live step once its run ends.
pub fn clear_step(task_id: &str) {
    if let Ok(mut map) = LIVE_STEPS.lock() {
        map.remove(task_id);
    }
}

/// Current live step of a running task, if any.
pub fn step_of(task_id: &str) -> Option<String> {
    LIVE_STEPS.lock().ok()?.get(task_id).cloned()
}

/// The tasks this machine is running now.
pub fn running(ctx: &Ctx, host: &str) -> Vec<Value> {
    let mut out: Vec<Value> = std::fs::read_dir(ctx.mirror().join("tasks/active"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| crate::work::read_doc(&e.path()).ok())
        .filter(|d| d.meta.get("claimed_by").map(String::as_str) == Some(host))
        .map(|d| {
            let get = |k: &str| d.meta.get(k).cloned().unwrap_or_default();
            let id = get("id");
            let agent = Some(get("agent")).filter(|a| !a.is_empty()).unwrap_or_else(|| "lead".into());
            let mut row = json!({ "id": id, "title": get("title"), "agent": agent, "started": get("started") });
            if let Some(step) = step_of(&id) {
                row["step"] = json!(step);
            }
            row
        })
        .collect();
    out.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requirements_and_pins_pick_the_machine() {
        let caps: Vec<String> = ["os:linux", "cli:cargo", "android"].iter().map(|s| s.to_string()).collect();
        let meta = |k: &str, v: &str| BTreeMap::from([(k.to_string(), v.to_string())]);
        assert!(can_run(&BTreeMap::new(), "a", &caps));
        assert!(can_run(&meta("requires", "os:linux, android"), "a", &caps));
        assert!(can_run(&meta("requires", "cli:bun|cli:cargo"), "a", &caps));
        assert!(!can_run(&meta("requires", "os:macos"), "a", &caps));
        assert!(can_run(&meta("host", "a"), "a", &caps));
        assert!(!can_run(&meta("host", "b"), "a", &caps));
    }

    #[test]
    fn owner_tags_add_and_hide() {
        let d = std::env::temp_dir().join(format!("noop-caps-{}", std::process::id()));
        let c = Ctx::new("http://x", "k", &d);
        std::fs::create_dir_all(c.mirror()).unwrap();
        std::fs::write(c.mirror().join("config.toml"), "[host]\ncaps = [\"gpu\"]\n[fleet.host_tags]\nbox = [\"android\", \"-gpu\"]\n").unwrap();
        let got = caps(&c, "box");
        assert!(got.contains(&"host:box".to_string()) && got.contains(&"android".to_string()), "{got:?}");
        assert!(!got.contains(&"gpu".to_string()));
        std::fs::remove_dir_all(&d).ok();
    }
}
