# Noop architecture

## Architecture

```
  app (NSH: web / macOS / Linux / mobile) ── HTTPS ──┐
                                                     ▼
            Owner's Cloudflare Worker + Durable Object (SQLite)
            files + history · chat feed · inbox · status · media
            email OTP login · Web Push
                ▲                                  ▲
                │ outbound HTTPS                   │
       primary (macOS / Linux, always on)  workers (macOS, Linux, Windows)
       routines, triage, judge, agents      claim tasks when online
```

- Machines never accept inbound connections; they call the Worker.
- Shared state is a set of files. Each machine keeps a local mirror (`DATA`) so agents read and write plain Markdown; `backend/src/sync.ts` syncs it with the Worker (`backend/cloud/src/files.ts`).
- Commits are compare-and-swap per path (`base_version`). A 409 means another host won; task claims rely on this, so exactly one host claims a task.
- Every file version is kept in `history` (90 days / 20k rows, latest per path always kept; past 500 MB only that latest version, and none for `reports/`) and can be reverted — this is how self-evolution edits are audited and undone.
- The primary mirrors chat events to the Worker and long-polls its inbox (`GET /api/host/inbox?wait=25`: the Worker holds the request until something arrives) for the owner's messages, settings and MCP writes (`backend/src/cloud.ts`).
- Chat brain (`backend/src/brain.ts`): every owner message that isn't a bare `D-0012 A` goes to a fast model (Claude Haiku via the local `claude` CLI, a pre-spawned warm process) that runs a short agent loop over Noop's tools (`backend/cloud/src/tools.ts`, shared with the MCP server): answer, look up, create/amend/cancel/reprioritise/reassign tasks, answer decisions, remember, edit or delete memories. The owner's model login stays on the primary; only the message and the reply cross the Worker. Latency per message: `~/.noop/brain.jsonl`.

## Layout

The client is at the repository root, laid out like the other NSH apps (see [Nex](https://github.com/huacnlee/nex)); the server is `backend/`.

```text
App.tsx                 the client's root: windows, pages, shortcuts
src/ui/                 the component layer (src/ui/README.md): tokens, icons, buttons, controls, menus
src/state/              the hub connection, commands, notifications, updates, demo, languages (no views)
src/overlays/ src/settings/ src/web/
                        update notice; settings feedback; the web page's host and push service worker
assets/                 app icons, logo, fonts
tests/                  the client's behavior tests (`nsh test`), beside App.test.tsx
backend/src/            the daemon and the `noop` CLI
backend/cloud/          the Cloudflare Worker
backend/web/            the page the daemon serves until the web client is downloaded
backend/templates/      default config, agents, policies and memory seeded into a new install
backend/presets/        optional agents and routines
backend/test/           the server's tests (`bun test` from the root), named `*.spec.ts`: `nsh test` takes every `*.test.ts`
bin/                    the `noop` command, linked from ~/.local/bin on every machine
deploy/cloudflare/      the "Deploy to Cloudflare" template
scripts/ store/ website/ release scripts; store listings; the public site and installers
```

Three old server paths stay as stubs, because installed copies use them (`backend/test/old-paths.spec.ts`):

- `src/cli.ts`: the background services of machines installed before `backend/` existed start it.
- `cloud/`: one-click Cloudflare deployments build `cloud/src/index.ts`, and a daemon from before `backend/` deploys
  the Worker from here once more while it updates itself.
- `templates/`: that daemon lists it right after switching to the new code; without it the daemon never restarts.

`package.json`, `bun.lock` and `bunfig.toml` stay at the root: each machine updates itself with `bun install` and
`bun test` there.


| Path | What |
|---|---|
| `backend/src/cli.ts` | CLI entry and the daemon loop (`pull → routines → replies → judge → run tasks → push`) |
| `backend/src/core.ts` | config, local paths (`HOME_DIR`), tasks, claims, journal, `locked()` |
| `backend/src/sync.ts` | file sync with the Worker (CAS commit, pull, merge of append-only files) |
| `backend/src/integrity.ts` | torn-write protection: spots zero-filled files, durable writes, restores memory files, daily memory snapshots |
| `backend/src/runner.ts` | prompt building and running Claude Code / Codex |
| `backend/src/decisions.ts`, `backend/src/autonomy.ts` | the judge, proposals, graduated autonomy |
| `backend/src/gates.ts`, `backend/src/github.ts` | hard gates, GitHub quota etiquette |
| `backend/src/accounts.ts` | multiple AI accounts, quota cooldown, remote login links |
| `backend/src/resources.ts` | resource governor and disk cleanup |
| `backend/src/priority.ts` | macOS: agents on all cores where `[host] unattended = true` in `config.local.toml`, else Background like the daemon |
| `backend/src/notify.ts`, `backend/src/server.ts`, `backend/src/cloud.ts` | events, local API, Worker bridge and deploy |
| `backend/src/medic.ts` | AI self-repair for install/update/daemon failures |
| `backend/src/sessions.ts` | learning the owner from local Claude/Codex history (redacted, never uploaded raw) |
| `backend/src/setup.ts` | init, join, install as a service, self-update with rollback |
| `backend/cloud/` | the Worker: `index.ts` (routes, auth, feed), `files.ts`, `smtp.ts`, `push.ts` |
| `App.tsx`, `src/` | the NSH client; machines download the web package from the latest release (`backend/src/webclient.ts`), and `scripts/build-web.sh` builds it locally |
| `backend/templates/` | default config, agents, policies and memory seeded into a new install |

Machine-local files live in `HOME_DIR` (`$NOOP_HOME`, else `~/.noop`, falling back to an existing `~/.agent-hub`): `noop.toml` (Worker URL + machine token), `sync.json`, `sync-base/` (last synced content of each file), `memory-snapshots/<day>/` (one copy of the memory files per day, newest 14 kept, never synced), `data/` (the mirror), accounts, logs.

## Worker API

Auth: the machine token (hosts) or an owner session from email login (clients). `?token=` is accepted only for WebSocket and media URLs.

| Route | Who | Purpose |
|---|---|---|
| `POST /api/auth/start`, `/verify`, `/logout` | public / session | email one-time code login |
| `GET /api/feed`, `WS /api/stream`, `POST /api/messages` | session | chat timeline |
| `GET /api/status`, `GET/PUT /api/settings` | session | dashboard, UI-adjustable settings |
| `POST /api/media`, `GET /media/<id>` | both | screenshots and recordings |
| `/api/push/*` | session | Web Push subscribe / test / answer from a notification |
| `/api/files/changes`, `/commit` | machine | file sync |
| `/api/files/history`, `/revert` | session | audit and undo |
| `POST /api/events`, `PUT /api/host/state`, `GET /api/host/inbox` | machine | primary bridge |
| `POST /api/host/join` | session | a new machine gets its token |

## Agents and safety

- The lead agent owns every task and decides how much process it needs; other roles are spawned as parallel sub-agents.
- Hard gates (`backend/src/gates.ts`) are enforced through Claude Code's `--disallowedTools`, not model judgment: merge, approve, release, publish, force-push, pushing to main, repo/secret admin, GitHub REST loops. Running one requires an owner decision, which unlocks the approvable gates (merge, approve, release, publish, push) for that task only; repo deletion, secrets, `rm -rf /` or `~` and `[gates] extra` stay blocked.
- Anything posted outside Noop carries the agent's signature.
- Failures are retried; tooling problems go to the medic; the owner is told only about failures of work they asked for, in one plain sentence.
