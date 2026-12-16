//! Claiming against a real server: one machine wins, the other puts the task back, and a finished task is recorded and
//! announced. The agent is a stand-in, so this runs without a Copilot login.

use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;

use noop_agent::work::{self, Agent};
use noop_agent::Ctx;
use noop_server::app::{App, Config};

struct Fake;

impl Agent for Fake {
    fn run<'a>(&'a self, prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        let answer = format!("handled: {}", prompt.lines().next().unwrap_or("").trim());
        Box::pin(async move { Ok(answer) })
    }
}

async fn server() -> String {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    let cfg = Config { hub_token: "k".into(), owners: vec![], en: true, ..Default::default() };
    let app = App::new(conn, cfg, None).unwrap();
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(noop_server::serve_on(app, l));
    base
}

fn home(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("noop-work-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(d.join("data/tasks/inbox")).unwrap();
    d
}

fn task(ctx: &Ctx, id: &str, title: &str, priority: &str) {
    let mut meta = BTreeMap::new();
    meta.insert("id".into(), id.into());
    meta.insert("title".into(), title.into());
    meta.insert("priority".into(), priority.into());
    work::write_doc(&ctx.mirror().join(format!("tasks/inbox/{id}.md")), &meta, "please do this").unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_machine_claims_and_the_other_puts_it_back() {
    let base = server().await;
    let (ha, hb) = (home("a"), home("b"));
    let a = Ctx::new(&base, "k", &ha);
    let b = Ctx::new(&base, "k", &hb);

    task(&a, "T-0001", "ship it", "high");
    noop_agent::commit(&a, "plan").await.unwrap();
    noop_agent::pull(&b).await.unwrap();
    assert!(b.mirror().join("tasks/inbox/T-0001.md").is_file(), "both machines can see the task");

    let claimed = work::claim(&a, &a.mirror().join("tasks/inbox/T-0001.md"), "host-a").await.unwrap();
    assert!(claimed.is_some(), "the first machine claims it");

    let lost = work::claim(&b, &b.mirror().join("tasks/inbox/T-0001.md"), "host-b").await.unwrap();
    assert!(lost.is_none(), "the second loses the race");
    assert!(b.mirror().join("tasks/inbox/T-0001.md").is_file(), "the loser gets its inbox copy back");
    assert!(!b.mirror().join("tasks/active/T-0001.md").exists(), "and keeps no claim");

    for h in [ha, hb] { std::fs::remove_dir_all(h).ok(); }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_finished_task_is_recorded_and_announced() {
    let base = server().await;
    let (ha, hb) = (home("c"), home("d"));
    let a = Ctx::new(&base, "k", &ha);
    let b = Ctx::new(&base, "k", &hb);

    task(&a, "T-0002", "write the report", "normal");
    noop_agent::commit(&a, "plan").await.unwrap();

    let done = work::work_once(&b, "host-b", &Fake).await.unwrap().expect("a task ran");
    assert_eq!(done.id, "T-0002");
    assert!(done.result.contains("write the report"), "the agent saw the task title: {}", done.result);

    noop_agent::pull(&a).await.unwrap();
    let done_doc = std::fs::read_to_string(a.mirror().join("tasks/done/T-0002.md")).unwrap();
    assert!(done_doc.contains("status: done"), "{done_doc}");
    assert!(done_doc.contains("## Result"), "{done_doc}");
    assert!(!a.mirror().join("tasks/active/T-0002.md").exists());
    assert!(!a.mirror().join("tasks/inbox/T-0002.md").exists());
    let journal = std::fs::read_dir(a.mirror().join("journal")).unwrap().flatten().next().expect("a journal line");
    let text = std::fs::read_to_string(journal.path()).unwrap();
    assert!(text.contains("done T-0002"), "{text}");

    for h in [ha, hb] { std::fs::remove_dir_all(h).ok(); }
}

/// Records where it ran, and whether that was a worktree at the time.
struct Where(std::sync::Mutex<Option<(PathBuf, bool)>>);

impl Agent for Where {
    fn run<'a>(&'a self, _prompt: &'a str, cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        *self.0.lock().unwrap() = Some((cwd.to_path_buf(), cwd.join(".git").is_file()));
        Box::pin(async { Ok("done".to_string()) })
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repo_task_runs_in_its_own_worktree() {
    let base = server().await;
    let h = home("e");
    let a = Ctx::new(&base, "k", &h);
    // the owner's checkout, cloned from a remote, on a branch of their own
    let origin = h.join("origin");
    std::fs::create_dir_all(&origin).unwrap();
    git(&origin, &["init", "-q"]);
    git(&origin, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    let src = h.join("src/app");
    git(&h, &["clone", "-q", &origin.to_string_lossy(), &src.to_string_lossy()]);
    git(&src, &["checkout", "-q", "-b", "owners-branch"]);

    let mut meta = BTreeMap::new();
    meta.insert("id".into(), "T-0003".into());
    meta.insert("title".into(), "fix the app".into());
    meta.insert("repo".into(), src.to_string_lossy().to_string());
    work::write_doc(&a.mirror().join("tasks/inbox/T-0003.md"), &meta, "please").unwrap();
    noop_agent::commit(&a, "plan").await.unwrap();

    let agent = Where(std::sync::Mutex::new(None));
    work::work_once(&a, "host-a", &agent).await.unwrap().expect("a task ran");
    let (cwd, worktree) = agent.0.lock().unwrap().clone().unwrap();
    assert_eq!(cwd, h.join("work/app-T-0003"));
    assert!(worktree, "it ran in a linked worktree");
    assert_eq!(git(&src, &["branch", "--show-current"]).trim(), "owners-branch", "the owner's checkout is untouched");
    assert!(!cwd.exists(), "a clean workspace goes once the task is done");
    assert_eq!(git(&src, &["worktree", "list"]).lines().count(), 1, "and is unregistered");

    std::fs::remove_dir_all(h).ok();
}

/// Adds an owner follow-up to the running task, the way the bridge on another machine would, before answering.
struct FollowedUp(Ctx);

impl Agent for FollowedUp {
    fn run<'a>(&'a self, _prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async move {
            noop_agent::pull(&self.0).await.unwrap();
            noop_agent::followup::add(&self.0, "T-0004", "and the changelog").unwrap().unwrap();
            noop_agent::commit(&self.0, "follow-up").await.unwrap();
            Ok("first pass done".to_string())
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_follow_up_during_a_run_makes_it_run_again() {
    let base = server().await;
    let (ha, hb) = (home("f"), home("g"));
    let a = Ctx::new(&base, "k", &ha);
    let b = Ctx::new(&base, "k", &hb);
    task(&a, "T-0004", "update the docs", "normal");
    noop_agent::commit(&a, "plan").await.unwrap();

    work::work_once(&a, "host-a", &FollowedUp(b)).await.unwrap().expect("a task ran");
    let doc = work::read_doc(&a.mirror().join("tasks/inbox/T-0004.md")).expect("queued again, not done");
    assert!(doc.body.contains("> and the changelog"), "{}", doc.body);
    assert!(doc.body.contains("first pass done"), "the run is its context");
    assert!(!a.mirror().join("tasks/done/T-0004.md").exists());
    for h in [ha, hb] { std::fs::remove_dir_all(h).ok(); }
}

/// Takes far longer than the test; records whether it ever finished.
struct Slow(std::sync::Arc<std::sync::atomic::AtomicBool>);

impl Agent for Slow {
    fn run<'a>(&'a self, _prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async move {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            self.0.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok("finished".to_string())
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancelled_task_stops_mid_run() {
    work::CANCEL_POLL_MS.store(100, std::sync::atomic::Ordering::Relaxed);
    let base = server().await;
    let (ha, hb) = (home("h"), home("i"));
    let a = Ctx::new(&base, "k", &ha);
    let b = Ctx::new(&base, "k", &hb);
    task(&a, "T-0005", "a long job", "normal");
    noop_agent::commit(&a, "plan").await.unwrap();

    // the other machine applies the owner's cancel once the run has started
    let canceller = {
        let b = b.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            noop_agent::pull(&b).await.unwrap();
            assert_eq!(noop_agent::cancel::apply(&b, "host-b", "T-0005", false).unwrap(), "cancelled");
            noop_agent::commit(&b, "cancel").await.unwrap();
        })
    };
    let finished = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let started = std::time::Instant::now();
    let done = work::work_once(&a, "host-a", &Slow(finished.clone())).await.unwrap().expect("a task ran");
    canceller.await.unwrap();
    assert_eq!(done.result, "cancelled by the owner");
    assert!(started.elapsed() < std::time::Duration::from_secs(10), "stopped, not waited out");
    assert!(!finished.load(std::sync::atomic::Ordering::SeqCst), "the run was dropped");
    noop_agent::pull(&a).await.unwrap();
    assert!(a.mirror().join("tasks/rejected/T-0005.md").is_file());
    assert!(!a.mirror().join("tasks/done/T-0005.md").exists());
    for h in [ha, hb] { std::fs::remove_dir_all(h).ok(); }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_task_pinned_to_another_machine_is_left_for_it() {
    let base = server().await;
    let h = home("j");
    let a = Ctx::new(&base, "k", &h);
    let mut meta = BTreeMap::new();
    for (k, v) in [("id", "T-0006"), ("title", "security check · laptop"), ("host", "laptop")] {
        meta.insert(k.to_string(), v.to_string());
    }
    work::write_doc(&a.mirror().join("tasks/inbox/T-0006.md"), &meta, "check this computer").unwrap();
    noop_agent::commit(&a, "plan").await.unwrap();
    assert!(work::work_once(&a, "vps", &Fake).await.unwrap().is_none(), "the VPS leaves it");
    let done = work::work_once(&a, "laptop", &Fake).await.unwrap().expect("the laptop runs it");
    assert_eq!(done.id, "T-0006");
    std::fs::remove_dir_all(h).ok();
}

/// Another machine cancels the task, and the run returns before its watch looks again.
struct CancelledAtTheEnd(Ctx);

impl Agent for CancelledAtTheEnd {
    fn run<'a>(&'a self, _prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async move {
            noop_agent::pull(&self.0).await.unwrap();
            noop_agent::cancel::apply(&self.0, "host-b", "T-0008", false).unwrap();
            noop_agent::commit(&self.0, "cancel").await.unwrap();
            Ok("finished anyway".to_string())
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_at_the_end_of_a_run_still_stands() {
    let base = server().await;
    let (ha, hb) = (home("k"), home("l"));
    let a = Ctx::new(&base, "k", &ha);
    let b = Ctx::new(&base, "k", &hb);
    task(&a, "T-0008", "a job", "normal");
    noop_agent::commit(&a, "plan").await.unwrap();
    let done = work::work_once(&a, "host-a", &CancelledAtTheEnd(b)).await.unwrap().expect("a task ran");
    assert_eq!(done.result, "cancelled by the owner");
    noop_agent::pull(&a).await.unwrap();
    assert!(a.mirror().join("tasks/rejected/T-0008.md").is_file());
    assert!(!a.mirror().join("tasks/done/T-0008.md").exists(), "not also recorded as done");
    for h in [ha, hb] { std::fs::remove_dir_all(h).ok(); }
}

/// Keeps the prompt it was given.
struct Prompted(std::sync::Mutex<String>);

impl Agent for Prompted {
    fn run<'a>(&'a self, prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        *self.0.lock().unwrap() = prompt.to_string();
        Box::pin(async move { Ok("ok".to_string()) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_prompt_carries_the_owners_memory_and_the_agents_own() {
    let base = server().await;
    let (ha, hb) = (home("mem-a"), home("mem-b"));
    let a = Ctx::new(&base, "k", &ha);
    let b = Ctx::new(&base, "k", &hb);
    let m = a.mirror();
    for (p, t) in [
        ("memory/principles.md", "Prefer small pull requests."),
        ("memory/taste.md", "No emojis in commit messages."),
        ("memory/lessons.md", "a log line"),
        ("agents/lead/profile.md", "You lead the fleet."),
        ("agents/lead/memory.md", "# lead memory\n\n- CI runs on both architectures _(T-1, 2026-11-01)_\n"),
        ("policies/safety.md", "Never force-push."),
    ] {
        std::fs::create_dir_all(m.join(p).parent().unwrap()).unwrap();
        std::fs::write(m.join(p), t).unwrap();
    }
    task(&a, "T-0042", "tidy the docs", "normal");
    noop_agent::commit(&a, "plan").await.unwrap();

    let agent = Prompted(Default::default());
    work::work_once(&b, "host-b", &agent).await.unwrap().expect("a task ran");
    let p = agent.0.lock().unwrap().clone();
    assert!(p.starts_with("tidy the docs\n\nplease do this"), "{p}");
    for want in [
        "Prefer small pull requests.",
        "No emojis in commit messages.",
        "You lead the fleet.",
        "CI runs on both architectures",
        "Never force-push.",
        "[not inlined (logs and archives): lessons.md;",
    ] {
        assert!(p.contains(want), "missing {want:?} in:\n{p}");
    }
    assert!(!p.contains("a log line"), "logs are named, not inlined");
    // taste.md comes before the kept principles.md, so a cut would take it first
    assert!(p.find("### taste.md").unwrap() < p.find("### principles.md").unwrap());

    for h in [ha, hb] { std::fs::remove_dir_all(h).ok(); }
}

/// Answers with a long, several-line result.
struct Long;

impl Agent for Long {
    fn run<'a>(&'a self, _prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        let answer = format!("First line.\n\n{}\n\nLast line.", "x".repeat(400));
        Box::pin(async move { Ok(answer) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_whole_result_reaches_the_chat_linked_to_its_task() {
    let base = server().await;
    let h = home("full");
    let a = Ctx::new(&base, "k", &h);
    task(&a, "T-0031", "summarise", "normal");
    noop_agent::commit(&a, "plan").await.unwrap();

    work::work_once(&a, "host-a", &Long).await.unwrap().expect("a task ran");
    let (_, feed) = a.call("GET", "/api/feed?since=", None).await.unwrap();
    let ev = feed["events"].as_array().unwrap().iter().find(|e| e["ref"] == "T-0031").expect("an event linked to the task");
    let text = ev["text"].as_str().unwrap();
    assert!(text.starts_with("summarise\nFirst line."), "{text}");
    assert!(text.contains(&"x".repeat(400)) && text.ends_with("Last line."), "not cut: {text}");

    std::fs::remove_dir_all(h).ok();
}

struct Down;
impl Agent for Down {
    fn run<'a>(&'a self, _prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async { Err("copilot run: 503 Service Unavailable".to_string()) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_model_outage_waits_instead_of_asking_the_owner() {
    let base = server().await;
    let h = home("outage");
    let a = Ctx::new(&base, "k", &h);
    task(&a, "T-0001", "ship it", "high");
    noop_agent::commit(&a, "plan").await.unwrap();

    assert!(work::work_once(&a, "host-a", &Down).await.is_err());
    let t = work::read_doc(&a.mirror().join("tasks/inbox/T-0001.md")).unwrap();
    assert_eq!(t.meta.get("outages").map(String::as_str), Some("1"));
    assert!(!t.meta.contains_key("failures"), "not the task's fault");
    // not retried before its time
    assert!(work::work_once(&a, "host-a", &Down).await.unwrap().is_none());
    assert!(!a.mirror().join("decisions/open").exists());
    std::fs::remove_dir_all(h).ok();
}

struct Renamed(PathBuf);
impl Agent for Renamed {
    fn run<'a>(&'a self, _prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async move {
            let ctx = Ctx::new("http://x", "k", &self.0);
            assert!(noop_agent::followup::rename(&ctx, "T-0001", "better name").unwrap());
            Ok("done".to_string())
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rename_during_a_run_is_kept() {
    let base = server().await;
    let h = home("rename");
    let a = Ctx::new(&base, "k", &h);
    task(&a, "T-0001", "ship it", "high");
    noop_agent::commit(&a, "plan").await.unwrap();

    work::work_once(&a, "host-a", &Renamed(h.clone())).await.unwrap().unwrap();
    let t = work::read_doc(&a.mirror().join("tasks/done/T-0001.md")).unwrap();
    assert_eq!(t.meta.get("title").map(String::as_str), Some("better name"));
    std::fs::remove_dir_all(h).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_task_needing_what_this_machine_lacks_is_left_alone() {
    let base = server().await;
    let h = home("requires");
    let a = Ctx::new(&base, "k", &h);
    task(&a, "T-0001", "mac only", "high");
    let p = a.mirror().join("tasks/inbox/T-0001.md");
    let d = work::read_doc(&p).unwrap();
    let mut meta = d.meta.clone();
    meta.insert("requires".into(), "os:plan9".into());
    work::write_doc(&p, &meta, &d.body).unwrap();
    noop_agent::commit(&a, "plan").await.unwrap();

    assert!(work::work_once(&a, "host-a", &Fake).await.unwrap().is_none());
    assert!(p.is_file());
    std::fs::remove_dir_all(h).ok();
}

struct Asks(&'static str);
impl Agent for Asks {
    fn run<'a>(&'a self, prompt: &'a str, _cwd: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        let out = if prompt.starts_with("You decide whether") {
            r#"{"settled": true, "answer": "A: blue", "why": "same question"}"#.to_string()
        } else {
            format!("Mocked it up.\n\n```decision\n{{\"question\": \"{}\", \"options\": [\"A: blue\", \"B: green\"], \"recommendation\": \"A\"}}\n```", self.0)
        };
        Box::pin(async move { Ok(out) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_asks_the_owner_with_buttons_and_the_next_time_uses_the_answer() {
    let base = server().await;
    let h = home("asks");
    let a = Ctx::new(&base, "k", &h);
    task(&a, "T-0001", "paint the header", "high");
    noop_agent::commit(&a, "plan").await.unwrap();
    let agent = Asks("Which colour?");

    work::work_once(&a, "host-a", &agent).await.unwrap().unwrap();
    assert!(a.mirror().join("tasks/blocked/T-0001.md").is_file(), "it waits, it is not done");
    assert!(!a.mirror().join("tasks/done/T-0001.md").exists());
    let events = || async {
        let (_, b) = a.call("GET", "/api/host/export?table=events&after=0&limit=100", None).await.unwrap();
        b["rows"].as_array().unwrap().iter().map(|r| serde_json::from_str::<serde_json::Value>(r["json"].as_str().unwrap()).unwrap()).collect::<Vec<_>>()
    };
    let card = events().await.into_iter().find(|e| e["kind"] == "decision").expect("posted");
    assert_eq!(card["ref"], "D-0001", "linked to the card, so the app shows buttons");
    assert_eq!(card["options"], serde_json::json!(["A: blue", "B: green"]));
    assert!(card["text"].as_str().unwrap().contains("Recommended: *A*"));
    // posting again does nothing
    assert_eq!(noop_agent::decisions::announce_pending(&a, "host-a").await.unwrap(), 0);

    assert!(noop_agent::decisions::answer(&a, "D-0001", "A", "owner", "").unwrap());
    std::fs::remove_file(a.mirror().join("tasks/inbox/T-0001.md")).unwrap();
    task(&a, "T-0002", "paint the footer", "high");
    noop_agent::commit(&a, "more").await.unwrap();
    work::work_once(&a, "host-a", &agent).await.unwrap().unwrap();
    let t = work::read_doc(&a.mirror().join("tasks/inbox/T-0002.md")).unwrap();
    assert!(t.body.contains("> A: blue"), "resumed with the earlier answer: {}", t.body);
    assert_eq!(events().await.iter().filter(|e| e["kind"] == "decision").count(), 1, "the owner was not asked twice");
    std::fs::remove_dir_all(h).ok();
}

struct Follows;
impl Agent for Follows {
    fn run<'a>(&'a self, _p: &'a str, _c: &'a Path) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>> {
        Box::pin(async { Ok("Done.\n\n```followups\n[{\"title\":\"Check it again\",\"details\":\"later\"}]\n```".to_string()) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn follow_ups_stop_at_the_depth_limit_and_say_so() {
    let base = server().await;
    let h = home("depth");
    let a = Ctx::new(&base, "k", &h);
    std::fs::write(a.mirror().join("config.toml"), "[autonomy]\nlevel = \"autonomous\"\n[fleet]\nmax_followup_depth = 1\n").unwrap();
    task(&a, "T-0001", "start", "high");
    noop_agent::commit(&a, "plan").await.unwrap();

    work::work_once(&a, "host-a", &Follows).await.unwrap().unwrap();
    let child = work::read_doc(&a.mirror().join("tasks/inbox/T-0002.md")).expect("one generation is allowed");
    assert_eq!(child.meta.get("depth").map(String::as_str), Some("1"));

    work::work_once(&a, "host-a", &Follows).await.unwrap().unwrap();
    assert!(!a.mirror().join("tasks/inbox/T-0003.md").exists(), "the next generation is not created");
    let done = std::fs::read_to_string(a.mirror().join("tasks/done/T-0002.md")).unwrap();
    assert!(done.contains("Followups not created") && done.contains("Check it again"), "{done}");
    std::fs::remove_dir_all(h).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_machine_with_no_workers_takes_no_task() {
    let base = server().await;
    let h = home("noworkers");
    let a = Ctx::new(&base, "k", &h);
    std::fs::write(a.mirror().join("config.toml"), "[host]\nmax_parallel = 0\n").unwrap();
    task(&a, "T-0001", "start", "high");
    noop_agent::commit(&a, "plan").await.unwrap();
    assert!(work::work_once(&a, "host-a", &Fake).await.unwrap().is_none());
    assert!(a.mirror().join("tasks/inbox/T-0001.md").is_file());
    std::fs::remove_dir_all(h).ok();
}
