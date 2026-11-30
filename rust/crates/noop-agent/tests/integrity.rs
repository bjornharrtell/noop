//! Torn-write protection against a real server: a zero-filled file is never pushed, a damaged memory file is restored
//! from its last good copy, and a damaged server copy never replaces a good local one.

use base64::Engine as _;
use noop_agent::Ctx;
use noop_server::app::{App, Config};

async fn server() -> String {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    let cfg = Config { hub_token: "k".into(), owners: vec![], en: true, ..Default::default() };
    let app = App::new(conn, cfg, None).unwrap();
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(noop_server::serve_on(app, l));
    base
}

fn home(tag: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("noop-integrity-it-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(d.join("data/memory")).unwrap();
    d
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_torn_memory_file_is_skipped_and_restored() {
    let base = server().await;
    let h = home("a");
    let a = Ctx::new(&base, "k", &h);
    let f = a.mirror().join("memory/taste.md");
    std::fs::write(&f, "likes short answers\n").unwrap();
    noop_agent::commit(&a, "learn").await.unwrap();
    noop_agent::integrity::guard(&a, "host-a", "2026-11-29"); // the running machine saw it good

    // power loss: the file keeps its length, its bytes are zeros
    std::fs::write(&f, [0u8; 600]).unwrap();
    let c = noop_agent::commit(&a, "after crash").await.unwrap();
    assert_eq!(c.pushed, 0, "a zero-filled file is not an edit");

    noop_agent::integrity::guard(&a, "host-a", "2026-11-30");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "likes short answers\n", "restored from the last good copy");
    assert_eq!(noop_agent::commit(&a, "restored").await.unwrap().pushed, 1, "only the journal line: the file matches the server");
    let journal = std::fs::read_to_string(a.mirror().join(format!("journal/{}.md", noop_agent::work::today()))).unwrap();
    assert!(journal.contains("memory/taste.md was zero-filled"), "{journal}");
    assert!(h.join("memory-snapshots/2026-11-30/memory/taste.md").is_file(), "today's snapshot");
    std::fs::remove_dir_all(h).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_damaged_server_copy_does_not_replace_a_good_local_file() {
    let base = server().await;
    let (ha, hb) = (home("b"), home("c"));
    let (a, b) = (Ctx::new(&base, "k", &ha), Ctx::new(&base, "k", &hb));
    std::fs::write(a.mirror().join("memory/taste.md"), "good\n").unwrap();
    let first = noop_agent::commit(&a, "learn").await.unwrap();
    noop_agent::pull(&b).await.unwrap();

    // a machine without the guard pushes zeros over it
    let zeros = base64::engine::general_purpose::STANDARD.encode([0u8; 300]);
    let (code, _) = b
        .call("POST", "/api/files/commit", Some(serde_json::json!({ "msg": "torn", "changes": [
            { "path": "memory/taste.md", "base_version": 1, "content": zeros } ] })))
        .await
        .unwrap();
    assert_eq!(code, 200);
    assert!(first.rev > 0);

    noop_agent::pull(&a).await.unwrap();
    assert_eq!(std::fs::read_to_string(a.mirror().join("memory/taste.md")).unwrap(), "good\n", "the good copy stays");
    let c = noop_agent::commit(&a, "repair").await.unwrap();
    assert_eq!(c.pushed, 1, "and is sent over the damaged one");
    noop_agent::pull(&b).await.unwrap();
    assert_eq!(std::fs::read_to_string(b.mirror().join("memory/taste.md")).unwrap(), "good\n");
    for h in [ha, hb] {
        std::fs::remove_dir_all(h).ok();
    }
}
