//! Telling the fleet this machine is alive, so the app can list it.
//!
//! The dashboard is whatever the last machine sent to `PUT /api/host/state`; without that the app shows no machines at
//! all, even while chat replies arrive. Fields are the subset the app reads: the hosts list, the task counts and views
//! (running, still open, newest finished), and the open decision cards. The TypeScript client also sent channel
//! revisions and per-task step logs; those are not built here yet, so a task's page shows its title and state but no
//! step history.

use serde_json::json;

use crate::work::read_doc;
use crate::Ctx;

fn count(ctx: &Ctx, kind: &str) -> usize {
    std::fs::read_dir(ctx.mirror().join("tasks").join(kind))
        .map(|rd| rd.flatten().filter(|e| e.path().is_file()).count())
        .unwrap_or(0)
}

/// A task as the app renders it: the fields it reads, not the whole document.
fn view(kind: &str, path: &std::path::Path) -> Option<serde_json::Value> {
    let doc = read_doc(path).ok()?;
    let get = |k: &str| doc.meta.get(k).cloned().unwrap_or_default();
    let id = doc
        .meta
        .get("id")
        .cloned()
        .or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string()))?;
    let mut row = json!({
        "id": id,
        "title": get("title"),
        "state": kind,
        "agent": get("agent"),
        "priority": if get("priority").is_empty() { "normal".to_string() } else { get("priority") },
        "source": get("source"),
        "host": get("claimed_by"),
        "created": get("created"),
        "failures": get("failures"),
        "blocked_on": get("blocked_on"),
    });
    if kind == "active" {
        if let Some(step) = crate::machine::step_of(&id) {
            row["step"] = json!(step);
        }
    }
    Some(row)
}

/// Tasks in a folder, newest first by id.
fn views(ctx: &Ctx, kind: &str) -> Vec<serde_json::Value> {
    let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks").join(kind)) else { return Vec::new() };
    let mut out: Vec<serde_json::Value> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("md"))
        .filter_map(|p| view(kind, &p))
        .collect();
    out.sort_by(|a, b| b["id"].as_str().unwrap_or("").cmp(a["id"].as_str().unwrap_or("")));
    out
}

/// Changes whenever a channel file does, so the app knows to fetch the channel list again.
pub fn channels_revision(ctx: &Ctx) -> String {
    let mut files = Vec::new();
    crate::walk_files(&ctx.mirror().join("channels"), &mut files);
    if files.is_empty() {
        return String::new();
    }
    files.sort();
    let mut all = Vec::new();
    for f in files {
        all.extend_from_slice(f.as_bytes());
        all.push(0);
        all.extend(std::fs::read(ctx.mirror().join("channels").join(&f)).unwrap_or_default());
        all.push(0);
    }
    crate::sha256hex(&all)[..16].to_string()
}

/// One minute of load per core, or 0 when it cannot be read.
fn load_ratio() -> f64 {
    let load = std::fs::read_to_string("/proc/loadavg")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
        .unwrap_or(0.0);
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64;
    (load / cores.max(1.0) * 100.0).round() / 100.0
}

/// `[fleet] primary` names the primary machine; with none named, this machine is it (only the primary serves the API).
pub fn is_primary(ctx: &Ctx, host: &str) -> bool {
    match crate::routines::primary_host(ctx) {
        Some(p) => p == host,
        None => true,
    }
}

/// The status object the app renders.
pub fn status(ctx: &Ctx, host: &str, busy: usize) -> serde_json::Value {
    let decisions: Vec<serde_json::Value> = crate::decisions::open(ctx)
        .into_iter()
        .map(|c| {
            let kind = if c.id.starts_with("P-") || c.meta.get("kind").map(String::as_str) == Some("proposals") {
                "proposals"
            } else {
                "decision"
            };
            json!({
                "id": c.id,
                "kind": kind,
                "question": c.question,
                "held": c.meta.get("held").map(|h| h == "true").unwrap_or(false),
                "task": c.task,
            })
        })
        .collect();
    let open = {
        let mut v = views(ctx, "inbox");
        v.extend(views(ctx, "waiting"));
        v.extend(views(ctx, "blocked"));
        v.truncate(12);
        v
    };
    let done = {
        let mut v = views(ctx, "done");
        v.truncate(6);
        v
    };
    let active = views(ctx, "active");
    let recent = {
        let mut v = active.clone();
        v.extend(open);
        v.extend(done);
        v
    };
    json!({
        "tasks": {
            "proposed": count(ctx, "proposed"),
            "inbox": count(ctx, "inbox"),
            "active": count(ctx, "active"),
            "waiting": count(ctx, "waiting"),
            "blocked": count(ctx, "blocked"),
            "failed": count(ctx, "failed"),
            "done": count(ctx, "done"),
        },
        // what the app lists: the tasks being run now, then everything still open and the newest finished
        "active": active,
        "recent": recent,
        "decisions": decisions,
        "channels_revision": channels_revision(ctx),
        "hosts": [{
            "host": host,
            "caps": crate::machine::caps(ctx, host),
            "worker_disabled": crate::machine::worker_disabled(ctx).then_some(true),
            "os": crate::machine::os(),
            "arch": crate::machine::arch(),
            "clis": ["copilot"],
            "running": crate::machine::running(ctx, host),
            // the app shows this as the version the machine runs
            "rev": env!("CARGO_PKG_VERSION"),
            "update": crate::remote_update::report(ctx),
            "online": true,
            "busy": busy,
            // the app marks the primary machine wherever it lists machines
            "primary": is_primary(ctx, host),
            "last_seen": crate::work::today(),
            "code": env!("CARGO_PKG_VERSION"),
            "stats": { "loadRatio": load_ratio() },
        }],
    })
}

/// The keys of config.toml the app reads and sets from its settings page (upstream server.ts SETTABLE).
const SETTABLE: [&str; 13] =
    ["clis", "autonomy", "routines", "host", "idle", "judge", "resources", "notify_prefs", "commands", "media_days", "mcp_servers", "fleet", "github"];

/// An agent's title and one-line description from the `# Title — about` heading of its profile.md.
fn agent_role(ctx: &Ctx, id: &str) -> (Option<String>, Option<String>) {
    let text = std::fs::read_to_string(ctx.mirror().join("agents").join(id).join("profile.md")).unwrap_or_default();
    let Some(head) = text.lines().find_map(|l| l.strip_prefix("# ")) else { return (None, None) };
    let (title, about) = match head.split_once(" — ").or_else(|| head.split_once(" - ")) {
        Some((t, a)) => (t.trim(), Some(a.trim().to_string())),
        None => (head.trim(), None),
    };
    (Some(title.to_string()).filter(|t| !t.is_empty()), about.filter(|a| !a.is_empty()))
}

/// What the app's settings page shows (GET /api/settings), in upstream's shape: `current` holds the settable parts of
/// config.toml, `effective` the agents, autonomy and every routine (the built-ins too) as they apply now. The server
/// only relays it; without it the page had no `effective.agents` and stayed on "Loading…".
pub fn settings_view(ctx: &Ctx) -> serde_json::Value {
    let doc: toml::Value = std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse().ok())
        .unwrap_or_else(|| toml::Value::Table(Default::default()));
    let mut current = serde_json::Map::new();
    for k in SETTABLE {
        if let Some(v) = doc.get(k).and_then(|v| serde_json::to_value(v).ok()) {
            current.insert(k.to_string(), v);
        }
    }
    let level = doc.get("autonomy").and_then(|a| a.get("level")).and_then(|v| v.as_str()).unwrap_or("onboarding").to_string();
    let mut ids: Vec<String> = std::fs::read_dir(ctx.mirror().join("agents"))
        .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).filter_map(|e| e.file_name().to_str().map(String::from)).collect())
        .unwrap_or_default();
    ids.sort();
    let agents: Vec<_> = ids
        .iter()
        .map(|id| {
            let (title, about) = agent_role(ctx, id);
            let autonomy = doc
                .get("autonomy")
                .and_then(|a| a.get("agents"))
                .and_then(|a| a.get(id))
                .and_then(|v| v.as_str())
                .unwrap_or(&level)
                .to_string();
            json!({ "id": id, "title": title, "about": about, "clis": ["copilot"], "autonomy": autonomy })
        })
        .collect();
    let routines: Vec<_> = crate::routines::read_routines(ctx)
        .into_iter()
        .filter(|r| !r.name.is_empty())
        .map(|r| {
            json!({
                "name": r.name,
                "desc": r.title,
                "every": r.every,
                "agent": if r.agent.is_empty() { "lead".to_string() } else { r.agent },
                "enabled": r.enabled,
            })
        })
        .collect();
    let max_parallel = doc.get("host").and_then(|h| h.get("max_parallel")).and_then(|v| v.as_integer());
    let gh_repos = crate::prs::configured_pr_repos(ctx);
    let gh_merge = crate::prs::default_merge_method(ctx);
    json!({
        "current": current,
        "effective": {
            "agents": agents,
            "autonomy": level,
            "routines": routines,
            "max_parallel": max_parallel,
            "github": { "repos": gh_repos, "default_merge_method": gh_merge },
        },
        // this agent runs GitHub Copilot only
        "options": { "clis": [["copilot"]], "autonomy": ["onboarding", "assisted", "autonomous"] },
    })
}

/// Send it. The answer carries the owner's pending "update all machines" request, if there is one. Errors are returned
/// so the caller can journal them; the loop keeps going either way.
pub async fn push(ctx: &Ctx, host: &str, busy: usize) -> Result<Option<String>, String> {
    let body = json!({ "status": status(ctx, host, busy), "settings": settings_view(ctx) });
    let (code, answer) = ctx.call("PUT", "/api/host/state", Some(body)).await?;
    if code == 200 {
        Ok(answer.get("update").and_then(|v| v.as_str()).map(String::from))
    } else {
        Err(format!("host state: server answered {code}"))
    }
}

/// Tasks this machine is running, for the app's busy count.
pub fn busy_count(ctx: &Ctx, host: &str) -> usize {
    let Ok(rd) = std::fs::read_dir(ctx.mirror().join("tasks/active")) else { return 0 };
    rd.flatten()
        .filter(|e| e.path().is_file())
        .filter(|e| read_doc(&e.path()).ok().and_then(|d| d.meta.get("claimed_by").cloned()).as_deref() == Some(host))
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_view_has_what_the_app_reads() {
        let d = std::env::temp_dir().join(format!("noop-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let c = Ctx::new("http://x", "k", &d);
        let m = c.mirror();
        std::fs::create_dir_all(m.join("agents/lead")).unwrap();
        std::fs::create_dir_all(m.join("agents/reporter")).unwrap();
        std::fs::write(m.join("agents/lead/profile.md"), "# Lead — runs the fleet\n\nbody\n").unwrap();
        std::fs::write(
            m.join("config.toml"),
            "[agent]\nmodel = \"x\"\n\n[autonomy]\nlevel = \"assisted\"\n\n[[routine]]\nname = \"daily-digest\"\nevery = \"daily 08:00\"\nagent = \"reporter\"\ntitle = \"Daily digest\"\n\n[routines.daily-digest]\nevery = \"weekdays 07:30\"\n\n[routines.security-check]\nenabled = false\n",
        )
        .unwrap();
        let v = settings_view(&c);
        // the page maps over these: missing arrays left it on "Loading…"
        let agents = v["effective"]["agents"].as_array().unwrap();
        assert_eq!(agents.len(), 2);
        assert_eq!(agents[0]["id"], "lead");
        assert_eq!(agents[0]["title"], "Lead");
        assert_eq!(agents[0]["about"], "runs the fleet");
        assert_eq!(agents[0]["autonomy"], "assisted");
        assert_eq!(agents[1]["title"], serde_json::Value::Null);
        let routines = v["effective"]["routines"].as_array().unwrap();
        let by = |n: &str| routines.iter().find(|r| r["name"] == n).cloned().unwrap();
        assert_eq!(by("daily-digest")["every"], "weekdays 07:30", "the app's tweak applies");
        assert_eq!(by("daily-digest")["agent"], "reporter");
        assert_eq!(by("security-check")["enabled"], false, "a built-in turned off");
        assert_eq!(by("usage-report")["enabled"], true);
        assert_eq!(v["effective"]["autonomy"], "assisted");
        assert!(v["effective"]["max_parallel"].is_null());
        assert_eq!(v["current"]["routines"]["security-check"]["enabled"], false);
        assert!(v["current"].get("agent").is_none(), "only settable keys");
        assert!(v["current"].get("routine").is_none());
        assert_eq!(v["options"]["clis"], serde_json::json!([["copilot"]]));
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn channels_revision_follows_the_channel_files() {
        let d = std::env::temp_dir().join(format!("noop-chanrev-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let c = Ctx::new("http://x", "k", &d);
        assert_eq!(channels_revision(&c), "");
        std::fs::create_dir_all(c.mirror().join("channels")).unwrap();
        std::fs::write(c.mirror().join("channels/web.md"), "---\nname: Web\n---\n").unwrap();
        let a = channels_revision(&c);
        assert_eq!(a.len(), 16);
        assert_eq!(channels_revision(&c), a, "stable while nothing changes");
        std::fs::write(c.mirror().join("channels/web.md"), "---\nname: Website\n---\n").unwrap();
        assert_ne!(channels_revision(&c), a);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_status_carries_the_host_and_the_counts() {
        let home = std::env::temp_dir().join(format!("noop-beat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        for d in ["inbox", "done", "active"] {
            std::fs::create_dir_all(home.join("data/tasks").join(d)).unwrap();
        }
        let ctx = Ctx::new("http://x", "k", &home);
        std::fs::write(home.join("data/tasks/inbox/T-0001.md"), "---\nid: T-0001\ntitle: fix the build\nagent: lead\n---\nx").unwrap();
        std::fs::write(home.join("data/tasks/done/T-0002.md"), "---\nid: T-0002\ntitle: earlier work\n---\ny").unwrap();
        let s = status(&ctx, "host-a", 0);
        assert_eq!(s["tasks"]["inbox"], 1);
        assert_eq!(s["tasks"]["done"], 1);
        assert_eq!(s["hosts"][0]["host"], "host-a");
        assert_eq!(s["hosts"][0]["online"], true);
        assert!(s["decisions"].as_array().unwrap().is_empty());
        // the app lists tasks, not just numbers
        let recent = s["recent"].as_array().unwrap();
        let ids: Vec<&str> = recent.iter().filter_map(|t| t["id"].as_str()).collect();
        assert!(ids.contains(&"T-0001"), "queued task listed: {ids:?}");
        assert!(ids.contains(&"T-0002"), "finished task listed: {ids:?}");
        let first = recent.iter().find(|t| t["id"] == "T-0001").unwrap();
        assert_eq!(first["title"], "fix the build");
        assert_eq!(first["state"], "inbox");
        assert!(s["active"].as_array().unwrap().is_empty());
        std::fs::remove_dir_all(home).ok();
    }
}
