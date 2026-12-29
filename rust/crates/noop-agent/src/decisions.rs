//! Decisions: an agent asks, the fleet either follows a precedent or asks the owner.
//!
//! Ported from src/decisions.ts. A card is `decisions/open/D-####.md`; its task waits in `tasks/blocked/`. Answering
//! closes the card into `decisions/closed/` and puts the task back in the inbox with the answer attached, so the next run
//! continues with the owner's choice. A precedent — a closed card with the same question and the same answer — settles a
//! repeat question without bothering the owner, which is what the TypeScript client's judge did.

use std::collections::BTreeMap;

use crate::work::{read_doc, write_doc};
use crate::Ctx;

/// A decision card.
#[derive(Debug, Clone, Default)]
pub struct Card {
    pub id: String,
    pub task: String,
    pub question: String,
    pub options: String,
    pub agent: String,
    pub meta: BTreeMap<String, String>,
    pub body: String,
}

fn dir(ctx: &Ctx, kind: &str) -> std::path::PathBuf {
    ctx.mirror().join("decisions").join(kind)
}

fn cards(ctx: &Ctx, kind: &str) -> Vec<Card> {
    let Ok(rd) = std::fs::read_dir(dir(ctx, kind)) else { return Vec::new() };
    let mut out: Vec<Card> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("md"))
        .filter_map(|p| {
            let doc = read_doc(&p).ok()?;
            Some(Card {
                id: doc.meta.get("id").cloned().unwrap_or_else(|| p.file_stem().unwrap_or_default().to_string_lossy().to_string()),
                task: doc.meta.get("task").cloned().unwrap_or_default(),
                question: doc.meta.get("question").cloned().unwrap_or_default(),
                options: doc.meta.get("options").map(|s| s.split(" | ").collect::<Vec<_>>().join("\n")).unwrap_or_default(),
                agent: doc.meta.get("agent").cloned().unwrap_or_default(),
                meta: doc.meta,
                body: doc.body,
            })
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Cards waiting for the owner.
pub fn open(ctx: &Ctx) -> Vec<Card> {
    cards(ctx, "open")
}

/// Answered and superseded cards, newest first by id.
pub fn closed(ctx: &Ctx) -> Vec<Card> {
    cards(ctx, "closed")
}

/// `D-0001` style, after the highest existing card of either state.
pub fn next_id(ctx: &Ctx) -> String {
    let mut max = 0u32;
    for kind in ["open", "closed"] {
        let Ok(rd) = std::fs::read_dir(dir(ctx, kind)) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(n) = name.strip_prefix("D-").and_then(|n| n.trim_end_matches(".md").parse::<u32>().ok()) {
                max = max.max(n);
            }
        }
    }
    format!("D-{:04}", max + 1)
}

/// The same question differs between runs only in spacing and a trailing mark.
#[allow(dead_code)]
fn question_key(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .trim_end_matches(['?', '？', '!', '！', '。', '.'])
        .to_string()
}

/// Open a card for a task that cannot go on without the owner. One open card per task: a re-run refreshes it instead of
/// adding a second one (the TypeScript client learned this the hard way with D-0007 and D-0008).
pub fn open_card(
    ctx: &Ctx,
    task: &BTreeMap<String, String>,
    question: &str,
    options: &[&str],
    agent: &str,
    body: &str,
) -> Result<Card, String> {
    let task_id = task.get("id").cloned().unwrap_or_default();
    let card = if let Some(mut existing) = open(ctx).into_iter().find(|c| c.task == task_id) {
        existing.question = question.to_string();
        existing.options = if options.is_empty() { "A: approve\nB: reject".into() } else { options.join("\n") };
        existing.body = body.to_string();
        // a new question is posted again
        existing.meta.remove("announced");
        existing.meta.remove("recommendation");
        write_card(ctx, &existing)?;
        existing
    } else {
        let card = Card {
            id: next_id(ctx),
            task: task_id.clone(),
            question: question.to_string(),
            options: if options.is_empty() { "A: approve\nB: reject".into() } else { options.join("\n") },
            agent: agent.to_string(),
            meta: BTreeMap::new(),
            body: body.to_string(),
        };
        write_card(ctx, &card)?;
        card
    };
    // the task waits for the answer instead of being retried in a loop; a refreshed card blocks it too, or the task
    // would keep running and refreshing its card
    let from = ctx.mirror().join(format!("tasks/inbox/{task_id}.md"));
    if from.is_file() {
        let mut meta = task.clone();
        meta.remove("claimed_by");
        meta.remove("started");
        meta.insert("blocked_on".into(), card.id.clone());
        write_doc(&ctx.mirror().join(format!("tasks/blocked/{task_id}.md")), &meta, body)?;
        std::fs::remove_file(&from).map_err(|e| format!("{}: {e}", from.display()))?;
    }
    Ok(card)
}

fn write_card(ctx: &Ctx, card: &Card) -> Result<(), String> {
    let mut meta = card.meta.clone();
    meta.insert("id".into(), card.id.clone());
    meta.insert("task".into(), card.task.clone());
    meta.insert("question".into(), card.question.clone());
    meta.insert("options".into(), card.options.replace('\n', " | "));
    if !card.agent.is_empty() {
        meta.insert("agent".into(), card.agent.clone());
    }
    write_doc(&dir(ctx, "open").join(format!("{}.md", card.id)), &meta, &card.body)
}

/// Answer a card: close it and put its task back in the inbox with the answer.
pub fn answer(ctx: &Ctx, id: &str, answer: &str, by: &str, note: &str) -> Result<bool, String> {
    let path = dir(ctx, "open").join(format!("{id}.md"));
    if !path.is_file() {
        return Ok(false);
    }
    let doc = read_doc(&path)?;
    let mut meta = doc.meta.clone();
    meta.insert("answer".into(), answer.to_string());
    meta.insert("answered_by".into(), by.to_string());
    meta.insert("answered".into(), crate::work::today());
    let body = format!("{}\n## Answer ({by})\n{answer}\n{}", doc.body.trim_end(), if note.is_empty() { String::new() } else { format!("{note}\n") });
    write_doc(&dir(ctx, "closed").join(format!("{id}.md")), &meta, &body)?;
    std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;

    // a supervisor card covers several tasks (`tasks`); every other card has one (`task`)
    let question = doc.meta.get("question").cloned().unwrap_or_default();
    for task in card_tasks(&doc.meta) {
        resume(ctx, &task, id, &question, answer, by)?;
    }
    Ok(true)
}

/// Withdraw an open decision card that nobody needs to answer any more (upstream f5d1135, #702).
/// Never sets `gate_override`; refuses proposal batches, supervisor stall cards and already closed cards.
/// Returns the task ids requeued, or `Err` explaining why withdrawal was refused.
pub fn withdraw(ctx: &Ctx, id: &str, reason: &str) -> Result<Vec<String>, String> {
    let reason = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    let reason: String = reason.chars().take(300).collect();
    if reason.is_empty() {
        return Err("withdrawal requires a one-line reason".into());
    }
    if !id.starts_with("D-") {
        return Err(format!("{id}: only decision cards (D-####) can be withdrawn"));
    }
    let path = dir(ctx, "open").join(format!("{id}.md"));
    if !path.is_file() {
        return Err(format!("{id} is not open"));
    }
    let doc = read_doc(&path)?;
    if doc.meta.contains_key("supervisor_cause") {
        return Err(format!("{id} is a supervisor stall card and stays with the owner"));
    }
    if doc.meta.get("kind").is_some_and(|k| matches!(k.as_str(), "proposals" | "menu" | "slack" | "discord")) {
        return Err(format!("{id} can only be closed by the owner"));
    }
    let mut meta = doc.meta.clone();
    meta.insert("status".into(), "withdrawn".into());
    meta.insert("answered_by".into(), "system".into());
    meta.insert("answered".into(), crate::work::today());
    meta.insert("withdrawn_reason".into(), reason.clone());
    meta.remove("answer");
    meta.remove("gate_override");
    let body = format!("{}\n## Withdrawn (system)\n{reason}\n", doc.body.trim_end());
    write_doc(&dir(ctx, "closed").join(format!("{id}.md")), &meta, &body)?;
    std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;

    let mut woken = Vec::new();
    for task in card_tasks(&doc.meta) {
        let blocked = ctx.mirror().join(format!("tasks/blocked/{task}.md"));
        if !blocked.is_file() {
            continue;
        }
        let tdoc = read_doc(&blocked)?;
        let mut tmeta = tdoc.meta.clone();
        tmeta.remove("blocked_on");
        tmeta.remove("decision");
        tmeta.remove("status");
        tmeta.remove("gate_override");
        let tbody = format!(
            "{}\n\n## Decision {id} withdrawn\n{reason}\nContinue or close the task accordingly.\n",
            tdoc.body.trim_end()
        );
        write_doc(&ctx.mirror().join(format!("tasks/inbox/{task}.md")), &tmeta, &tbody)?;
        std::fs::remove_file(&blocked).map_err(|e| format!("{}: {e}", blocked.display()))?;
        woken.push(task);
    }
    Ok(woken)
}

/// Tell the chat timeline (and any channel digest) that card `id` was withdrawn so its options disable.
pub async fn announce_withdrawn(ctx: &Ctx, host: &str, id: &str, reason: &str) -> Result<(), String> {
    let event = serde_json::json!({
        "id": format!("withdraw-{id}"),
        "from": host,
        "kind": "system",
        "ref": id,
        "text": format!("Withdrawn {id}: {reason}"),
        "withdrawn": reason,
    });
    let (code, _) = ctx.call("POST", "/api/events", Some(event)).await?;
    if code == 200 {
        Ok(())
    } else {
        Err(format!("event: server answered {code}"))
    }
}

/// The tasks a card holds: `tasks` (comma-separated) when present, else `task`.
pub fn card_tasks(meta: &BTreeMap<String, String>) -> Vec<String> {
    let list = meta.get("tasks").filter(|s| !s.trim().is_empty()).or_else(|| meta.get("task")).cloned().unwrap_or_default();
    list.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// If card `id` was previously withdrawn (in `decisions/closed/` with `status: withdrawn`), return its reason.
pub fn withdrawn_reason(ctx: &Ctx, id: &str) -> Option<String> {
    let path = dir(ctx, "closed").join(format!("{id}.md"));
    let doc = read_doc(&path).ok()?;
    if doc.meta.get("status").map(String::as_str) != Some("withdrawn") {
        return None;
    }
    Some(
        doc.meta
            .get("withdrawn_reason")
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "no longer needed".into()),
    )
}

fn contains_phrase(hay: &str, phrase: &str) -> bool {
    let bytes = hay.as_bytes();
    let mut off = 0;
    while let Some(i) = hay[off..].find(phrase) {
        let start = off + i;
        let end = start + phrase.len();
        let left_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        off = start + 1;
    }
    false
}

/// Infer scoped gate override classes (`merge`, `release`, `publish`, `delete`, `push_main`) from an owner's
/// affirmative answer to a decision card. Returns empty for rejections, waits, or non-owner answers.
pub fn infer_gate_overrides(question: &str, options: &str, answer: &str) -> Vec<String> {
    let chosen_raw = {
        let letter = |s: &str| s.split([':', '：']).next().unwrap_or("").trim().to_ascii_uppercase();
        let a_let = letter(answer);
        options
            .split(" | ")
            .find(|o| !a_let.is_empty() && a_let.len() <= 2 && letter(o) == a_let)
            .map(|o| o.split_once([':', '：']).map(|(_, t)| t.trim()).unwrap_or(o))
            .unwrap_or(answer.trim())
    };
    let low = chosen_raw.to_ascii_lowercase();
    let neg = [
        "no", "not", "don't", "do not", "reject", "cancel", "drop", "skip", "wait", "hold", "leave", "keep open", "abort", "decline", "stop",
    ];
    if neg.iter().any(|n| contains_phrase(&low, n)) {
        return Vec::new();
    }
    let generic_yes = ["yes", "approve", "approved", "go ahead", "proceed", "ok", "okay", "do it", "ship it", "confirm"];
    let hay = if generic_yes.iter().any(|y| contains_phrase(&low, y)) {
        format!("{low} {}", question.to_ascii_lowercase())
    } else {
        low
    };
    let mut out = Vec::new();
    if contains_phrase(&hay, "merge") {
        out.push("merge".into());
    }
    if contains_phrase(&hay, "release") || contains_phrase(&hay, "tag") {
        out.push("release".into());
    }
    if contains_phrase(&hay, "publish") {
        out.push("publish".into());
    }
    if contains_phrase(&hay, "delete") {
        out.push("delete".into());
    }
    if contains_phrase(&hay, "push to main") || contains_phrase(&hay, "push main") || contains_phrase(&hay, "push to master") {
        out.push("push_main".into());
    }
    out
}

/// Put a task blocked on card `id` back in the inbox with the card's answer. False when it is not blocked.
pub fn resume(ctx: &Ctx, task: &str, id: &str, question: &str, answer: &str, by: &str) -> Result<bool, String> {
    let blocked = ctx.mirror().join(format!("tasks/blocked/{task}.md"));
    if !blocked.is_file() {
        return Ok(false);
    }
    let tdoc = read_doc(&blocked)?;
    let mut tmeta = tdoc.meta.clone();
    tmeta.remove("blocked_on");
    tmeta.remove("decision");
    tmeta.remove("status");
    tmeta.remove("gate_override");
    tmeta.insert("resumes".into(), id.to_string());
    let options = read_doc(&dir(ctx, "closed").join(format!("{id}.md"))).ok().and_then(|c| c.meta.get("options").cloned());
    let chosen = chosen_options(options.as_deref().unwrap_or(""), answer);
    // only an explicit owner answer unlocks a scoped gate for the next run (never system/precedent)
    if by.starts_with("owner") {
        let overrides = infer_gate_overrides(question, options.as_deref().unwrap_or(""), answer);
        if !overrides.is_empty() {
            tmeta.insert("gate_override".into(), overrides.join(","));
        }
    }
    let tbody = format!("{}\n\n## Decision {id} ({by})\nQ: {question}\nA: **{answer}**\n{chosen}Continue the task accordingly.\n", tdoc.body.trim_end());
    write_doc(&ctx.mirror().join(format!("tasks/inbox/{task}.md")), &tmeta, &tbody)?;
    std::fs::remove_file(&blocked).map_err(|e| format!("{}: {e}", blocked.display()))?;
    Ok(true)
}

/// The full text of the option(s) an answer picks (`A`, `B,C`, `A: note`), so the resumed run acts on what the option
/// says, not on the letter read against the question (upstream 2f347b5, #550). `options` is the card's ` | ` list. A
/// free-text answer adds nothing.
pub fn chosen_options(options: &str, answer: &str) -> String {
    let letter = |s: &str| s.split([':', '：']).next().unwrap_or("").trim().to_ascii_uppercase();
    let lines: Vec<String> = letter(answer)
        .split([',', '，'])
        .map(str::trim)
        .filter(|p| !p.is_empty() && p.len() <= 2)
        .filter_map(|p| options.split(" | ").find(|o| letter(o) == p))
        .map(|o| format!("> {}\n", o.trim()))
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "Chosen option (act on this text, not on the letter or the question's wording; re-read it before any approve, \
         request-changes, merge, close or publish):\n{}",
        lines.concat()
    )
}

/// What the run prompt asks for, so a question comes back in a shape this module reads.
pub const PROMPT_NOTE: &str = "If you cannot finish without the owner choosing (a merge, a release, spending money, deleting something, \
or a real product choice), first do all the work that does not depend on the answer, then end your answer with a fenced block whose \
info string is `decision`, holding JSON like {\"question\": \"<one short sentence>\", \"options\": [\"A: ...\", \"B: ...\"], \
\"recommendation\": \"A\", \"context\": \"<what the owner needs to know to choose>\"}. The task waits for the answer and then runs \
again. Do not ask about things you can decide yourself. If an open decision card is no longer needed, withdraw it with `noop withdraw D-0001 \"<one-line reason>\"`.";

/// A question a run ended with.
#[derive(Debug, PartialEq)]
pub struct Ask {
    pub question: String,
    /// `A: ...` lines.
    pub options: Vec<String>,
    pub recommendation: String,
    pub context: String,
}

/// The `decision` block of a run's answer, and the answer without it. None when there is no readable block.
pub fn parse_ask(answer: &str) -> Option<(Ask, String)> {
    const FENCE: &str = "```decision";
    let start = answer.rfind(FENCE)?;
    let rest = &answer[start + FENCE.len()..];
    // the closing fence is on its own line, so backticks inside the JSON do not end the block
    let end = rest.find("\n```")?;
    let v: serde_json::Value = serde_json::from_str(rest[..end].trim()).ok()?;
    // card fields are single lines, and `|` separates the options
    let line = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").replace('|', "/");
    let question: String = line(v.get("question")?.as_str()?).chars().take(200).collect();
    let options: Vec<String> = v
        .get("options")
        .and_then(|o| o.as_array())
        .into_iter()
        .flatten()
        .filter_map(|o| o.as_str())
        .map(line)
        .filter(|o| !o.is_empty())
        .take(6)
        .enumerate()
        .map(|(i, o)| {
            let letter = (b'A' + i as u8) as char;
            let b = o.as_bytes();
            let text = if b.len() > 2 && b[0].is_ascii_uppercase() && (b[1] == b':' || b[1] == b'.') { o[2..].trim() } else { o.as_str() };
            format!("{letter}: {text}")
        })
        .collect();
    if question.is_empty() {
        return None;
    }
    let get = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let ask = Ask { question, options, recommendation: line(&get("recommendation")), context: get("context") };
    let after = rest[end + 4..].trim();
    let text = format!("{}\n\n{after}", answer[..start].trim_end()).trim().to_string();
    Some((ask, text))
}

/// Note which option the asking agent recommends.
pub fn recommend(ctx: &Ctx, id: &str, recommendation: &str) -> Result<(), String> {
    let Some(mut card) = open(ctx).into_iter().find(|c| c.id == id) else { return Ok(()) };
    if recommendation.is_empty() {
        return Ok(());
    }
    card.meta.insert("recommendation".into(), recommendation.to_string());
    write_card(ctx, &card)
}

/// Questions about actions that cannot be undone are never answered from a precedent.
pub fn only_the_owner(question: &str, options: &[String]) -> bool {
    let text = format!("{question} {}", options.join(" ")).to_lowercase();
    ["merge", "release", "publish", "deploy", "delete", "remove", "drop", "push", "pay", "buy", "send", "token", "secret"]
        .iter()
        .any(|w| text.contains(w))
}

/// Post every open card the owner has not been shown yet, linked to the card so the app offers its options as buttons.
/// The event id is the card's and its question's, so two machines posting it make one message. Returns how many.
pub async fn announce_pending(ctx: &Ctx, host: &str) -> Result<usize, String> {
    let mut posted = 0;
    for mut card in open(ctx).into_iter().filter(|c| c.id.starts_with("D-") && !c.meta.contains_key("announced")) {
        let options: Vec<&str> = card.options.lines().filter(|o| !o.is_empty()).collect();
        let context = card.body.split_once("## Context\n").map(|(_, rest)| rest.split("\n## ").next().unwrap_or("").trim()).unwrap_or("");
        // the app shows the first line as the question, the options as buttons, and marks the recommended one
        let mut text = card.question.clone();
        if !context.is_empty() {
            text.push_str(&format!("\n\n{}", context.chars().take(4000).collect::<String>()));
        }
        text.push_str(&format!("\n\n{}", options.join("\n")));
        if let Some(r) = card.meta.get("recommendation").filter(|r| !r.is_empty()) {
            text.push_str(&format!("\n\nRecommended: *{r}*"));
        }
        let key = &crate::sha256hex(card.question.as_bytes())[..8];
        let mut event = serde_json::json!({
            "id": format!("card-{}-{key}", card.id),
            "from": host,
            "kind": "decision",
            "ref": card.id,
            "text": text,
            "options": options,
        });
        if let Some(channel) = crate::work::task_channel(ctx, &card.task) {
            event["channel"] = channel.into();
        }
        let (code, _) = ctx.call("POST", "/api/events", Some(event)).await?;
        if code != 200 {
            return Err(format!("event: server answered {code}"));
        }
        card.meta.insert("announced".into(), crate::work::chrono_like_now());
        write_card(ctx, &card)?;
        posted += 1;
    }
    Ok(posted)
}

/// What the judge decided.
#[derive(Debug, PartialEq)]
pub enum Judgement {
    /// A precedent covers it: the card was closed with that answer.
    Precedent(String),
    /// Nothing settles it, so the owner is asked.
    AskOwner,
}

/// Answer the card from a precedent, or leave it for the owner.
///
/// The agent is asked with the closed cards as precedents, and must answer with a small JSON object. Only an exact,
/// unambiguous match counts; anything else goes to the owner, because a wrong automatic answer is worse than a question.
pub async fn judge(ctx: &Ctx, id: &str, agent: &dyn crate::work::Agent) -> Result<Judgement, String> {
    let card = match open(ctx).into_iter().find(|c| c.id == id) {
        Some(c) => c,
        None => return Err(format!("{id} is not open")),
    };
    let precedents = closed(ctx)
        .into_iter()
        .rev()
        .take(20)
        .filter(|c| c.meta.get("answered_by").map(|b| b.starts_with("owner")).unwrap_or(false))
        .map(|c| format!("- Q: {}\n  A: {}", c.question, c.meta.get("answer").cloned().unwrap_or_default()))
        .collect::<Vec<_>>()
        .join("\n");
    if precedents.is_empty() {
        return Ok(Judgement::AskOwner);
    }
    let prompt = format!(
        "You decide whether the owner's earlier answers settle a new question, so the owner is not asked twice.\n\nPrecedents (question, then the owner's answer):\n{precedents}\n\nNew question: {}\nOptions:\n{}\n\nReply with one JSON object and nothing else:\n{{\"settled\": true, \"answer\": \"<one of the options, copied exactly>\", \"why\": \"<one line>\"}}\nor {{\"settled\": false}}.\nOnly say settled when a precedent covers this question exactly; a different question about the same subject is not settled.",
        card.question, card.options
    );
    let reply = agent.run(&prompt, &ctx.mirror()).await?;
    let json = reply
        .find('{')
        .and_then(|i| reply[i..].find('}').map(|j| &reply[i..=i + j]))
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok());
    let Some(json) = json else { return Ok(Judgement::AskOwner) };
    if json.get("settled").and_then(|v| v.as_bool()) != Some(true) {
        return Ok(Judgement::AskOwner);
    }
    let picked = json.get("answer").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    // the answer must be one of the card's options, copied exactly (or its text without the letter)
    let known = card.options.lines().any(|line| {
        let line = line.trim();
        line == picked || line.split_once(':').map(|(_, text)| text.trim() == picked).unwrap_or(false)
    });
    if picked.is_empty() || !known {
        return Ok(Judgement::AskOwner);
    }
    let why = json.get("why").and_then(|v| v.as_str()).unwrap_or("a precedent covers it");
    answer(ctx, id, &picked, "system (precedent)", why)?;
    Ok(Judgement::Precedent(picked))
}

#[cfg(test)]
mod ask_tests {
    use super::*;

    #[test]
    fn a_question_is_read_from_the_answer() {
        let answer = "Prepared the branch.\n\n```decision\n{\"question\": \"Merge it now?\", \"options\": [\"yes, merge\", \"B: wait | later\"], \"recommendation\": \"A\", \"context\": \"CI is `green`.\"}\n```\n";
        let (ask, rest) = parse_ask(answer).unwrap();
        assert_eq!(ask.question, "Merge it now?");
        assert_eq!(ask.options, ["A: yes, merge", "B: wait / later"]);
        assert_eq!((ask.recommendation.as_str(), ask.context.as_str()), ("A", "CI is `green`."));
        assert_eq!(rest, "Prepared the branch.");
        assert!(parse_ask("no block").is_none());
        assert!(parse_ask("```decision\nnot json\n```").is_none());
    }

    #[test]
    fn irreversible_questions_are_the_owners() {
        assert!(only_the_owner("Merge it now?", &[]));
        assert!(only_the_owner("What next?", &["A: delete the branch".into()]));
        assert!(!only_the_owner("Which colour for the header?", &["A: blue".into(), "B: green".into()]));
    }
}

#[cfg(test)]
mod chosen_tests {
    use super::chosen_options;

    #[test]
    fn the_picked_options_are_quoted() {
        let o = "A: do not accept | B: accept | C: ask again";
        assert!(chosen_options(o, "A").ends_with("> A: do not accept\n"));
        assert!(chosen_options(o, "b: after the release").ends_with("> B: accept\n"));
        assert!(chosen_options(o, "A,C").ends_with("> A: do not accept\n> C: ask again\n"));
        assert_eq!(chosen_options(o, "wait until Monday"), "");
        assert_eq!(chosen_options("", "A"), "");
    }

    #[test]
    fn withdrawing_closes_card_and_requeues_task_without_gate_override() {
        let d = std::env::temp_dir().join(format!("noop-withdraw-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = crate::Ctx::new("http://x", "k", &d);
        let mut tmeta = std::collections::BTreeMap::new();
        tmeta.insert("id".into(), "T-0001".into());
        tmeta.insert("title".into(), "Merge PR #5".into());
        tmeta.insert("blocked_on".into(), "D-0001".into());
        tmeta.insert("gate_override".into(), "merge".into());
        crate::work::write_doc(&ctx.mirror().join("tasks/blocked/T-0001.md"), &tmeta, "body").unwrap();
        let mut cmeta = std::collections::BTreeMap::new();
        cmeta.insert("id".into(), "D-0001".into());
        cmeta.insert("task".into(), "T-0001".into());
        cmeta.insert("question".into(), "Merge PR #5?".into());
        cmeta.insert("options".into(), "A: yes | B: no".into());
        crate::work::write_doc(&ctx.mirror().join("decisions/open/D-0001.md"), &cmeta, "ctx").unwrap();

        let woken = super::withdraw(&ctx, "D-0001", "PR #5 was already merged").unwrap();
        assert_eq!(woken, vec!["T-0001"]);
        assert!(!ctx.mirror().join("decisions/open/D-0001.md").exists());
        let closed = crate::work::read_doc(&ctx.mirror().join("decisions/closed/D-0001.md")).unwrap();
        assert_eq!(closed.meta.get("status").map(String::as_str), Some("withdrawn"));
        assert_eq!(closed.meta.get("answered_by").map(String::as_str), Some("system"));
        assert!(!closed.meta.contains_key("answer"));
        assert_eq!(super::withdrawn_reason(&ctx, "D-0001").as_deref(), Some("PR #5 was already merged"));
        assert_eq!(super::infer_gate_overrides("Merge PR #5?", "A: yes, merge now | B: wait", "A"), vec!["merge"]);
        assert!(super::infer_gate_overrides("Merge PR #5?", "A: yes, merge now | B: wait", "B").is_empty());
        assert_eq!(super::infer_gate_overrides("Release v1.0?", "A: approve | B: reject", "A"), vec!["release"]);
        let inbox = crate::work::read_doc(&ctx.mirror().join("tasks/inbox/T-0001.md")).unwrap();
        assert!(!inbox.meta.contains_key("gate_override"));
        assert!(inbox.body.contains("PR #5 was already merged"));
        // cannot withdraw again or withdraw a stall card
        assert!(super::withdraw(&ctx, "D-0001", "again").is_err());
        cmeta.insert("id".into(), "D-0002".into());
        cmeta.insert("supervisor_cause".into(), "no-card".into());
        crate::work::write_doc(&ctx.mirror().join("decisions/open/D-0002.md"), &cmeta, "ctx").unwrap();
        assert!(super::withdraw(&ctx, "D-0002", "nope").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
