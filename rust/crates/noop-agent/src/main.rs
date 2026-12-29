//! noop: the program one machine runs. It mirrors the fleet's shared files to a local folder and keeps them in step with
//! the Noop server (`noop-server`, on a VPS).
//!
//!   noop init <server url> --token <machine key>   join a fleet from this machine
//!   noop pull                                      bring the mirror up to date
//!   noop commit -m <message>                       send local changes
//!   noop status                                    is the server answering, what is unsent
//!   noop version
//!
//! The mirror lives in `$NOOP_HOME/data` (default `~/.noop/data`); `noop.toml` beside it holds the server URL and the
//! machine key.

use std::path::{Path, PathBuf};

use noop_agent::Ctx;

fn home() -> PathBuf {
    if let Ok(h) = std::env::var("NOOP_HOME") {
        return PathBuf::from(h);
    }
    match std::env::var("HOME") {
        Ok(h) => PathBuf::from(h).join(".noop"),
        Err(_) => PathBuf::from(".noop"),
    }
}

fn fail(msg: impl std::fmt::Display) -> ! {
    eprintln!("noop: {msg}");
    std::process::exit(1);
}

const USAGE: &str = "usage: noop <init <server url> --token <machine key> | seed | pull | commit -m <message> | ask <prompt> | work [--once] | watch [--once] | serve | decide <D-0001> <answer> | withdraw <D-0001> <reason> | install-service [--now] | uninstall-service | self-update [--force] | status | security | learn [--full] | version>";

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let home = home();
    match args.first().map(String::as_str) {
        Some("version") | Some("--version") => println!("noop {}", env!("CARGO_PKG_VERSION")),
        Some("init") => {
            let Some(url) = args.get(1) else { fail(USAGE) };
            let Some(token) = args.iter().position(|a| a == "--token").and_then(|i| args.get(i + 1)) else {
                fail("init needs the machine key: noop init <server url> --token <key> (on the server: sed -n 's/^HUB_TOKEN=//p' /etc/noop/noop.env)")
            };
            let ctx = Ctx::new(url, token, &home);
            match ctx.call("GET", "/api/status", None).await {
                Ok((200, _)) => {}
                Ok((c, b)) => fail(format!("{} refused the machine key ({c} {}); check the URL and the key", ctx.url, b.get("error").and_then(|v| v.as_str()).unwrap_or(""))),
                Err(e) => fail(e),
            }
            let p = match noop_agent::write_config(&home, &ctx.url, &ctx.token) {
                Ok(p) => p,
                Err(e) => fail(e),
            };
            println!("joined {}\n  settings: {}\n  mirror:   {}", ctx.url, p.display(), ctx.mirror().display());
            match noop_agent::pull(&ctx).await {
                Ok(p) => {
                    println!("  pulled {} file(s), {} deleted", p.written, p.deleted);
                    if p.kept > 0 {
                        println!("  kept {} local edit(s); push them with: noop commit -m …", p.kept);
                    }
                }
                Err(e) => fail(e),
            }
            // a new fleet gets its members, memory and policies; a machine joining an existing one finds them there
            match noop_agent::seed::seed(&ctx.mirror()) {
                Ok(w) if !w.is_empty() => match noop_agent::commit(&ctx, "seed members, memory and policies").await {
                    Ok(_) => println!("  seeded {} starting file(s): members, memory, policies", w.len()),
                    Err(e) => fail(e),
                },
                Ok(_) => {}
                Err(e) => fail(e),
            }
        }
        Some("seed") => {
            let ctx = ctx(&home);
            if let Err(e) = noop_agent::pull(&ctx).await {
                fail(e)
            }
            match noop_agent::seed::seed(&ctx.mirror()) {
                Ok(w) if w.is_empty() => println!("nothing to seed: every starting file is already there"),
                Ok(w) => match noop_agent::commit(&ctx, "seed members, memory and policies").await {
                    Ok(_) => {
                        for f in &w {
                            println!("  + {f}");
                        }
                        println!("seeded {} file(s)", w.len());
                    }
                    Err(e) => fail(e),
                },
                Err(e) => fail(e),
            }
        }
        Some("pull") => {
            let ctx = ctx(&home);
            match noop_agent::pull(&ctx).await {
                Ok(p) => {
                    println!("pulled {} file(s), {} deleted (rev {})", p.written, p.deleted, p.rev);
                    if p.merged > 0 {
                        println!("merged {} journal/log file(s) written on two machines", p.merged);
                    }
                    if p.kept > 0 {
                        println!("kept {} local edit(s) the server has newer versions of; push them with: noop commit -m …", p.kept);
                    }
                }
                Err(e) => fail(e),
            }
        }
        Some("commit") => {
            let msg = match args.iter().position(|a| a == "-m").and_then(|i| args.get(i + 1)) {
                Some(m) => m.clone(),
                None => format!("{}: sync", hostname()),
            };
            let ctx = ctx(&home);
            match noop_agent::commit(&ctx, &msg).await {
                Ok(c) if c.pushed == 0 => println!("nothing to push (rev {})", c.rev),
                Ok(c) => println!("pushed {} file(s) (rev {})", c.pushed, c.rev),
                Err(e) => fail(e),
            }
        }
        #[cfg(feature = "copilot")]
        Some("ask") => {
            let prompt = args[1..].join(" ");
            if prompt.trim().is_empty() {
                fail("usage: noop ask <prompt>  (runs one GitHub Copilot session in the mirror)");
            }
            let c = ctx(&home);
            let model = noop_agent::read_model(&home);
            match noop_agent::copilot::run(&prompt, &c.mirror(), Some(&model), std::time::Duration::from_secs(900)).await {
                Ok(o) => {
                    if !o.blocked.is_empty() {
                        eprintln!("refused {} request(s): {}", o.blocked.len(), o.blocked.join("; "));
                    }
                    println!("{}", o.text.trim());
                }
                Err(e) => fail(e),
            }
        }
        #[cfg(not(feature = "copilot"))]
        Some("ask") => fail("this build has no agent runner (built with --no-default-features)"),
        #[cfg(feature = "copilot")]
        Some("work") => {
            let c = ctx(&home);
            let agent = noop_agent::copilot::Copilot { model: Some(noop_agent::read_model(&home)), timeout: std::time::Duration::from_secs(1800) };
            let once = args.iter().any(|a| a == "--once");
            let host = hostname();
            if once {
                let _ = noop_agent::heartbeat::push(&c, &host, noop_agent::heartbeat::busy_count(&c, &host)).await;
                work_forever(&c, &agent, &host, once).await;
            } else {
                tokio::join!(work_forever(&c, &agent, &host, once), report_forever(&c, &host));
            }
        }
        #[cfg(not(feature = "copilot"))]
        Some("work") => fail("this build has no agent runner (built with --no-default-features)"),
        #[cfg(feature = "copilot")]
        Some("watch") => {
            let c = ctx(&home);
            let agent = noop_agent::copilot::Copilot { model: Some(noop_agent::read_model(&home)), timeout: std::time::Duration::from_secs(600) };
            let once = args.iter().any(|a| a == "--once");
            watch_forever(&c, &agent, &hostname(), once).await;
        }
        #[cfg(not(feature = "copilot"))]
        Some("watch") => fail("this build has no agent runner (built with --no-default-features)"),
        #[cfg(feature = "copilot")]
        Some("serve") => {
            // what the service runs: answer the owner and take work at the same time
            let c = ctx(&home);
            let model = noop_agent::read_model(&home);
            let answering = noop_agent::copilot::Copilot { model: Some(model.clone()), timeout: std::time::Duration::from_secs(600) };
            let working = noop_agent::copilot::Copilot { model: Some(model), timeout: std::time::Duration::from_secs(1800) };
            let host = hostname();
            let (a, w) = (c.clone(), c);
            let (ha, hw) = (host.clone(), host);
            let (r, hr) = (a.clone(), ha.clone());
            println!("noop serve: answering the owner and taking work as {ha}");
            tokio::join!(watch_forever(&w, &answering, &hw, false), work_forever(&a, &working, &ha, false), report_forever(&r, &hr));
        }
        #[cfg(not(feature = "copilot"))]
        Some("serve") => fail("this build has no agent runner (built with --no-default-features)"),
        Some("install-service") => {
            let start = args.iter().any(|a| a == "--now");
            match install_service(&home, start) {
                Ok(m) => println!("{m}"),
                Err(e) => fail(e),
            }
        }
        Some("uninstall-service") => match uninstall_service() {
            Ok(m) => println!("{m}"),
            Err(e) => fail(e),
        },
        Some("decide") => {
            // an agent run must never answer its own card (upstream f5d1135, #702)
            if std::env::var("NOOP_AGENT").is_ok() {
                fail("noop decide is for the owner, not an agent run");
            }
            let (Some(id), Some(answer)) = (args.get(1), args.get(2)) else {
                fail("usage: noop decide <D-0001> <answer>")
            };
            let c = ctx(&home);
            let who = std::env::var("SUDO_USER").unwrap_or_else(|_| hostname());
            match noop_agent::decisions::answer(&c, id, answer, &format!("owner ({who})"), "") {
                Ok(true) => {
                    if let Err(e) = noop_agent::commit(&c, &format!("answer {id}")).await {
                        fail(e)
                    }
                    // post the CLI answer to the hub timeline (upstream 00050e9, #654)
                    let event = serde_json::json!({
                        "id": format!("decide-{id}-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
                        "from": "owner",
                        "kind": "notice",
                        "ref": id,
                        "text": format!("{id}: {answer}"),
                    });
                    let _ = c.call("POST", "/api/events", Some(event)).await;
                    println!("answered {id}: {answer}");
                }
                Ok(false) => fail(format!("{id} is not open")),
                Err(e) => fail(e),
            }
        }
        Some("withdraw") => {
            let Some(id) = args.get(1) else {
                fail("usage: noop withdraw <D-0001> <one-line reason>")
            };
            let reason = args[2..].join(" ");
            if reason.trim().is_empty() {
                fail("usage: noop withdraw <D-0001> <one-line reason>")
            }
            let c = ctx(&home);
            let host = hostname();
            if let Err(e) = noop_agent::pull(&c).await {
                fail(e)
            }
            match noop_agent::decisions::withdraw(&c, id, &reason) {
                Ok(woken) => {
                    noop_agent::work::journal(&c, &host, &format!("↩️ {id} withdrawn: {}", reason.trim()));
                    if let Err(e) = noop_agent::commit(&c, &format!("[{host}] withdraw {id}")).await {
                        fail(e)
                    }
                    let _ = noop_agent::decisions::announce_withdrawn(&c, &host, id, reason.trim()).await;
                    if woken.is_empty() {
                        println!("withdrew {id}: {}", reason.trim());
                    } else {
                        println!("withdrew {id} (requeued {}): {}", woken.join(", "), reason.trim());
                    }
                }
                Err(e) => fail(e),
            }
        }
        Some("self-update") => {
            let force = args.iter().any(|a| a == "--force");
            match noop_agent::update::run(&home, env!("CARGO_PKG_VERSION"), force).await {
                Ok(noop_agent::update::Outcome::Current(v)) => println!("already on {v}"),
                Ok(noop_agent::update::Outcome::Updated { from, to }) => {
                    println!("updated {from} → {to}");
                    if std::env::var("INVOCATION_ID").is_ok() {
                        println!("restart the service to use it: systemctl restart noop-agent");
                    } else {
                        println!("start it again to use the new binary");
                    }
                }
                Err(e) => fail(e),
            }
        }
        Some("learn") => {
            // owner-triggered: the digest and a task to distil it, pinned to this machine
            let ctx = ctx(&home);
            let host = hostname();
            if let Err(e) = noop_agent::pull(&ctx).await {
                fail(e)
            }
            match noop_agent::learn::collect(&ctx, args.iter().any(|a| a == "--full")) {
                Ok(d) => match d.file {
                    None => println!("no new sessions"),
                    Some(file) => {
                        let id = noop_agent::work::next_task_id(&ctx);
                        let mut meta = std::collections::BTreeMap::new();
                        for (k, v) in [
                            ("id", id.clone()),
                            ("title", format!("Learn the owner · {host} · {} sessions", d.sessions)),
                            ("priority", "high".into()),
                            ("agent", "apprentice".into()),
                            ("source", format!("owner@{host}")),
                            ("host", host.clone()),
                            ("created", noop_agent::work::today()),
                        ] {
                            meta.insert(k.to_string(), v);
                        }
                        let path = ctx.mirror().join(format!("tasks/inbox/{id}.md"));
                        if let Err(e) = noop_agent::work::write_doc(&path, &meta, &noop_agent::learn::prompt(&file.to_string_lossy())) {
                            fail(e)
                        }
                        if let Err(e) = noop_agent::commit(&ctx, &format!("[{host}] learn {id}")).await {
                            fail(e)
                        }
                        println!("{id}: {} owner turns from {} sessions; digest {}", d.turns, d.sessions, file.display());
                    }
                },
                Err(e) => fail(e),
            }
        }
        Some("security") => {
            let ctx = ctx(&home);
            let items = noop_agent::security::report(&ctx).await;
            println!("{}", noop_agent::security::format(&hostname(), &items));
            if items.iter().any(|i| i.level == noop_agent::security::Level::Bad) {
                std::process::exit(1);
            }
        }
        Some("status") => {
            let ctx = ctx(&home);
            match noop_agent::status(&ctx).await {
                Ok(s) => println!("{s}"),
                Err(e) => fail(e),
            }
        }
        _ => fail(USAGE),
    }
}

fn ctx(home: &PathBuf) -> Ctx {
    match noop_agent::read_config(home) {
        Ok((url, token)) => Ctx::new(url, token, home),
        Err(e) => fail(e),
    }
}

/// A user's home directory from `/etc/passwd`.
fn passwd_home(user: &str) -> Option<String> {
    let text = std::fs::read_to_string("/etc/passwd").ok()?;
    text.lines()
        .filter(|l| !l.starts_with('#'))
        .find_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            (f.len() > 5 && f[0] == user && !f[5].is_empty()).then(|| f[5].to_string())
        })
}

fn hostname() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname").map(|s| s.trim().to_string()).unwrap_or_else(|_| "machine".into())
}

/// Answer the owner, forever (or once). Uses `WS /api/host/stream` for instant inbox nudges when connected, falling
/// back to 25 s long-polling when the socket is down.
#[cfg(feature = "copilot")]
async fn watch_forever(c: &noop_agent::Ctx, agent: &dyn noop_agent::work::Agent, host: &str, once: bool) {
    let nudge = std::sync::Arc::new(tokio::sync::Notify::new());
    let connected = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    if !once {
        tokio::spawn(noop_agent::bridge::watch_host_stream(c.clone(), nudge.clone(), connected.clone()));
    }
    loop {
        let ws_up = connected.load(std::sync::atomic::Ordering::Relaxed);
        let wait_secs = if once || ws_up { 0 } else { 25 };
        match noop_agent::bridge::step(c, host, agent, wait_secs).await {
            Ok(s) => {
                if s.answered > 0 {
                    println!("answered {} message(s), cursor {}", s.answered, s.after);
                }
                if s.files {
                    println!("shared files changed (settings, channel or cancel); pulled");
                }
                if once {
                    break;
                }
                if ws_up {
                    tokio::select! {
                        () = nudge.notified() => {}
                        () = tokio::time::sleep(std::time::Duration::from_secs(60)) => {}
                    }
                }
            }
            Err(e) => {
                if once {
                    fail(e)
                }
                eprintln!("inbox: {e}");
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            }
        }
    }
}

/// Report this machine once a minute (the server calls it offline after three), also while a task runs, and act on
/// an "update all machines" request or periodic auto-update check.
#[cfg(feature = "copilot")]
async fn report_forever(c: &noop_agent::Ctx, host: &str) {
    noop_agent::remote_update::settle_after_restart(c, env!("CARGO_PKG_VERSION"));
    let mut last_auto_check = 0i64;
    loop {
        let busy = noop_agent::heartbeat::busy_count(c, host);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        match noop_agent::heartbeat::push(c, host, busy).await {
            Ok(Some(request)) => {
                let next = noop_agent::remote_update::handle(c, &request, busy, env!("CARGO_PKG_VERSION"), now, noop_agent::update::latest_version()).await;
                if next == noop_agent::remote_update::Next::Restart {
                    println!("updated; restarting");
                    std::process::exit(0);
                }
            }
            Ok(None) => {
                let next = noop_agent::remote_update::maybe_auto(
                    c,
                    host,
                    busy,
                    env!("CARGO_PKG_VERSION"),
                    now,
                    &mut last_auto_check,
                    noop_agent::update::latest_version(),
                )
                .await;
                if next == noop_agent::remote_update::Next::Restart {
                    println!("auto-updated; restarting");
                    std::process::exit(0);
                }
            }
            Err(e) => eprintln!("heartbeat: {e}"),
        }
        // refresh the Pull Requests workspace snapshot every 10 minutes on the primary machine
        if noop_agent::heartbeat::is_primary(c, host) && noop_agent::prs::should_auto_refresh(c) {
            if let Err(e) = noop_agent::prs::refresh(c, false, None).await {
                eprintln!("prs: {e}");
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}

/// Housekeeping, then up to `[host] max_parallel` tasks at a time, forever (or one task with `once`).
#[cfg(feature = "copilot")]
async fn work_forever(c: &noop_agent::Ctx, agent: &noop_agent::copilot::Copilot, host: &str, once: bool) {
    let mut last_supervise = 0i64;
    let mut last_held: Option<String> = None;
    let mut in_flight: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut tasks: tokio::task::JoinSet<(String, Result<noop_agent::work::Done, String>)> = tokio::task::JoinSet::new();
    loop {
        while let Some(res) = tasks.try_join_next() {
            if let Ok((tid, outcome)) = res {
                in_flight.remove(&tid);
                match outcome {
                    Ok(d) => println!("{}: {}", d.id, d.result.lines().next().unwrap_or("").trim()),
                    Err(e) => eprintln!("run failed ({tid}): {e}"),
                }
            }
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        // torn-write protection: restore zero-filled memory files, report other damaged ones once, snapshot daily.
        // Local only, no request.
        noop_agent::integrity::guard(c, host, &noop_agent::work::today());
        match noop_agent::routines::queue(c, host, now).await {
            Ok(n) if n > 0 => {
                let _ = noop_agent::commit(c, "routines").await;
                println!("queued {n} routine task(s)");
            }
            Ok(_) => {}
            Err(e) => eprintln!("routines: {e}"),
        }
        match noop_agent::supervisor::wake_waiting(c, host, now) {
            Ok(n) if n > 0 => {
                let _ = noop_agent::commit(c, "wake waiting tasks").await;
                println!("woke {n} waiting task(s)");
            }
            Ok(_) => {}
            Err(e) => eprintln!("waiting: {e}"),
        }
        match noop_agent::supervisor::reap(c, host, now) {
            Ok((released, dropped)) => {
                if released > 0 || dropped > 0 {
                    let _ = noop_agent::commit(c, "release stale claims").await;
                    if released > 0 {
                        println!("released {released} stale claim(s)");
                    }
                    if dropped > 0 {
                        println!("dropped {dropped} stale claim(s) of tasks already queued again");
                    }
                }
            }
            Err(e) => eprintln!("supervisor: {e}"),
        }
        // the stall supervisor runs on the primary only, every `supervisor.every_minutes`: one status request and,
        // when it changed something, one commit
        if noop_agent::heartbeat::is_primary(c, host)
            && now - last_supervise >= noop_agent::supervisor::every_minutes(c) * 60_000
        {
            last_supervise = now;
            let fleet = noop_agent::supervisor::Fleet {
                online: noop_agent::supervisor::online_hosts(c).await,
                retired: noop_agent::supervisor::retired_hosts(c),
            };
            let pulled = noop_agent::pull(c).await;
            match pulled.and_then(|_| noop_agent::supervisor::supervise(c, host, now, &fleet)) {
                Ok(n) => {
                    let withdrew = noop_agent::supervisor::withdraw_settled_merge_cards(c, host).await;
                    if n.any() || !withdrew.is_empty() {
                        let _ = noop_agent::commit(c, "supervisor").await;
                        println!(
                            "supervisor: released {}, resumed {}, requeued {}, cards {}, withdrew {}",
                            n.released,
                            n.resumed,
                            n.requeued,
                            n.cards,
                            withdrew.len()
                        );
                    }
                }
                Err(e) => eprintln!("supervisor: {e}"),
            }
        }
        // cards not posted yet (the supervisor's, or one whose message failed): no request when there are none
        match noop_agent::decisions::announce_pending(c, host).await {
            Ok(n) if n > 0 => {
                let _ = noop_agent::commit(c, &format!("[{host}] asked the owner")).await;
            }
            Ok(_) => {}
            Err(e) => eprintln!("decisions: {e}"),
        }
        // proposed follow-ups become one numbered card for the owner (primary only; local unless a card is sent)
        if noop_agent::heartbeat::is_primary(c, host) {
            match noop_agent::proposals::propose_batch(c, host, now) {
                Ok(Some(b)) => {
                    let _ = noop_agent::commit(c, &format!("[{host}] {} proposals", b.id)).await;
                    if let Err(e) = noop_agent::proposals::announce(c, host, &b).await {
                        eprintln!("proposals: {e}");
                    }
                }
                Ok(None) => {}
                Err(e) => eprintln!("proposals: {e}"),
            }
        }
        // the governor: reap closed tasks' workspaces, clean up a low disk, and hold new work while the machine is
        // overloaded (running work is never stopped)
        noop_agent::resources::ensure_disk(c, host, now).await;
        let stats = noop_agent::resources::sample(c);
        if let Err(why) = noop_agent::resources::may_start(&stats, &noop_agent::resources::limits(c)) {
            if once {
                fail(format!("not starting new work: {why}"))
            }
            let cause = why.split(" (").next().unwrap_or("").to_string();
            if last_held.as_deref() != Some(cause.as_str()) {
                println!("holding new work: {why}");
                last_held = Some(cause);
            }
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            continue;
        }
        last_held = None;
        if once {
            match noop_agent::work::work_once(c, host, agent).await {
                Ok(Some(d)) => println!("{}: {}", d.id, d.result.lines().next().unwrap_or("").trim()),
                Ok(None) => println!("nothing waiting"),
                Err(e) => fail(e),
            }
            break;
        }
        let max_p = noop_agent::machine::max_parallel(c);
        let mut started_any = false;
        while in_flight.len() < max_p {
            match noop_agent::work::claim_next(c, host, &in_flight).await {
                Ok(Some(active)) => {
                    let tid = active.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                    in_flight.insert(tid.clone());
                    started_any = true;
                    let (c2, h2, a2) = (c.clone(), host.to_string(), agent.clone());
                    tasks.spawn(async move {
                        let out = noop_agent::work::run_claimed(&c2, &h2, &a2, active).await;
                        (tid, out)
                    });
                }
                Ok(None) => break,
                Err(e) => {
                    eprintln!("claim failed: {e}");
                    break;
                }
            }
        }
        if !in_flight.is_empty() {
            tokio::select! {
                Some(res) = tasks.join_next() => {
                    if let Ok((tid, outcome)) = res {
                        in_flight.remove(&tid);
                        match outcome {
                            Ok(d) => println!("{}: {}", d.id, d.result.lines().next().unwrap_or("").trim()),
                            Err(e) => eprintln!("run failed ({tid}): {e}"),
                        }
                    }
                }
                () = tokio::time::sleep(std::time::Duration::from_secs(30)) => {}
            }
        } else if !started_any {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        }
    }
}

/// Remove the service, if it is installed.
fn uninstall_service() -> Result<String, String> {
    let unit = PathBuf::from("/etc/systemd/system/noop-agent.service");
    if !unit.is_file() {
        return Ok("noop-agent.service is not installed".into());
    }
    let run = |args: &[&str]| std::process::Command::new("systemctl").args(args).status();
    run(&["disable", "--now", "noop-agent"]).ok();
    run(&["disable", "--now", "noop-update.path"]).ok();
    std::fs::remove_file(noop_agent::remote_update::HELPER_UNIT).ok();
    std::fs::remove_file("/etc/systemd/system/noop-update.service").ok();
    std::fs::remove_file(&unit).map_err(|e| format!("remove unit: {e}"))?;
    run(&["daemon-reload"]).ok();
    Ok("stopped and removed noop-agent.service (the mirror in ~/.noop/data is untouched)".into())
}

/// Install the watch loop as a systemd service, running as the user whose `copilot` login the runs use.
fn install_service(home: &Path, start: bool) -> Result<String, String> {
    if !PathBuf::from("/run/systemd/system").is_dir() {
        return Err("this machine does not run systemd; start it yourself: noop watch".into());
    }
    let user = std::env::var("SUDO_USER").map_err(|_| {
        "run it with sudo, as the user whose `copilot` login the runs use: sudo noop install-service".to_string()
    })?;
    if user == "root" {
        return Err("log in to `copilot` as a normal user, then run: sudo noop install-service".into());
    }
    let exe = std::env::current_exe().map_err(|e| format!("current exe: {e}"))?;
    // sudo resets HOME, so the unit must get the user's real home and mirror path, not root's
    let home_dir = passwd_home(&user).unwrap_or_else(|| format!("/home/{user}"));
    let noop_home = match std::env::var("NOOP_HOME") {
        Ok(h) => PathBuf::from(h),
        // the invoking shell's mirror counts only when it sits in this user's home (not root's)
        Err(_) if home.starts_with(&home_dir) => home.to_path_buf(),
        Err(_) => PathBuf::from(&home_dir).join(".noop"),
    };
    let unit = format!(
        "# /etc/systemd/system/noop-agent.service — the machine's Noop loop. Remove: sudo noop uninstall-service\n[Unit]\nDescription=Noop machine\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nUser={user}\nWorkingDirectory={h}\nEnvironment=NOOP_HOME={h}\nEnvironment=HOME={hd}\nExecStart={exe} serve\nRestart=always\nRestartSec=10\n\n[Install]\nWantedBy=multi-user.target\n",
        h = noop_home.display(),
        hd = home_dir,
        exe = exe.display(),
    );
    std::fs::write("/etc/systemd/system/noop-agent.service", unit).map_err(|e| format!("systemd unit: {e}"))?;
    let run = |args: &[&str]| std::process::Command::new("systemctl").args(args).status();
    run(&["daemon-reload"]).map_err(|e| format!("systemctl: {e}"))?;
    let mut enable = vec!["enable", "noop-agent"];
    if start {
        enable.push("--now");
    }
    run(&enable).map_err(|e| format!("systemctl enable: {e}"))?;
    // "Update all machines" in the app: the service may not replace the root-owned binary, so a root unit does it when
    // the request file changes. It takes no input from that file and only installs the newest checked release.
    let update_service = format!(
        "[Unit]\nDescription=Update Noop when the app asks\n\n[Service]\nType=oneshot\nEnvironment=NOOP_HOME=/var/lib/noop-update\nExecStart={exe} self-update\nExecStartPost=/bin/systemctl try-restart noop-agent\n",
        exe = exe.display(),
    );
    let update_path = format!(
        "[Unit]\nDescription=Watch for Noop update requests\n\n[Path]\nPathChanged={}\n\n[Install]\nWantedBy=multi-user.target\n",
        noop_home.join(noop_agent::remote_update::REQUEST_FILE).display(),
    );
    std::fs::write("/etc/systemd/system/noop-update.service", update_service).map_err(|e| format!("systemd unit: {e}"))?;
    std::fs::write(noop_agent::remote_update::HELPER_UNIT, update_path).map_err(|e| format!("systemd unit: {e}"))?;
    run(&["daemon-reload"]).map_err(|e| format!("systemctl: {e}"))?;
    run(&["enable", "--now", "noop-update.path"]).map_err(|e| format!("systemctl enable: {e}"))?;
    Ok(format!(
        "installed /etc/systemd/system/noop-agent.service as {user}{}\n  check: systemctl status noop-agent    logs: journalctl -u noop-agent -f",
        if start { " (started)" } else { " (enabled; start it with: sudo systemctl start noop-agent)" }
    ))
}
