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
}
