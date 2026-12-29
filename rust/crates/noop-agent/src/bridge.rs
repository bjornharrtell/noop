//! The owner's messages reach this machine, and it answers them in the chat.
//!
//! The server queues an inbox item per owner message (`{"type":"message","event":{…}}`). This drains them in order,
//! keeping a cursor, answers each through the agent, and posts the answer back as a `notice` event, which is what the app
//! shows in the chat. Other item types belong to other parts of the fleet and are skipped here.

use std::path::PathBuf;

use crate::work::Agent;
use crate::Ctx;

/// What one drain did.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Step {
    /// Owner messages answered.
    pub answered: usize,
    /// Cursor after this drain, acknowledged to the server.
    pub after: i64,
    /// A settings, channel or cancel item arrived, so the shared files were pulled again.
    pub files: bool,
}

fn cursor_path(ctx: &Ctx) -> PathBuf {
    ctx.home.join("inbox.json")
}

fn load_cursor(ctx: &Ctx) -> i64 {
    std::fs::read_to_string(cursor_path(ctx))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("after").and_then(|a| a.as_i64()))
        .unwrap_or(0)
}

fn save_cursor(ctx: &Ctx, after: i64) -> Result<(), String> {
    std::fs::create_dir_all(&ctx.home).ok();
    std::fs::write(cursor_path(ctx), format!("{{\"after\":{after}}}")).map_err(|e| format!("cursor: {e}"))
}

/// Take the next items, answer owner messages, and acknowledge up to the last one seen.
///
/// `wait_secs` holds the request open when the inbox is empty (the server caps it at 25 s), so an idle machine asks
/// rarely instead of spinning.
pub async fn step(ctx: &Ctx, host: &str, agent: &dyn Agent, wait_secs: u64) -> Result<Step, String> {
    let mut after = load_cursor(ctx);
    let mut out = Step { answered: 0, after, files: false };
    let (code, body) = ctx.call("GET", &format!("/api/host/inbox?after={after}&wait={}", wait_secs.min(25)), None).await?;
    if code != 200 {
        return Err(format!("inbox: server answered {code}"));
    }
    for item in body.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
        if let Some(seq) = item.get("seq").and_then(|v| v.as_i64()) {
            after = after.max(seq);
        }
        let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if kind != "message" {
            match kind {
                // the owner changed a setting: merge the patch into this machine's config.toml and share it
                "settings" => {
                    if let Some(patch) = item.get("patch") {
                        let mut clean = patch.clone();
                        let has_github = clean.get("github").is_some();
                        if let Some(gh) = clean.get("github").cloned() {
                            clean["github"] = crate::prs::sanitize_github_patch(&gh);
                        }
                        if apply_settings(ctx, &clean)? {
                            crate::commit(ctx, "settings from the app").await?;
                            out.files = true;
                        }
                        if has_github {
                            let _ = crate::prs::sync_repos_with_config(ctx).await;
                        }
                    }
                }
                // the owner cancelled a task or marked it done: apply it to the shared files
                "cancel" => {
                    if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                        let done = item.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
                        crate::pull(ctx).await?;
                        if crate::cancel::apply(ctx, host, id, done)? != "not found" {
                            crate::commit(ctx, &format!("[{host}] {} {id}", if done { "finish" } else { "cancel" })).await?;
                        }
                        out.files = true;
                    }
                }
                // Pull Requests decision workspace actions from the app
                "pr_refresh" => {
                    let force = item.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
                    let repo = item.get("repo").and_then(|v| v.as_str());
                    if let Err(e) = crate::prs::refresh(ctx, force, repo).await {
                        journal(ctx, host, &format!("pr refresh failed: {}", first_line(&e)));
                    }
                }
                "pr_detail" => {
                    let repo = item.get("repo").and_then(|v| v.as_str()).unwrap_or("");
                    let number = item.get("number").and_then(|v| v.as_u64()).unwrap_or(0);
                    if !repo.is_empty() && number > 0 {
                        let _ = crate::prs::hydrate_detail(ctx, repo, number).await;
                    }
                }
                "pr_merge" => {
                    if let Err(e) = crate::prs::owner_merge(ctx, host, &item).await {
                        journal(ctx, host, &format!("pr merge failed: {}", first_line(&e)));
                    }
                }
                "pr_title" => {
                    if let Err(e) = crate::prs::owner_edit_title(ctx, &item).await {
                        journal(ctx, host, &format!("pr title edit failed: {}", first_line(&e)));
                    }
                }
                "pr_override" => {
                    if let Err(e) = crate::prs::owner_override(ctx, host, &item).await {
                        journal(ctx, host, &format!("pr override failed: {}", first_line(&e)));
                    }
                }
                "pr_action" => {
                    if let Err(e) = crate::prs::dispatch_action(ctx, host, &item).await {
                        journal(ctx, host, &format!("pr action failed: {}", first_line(&e)));
                    }
                }
                // the owner edited a channel's goal, name, or archived state from the app
                "channel" => {
                    if let Some(slug) = item.get("slug").and_then(|v| v.as_str()) {
                        let goal = item.get("goal").and_then(|v| v.as_str());
                        let archived = item.get("archived").and_then(|v| v.as_bool());
                        let name = item.get("name").and_then(|v| v.as_str());
                        crate::pull(ctx).await?;
                        if crate::channels::update(ctx, slug, goal, archived, name)? {
                            journal(ctx, host, &format!("📺 channel {slug} updated"));
                            crate::commit(ctx, &format!("[{host}] channel {slug}")).await?;
                        }
                        out.files = true;
                    }
                }
                // a fleet update is written to the shared files: pull them in
                "update" => out.files = true,
                _ => {}
            }
            continue;
        }
        let text = item
            .get("event")
            .and_then(|e| e.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        let event = item.get("event");
        let files: Vec<&str> = event.and_then(|e| e.get("attachments")).and_then(|a| a.as_array()).into_iter().flatten().filter_map(|v| v.as_str()).collect();
        if text.trim().is_empty() && files.is_empty() {
            continue;
        }
        // what the owner wrote in a channel is answered there
        let channel = event.and_then(|e| e.get("channel")).and_then(|c| c.as_str()).filter(|c| !c.is_empty());
        let said_only = text;
        let text = crate::attachments::with_attachments(ctx, &said_only, &files).await;
        // an answer to a decision card or a proposals batch: by its ref (a card's buttons) or a leading id (`D-0001 A`)
        let event_ref = item.get("event").and_then(|e| e.get("ref")).and_then(|r| r.as_str()).unwrap_or("");
        if let Some((card, answer)) = card_answer(event_ref, &said_only) {
            crate::pull(ctx).await?;
            let held: Vec<String> = crate::decisions::open(ctx).iter().filter(|c| c.id == card).flat_map(|c| crate::decisions::card_tasks(&c.meta)).collect();
            let applied = if card.starts_with('P') {
                crate::proposals::resolve(ctx, &card, &answer, "owner")?
            } else {
                crate::decisions::answer(ctx, &card, &answer, "owner", "")?
            };
            if applied {
                // files sent with the answer go to the tasks it resumes
                if !files.is_empty() {
                    for task in &held {
                        crate::followup::add(ctx, task, &text)?;
                    }
                }
                journal(ctx, host, &format!("💬 {card} answered by the owner: {}", first_line(&answer)));
                crate::commit(ctx, &format!("[{host}] answer {card}")).await?;
                out.answered += 1;
                continue;
            }
            // if the card was already withdrawn, tell the owner instead of passing their answer to chat (upstream f5d1135)
            if let Some(reason) = crate::decisions::withdrawn_reason(ctx, &card) {
                let msg = format!("{card} was already withdrawn ({reason}); your answer was not used.");
                reply(ctx, host, &msg, channel).await?;
                out.answered += 1;
                continue;
            }
            // not an open card here (already answered, or words without a pick): the message goes on as chat
        }
        // written on a task's page or in reply to it: it belongs to that task, as the owner chose; no guess needed
        let on_task = item.get("event").and_then(|e| e.get("ref")).and_then(|r| r.as_str()).filter(|r| r.starts_with("T-"));
        if let Some(id) = on_task {
            if follow_up(ctx, host, id, &text, None, channel).await? {
                out.answered += 1;
                continue;
            }
        }
        let mem = crate::context::relevant_memory(ctx, &text);
        let mem = if mem.is_empty() { String::new() } else { format!("Relevant memory:\n{}\n\n", mem.join("\n")) };
        let prompt = format!(
            "You are Noop, the owner's chief of staff, running on their machine. Now: {} {} (this machine's time). \
The owner wrote:\n\n{text}\n\n\
{mem}{}\n\n\
Decide what this is:\n\
- about an existing task, open or finished (a correction, \"again\", more requirements, the next step of it): amend that task;\n\
  amending a finished task reopens it under the same id\n\
- stopping/cancelling/finishing a task: cancel\n\
- changing a task's priority: priority (urgent|high|normal|low)\n\
- moving a task to another agent or machine: reassign\n\
- saving a lasting owner preference or rule to memory/*.md: remember\n\
- new real work (fix, build, investigate, review, prepare a release: anything that takes more than a minute) means a task\n\
  (include optional \"repo\": \"owner/name\" and \"agent\": \"<member>\" when clear)\n\
- a question, a status check or small talk means an answer, from the tasks above when it is about them\n\
Merging, releasing, publishing and touching credentials are the owner's call: still create the task, and its run asks.\n\
Reply with ONE JSON object and nothing else:\n\
{{\"action\":\"amend\",\"id\":\"T-0000\",\"text\":\"<one line to the owner>\"}}\n\
or {{\"action\":\"cancel\",\"id\":\"T-0000\",\"done\":false,\"text\":\"<one line to the owner>\"}}\n\
or {{\"action\":\"priority\",\"id\":\"T-0000\",\"priority\":\"high\",\"text\":\"<one line to the owner>\"}}\n\
or {{\"action\":\"reassign\",\"id\":\"T-0000\",\"agent\":\"lead\",\"host\":\"any\",\"text\":\"<one line to the owner>\"}}\n\
or {{\"action\":\"remember\",\"file\":\"memory/owner.md\",\"text\":\"<rule to save>\",\"reply\":\"<one line to the owner>\"}}\n\
or {{\"action\":\"task\",\"title\":\"<under 80 characters>\",\"details\":\"<what to do, as much context as helps>\",\"repo\":\"<optional owner/name>\",\"agent\":\"lead\",\"priority\":\"normal\",\"text\":\"<one line to the owner>\"}}\n\
or {{\"action\":\"reply\",\"text\":\"<the answer, two or three sentences>\"}}.",
            crate::work::today(),
            crate::work::hhmm(),
            crate::followup::context(ctx)
        );
        match agent.run(&prompt, &ctx.mirror()).await {
            Ok(answer) => {
                let json = json_object(&answer);
                let action = json.as_ref().and_then(|j| j.get("action")).and_then(|v| v.as_str()).unwrap_or("reply");
                let text_to_owner = json
                    .as_ref()
                    .and_then(|j| j.get("text"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(str::to_string);
                if action == "cancel" {
                    let id = json.as_ref().and_then(|j| j.get("id")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let done = json.as_ref().and_then(|j| j.get("done")).and_then(|v| v.as_bool()).unwrap_or(false);
                    crate::pull(ctx).await?;
                    let res = crate::cancel::apply(ctx, host, &id, done)?;
                    if res != "not found" {
                        crate::commit(ctx, &format!("[{host}] {} {id}", if done { "finish" } else { "cancel" })).await?;
                        let fallback = format!("{id} {res}.");
                        reply(ctx, host, text_to_owner.as_deref().unwrap_or(&fallback), channel).await?;
                        out.answered += 1;
                        continue;
                    }
                }
                if action == "priority" {
                    let id = json.as_ref().and_then(|j| j.get("id")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let prio = json.as_ref().and_then(|j| j.get("priority")).and_then(|v| v.as_str()).unwrap_or("normal").trim();
                    crate::pull(ctx).await?;
                    if set_task_priority(ctx, &id, prio)? {
                        journal(ctx, host, &format!("↕️ {id} priority → {prio} (owner chat)"));
                        crate::commit(ctx, &format!("[{host}] priority {id} {prio}")).await?;
                        let fallback = format!("Set {id} priority to {prio}.");
                        reply(ctx, host, text_to_owner.as_deref().unwrap_or(&fallback), channel).await?;
                        out.answered += 1;
                        continue;
                    }
                }
                if action == "reassign" {
                    let id = json.as_ref().and_then(|j| j.get("id")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let to_agent = json.as_ref().and_then(|j| j.get("agent")).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
                    let to_host = json.as_ref().and_then(|j| j.get("host")).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
                    crate::pull(ctx).await?;
                    if let Some(moved) = reassign_task(ctx, &id, to_agent, to_host)? {
                        journal(ctx, host, &format!("🔀 {id} reassigned ({moved})"));
                        crate::commit(ctx, &format!("[{host}] reassign {id}")).await?;
                        let fallback = format!("Reassigned {id} ({moved}).");
                        reply(ctx, host, text_to_owner.as_deref().unwrap_or(&fallback), channel).await?;
                        out.answered += 1;
                        continue;
                    }
                }
                if action == "remember" {
                    let file = json.as_ref().and_then(|j| j.get("file")).and_then(|v| v.as_str()).unwrap_or("memory/owner.md").trim();
                    let note = json.as_ref().and_then(|j| j.get("text")).and_then(|v| v.as_str()).unwrap_or("").trim();
                    let say = json.as_ref().and_then(|j| j.get("reply")).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
                    crate::pull(ctx).await?;
                    if remember_note(ctx, file, note)? {
                        journal(ctx, host, &format!("🧠 remembered in {file}: {}", first_line(note)));
                        crate::commit(ctx, &format!("[{host}] remember in {file}")).await?;
                        let fallback = format!("Saved to {file}.");
                        reply(ctx, host, say.unwrap_or(&fallback), channel).await?;
                        out.answered += 1;
                        continue;
                    }
                }
                if action == "amend" {
                    let id = json.as_ref().and_then(|j| j.get("id")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    if follow_up(ctx, host, &id, &text, text_to_owner.as_deref(), channel).await? {
                        out.answered += 1;
                        continue;
                    }
                    // no such task: the message still must not be lost, so it becomes one below
                }
                if action == "task" || action == "amend" {
                    let title = json.as_ref().and_then(|j| j.get("title")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let title = if title.is_empty() && action == "amend" { first_line(&text) } else { title };
                    // the same work as an open task goes into that task instead of becoming a second one
                    if let Some((dup, _)) = (!title.is_empty()).then(|| crate::followup::similar_open(ctx, &title)).flatten() {
                        if follow_up(ctx, host, &dup, &text, None, channel).await? {
                            out.answered += 1;
                            continue;
                        }
                    }
                    if !title.is_empty() {
                        let details = json.as_ref().and_then(|j| j.get("details")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let priority = json.as_ref().and_then(|j| j.get("priority")).and_then(|v| v.as_str()).unwrap_or("normal");
                        let chosen_agent = json
                            .as_ref()
                            .and_then(|j| j.get("agent"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|a| !a.is_empty() && !a.contains(['/', '\\', '.']) && ctx.mirror().join("agents").join(a).is_dir())
                            .unwrap_or("lead");
                        let repo = json
                            .as_ref()
                            .and_then(|j| j.get("repo"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|r| !r.is_empty() && !r.contains(".."));
                        // the run needs the files too, not only the model's summary of the message
                        let details = if files.is_empty() { details } else { format!("{details}\n\n{text}") };
                        let id = crate::work::queue_task(ctx, &title, &details, priority, chosen_agent, "owner")?;
                        if let Some(r) = repo {
                            let p = ctx.mirror().join(format!("tasks/inbox/{id}.md"));
                            if let Ok(mut d) = crate::work::read_doc(&p) {
                                d.meta.insert("repo".into(), r.to_string());
                                let _ = crate::work::write_doc(&p, &d.meta, &d.body);
                            }
                        }
                        if let Some(channel) = channel {
                            crate::work::set_channel(ctx, &id, channel)?;
                        }
                        crate::commit(ctx, &format!("task {id} from the owner")).await?;
                        let line = text_to_owner.unwrap_or_else(|| format!("On it: {id} {title}"));
                        reply(ctx, host, &line, channel).await?;
                        journal(ctx, host, &format!("task {id} from the owner: {title}"));
                        out.answered += 1;
                        continue;
                    }
                }
                // a plain answer, or a task without a title: say what the agent said, as before
                match text_to_owner.or_else(|| Some(answer.trim().to_string())).filter(|t| !t.is_empty()) {
                    Some(t) => {
                        reply(ctx, host, &t, channel).await?;
                        out.answered += 1;
                    }
                    None => journal(ctx, host, "a reply came back empty; nothing was posted"),
                }
            }
            // the owner is never shown a raw failure; it goes to the journal for the fleet to see
            Err(e) => journal(ctx, host, &format!("could not answer the owner: {}", first_line(&e))),
        }
    }
    if out.files {
        crate::pull(ctx).await?;
    }
    save_cursor(ctx, after)?;
    out.after = after;
    Ok(out)
}

/// The card an owner message answers, and the answer: `ref` `D-0001` with text `A`, or text `D-0001 A`.
pub fn card_answer(event_ref: &str, text: &str) -> Option<(String, String)> {
    let is_card = |s: &str| {
        let b = s.as_bytes();
        s.len() == 6 && (b[0] == b'D' || b[0] == b'P') && b[1] == b'-' && s[2..].bytes().all(|c| c.is_ascii_digit())
    };
    let t = text.trim();
    let first = t.split_whitespace().next().unwrap_or("").trim_end_matches([':', '：', ',']);
    if is_card(first) {
        let rest = t[t.find(first).unwrap_or(0) + first.len()..].trim_start_matches([':', '：', ',']).trim();
        return (!rest.is_empty()).then(|| (first.to_string(), rest.to_string()));
    }
    (is_card(event_ref) && !t.is_empty()).then(|| (event_ref.to_string(), t.to_string()))
}

/// Add the owner's message to task `id` and tell them where it went. False when there is no such task.
async fn follow_up(ctx: &Ctx, host: &str, id: &str, text: &str, said: Option<&str>, channel: Option<&str>) -> Result<bool, String> {
    crate::pull(ctx).await?;
    let Some((what, title)) = crate::followup::add(ctx, id, text)? else { return Ok(false) };
    let (log, line) = match &what {
        crate::followup::Added::Added => (format!("owner added to {id}"), format!("Added to {id}: {title}")),
        crate::followup::Added::Reopened => (format!("{id} reopened by the owner"), format!("Reopened {id}: {title}")),
        crate::followup::Added::Answered(card) => (format!("{card} answered from chat for {id}"), format!("Answered {card}; {id} continues: {title}")),
    };
    journal(ctx, host, &format!("💬 {log}: {}", first_line(text)));
    crate::commit(ctx, &format!("[{host}] chat follow-up {id}")).await?;
    reply(ctx, host, said.filter(|s| !s.trim().is_empty()).unwrap_or(&line), channel).await?;
    Ok(true)
}

/// Post a chat message from this machine, the way the app shows an answer.
async fn reply(ctx: &Ctx, host: &str, text: &str, channel: Option<&str>) -> Result<(), String> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let mut body = serde_json::json!({
        "id": format!("{host}-{nanos}"),
        "from": host,
        "kind": "notice",
        "text": text,
    });
    if let Some(c) = channel {
        body["channel"] = c.into();
    }
    let (code, _) = ctx.call("POST", "/api/events", Some(body)).await?;
    if code == 200 {
        Ok(())
    } else {
        Err(format!("reply: server answered {code}"))
    }
}

/// Merge a settings patch (JSON, nested) into `config.toml`. Returns whether anything changed.
fn apply_settings(ctx: &Ctx, patch: &serde_json::Value) -> Result<bool, String> {
    let path = ctx.mirror().join("config.toml");
    let mut doc: toml::Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .unwrap_or_else(|| toml::Value::Table(toml::map::Map::new()));
    if !merge_toml(&mut doc, patch) {
        return Ok(false);
    }
    let text = toml::to_string_pretty(&doc).map_err(|e| format!("config.toml: {e}"))?;
    std::fs::write(&path, text).map_err(|e| format!("config.toml: {e}"))?;
    Ok(true)
}

/// Overlay JSON onto TOML, recursing into tables; returns whether a value actually changed.
fn merge_toml(dst: &mut toml::Value, patch: &serde_json::Value) -> bool {
    let Some(obj) = patch.as_object() else { return false };
    if !dst.is_table() {
        *dst = toml::Value::Table(toml::map::Map::new());
    }
    let table = dst.as_table_mut().expect("a table");
    let mut changed = false;
    for (k, v) in obj {
        if v.is_null() {
            changed |= table.remove(k).is_some();
            continue;
        }
        if v.is_object() {
            let entry = table.entry(k.clone()).or_insert_with(|| toml::Value::Table(toml::map::Map::new()));
            changed |= merge_toml(entry, v);
            continue;
        }
        let to = match v {
            serde_json::Value::String(s) => Some(toml::Value::String(s.clone())),
            serde_json::Value::Bool(b) => Some(toml::Value::Boolean(*b)),
            serde_json::Value::Number(n) => n.as_i64().map(toml::Value::Integer).or_else(|| n.as_f64().map(toml::Value::Float)),
            serde_json::Value::Array(a) => {
                let items: Option<Vec<toml::Value>> = a
                    .iter()
                    .map(|x| match x {
                        serde_json::Value::String(s) => Some(toml::Value::String(s.clone())),
                        serde_json::Value::Bool(b) => Some(toml::Value::Boolean(*b)),
                        serde_json::Value::Number(n) => n.as_i64().map(toml::Value::Integer),
                        _ => None,
                    })
                    .collect();
                items.map(toml::Value::Array)
            }
            _ => None,
        };
        if let Some(to) = to {
            if table.get(k) != Some(&to) {
                table.insert(k.clone(), to);
                changed = true;
            }
        }
    }
    changed
}

fn journal(ctx: &Ctx, host: &str, line: &str) {
    let date = crate::work::today();
    let path = ctx.mirror().join("journal").join(format!("{date}.md"));
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).ok();
    }
    let mut text = std::fs::read_to_string(&path).unwrap_or_else(|_| format!("# Journal {date}\n\n"));
    text.push_str(&format!("- {} `{host}` {line}\n", crate::work::hhmm()));
    std::fs::write(&path, text).ok();
}

fn first_line(s: &str) -> String {
    let l = s.lines().next().unwrap_or("").trim();
    l.chars().take(160).collect()
}

/// Change a task's priority (`urgent`, `high`, `normal`, `low`). Returns `true` if updated.
pub fn set_task_priority(ctx: &Ctx, id: &str, priority: &str) -> Result<bool, String> {
    if !matches!(priority, "urgent" | "high" | "normal" | "low") {
        return Ok(false);
    }
    let Some((_, path)) = crate::followup::find(ctx, id) else { return Ok(false) };
    let mut doc = crate::work::read_doc(&path)?;
    doc.meta.insert("priority".into(), priority.to_string());
    crate::work::write_doc(&path, &doc.meta, &doc.body)?;
    Ok(true)
}

/// Reassign a task to another agent and/or host (clearing stale `host:` requirement tags when host changes).
pub fn reassign_task(ctx: &Ctx, id: &str, agent: Option<&str>, host: Option<&str>) -> Result<Option<String>, String> {
    let Some((_, path)) = crate::followup::find(ctx, id) else { return Ok(None) };
    let mut doc = crate::work::read_doc(&path)?;
    let mut parts = Vec::new();
    if let Some(a) = agent.filter(|a| !a.is_empty() && !a.contains(['/', '\\', '.'])) {
        let prev = doc.meta.get("agent").cloned().unwrap_or_else(|| "lead".into());
        doc.meta.insert("agent".into(), a.to_string());
        parts.push(format!("agent {prev} → {a}"));
    }
    if let Some(h) = host.filter(|h| !h.is_empty() && !h.contains(['/', '\\'])) {
        let prev = doc.meta.get("host").cloned().unwrap_or_else(|| "any".into());
        doc.meta.insert("host".into(), h.to_string());
        if let Some(req) = doc.meta.get("requires").cloned() {
            let kept: Vec<&str> = req.split(',').map(str::trim).filter(|r| !r.is_empty() && !r.starts_with("host:")).collect();
            if kept.is_empty() {
                doc.meta.remove("requires");
            } else {
                doc.meta.insert("requires".into(), kept.join(", "));
            }
        }
        parts.push(format!("host {prev} → {h}"));
    }
    if parts.is_empty() {
        return Ok(None);
    }
    crate::work::write_doc(&path, &doc.meta, &doc.body)?;
    Ok(Some(parts.join(", ")))
}

/// Append a bullet line to a `memory/<name>.md` file (refuses path escapes and non-memory paths).
pub fn remember_note(ctx: &Ctx, rel: &str, text: &str) -> Result<bool, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(false);
    }
    let rel = rel.trim().trim_start_matches('/');
    let Some(name) = rel.strip_prefix("memory/") else { return Ok(false) };
    if name.contains('/') || name.contains("..") || !name.ends_with(".md") || name == "lessons.md" {
        return Ok(false);
    }
    let path = ctx.mirror().join("memory").join(name);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut body = std::fs::read_to_string(&path).unwrap_or_default();
    if !body.is_empty() && !body.ends_with('\n') {
        body.push('\n');
    }
    let line = if text.starts_with("- ") { text.to_string() } else { format!("- {text}") };
    body.push_str(&format!("{line}\n"));
    std::fs::write(&path, body).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

/// Connect to `WS /api/host/stream` and wake `nudge` whenever an inbox item arrives. Keeps reconnecting with backoff
/// on disconnects; callers also keep long-polling as a fallback when the socket is down.
pub async fn watch_host_stream(ctx: Ctx, nudge: std::sync::Arc<tokio::sync::Notify>, connected: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, http::HeaderValue, Message};

    // workspace builds pull both aws-lc-rs (reqwest) and ring (lettre) into rustls; pick one so wss:// never panics
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let ws_base = if let Some(rest) = ctx.url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = ctx.url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return;
    };
    let url = format!("{ws_base}/api/host/stream");
    let mut backoff = 5u64;
    loop {
        let mut req = match url.clone().into_client_request() {
            Ok(r) => r,
            Err(_) => return,
        };
        if let Ok(val) = HeaderValue::from_str(&format!("Bearer {}", ctx.token)) {
            req.headers_mut().insert("authorization", val);
        }
        match tokio_tungstenite::connect_async(req).await {
            Ok((mut ws, _)) => {
                backoff = 5;
                connected.store(true, std::sync::atomic::Ordering::Relaxed);
                // drain anything that arrived before the socket came up
                nudge.notify_one();
                let mut ping = tokio::time::interval(std::time::Duration::from_secs(45));
                loop {
                    tokio::select! {
                        msg = ws.next() => match msg {
                            Some(Ok(Message::Text(t))) => {
                                if let Ok(v) = serde_json::from_str::<serde_json::Value>(t.as_ref()) {
                                    if v.get("type").and_then(|x| x.as_str()) == Some("inbox") {
                                        nudge.notify_one();
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                            _ => {}
                        },
                        _ = ping.tick() => {
                            if ws.send(Message::Text("ping".into())).await.is_err() {
                                break;
                            }
                        }
                    }
                }
                connected.store(false, std::sync::atomic::Ordering::Relaxed);
            }
            Err(_) => {
                connected.store(false, std::sync::atomic::Ordering::Relaxed);
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

/// The first JSON object in a reply, if there is one.
fn json_object(s: &str) -> Option<serde_json::Value> {
    let start = s.find('{')?;
    let end = s[start..].rfind('}')? + start;
    serde_json::from_str(&s[start..=end]).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn card_answers() {
        assert_eq!(card_answer("D-0001", "A"), Some(("D-0001".into(), "A".into())));
        assert_eq!(card_answer("", "D-0002 B: but later"), Some(("D-0002".into(), "B: but later".into())));
        assert_eq!(card_answer("", "P-0003: 1,3"), Some(("P-0003".into(), "1,3".into())));
        assert_eq!(card_answer("T-0001", "A"), None);
        assert_eq!(card_answer("", "what about D-0001?"), None);
        assert_eq!(card_answer("", "D-0001"), None, "an id alone answers nothing");
    }

    #[test]
    fn chat_task_priority_reassign_and_remember() {
        let d = std::env::temp_dir().join(format!("noop-bridge-ops-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let c = Ctx::new("http://x", "k", &d);
        let id = crate::work::queue_task(&c, "Test task", "body", "normal", "lead", "owner").unwrap();
        let p = c.mirror().join(format!("tasks/inbox/{id}.md"));
        let mut doc = crate::work::read_doc(&p).unwrap();
        doc.meta.insert("requires".into(), "host:old-box, cli:cargo".into());
        crate::work::write_doc(&p, &doc.meta, &doc.body).unwrap();

        assert!(set_task_priority(&c, &id, "urgent").unwrap());
        assert!(!set_task_priority(&c, &id, "bogus").unwrap());
        let moved = reassign_task(&c, &id, Some("reporter"), Some("new-box")).unwrap().unwrap();
        assert!(moved.contains("reporter") && moved.contains("new-box"), "{moved}");
        let doc = crate::work::read_doc(&p).unwrap();
        assert_eq!(doc.meta.get("priority").map(String::as_str), Some("urgent"));
        assert_eq!(doc.meta.get("agent").map(String::as_str), Some("reporter"));
        assert_eq!(doc.meta.get("host").map(String::as_str), Some("new-box"));
        assert_eq!(doc.meta.get("requires").map(String::as_str), Some("cli:cargo"));

        assert!(remember_note(&c, "memory/owner.md", "Prefer concise PR titles").unwrap());
        assert!(!remember_note(&c, "../escape.md", "bad").unwrap());
        assert!(!remember_note(&c, "memory/lessons.md", "log").unwrap());
        let mem = std::fs::read_to_string(c.mirror().join("memory/owner.md")).unwrap();
        assert!(mem.contains("- Prefer concise PR titles"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
