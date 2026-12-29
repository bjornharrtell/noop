# Noop in Rust (work in progress)

A Rust port of Noop's backends, for a small VPS instead of Cloudflare Workers. The HTTP API stays identical to the
Worker's (`cloud/src`), so the web client and the TypeScript machine program can talk to this server unchanged.

The only client is the web app: the NSH package built for the web target (WebAssembly), served by this server
from `NOOP_WEB_DIR`. Owners open the server's address in a browser (and can add it to the home screen); no native
desktop or mobile app is built or installed. Machines ("workers") run the machine program and only call the server.

```bash
scripts/build-web.sh                  # needs NSH; writes dist/web/noop
NOOP_WEB_DIR=dist/web/noop ...        # the server serves it at /
```

| Crate | What |
|---|---|
| `crates/noop-core` | Logic shared by server and machine program (paths, TOTP, login codes, sync pacing). No I/O. |
| `crates/noop-server` | The server: axum + one SQLite connection (WAL). Replaces the Worker and its Durable Object. |
| `crates/noop-agent` | The machine program (`noop`): joins a fleet, mirrors the shared files, pushes local edits. Replaces the TypeScript client. |

## The machine program (`noop`)

```bash
noop init https://noop.example.com --token <machine key>   # once: writes ~/.noop/noop.toml (mode 600) and pulls
noop pull                                                  # fetch what other machines wrote
noop commit -m "what changed"                              # send local edits
noop work [--once]                                         # claim the next task, run it, record the outcome
noop watch [--once]                                        # answer the owner's chat messages
noop serve                                                 # both at once: what the service runs
noop status                                                # server reachable, file counts, what is unsent
sudo noop install-service --now                            # run it as a systemd service
noop self-update [--force]                                 # newest release, checksum-verified, replaced atomically
```

Before each work cycle the daemon queues the routines that are due (`[[routine]]` in `config.toml`: `every` is
`15m`, `hourly`, `daily HH:MM`, `weekdays HH:MM` or `weekly MON HH:MM`, in UTC; a machine that was asleep catches up)
and releases claims older than `fleet.reap_after_minutes`, so a machine that dies does not strand a task. Journals and
logs written on two machines merge by line union instead of one side winning. A settings change from the app is merged
into this machine's `config.toml` and shared.

`noop serve` runs the two loops together — answering the owner and taking work — and is what `install-service` puts in
the unit, so a machine left running both replies in chat and claims tasks. An owner message decides what it is: a question
is answered in two or three sentences; real work becomes a task in `tasks/inbox/` with the owner's wording as its details,
and the answer says which task it is (`On it: T-0007 …`). Merging, releasing and credentials stay the owner's call: the
assistant still creates the task and its run asks. `noop watch` drains the server's inbox with a saved cursor, holding the
request open up to 25 seconds when the inbox is empty, so an idle machine asks rarely. A failure goes to the journal, never
to the owner as a raw error. The service unit runs as the user whose `copilot` login the runs use.

A task is a Markdown file with front matter in `tasks/inbox/`. Claiming moves it to `tasks/active/` and commits it
once: the server's compare-and-swap is the lock, so of two machines that try at the same time exactly one wins and the
other puts its copy back. A finished run writes `tasks/done/`, a journal line (in the same commit, so it reaches the
other machines), and a feed event; a failed run releases the claim and records why.

The mirror is `~/.noop/data` (`NOOP_HOME` moves it); files are ordinary files, and `sync.json` beside it records the
server revision and each file's version. An edit this machine has not pushed yet survives a `pull`: the remote version
is recorded, the local bytes stay, and the next `commit` sends them on top of it. A rejected commit (another machine
wrote first) is retried the same way, so task claiming cannot silently overwrite a claim.

The primary machine also runs the stall supervisor every `supervisor.every_minutes` (default 30): claims held by a
machine that stopped reporting or is listed in `supervisor.retired_hosts` go back to the inbox, a blocked task whose
decision card was answered is resumed, a task blocked on nothing is requeued once and gets a card the second time, and
stalls are grouped into one card per cause. The server keeps each machine's own report with the time it arrived, so
every machine is listed and marked online independently.

A task whose front matter names a `repo` runs in its own git worktree, `<workspace_dir>/<repo>-<id>`
(`resources.workspace_dir`, default `~/.noop/work`), detached at the remote's default branch, so the owner's checkout
keeps its branch and two tasks on one repo do not collide. A run that fails keeps its worktree for the next attempt; a
finished task's worktree is removed unless it holds uncommitted changes or commits no remote has.

Sync guards against torn writes: files are flushed before they are renamed into place; a text file a crash left
zero-filled is never pushed, and a zero-filled copy from the server never replaces a good local file. Memory files
(`memory/**`, `agents/<id>/memory.md`) are restored from their last good copy (`<home>/memory-base`), then from the
daily snapshots in `<home>/memory-snapshots` (14 kept); both live beside the mirror and are never synced. Each repair or
unrecoverable file is journaled once.

Between tasks a governor holds new work while memory is under `resources.mem_min_pct` (10), the disk under
`disk_hard_min_gb` (5) or the load per core above `load_high` (0.9); running work is never stopped. Every 6 hours it
removes workspaces of closed tasks (after a day; unnamed folders after `scratch_idle_days`, 7) unless they hold
unpushed work. Below `disk_min_gb` (30) or `disk_min_pct` (10) it cleans up in tiers (run logs older than 14 days, Rust
incremental caches, `target/` of repos under `work_dirs` idle for `stale_repo_days`) and, if the disk stays low, sends
one notice, repeated only after 6 hours or another 5 GB lost.

A task is one conversation. A message written on a task's page goes to that task without asking the model; otherwise
the model sees the open and recently finished tasks and may answer `amend` with a task id. A follow-up is appended to a
queued or running task (a running one runs again with it when the current run ends), reopens a finished or blocked
task under the same id, or answers the decision card a blocked task waits on. A new task whose title shares most of its
words with an open task is added to that task instead.

Cancelling a task in the app (or marking it done) moves it to `tasks/rejected/` (or `tasks/done/`) with its sub-tasks
and closes its open decision cards. A running task checks its claim every 30 seconds while it runs; once the claim is
gone the session is dropped, which stops the Copilot process. Pulls and commits in one process are serialized.

Two routines are built in and need no `config.toml` entry: `security-check` (weekly, Monday 09:00 UTC, on every
machine: runs `noop security`, then a read-only look at the computer, and writes `reports/security/`) and
`usage-report` (weekly, on the primary, no model request). A `[[routine]]` of the same name replaces one;
`[routines.<name>] enabled = false` turns one off. `noop security` alone checks 2FA, the allow-list, sign-in sessions
and failed sign-ins on the server, and this machine's key and file permissions; it exits 1 on a high-risk finding.

Answering a decision card in the app (its buttons, or a message starting `D-0001 A`) closes the card and resumes the
task it blocked. A run that finds more work than it was asked for ends with a `followups` block; under `[autonomy]
level = "onboarding"` (the default) those tasks wait in `tasks/proposed/`, and the primary gathers them into one
numbered card (`P-0001`, after 15 minutes or five proposals). The owner answers `1,3`, `all` or `none` (a note after a
colon goes to the picked tasks); picked tasks are queued and the rest go to `tasks/rejected/`. `assisted` queues
follow-ups directly unless `assisted_approve_followups = true`; `autonomous` always does.

A task with `host: <machine>` runs only on that machine; routines with `scheduler = "each"` pin their copies this
way, so the weekly security check examines the computer it was queued for.

Learning: a `[[routine]]` with `kind = "learn"` (default `scheduler = "each"`), or `noop learn [--full]`, collects
the owner's own messages to coding agents on this machine — Copilot CLI (`~/.copilot/session-state/*/events.jsonl`,
skipping Noop's own `client_name: noop` sessions), Claude Code and Codex — plus how they answered the fleet's cards,
redacts secrets and email addresses, and writes a digest to `<home>/learn/` (mode 600, never synced). A task pinned
to this machine then distils it into `memory/taste.md`, `memory/principles.md` and related memory files.
`[learn] copilot_dir`, `claude_dir` and `codex_dir` move the folders. The Copilot reader follows the SDK's event
schema; it has not yet been checked against a long real transcript.

Starting files: `noop init` seeds a new fleet with member profiles (`lead`, `reporter`, `apprentice`,
`ops-watcher`), the owner's memory files and the policies, from `crates/noop-agent/templates/` (upstream's templates
rewritten for Copilot). `noop seed` does the same for an existing fleet. Only missing files are written.

Not ported, by choice: Slack/Discord notifications (web push covers them), Claude/Codex account rotation, the medic,
headless GUI sessions, keeping a Mac awake, the guest-worker client, and the MCP connector server.

### Where this port came from

`rust/` was written against **`54263a0c`** of [huacnlee/noop](https://github.com/huacnlee/noop) — *ci: Key the NSH
cache by runner image (#389)* — by reading that revision: the Worker in `cloud/`, the daemon in `src/`, and the tests. The
TypeScript daemon and Worker are superseded by `crates/noop-agent` and `crates/noop-server`; the app in `app/`, the site
in `website/` and the deploy files still ship as upstream writes them.

Upstream was reviewed at **`2fa1a9b`** (*app: Update phones over the air and add Check for updates (#419)*), 29 commits
after the base, and merged into this branch: `app/App.tsx` was the only file both sides had touched and it merged
cleanly, so the rebuilt web client now carries those 29 commits' client work (channel history, phone updates, the
primary-machine mark, the IP allow-list editor, dictation). Three of our own client changes survive it: the `fetch`
handler in `app/web/sw.js` (Chrome's install requirement) and the always-there menu button in `app/App.tsx`.

Behavior was ported from these commits, with a test each:

| upstream | what it fixed | here |
|---|---|---|
| `ebcb58b` | `every = "1h"` / `"1d"` were read as clock times, so three routines were dead for two weeks; an unknown schedule is now reported once instead of failing silently | `routines::interval_minutes`, `valid_every`, the journal warning |
| `7e14ce6` | a stale claim requeued over an already-queued copy reset its failure count, so a task could retry forever | `supervisor::reap` drops the stale copy instead |
| `98f120d` | `locks/` synced between machines; deletions had to land before writes; `x` ↔ `x/y` flips | `lib.rs`: `ignored`, deletion-first `scan`, directory handling in `pull` |
| `1ac7e6a` | directory listings read every tombstone; rewrites rewrote index rows | `files_live` partial index, update-in-place in `apply_cas` |
| `7dcdcf3` | the app marks the primary machine wherever machines are listed | `primary` in the heartbeat's host entry |
| `8595025` | channel-started results were routed back into the channel | nothing to do: this server never tagged them |

A second review, at **`74a2b35`** (*core: Archive only remembered lessons, not hand-curated memory rules (#447)*), merged
29 more commits; again only `app/App.tsx` overlapped, cleanly. Ported from it:

| upstream | what it fixed | here |
|---|---|---|
| `31b9281`, `8c16e4d`, `2238fe7` | memory that outgrew the prompt lost its kept files or their opening without a trace | `context::read_all` (kept files last, cut start announced, logs and archives named only), `read_tail` |
| `a81241d`, `74a2b35` | an agent's memory.md grew past its prompt tail; only tagged lessons may be archived | `context::archive_agent_memory`, run before each task |
| `1cf5820` | dates and times were UTC slices | `work::today`/`hhmm` and clock schedules (`routines::due_at_offset`) use the machine's zone |
| `df09fd5` | the login code was easy to miss in the email | `mail::login_code_mail`: code first in the subject, text and HTML alternatives |

Found in this review, not in upstream: task prompts carried only the task. Upstream's runner puts the agent's profile
and memory, the policies and the owner's memory into every prompt; `context::prompt_context` now does the same, read
from the mirror so a task in its own worktree gets it too. The chat model also gets the time on this machine and up to 12 memory lines that share a
word with the owner's message (`context::relevant_memory`, upstream brain.ts `context`).

Not applicable: `d12f5c6` (rules.md, which this agent does not write), `bef0992` (wait checks), `35228b4` (the idle
menu), `73ded85` (git self-update that runs the test suite; this agent installs released binaries), `12ad44f`,
`d938314`, `64493d6`, `0fb27b7` (Claude/Codex accounts), `5a2d435`, `2a0ffe8` (Windows).

Not ported, deliberately: NsMetry analytics (`edf00e8`, `40ac254`, an external service), task grading (`95573f4`,
`87d24be`, `46596d3`, `68bd950`, `06f0c44`, model-driven and not designed for Copilot), the Windows service and installer
(`921b366`, `cf1a4c7`, `f0a3c93`, the agent is Linux systemd only), Claude and Codex login and quota handling
(`fde5837`, `c7bda32`, `c4665ca`, `7200b9c`; the agent runs Copilot). Per-repo worktrees (`9145f41`) were ported later,
in 0.1.24.

### One Copilot session

```bash
copilot                       # once per machine: log in (it stores the credentials)
noop ask "summarise reports/" # one GitHub Copilot run in the mirror, answer on stdout
```

The runner uses the official Rust SDK (`copilot-sdk`), so authentication is the machine's own `copilot` login. The model
comes from `[agent] model` in `noop.toml` and defaults to `gpt-6-luna`; Copilot numbers its models itself, so if the
account does not offer that one the run fails with the runtime's message and the setting picks another. Each prompt
costs a premium request from the Copilot plan.

Noop's blocks are enforced as the session's permission handler, not by trusting the runtime (the SDK hosts the agent
in-process, with no sandbox): merging, releasing, publishing, force-pushing, deleting a repository, reading credentials,
and writing outside the run's working directory are refused, and every refusal is reported.

## Run

```bash
cargo build --release
HUB_TOKEN=<machine key> HUB_OWNER_EMAIL=you@example.com NOOP_DB=/var/lib/noop/noop.db ./target/release/noop-server
```

| Variable | Meaning |
|---|---|
| `HUB_TOKEN` | Machine (fleet) credential. Required. |
| `HUB_OWNER_EMAIL` | Owner allow-list, comma-separated. |
| `HUB_SMTP` | JSON `{host, port, secure, starttls, user, pass, from}`. Without it, login codes go to `noop login`. |
| `HUB_LANG` | `en` for English text, otherwise Simplified Chinese. |
| `NOOP_DB` | SQLite file (default `./noop.db`). |
| `NOOP_LISTEN` | Listen address (default `127.0.0.1:8799`). Put a TLS proxy (Caddy) in front. |
| `NOOP_CLIENT_IP_HEADER` | Header the proxy puts the client IP in (e.g. `x-forwarded-for`), for security alerts. |
| `NOOP_WEB_DIR` | The web client package (`app/dist/web/noop`). Unknown paths get its `index.html`. |
| `HUB_VAPID_PUBLIC`, `HUB_VAPID_PRIVATE` | Web Push keys. Reuse the Worker's values (in `~/.noop/vapid.json`) to keep browsers subscribed, or run `noop-server vapid-keys` once. |

| `HUB_ALLOW_IPS` | Optional source-IP allow-list (IPs / CIDRs). Behind a proxy, set `NOOP_CLIENT_IP_HEADER` too. |

## Test

```bash
cargo test            # unit tests + API contract tests (port of cloud/test/run.ts)
cargo clippy --all-targets
```

## Port status (server)

Done:
- Schema: all 22 Worker tables, same columns (ready for `/api/host/export` → `/api/host/import`).
- `/api/files/*`: changes, commit (compare-and-swap), history, revert, list, read; history pruning.
- `/api/auth/start|verify|logout`, sessions, idle expiry, daily failure lockout, security alerts (feed + SMTP).
- `/api/host/2fa`, `/2fa/setup`, `/2fa/confirm`, `/login-code`, `/join`, `/revoke-sessions`.
- Feed and inbox: `/api/events`, `/api/feed`, `/api/messages`, `/api/host/state`, `/api/host/inbox` (long-poll),
  `/api/status`, `/api/settings`, `/api/fleet/update`, `/api/tasks*`, `/api/channels*`.
- Web client at `/` from `NOOP_WEB_DIR`, precompressed `.br`/`.gz` for hashed assets, SPA fallback.
- WebSockets: `/api/stream` (feed events; `?v=2` adds `$status` frames), `/api/host/stream` (inbox nudges,
  watcher counts; an open socket keeps the primary online).
- Media: `/api/media` (≤ 30 MB), `/api/uploads` (owner images/Markdown, sniffed, ≤ 10 MB), `/media/<id>` with
  byte ranges and sandboxed headers; pruning by `media_days`.
- Web Push (RFC 8291 `aes128gcm`, RFC 8292 VAPID), `/api/push/*`; feed events notify per `notify_prefs`
  (kinds, quiet hours in the owner's time zone). `noop-server vapid-keys` prints a key pair.
- Shared secrets `/api/secrets*`: sealed exactly as the Worker sealed them, so imported secrets open.
- Signing in to remote MCP servers `/api/mcp-oauth*` (discovery, dynamic registration, PKCE, refresh before
  handing a token to a machine). The redirect URI uses `X-Forwarded-Proto`/`X-Forwarded-Host` from the proxy.
- Guest workers `/api/guest/*`, `/api/guests/*`.
- `/api/host/export|import` (the Worker's shapes), `noop-server import-from <worker url>`, `/api/usage`
  (requests per route today), `HUB_ALLOW_IPS` (checked before every path, web client included).

- Deployment: [deploy/README.md](deploy/README.md) — hardened systemd unit, Caddy (HTTPS), nightly backups via
  `noop-server backup` (consistent while running), restore and update steps.

Skipped for now (owner's decision, 2026-11-25): the MCP server for Claude / ChatGPT connectors (`/mcp`, `/oauth/*`,
`/.well-known/*` answer 404). The web app does not use it.

Not ported on purpose: Cloudflare free-plan metering and shedding (`FREE`, `TARGET`, `LEAN`, `SHED`),
`HUB_MOVED_TO`, Cloudflare Email Routing, `/api/updates/direct/*` (native app updates; there are no native apps).

## Upstream review through `331f742`

Merged upstream up to `331f742` and ported:
- No push to `main` or `master` (458175a), the chosen option quoted on resume (2f347b5), model 5xx outages retried
  later (a8b854c), one stall card per cause (a6598fe, cba4c57), vanished proposal picks recorded (d8a784c), a warning
  for secrets in the shared `config.toml` (8592f33), the disk alert debounce kept across restarts (4e8f129), agent
  memory measured in characters (aba8c0e).
- Task rename from the app (16cc94f; not from chat).
- The verification, review and experiment policies in `noop seed` (3cdf494).

Insights (b855bb8, fa1d88e) was ported in 0.1.35.

Not ported: capability tags, merging or pushing in listed repos, PR status in chat, showing a saved secret,
Slack, and the AI-account features. The merged web app has controls for some of these that this server does not answer.

## Added in 0.1.42

- Closed the remaining Rust agent port gaps:
  - Channel edits and archiving (`POST /api/channels` -> `channels/<slug>.md`) via `channels.rs`.
  - Replying on a blocked task's page answers cards recorded under `blocked_on` as well as `decision`.
  - Answering an already-withdrawn decision card tells the owner it was withdrawn instead of passing the message to chat.
  - Real `proposed`, `waiting`, and `failed` task counts in status reports, and `kind: "proposals"` for `P-####` cards.
  - Shared secrets (`GET /api/secrets/values`, filtered against dangerous loader env vars) and `[mcp_servers]` (with
    `${VAR}` expansion) passed into Copilot runs.
  - Scoped one-run `gate_override` unlocking (`merge`, `release`, `publish`, `delete`, `push_main`) from explicit owner
    approvals on decision cards (never from precedents, withdrawals, or for credentials/force-push/`rm -rf /`).
  - Parallel task execution up to `[host] max_parallel` (`work_forever` `JoinSet` with in-flight deduplication).
  - Additional chat actions: `repo`/`agent` on new tasks, `cancel`, `priority`, `reassign` (agent/host), and `remember`.
  - Supervisor auto-withdrawal of pure merge cards whose GitHub PRs were already merged or closed externally.
  - Live tool-step tracking (`tool.execution_start` -> `step` on active/running views) and `tasks/waiting/` timer /
    read-only `wait_check` wakes (capped at 6 wakes before parking in `tasks/blocked/`).
  - `WS /api/host/stream` inbox nudges in `watch_forever` with automatic fallback to 25 s long-polling.

## Added in 0.1.41

- Periodic auto-update for `noop-agent` (`[update] check_minutes = 30`, matching upstream; set `check_minutes = 0` or
  `auto = false` to disable): checks GitHub Releases when idle, uses the existing checksum-verified updater and
  `noop-update.path` root helper unit, journals the upgrade, and enforces a 1-hour cooldown between automatic attempts.

## Added in 0.1.40

- Fixed remaining permission-gate false rejections during security checks and report writes:
  - Forward `PermissionRequestData::kind` into `gates::blocked_request_with_kind` so flat `read` requests outside the
    working directory are not misclassified as writes.
  - Strip data-only heredoc bodies (`cat`/`tee`/`dd`, never interpreters) before scanning shell commands for credential
    words so shell-written reports may include `noop security` output verbatim.
  - Use quote-aware redirection and per-segment write-target detection so `>` inside `awk`/`jq`/`echo` and compound
    read+local-write commands are not rejected.
  - Strip shell control-flow keywords (`if`, `then`, `do`, `for`, …) and allow `echo`/`printf` in metadata-only checks
    while still blocking loops that read credential contents.
  - Canonicalize the nearest existing ancestor in `outside_cwd` so writes to not-yet-created subdirectories like
    `reports/security/` succeed even under a symlinked working directory.

## Added in 0.1.39

- Merged upstream through `53c0956` (123 commits: new repository layout with `App.tsx` + `src/` + `backend/`, Liquid
  Glass UI overhaul, Pull Requests decision workspace, NSH `v0.11.1`). All three fork client patches (`src/web/sw.js`,
  `src/web/host.js`, `App.tsx` mobile menu button) preserved; `.github/workflows/server-release.yml` updated to
  `v0.11.1` and `scripts/build-web.sh`.
- Pull Requests workspace backend (`prs.rs` + `/api/prs*`, `/api/host/prs`, `$prs` WebSocket frames, `[github]`
  settings sync): batched GraphQL fetch across configured repos (`[github].repos` or `memory/projects.md`), review
  ledger and risk parsing, on-demand detail hydration, owner merge (`--match-head-commit`, auto-withdraws pure merge
  cards), title editing, owner review override, and agent action dispatch (`resolve_conflict`, `followup_stale`,
  `review`, `fix_ci`, `custom`).
- Removed task rename (`/api/tasks/rename`, `rename_task`) after upstream killed the experiment (`d62eb8c`).
- Prompt budgets widened (`policies/` 26k keeping `autonomy.md` last, `memory/` 28k keeping `principles.md` last;
  `1999942`, `812a892`).
- Workspaces resolve `owner/name` (by `origin` URL) and unique bare repo names under `[resources].work_dirs`
  (`c63fbb8`, `1cb9628`), reusing empty leftover folders and avoiding worktree instructions on fallback folders.
- Decision withdrawal (`noop withdraw D-0001 "<reason>"`; `f5d1135`): closes open cards as withdrawn, requeues
  blocked tasks without opening gates, and posts withdrawn events (kept in channel digests). `noop decide` refuses to
  run when `NOOP_AGENT` is set and posts CLI answers to the hub timeline (`00050e9`).
- Scheduler & runner hardening: verify claim ownership after commit (`360c826`), skip failed claims within the tick
  (capped at 2; `385e100`), classify `API Error: Connection dropped` as a model outage (`581422e`), give each Copilot
  run `NOOP_AGENT=1` and its own `TMPDIR` cleaned on exit (`def4307`), and rotate overflowing proposal batches (>9
  items) fairly across closed cards (`f69b6d4`).

## Added in 0.1.38

- The weekly security check can do its job: a run may read files anywhere (writes stay inside its working folder) and
  look at the permissions of credential files (`ls`, `stat`, `find`) but not read them. The text of a report is not
  scanned for credential words. Refused requests are written to the journal (`🚫 T-0008: …`).

## Added in 0.1.37

- Merged upstream through `4f01099` (NSH 0.10). The Insights page is gone upstream, so it is gone here too.
- All tasks: status filter, sort order and a result line; the task page shows a finished task's result as its run.
- `[host] max_parallel = 0` makes a machine a coordinator that takes no tasks.
- Follow-ups stop at `[fleet] max_followup_depth` (4); what was left is journaled and kept in the task.
- `noop learn` redacts a CLI's login link.

## Added in 0.1.36

- Files attached to a chat message are downloaded to `~/.noop/attachments/` and listed in the task.
- Machines report their capabilities and running tasks; a task's `requires:` is honoured.
- Replies and task results go to the channel the request was made in.
- "Update all machines" works. It needs the root unit that `sudo noop install-service` sets up (`noop-update.path`),
  which only runs `noop self-update` and restarts the agent.
- A run can end with a question; the task waits and the owner gets a card with one-tap answers. Failure and
  stuck-task cards are posted the same way. A repeat question is answered from the owner's earlier answer, except
  for merging, releasing, deleting and the like.
- The IP allow-list can be edited in the app. A saved list replaces `HUB_ALLOW_IPS`; if it locks you out, run
  `sudo -u noop noop-server allow-ips reset` on the server.

## Moving from Cloudflare

Stop nothing yet; the Worker keeps serving while you copy.

```bash
NOOP_DB=/var/lib/noop/noop.db NOOP_IMPORT_TOKEN=<the Worker's HUB_TOKEN> noop-server import-from https://<your-worker>
```

Every table is copied (and replaced) page by page: files and their history, the feed, sessions (so signed-in
browsers stay signed in), secrets, MCP sign-ins, push subscriptions, media. Run it again right before switching to
pick up the latest changes. Use the Worker's HUB_TOKEN on the new server too: secrets are sealed with it.

