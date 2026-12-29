//! "Update all machines" in the app. The server hands the request to every machine in the answer to its report; each
//! updates itself and reports how far it got.
//!
//! The service runs as the owner's user and the binary belongs to root, so the update itself is done by a root unit
//! that `noop install-service` sets up (`noop-update.path`): writing the request file starts `noop self-update`, which
//! only ever installs the newest checked release, and restarts the service.

use serde_json::{json, Value};

use crate::Ctx;

/// Written by the service, watched by the root unit.
pub const REQUEST_FILE: &str = "update/request";
pub const HELPER_UNIT: &str = "/etc/systemd/system/noop-update.path";
const GIVE_UP_MS: i64 = 10 * 60_000;
/// Never trigger two automatic updates within an hour, so a broken helper or release cannot restart-loop.
const AUTO_COOLDOWN_MS: i64 = 60 * 60_000;

/// `[update] check_minutes` in `config.toml` (default 30, as upstream). `0` or `[update] auto = false` turns it off.
pub fn check_interval_ms(ctx: &Ctx) -> Option<i64> {
    let doc = std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok());
    let tbl = doc.as_ref().and_then(|d| d.get("update"));
    if tbl.and_then(|u| u.get("auto")).and_then(|v| v.as_bool()) == Some(false) {
        return None;
    }
    let mins = tbl.and_then(|u| u.get("check_minutes")).and_then(|v| v.as_integer()).unwrap_or(30);
    (mins > 0).then_some(mins.clamp(5, 24 * 60) * 60_000)
}

/// Mark a prior in-flight update done once the process is running the new version.
pub fn settle_after_restart(ctx: &Ctx, current: &str) {
    if let Some(prev) = report(ctx) {
        let state = prev["state"].as_str().unwrap_or("");
        let from = prev["from"].as_str().unwrap_or("");
        let at = prev["at"].as_str().unwrap_or("");
        let since = prev["since"].as_i64().unwrap_or(0);
        if matches!(state, "updating" | "restarting") && !from.is_empty() && from != current && !at.is_empty() {
            record(ctx, at, "done", current, from, since);
        }
    }
}

/// Periodic auto-update check (mirrors upstream `[update] check_minutes`): runs only when idle, at most once per
/// `check_interval_ms`, and never triggers again within `AUTO_COOLDOWN_MS` of a prior automatic attempt.
/// Updates `last_check_ms` whenever a check runs.
pub async fn maybe_auto<F>(
    ctx: &Ctx,
    host: &str,
    busy: usize,
    current: &str,
    now_ms: i64,
    last_check_ms: &mut i64,
    latest: F,
) -> Next
where
    F: std::future::Future<Output = Result<String, String>>,
{
    settle_after_restart(ctx, current);
    let Some(interval) = check_interval_ms(ctx) else { return Next::Carry };
    if busy > 0 || (*last_check_ms > 0 && now_ms - *last_check_ms < interval) {
        return Next::Carry;
    }
    // cooldown since the last automatic update trigger/attempt
    if let Some(prev) = report(ctx) {
        let at = prev["at"].as_str().unwrap_or("");
        let since = prev["since"].as_i64().unwrap_or(0);
        let state = prev["state"].as_str().unwrap_or("");
        if at.starts_with("auto:") && state != "current" && now_ms - since < AUTO_COOLDOWN_MS {
            return Next::Carry;
        }
    }
    *last_check_ms = now_ms;
    let ver = match latest.await {
        Ok(v) => v,
        Err(_) => return Next::Carry,
    };
    if !crate::update::newer(&ver, current) {
        return Next::Carry;
    }
    let tag = format!("auto:{ver}:{now_ms}");
    crate::work::journal(ctx, host, &format!("⬆️ auto-update {current} → {ver}"));
    let _ = crate::commit(ctx, &format!("[{host}] auto-update {current} → {ver}")).await;
    handle(ctx, &tag, busy, current, now_ms, async move { Ok(ver) }).await
}

fn state_path(ctx: &Ctx) -> std::path::PathBuf {
    ctx.home.join("update/state.json")
}

/// What this machine last said about an update request, for its report.
pub fn report(ctx: &Ctx) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(state_path(ctx)).ok()?).ok()
}

fn record(ctx: &Ctx, at: &str, state: &str, detail: &str, from: &str, since: i64) {
    let v = json!({ "at": at, "ts": crate::work::chrono_like_now(), "state": state, "detail": detail, "from": from, "since": since });
    let path = state_path(ctx);
    if let Some(d) = path.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let _ = std::fs::write(path, v.to_string());
}

#[derive(Debug, PartialEq)]
pub enum Next {
    Carry,
    /// The binary was replaced by this process: exit, and systemd starts the new one.
    Restart,
}

/// What to do about request `at`. `latest` is the newest release, looked up only when needed.
pub async fn handle<F>(ctx: &Ctx, at: &str, busy: usize, current: &str, now_ms: i64, latest: F) -> Next
where
    F: std::future::Future<Output = Result<String, String>>,
{
    if let Some(prev) = report(ctx).filter(|p| p["at"] == at) {
        let from = prev["from"].as_str().unwrap_or("");
        let since = prev["since"].as_i64().unwrap_or(now_ms);
        match prev["state"].as_str() {
            Some("updating" | "restarting") => {
                if from != current {
                    record(ctx, at, "done", current, from, since);
                } else if now_ms - since > GIVE_UP_MS {
                    record(ctx, at, "failed", "the update did not finish; see: journalctl -u noop-update", from, since);
                }
                return Next::Carry;
            }
            Some("waiting") => {}
            _ => return Next::Carry,
        }
    }
    let latest = match latest.await {
        Ok(v) => v,
        Err(e) => {
            record(ctx, at, "failed", &e, current, now_ms);
            return Next::Carry;
        }
    };
    if !crate::update::newer(&latest, current) {
        record(ctx, at, "current", current, current, now_ms);
    } else if busy > 0 {
        record(ctx, at, "waiting", "Restarting once running tasks finish", current, now_ms);
    } else if std::path::Path::new(HELPER_UNIT).is_file() {
        record(ctx, at, "updating", &latest, current, now_ms);
        if let Err(e) = std::fs::write(ctx.home.join(REQUEST_FILE), at) {
            record(ctx, at, "failed", &format!("cannot ask for the update: {e}"), current, now_ms);
        }
    } else {
        record(ctx, at, "updating", &latest, current, now_ms);
        match crate::update::run(&ctx.home, current, false).await {
            Ok(_) => {
                record(ctx, at, "restarting", &latest, current, now_ms);
                return Next::Restart;
            }
            Err(_) => record(ctx, at, "failed", "run once on this machine: sudo noop self-update && sudo noop install-service && sudo systemctl restart noop-agent", current, now_ms),
        }
    }
    Next::Carry
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_request_is_answered_once() {
        let d = std::env::temp_dir().join(format!("noop-remote-update-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let c = Ctx::new("http://x", "k", &d);
        let state = || report(&c).unwrap()["state"].as_str().unwrap().to_string();

        handle(&c, "r1", 0, "1.0.0", 0, async { Ok("1.0.0".to_string()) }).await;
        assert_eq!(state(), "current");
        // a newer release while a task runs waits
        handle(&c, "r2", 1, "1.0.0", 0, async { Ok("1.0.1".to_string()) }).await;
        assert_eq!(state(), "waiting");
        // after the restart the new version reports it done
        record(&c, "r3", "updating", "1.0.1", "1.0.0", 0);
        handle(&c, "r3", 0, "1.0.1", 1, async { Err("not asked".to_string()) }).await;
        assert_eq!(state(), "done");
        record(&c, "r4", "updating", "1.0.1", "1.0.0", 0);
        handle(&c, "r4", 0, "1.0.0", GIVE_UP_MS + 1, async { Err("not asked".to_string()) }).await;
        assert_eq!(state(), "failed");
        std::fs::remove_dir_all(&d).ok();
    }

    #[tokio::test]
    async fn periodic_auto_update_respects_config_busy_and_cooldown() {
        let d = std::env::temp_dir().join(format!("noop-auto-update-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let c = Ctx::new("http://127.0.0.1:9", "k", &d);
        std::fs::create_dir_all(c.mirror()).unwrap();

        // default interval is 30 minutes
        assert_eq!(check_interval_ms(&c), Some(30 * 60_000));
        std::fs::write(c.mirror().join("config.toml"), "[update]\ncheck_minutes = 0\n").unwrap();
        assert_eq!(check_interval_ms(&c), None);
        std::fs::write(c.mirror().join("config.toml"), "[update]\nauto = false\n").unwrap();
        assert_eq!(check_interval_ms(&c), None);
        std::fs::write(c.mirror().join("config.toml"), "[update]\ncheck_minutes = 15\n").unwrap();
        assert_eq!(check_interval_ms(&c), Some(15 * 60_000));

        // busy host skips check without advancing last_check
        let mut last = 0i64;
        let now = 1_000_000_000i64;
        maybe_auto(&c, "m1", 1, "0.1.40", now, &mut last, async { panic!("should not check while busy") }).await;
        assert_eq!(last, 0);

        // idle host on current version checks and advances last_check
        maybe_auto(&c, "m1", 0, "0.1.40", now, &mut last, async { Ok("0.1.40".into()) }).await;
        assert_eq!(last, now);
        assert!(report(&c).is_none());

        // before interval elapses, does not check again
        maybe_auto(&c, "m1", 0, "0.1.40", now + 60_000, &mut last, async { panic!("too soon") }).await;

        // cooldown blocks repeat auto attempts within an hour
        record(&c, "auto:0.1.41:1000", "failed", "err", "0.1.40", now + 20 * 60_000);
        maybe_auto(&c, "m1", 0, "0.1.40", now + 30 * 60_000, &mut last, async { panic!("in cooldown") }).await;

        // settling after restart marks done
        record(&c, "auto:0.1.41:1000", "updating", "0.1.41", "0.1.40", now);
        settle_after_restart(&c, "0.1.41");
        assert_eq!(report(&c).unwrap()["state"], "done");

        std::fs::remove_dir_all(&d).ok();
    }
}
