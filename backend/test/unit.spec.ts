import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkpointFallback, checkpointRecoveryBody, due, recordRunLimit, validEvery, waitProgressIsNew } from "../src/cli";
import { matches, P, signature, type Cfg } from "../src/core";
import { dirtyPaths } from "../src/setup";
import { RUN_LIMIT, buildPrompt, cliCommand, deadlinePrompt, parseResult, runAgent, runLimits, stripImages, planOf } from "../src/runner";
import { shellBash } from "../src/shell";
import { tooManyWakes } from "../src/waits";

test("dirtyPaths keeps every path intact, including the first line", () => {
  // the first line of `git status --porcelain` for an unstaged edit starts with a space
  expect(dirtyPaths(" M src/accounts.ts\nA  src/new.ts\nR  old.ts -> new.ts\n?? docs/x.md\n")).toEqual([
    "src/accounts.ts", "src/new.ts", "old.ts -> new.ts", "docs/x.md",
  ]);
  expect(dirtyPaths("")).toEqual([]);
});

test("routine schedule", () => {  const t = new Date("2026-11-02T19:05:00"); // Monday
  expect(due("15m", undefined, t)).toBe(true);
  expect(due("15m", new Date(+t - 5 * 60e3).toISOString(), t)).toBe(false);
  expect(due("weekdays 19:00", undefined, t)).toBe(true);
  expect(due("weekdays 19:00", new Date("2026-11-02T19:01:00").toISOString(), t)).toBe(false);
  expect(due("weekly FRI 17:00", undefined, t)).toBe(false);
  expect(due("daily 20:00", undefined, t)).toBe(false);
  expect(due("daily 02:30", undefined, t)).toBe(false); // first run long after slot → wait for next slot
});

test("routine schedule accepts hour and day intervals", () => {
  const t = new Date("2026-11-26T14:00:00");
  // "1h" / "1d" came from settings and were read as a clock time, so these routines never ran (T-11413).
  expect(due("1h", undefined, t)).toBe(true);
  expect(due("1h", "2026-11-26T13:30:00", t)).toBe(false);
  expect(due("1h", "2026-11-26T12:59:00", t)).toBe(true);
  expect(due("1d", "2026-11-25T15:00:00", t)).toBe(false);
  expect(due("1d", "2026-11-25T13:59:00", t)).toBe(true);
  expect(due("2h", "2026-11-26T12:30:00", t)).toBe(false);
});

test("routine schedule validation", () => {
  for (const ok of ["15m", "60m", "1h", "1d", "hourly", "daily 09:00", "weekdays 19:00", "weekly MON 10:30", "weekly sun 9:05"])
    expect(validEvery(ok)).toBe(true);
  for (const bad of [undefined, "", "1hr", "daily", "daily 25:00", "weekly 10:30", "weekly XYZ 10:30", "every 1h"])
    expect(validEvery(bad)).toBe(false);
  expect(due("1hr", undefined, new Date())).toBe(false);
});

test("routine schedule catches up a slot missed while the machine slept", () => {
  // Ran yesterday 19:00, tick at 03:00 before today's slot → nothing due yet.
  expect(due("daily 19:00", "2026-11-17T19:00:00", new Date("2026-11-18T03:00:00"))).toBe(false);
  // Missed yesterday 19:00 entirely (asleep), tick at 03:00 → fire yesterday's slot now.
  expect(due("daily 19:00", "2026-11-16T19:00:00", new Date("2026-11-18T03:00:00"))).toBe(true);
  // Weekday routine missed on Friday fires on Saturday morning.
  expect(due("weekdays 19:00", "2026-11-12T19:00:00", new Date("2026-11-14T10:00:00"))).toBe(true);
  // Weekly Sunday routine missed fires on Monday.
  expect(due("weekly SUN 21:00", "2026-11-08T21:00:00", new Date("2026-11-16T08:00:00"))).toBe(true);
  // ...but not a second time once it has caught up.
  expect(due("daily 19:00", "2026-11-18T03:00:00", new Date("2026-11-18T03:05:00"))).toBe(false);
});

test("capability matching", () => {
  const caps = ["os:linux", "host:pc", "gpu"];
  expect(matches({ requires: "os:linux" }, caps)).toBe(true);
  expect(matches({ requires: "os:macos" }, caps)).toBe(false);
  expect(matches({ host: "pc", requires: "gpu" }, caps)).toBe(true);
  expect(matches({ host: "mbp" }, caps)).toBe(false);
});

test("external signature links the Noop name to its site", () => {
  const cfg = { owner: { github: "huacnlee" } } as Cfg;
  expect(signature("lead", "host", cfg)).toBe(
    "🤖 [Noop](https://huacnlee.github.io/noop) (lead) · AI agent acting for @huacnlee",
  );
  expect(signature("lead", "host", cfg, "claude-opus-5-6")).toBe(
    "🤖 [Noop](https://huacnlee.github.io/noop) (lead) · Opus 5.6 acting for @huacnlee",
  );
  mkdirSync(P("agents"), { recursive: true });
  // the prompt is where agents read it: the run's model has to reach it
  expect(buildPrompt({ id: "T-1", title: "x", agent: "lead", model: "claude-opus-5-6" }, "b", cfg)).toContain("(lead) · Opus 5.6 acting for @huacnlee");
});

test("external signature never mentions the template's placeholder login", () => {
  const tail = (github?: string) => signature("lead", "host", { owner: { github } } as Cfg).split(" · ")[1];
  expect(tail("your-github")).toBe("AI agent acting for its owner");
  expect(tail(undefined)).toBe("AI agent acting for its owner");
  expect(tail("")).toBe("AI agent acting for its owner");
  expect(tail("@huacnlee")).toBe("AI agent acting for @huacnlee");
});

test("result parsing", () => {
  expect(parseResult('blah\n```json\n{"status":"done","summary":"ok"}\n```').status).toBe("done");
  expect(parseResult("no block").status).toBe("failed");
  expect(parseResult('```json\n{"status":"done","followups":[{"title":"A"},{"title":"B"}]}\n```').summary).toBe("Dispatched 2: A; B");
  expect(parseResult('```json\n{"status":"done"}\n```').summary).toBe("(done, no summary)");
  // codex sometimes ends its reply with a bare JSON object instead of a fenced ```json block
  expect(parseResult('{"status":"done","summary":"ok"}').status).toBe("done");
  // non-result JSON objects with arbitrary status strings (e.g. CLI/API error payloads) are ignored
  expect(parseResult('[exit 3] AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}').status).toBe("failed");
  expect(parseResult('```json\n{"status":"done","summary":"real"}\n```\n```json\n{"status":"ERROR","code":500}\n```')).toMatchObject({ status: "done", summary: "real" });
});

test("result parsing keeps a lone backslash such as a Windows drive path", () => {
  const out = '```json\n{"status":"done","summary":"can\'t reach D:\\、USB drives"}\n```';
  expect(parseResult(out)).toMatchObject({ status: "done", summary: "can't reach D:\\、USB drives" });
});

test("result parsing drops a stray bare word between members", () => {
  // a real run (T-2208, 2026-11-23) finished its work and was re-run because codex wrote this
  const out = '```json\n{\n  "status": "done",\n  "summary": "ok",\n tml "channels": ["c"]\n}\n```';
  expect(parseResult(out)).toMatchObject({ status: "done", summary: "ok", channels: ["c"] });
  // literals and exponents survive the repair
  expect(parseResult('```json\n{"status":"done","summary":"ok",x "n":1e3,"b":true,"z":null}\n```')).toMatchObject({ n: 1000, b: true, z: null });
});

test("result parsing repairs a raw line break inside a JSON string", () => {
  const out = '```json\n{"status":"delegated","summary":"ok","followups":[{"title":"x","body":"line one\n","agent":"a"}]}\n```';
  expect(parseResult(out)).toMatchObject({ status: "delegated", followups: [{ title: "x", body: "line one\n", agent: "a" }] });
});

test("long runs reserve a checkpoint window before the hard limit", () => {
  const limits = runLimits({ clis: { timeout_minutes: 90 } } as Cfg, 0);
  expect(limits).toEqual({
    totalMinutes: 90,
    workMinutes: 80,
    checkpointMinutes: 10,
    checkpointAt: "1970-01-01T01:20:00.000Z",
    hardAt: "1970-01-01T01:30:00.000Z",
  });
  expect(runLimits({ clis: { timeout_minutes: 90, checkpoint_minutes: 15 } } as Cfg, 0).workMinutes).toBe(75);
  expect(runLimits({ clis: { timeout_minutes: 29 } } as Cfg, 0).checkpointMinutes).toBe(0);
  expect(runLimits({ clis: { timeout_minutes: 15, checkpoint_minutes: 5 } } as Cfg, 0).workMinutes).toBe(10);
  expect(runLimits({ clis: { timeout_minutes: 90, checkpoint_minutes: 0 } } as Cfg, 0).checkpointMinutes).toBe(0);
});

test("every task prompt states the checkpoint and hard deadlines", () => {
  const cfg = { clis: { timeout_minutes: 90 }, owner: { name: "owner" } } as Cfg;
  const prompt = deadlinePrompt(runLimits(cfg, 0));
  expect(prompt).toContain("90-minute hard limit");
  expect(prompt).toContain("1970-01-01T01:20:00.000Z");
  expect(prompt).toContain("1970-01-01T01:30:00.000Z");
  expect(prompt).toContain("return `waiting` with a quick read-only `wait_check`");
});

test("checkpoint fallback parks with an executable time-based wait_check", () => {
  expect(checkpointFallback("T-1", "/tmp/run.log", 300_000)).toMatchObject({
    status: "waiting",
    wait_kind: "ci",
    wait_minutes: 5,
    wait_check: 'test "$(date +%s)" -ge 300',
  });
});

test("work-limit resumes use a separate counter with the MAX_WAKES safety cap", () => {
  const meta: Record<string, string> = {};
  for (let hit = 1; hit <= 6; hit++) expect(tooManyWakes(recordRunLimit(meta))).toBe(false);
  expect(tooManyWakes(recordRunLimit(meta))).toBe(true);
  expect(meta.run_limits).toBe("7");
});

test("result parsing repairs a bare double quote inside a JSON string", () => {
  // a real run (T-0016, 2026-11-16) was requeued and re-run because of this one line
  const out = '```json\n{"status":"done","summary":"ok","lessons":["旧的两条"压到一条绑 2FA"仍在和新结论打架。"]}\n```';
  expect(parseResult(out)).toMatchObject({ status: "done", lessons: ['旧的两条"压到一条绑 2FA"仍在和新结论打架。'] });
  // escaped quotes and nested objects must keep parsing as before
  const ok = '```json\n{"status":"done","summary":"say \\"hi\\"","followups":[{"title":"x"}]}\n```';
  expect(parseResult(ok)).toMatchObject({ status: "done", summary: 'say "hi"', followups: [{ title: "x" }] });
});

test("owner image uploads: images only, 10 MB, attachments are the hub's own media", async () => {
  const { uploadProblem, ownerAttachments, MAX_UPLOAD } = await import("../cloud/src/uploads");
  expect(uploadProblem("image/png", 1000)).toBeNull();
  expect(uploadProblem("image/svg+xml", 1000)?.status).toBe(415);
  expect(uploadProblem("application/pdf", 1000)?.status).toBe(415);
  expect(uploadProblem("image/jpeg", MAX_UPLOAD + 1)?.status).toBe(413);
  expect(ownerAttachments(undefined)).toEqual([]);
  expect(ownerAttachments(["/media/1-a.png"])).toEqual(["/media/1-a.png"]);
  expect(ownerAttachments(["https://evil.example/x.png"])).toBeNull();
  expect(ownerAttachments(["/media/../noop.toml"])).toBeNull();
  expect(ownerAttachments(Array(11).fill("/media/a.png"))).toBeNull();
});

test("owner images are downloaded and named by absolute path in the task text", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { saveAttachments, withAttachments } = await import("../src/server");
  const root = mkdtempSync(join(tmpdir(), "noop-att-"));
  const got: string[] = [];
  const files = await saveAttachments("ev-1", ["/media/1-shot.png", "/media/2-gone.png"], async (p) => {
    got.push(p);
    return p.includes("gone") ? null : new Uint8Array([1, 2, 3]);
  }, root);
  expect(got).toEqual(["/media/1-shot.png", "/media/2-gone.png"]);
  expect(files).toEqual([join(root, "ev-1", "1-shot.png")]);
  expect([...readFileSync(files[0])]).toEqual([1, 2, 3]);
  const text = withAttachments("看这个报错", files, 1);
  expect(text.startsWith("看这个报错\n\nAttached images")).toBe(true);
  expect(text).toContain(`- ${files[0]}`);
  expect(text).toContain("1 more image(s) could not be downloaded");
  expect(withAttachments("", files).split("\n")[0]).toBe("(see the attached images)");
  expect(withAttachments("plain", [])).toBe("plain");
  rmSync(root, { recursive: true, force: true });
});

test("media older than media_days is pruned", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pruneMedia, mediaDays } = await import("../src/server");
  expect(mediaDays({} as any)).toBe(7);
  expect(mediaDays({ media_days: 30 } as any)).toBe(30);
  expect(mediaDays({ media_days: 5 } as any)).toBe(7);
  const media = mkdtempSync(join(tmpdir(), "noop-media-"));
  const att = mkdtempSync(join(tmpdir(), "noop-att-"));
  const now = Date.now();
  const age = (f: string, days: number) => utimesSync(f, (now - days * 86_400_000) / 1000, (now - days * 86_400_000) / 1000);
  writeFileSync(join(media, "old.png"), "x"); age(join(media, "old.png"), 8);
  writeFileSync(join(media, "new.png"), "x"); age(join(media, "new.png"), 6);
  mkdirSync(join(att, "ev-old")); writeFileSync(join(att, "ev-old", "a.png"), "x"); age(join(att, "ev-old"), 10);
  expect(pruneMedia(7, [media, att, join(media, "missing")], now)).toBe(2);
  expect(existsSync(join(media, "old.png"))).toBe(false);
  expect(existsSync(join(media, "new.png"))).toBe(true);
  expect(existsSync(join(att, "ev-old"))).toBe(false);
  rmSync(media, { recursive: true, force: true }); rmSync(att, { recursive: true, force: true });
});

test("repo language → host requirements (only when the repo is on disk)", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { capOk, repoRequires } = await import("../src/core");
  const rust = mkdtempSync(join(tmpdir(), "noop-rust-"));
  writeFileSync(join(rust, "Cargo.toml"), "[package]\n");
  const js = mkdtempSync(join(tmpdir(), "noop-js-"));
  writeFileSync(join(js, "package.json"), "{}");
  expect(repoRequires(rust)).toEqual(["cli:cargo"]);
  expect(repoRequires("/nonexistent/repo/xyz")).toEqual([]);
  const mac = ["os:macos", "host:mbp", "cli:claude", "cli:node"];
  expect(matches({ repo: rust }, mac)).toBe(false); // the Mac without cargo must not claim a Rust task
  expect(matches({ repo: rust }, [...mac, "cli:cargo"])).toBe(true);
  expect(matches({ repo: js }, mac)).toBe(true); // node is enough for package.json
  expect(matches({ repo: js }, ["os:linux"])).toBe(false);
  expect(capOk("cli:bun|cli:node", ["cli:bun"])).toBe(true);
  expect(matches({ repo: "/nonexistent/repo/xyz", requires: "cli:cargo" }, mac)).toBe(false); // stored at creation
});

test("quota/auth failover: same CLI's other account, then the other CLI, else nothing", async () => {
  const { failoverAccount } = await import("../src/accounts");
  const all = () => true;
  const a = { cli: "claude", name: "zz-test-a", dir: "" };
  const two = { accounts: [{ cli: "claude", name: "zz-test-a" }, { cli: "claude", name: "zz-test-b" }] } as any;
  expect(failoverAccount(two, a, ["claude"], all)?.name).toBe("zz-test-b");
  const solo = { accounts: [{ cli: "claude", name: "zz-test-a" }, { cli: "codex", name: "zz-test-c" }] } as any;
  expect(failoverAccount(solo, a, ["claude"], all)?.cli).toBe("codex"); // claude-only (owner/hard) work still falls back
  expect(failoverAccount(solo, a, ["claude"], all, (c) => c !== "codex")).toBeNull(); // member config excludes codex → wait
  expect(failoverAccount(solo, a, ["claude"], (c) => c === "claude")).toBeNull(); // codex not installed → requeue
  expect(failoverAccount(solo, { cli: "codex", name: "zz-test-c", dir: "" }, ["codex", "claude"], all)?.cli).toBe("claude");
});

test("a switched-off account is skipped by every pick and by failover, and comes back when switched on", async () => {
  const { accounts, allAccounts, failoverAccount, pickAccount } = await import("../src/accounts");
  const all = () => true;
  const base = { accounts: [{ cli: "claude", name: "zz-test-a" }, { cli: "claude", name: "zz-test-b" }, { cli: "codex", name: "zz-test-c" }] } as any;
  const off = { ...base, claude_accounts: { "zz-test-a": { enabled: false } } };
  expect(accounts(off, "claude").map((a) => a.name)).toEqual(["zz-test-b"]);
  expect(allAccounts(off, "claude").map((a) => a.name)).toEqual(["zz-test-a", "zz-test-b"]); // still listed on the machine page
  expect(pickAccount(off, ["claude"])?.name).toBe("zz-test-b");
  // failover from b never lands on the switched-off a
  expect(failoverAccount(off, { cli: "claude", name: "zz-test-b", dir: "" }, ["claude"], all)?.cli).toBe("codex");
  // every Claude account off: the CLI has none, a Claude-only member waits instead of running on one
  const allOff = { ...base, claude_accounts: { "zz-test-a": { enabled: false }, "zz-test-b": { enabled: false } } };
  expect(accounts(allOff, "claude")).toEqual([]);
  expect(pickAccount(allOff, ["claude"])).toBeNull();
  // Codex keys its switch as "codex.<name>", never a Claude account's same name
  expect(accounts({ ...base, claude_accounts: { "zz-test-c": { enabled: false } } }, "codex").map((a) => a.name)).toEqual(["zz-test-c"]);
  expect(accounts({ ...base, claude_accounts: { "codex.zz-test-c": { enabled: false } } }, "codex")).toEqual([]);
  expect(pickAccount({ ...base, claude_accounts: { "zz-test-a": { enabled: true } } }, ["claude"])?.name).toBe("zz-test-a");
});

test("classify: OpenAI 'no credits remaining' is a quota wall, so codex work falls back", async () => {
  const { classify } = await import("../src/accounts");
  expect(classify("ERROR: stream disconnected before completion: You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.")).toBe("quota");
  expect(classify("Credit balance is too low")).toBe("quota");
  expect(classify("exit 1: task failed")).toBeNull();
});

test("restart throttle: at most one voluntary restart per hour unless forced", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { restartAllowed } = await import("../src/cli");
  const f = join(mkdtempSync(join(tmpdir(), "noop-rs-")), "last-restart");
  expect(restartAllowed(false, f)).toBe(true); // never restarted
  const t = Date.parse("2026-11-02T17:00:00Z");
  writeFileSync(f, "2026-11-02T16:30:00Z");
  expect(restartAllowed(false, f, t)).toBe(false);
  expect(restartAllowed(true, f, t)).toBe(true);
  expect(restartAllowed(false, f, t + 31 * 60_000)).toBe(true);
});

// huacnlee-omarchy-lb, 2026-12-23: never idle, so it never looked, and ran 10 hours behind 12 merged fixes.
test("a host that is never idle still checks for new framework code after a few hours", async () => {
  const { updateDue } = await import("../src/cli");
  const t = Date.parse("2026-12-24T00:00:00Z"), h = 3600_000;
  const at = { everyMs: h / 2, busyMs: 6 * h, now: t };
  expect(updateDue({ ...at, running: 0, last: t - h })).toBe(true);
  expect(updateDue({ ...at, running: 0, last: t - h / 4 })).toBe(false);
  expect(updateDue({ ...at, running: 3, last: t - 5 * h })).toBe(false);
  expect(updateDue({ ...at, running: 3, last: t - 7 * h })).toBe(true);
  expect(updateDue({ ...at, running: 3, last: t - 7 * h, everyMs: 12 * h })).toBe(false); // the owner set a longer interval
  expect(updateDue({ ...at, running: 3, last: t - 7 * h, bench: true })).toBe(false); // a benchmark task postpones it
  expect(updateDue({ ...at, running: 3, last: t - 13 * h, bench: true })).toBe(true); // but not for good
});

test("selfUpdate defers while tasks run on this host", async () => {
  const { selfUpdate } = await import("../src/setup");
  expect(await selfUpdate({ busy: 2 })).toBe(false);
});

test("a blocked self-update is reported once per distinct state", async () => {
  const { join } = await import("node:path");
  const { updateBlocked } = await import("../src/setup");
  const f = join(mkdtempSync(join(tmpdir(), "noop-blocked-")), "update-blocked");
  const dirty = "local edits: src/accounts.ts (HEAD aaaa, origin bbbb)";
  expect(updateBlocked(dirty, f)).toBe(dirty); // first sighting → the caller journals it
  expect(updateBlocked(dirty, f)).toBeNull(); // same state every 30 min → one line, not a flood
  expect(updateBlocked("local edits: src/accounts.ts, src/cli.ts (HEAD aaaa, origin bbbb)", f)).not.toBeNull(); // a new edit is news
});

test("a release whose tests failed here is not installed again until origin moves on", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { updateRejected } = await import("../src/setup");
  const f = join(mkdtempSync(join(tmpdir(), "noop-up-")), "update-rejected");
  expect(updateRejected("1c6ae5a", f)).toBe(false); // nothing refused yet
  writeFileSync(f, "1c6ae5a\n");
  expect(updateRejected("1c6ae5a", f)).toBe(true); // the same bad release is skipped, no reinstall, no medic
  expect(updateRejected("d23c0de", f)).toBe(false); // a newer release is tried again
});

test("a run refused only on timeouts is the host's load, anything else is the code", async () => {
  const { rejectionKind } = await import("../src/setup");
  const out = (...lines: string[]) => lines.join("\n");
  // 2026-12-02: two timeouts under swap pressure, plus bun's "1 error" for the timed-out test's unfinished afterAll
  const loaded = out("(fail) a fleet day stays under the free-plan target [1236835.08ms]", "  ^ this test timed out after 1200000ms.", "(fail) a work-limit run hands off [15765.93ms]", "  ^ this test timed out after 15000ms.", " 508 pass", " 2 fail", " 1 error");
  expect(rejectionKind(0, loaded)).toEqual({ kind: "timeout", failed: 2, timedOut: 2 });
  // one real assertion beside a timeout: the code is suspect, the medic looks
  expect(rejectionKind(0, out("(fail) x", "  ^ this test timed out after 5000ms.", "(fail) y", "error: expect(received).toBe(expected)")).kind).toBe("failure");
  expect(rejectionKind(0, out("(fail) y", "error: expect(received).toBe(expected)")).kind).toBe("failure");
  expect(rejectionKind(1, loaded).kind).toBe("failure"); // bun install failed: not a load problem
  expect(rejectionKind(0, "").kind).toBe("failure"); // no test ran at all
});

test("a release's test suite that never exits is stopped at its deadline, children included", async () => {
  const { runWithDeadline } = await import("../src/setup");
  const { shellBash } = await import("../src/shell"); // the Windows service has no sh on PATH, only Git\cmd
  // 2026-12-07: a hung `bun test` held self-update, and with it the heartbeat, for 35 h
  const started = Date.now();
  const hung = await runWithDeadline([shellBash(), "-c", "echo started; sleep 30 & wait"], tmpdir(), 2_000); // under load bash took over 300 ms to echo
  expect(hung.timedOut).toBe(true);
  expect(hung.exitCode).not.toBe(0);
  expect(hung.stdout).toContain("started");
  expect(Date.now() - started).toBeLessThan(10_000);
  let pid = 0;
  const ok = await runWithDeadline([shellBash(), "-c", "echo done"], tmpdir(), 5_000, (p) => { pid = p; });
  expect(pid).toBeGreaterThan(0); // selfUpdate registers it, so a measurement can pause the suite
  expect(ok).toEqual({ exitCode: 0, stdout: "done\n", stderr: "", timedOut: false, paused: false });
  // time while a measurement holds the machine is not the command's: 1 s of its own is not used up while it is held
  const from = Date.now();
  const held = await runWithDeadline([shellBash(), "-c", "sleep 3; echo done"], tmpdir(), 1_000, undefined, () => Date.now() - from < 20_000);
  expect(held).toMatchObject({ exitCode: 0, timedOut: false, paused: true });
});

test("a release refused only on timeouts is retried after a cooldown", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { updateRejected, TIMEOUT_RETRY_MS } = await import("../src/setup");
  const f = join(mkdtempSync(join(tmpdir(), "noop-up-")), "update-rejected");
  const now = 1_800_000_000_000;
  writeFileSync(f, `1c6ae5a ${now} timeout\n`);
  expect(updateRejected("1c6ae5a", f, now + TIMEOUT_RETRY_MS - 1)).toBe(true); // still cooling down
  expect(updateRejected("1c6ae5a", f, now + TIMEOUT_RETRY_MS)).toBe(false); // load may have dropped: run the tests again
  writeFileSync(f, `1c6ae5a ${now} failure\n`);
  expect(updateRejected("1c6ae5a", f, now + TIMEOUT_RETRY_MS * 100)).toBe(true); // a real failure waits for the next release
  writeFileSync(f, `1c6ae5a ${now} timeout\n`);
  expect(updateRejected("d23c0de", f, now)).toBe(false); // a newer release is always tried
});

test("taskView shows the original ask, not daemon requeue notes", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeDoc } = await import("../src/core");
  const { taskView } = await import("../src/server");
  const dir = mkdtempSync(join(tmpdir(), "noop-tv-"));
  const old = join(dir, "T-1.md"); // legacy body: note appended as a quote, no owner quote
  writeDoc(old, { id: "T-1", title: "Fix build" }, "Fix the Rust build on CI.\n\n> Requeued after daemon restart on pc; check for partial work.\n");
  expect(taskView(old, "inbox", []).request).toBe("Fix the Rust build on CI.");
  const chat = join(dir, "T-2.md");
  writeDoc(chat, { id: "T-2", title: "x", requeue_note: "Requeued after daemon restart on pc; check for partial work." },
    "The owner (CEO) said in chat:\n\n> ship the release\n\nHandle it.\n\n> Attempt 1 failed: boom. Try a different approach.\n");
  expect(taskView(chat, "inbox", []).request).toBe("ship the release");
});

test("uploads: the real image type comes from the bytes", async () => {
  const { sniffImage } = await import("../cloud/src/uploads");
  expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "application/octet-stream")).toBe("image/jpeg");
  expect(sniffImage(new TextEncoder().encode("\0\0\0\x18ftypheic"), "")).toBe("image/heic");
  expect(sniffImage(new Uint8Array([1, 2, 3]), "image/jpg")).toBe("image/jpeg");
});


test("update the fleet: the owner's request reaches the hook and the feed says how many machines", async () => {
  const { updateFleet, setUpdateFleet, setMirror } = await import("../src/server");
  const seen: string[] = [];
  setMirror((e) => { seen.push(e.text); });
  expect(await updateFleet()).toBe("not available");
  setUpdateFleet(async () => 3);
  expect(await updateFleet()).toBe("ok");
  expect(seen.at(-1)).toContain("已通知 3 台机器");
  setMirror(() => {});
});

test("heartbeat carries the running code version, linked to its commit", async () => {
  const { runningRev } = await import("../src/core");
  const r = runningRev();
  expect(r.rev).toMatch(/^[0-9a-f]{40}$/);
  if (r.rev_url) expect(r.rev_url).toEndWith(`/commit/${r.rev}`);
});

test("heartbeat reports the LAN address, skipping tunnels, containers and VPNs", async () => {
  const { lanAddress } = await import("../src/core");
  const v4 = (address: string, internal = false) => ({ address, family: "IPv4", internal });
  // the owner's Mac mini: a proxy TUN (198.18.x) next to the wired port
  expect(lanAddress({ lo0: [v4("127.0.0.1", true)], en0: [{ address: "fe80::1", family: "IPv6", internal: false }, v4("10.20.94.156")], utun4: [v4("198.18.0.1")] })).toBe("10.20.94.156");
  // a Linux box with Docker and Tailscale: the Wi-Fi address wins
  expect(lanAddress({ docker0: [v4("172.17.0.1")], "br-1a2b": [v4("172.18.0.1")], tailscale0: [v4("100.101.1.2")], wlan0: [v4("192.168.1.23")] })).toBe("192.168.1.23");
  // Windows names its adapters; the WSL switch is virtual
  expect(lanAddress({ "vEthernet (WSL)": [v4("172.24.0.1")], Ethernet: [v4("172.20.3.4")] })).toBe("172.20.3.4");
  // nothing private on a physical adapter: report nothing rather than a wrong address
  expect(lanAddress({ en0: [v4("169.254.3.4"), v4("203.0.113.9")], utun2: [v4("10.8.0.2")] })).toBeUndefined();
  expect(lanAddress({})).toBeUndefined();
});

test("recentChat: the channel before an owner message, without the message itself", async () => {
  const { appendEvent, recentChat } = await import("../src/server");
  appendEvent({ from: "Kai", kind: "notice", text: "已补写 gpui-kit v0.9.0 的更新日志", ref: "T-0115" });
  appendEvent({ from: "owner", kind: "owner", text: "不行，得留下贡献者名单" });
  appendEvent({ from: "hub", kind: "system", text: "收到，接着 T-0115 处理（T-0116）", ref: "T-0116" });
  appendEvent({ from: "owner", kind: "owner", text: "这个细节记录下来，以后都这样" });
  const lines = recentChat("这个细节记录下来，以后都这样");
  expect(lines.slice(-3).map((l) => l.slice(8))).toEqual(["Kai (T-0115): 已补写 gpui-kit v0.9.0 的更新日志", "owner: 不行，得留下贡献者名单", "hub (T-0116): 收到，接着 T-0115 处理（T-0116）"]);
  expect(recentChat("x", { limit: 1 }).length).toBe(1);
});

test("recentChat: a timestamp is the machine's local time, not the UTC slice of the ISO string", async () => {
  const { appendEvent, recentChat } = await import("../src/server");
  const { hm } = await import("../src/core");
  const ts = new Date().toISOString();
  appendEvent({ from: "owner", kind: "owner", text: "时间显示", ts });
  const line = recentChat("", { limit: 1 })[0];
  expect(line.startsWith(`[${hm(ts)}]`)).toBe(true);
  if (new Date(ts).getTimezoneOffset() !== 0) expect(line.slice(1, 6)).not.toBe(ts.slice(11, 16));
});

test("pickTask: a task no machine here can run (needs another OS) never holds back the ones behind it", async () => {
  const { pickTask, writeDoc, P } = await import("../src/core");
  const other = process.platform === "win32" ? "os:linux" : "os:windows";
  const at = new Date(Date.now() - 3600_000).toISOString();
  writeDoc(P("tasks", "inbox", "T-9001.md"), { id: "T-9001", title: "needs another OS", agent: "lead", requires: other, priority: "urgent", planned: at, created: at, parked: at }, "x");
  writeDoc(P("tasks", "inbox", "T-9002.md"), { id: "T-9002", title: "runs anywhere", agent: "lead", priority: "normal", planned: at, created: at }, "y");
  const cfg = { clis: { default: ["claude", "codex"] } } as any;
  const picked = pickTask(cfg);
  if (picked === null && !Bun.which("claude") && !Bun.which("codex")) return; // no AI CLI here: nothing is pickable
  expect(picked).toContain("T-9002");
});

test("pickTask: a heavy task no host has headroom for starts after heavy_wait_minutes, never on a saturated host", async () => {
  const { pickTask, writeDoc, P } = await import("../src/core");
  const cfg = { clis: { default: ["claude", "codex"] } } as any;
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 2 * 3600_000).toISOString();
  // heavyOk=false everywhere here: no host reports heavy headroom (the evolve-deep case: memory under 25%)
  writeDoc(P("tasks", "inbox", "T-9011.md"), { id: "T-9011", title: "heavy, waited 2h", agent: "lead", weight: "heavy", priority: "urgent", planned: now, created: old }, "x");
  writeDoc(P("tasks", "inbox", "T-9013.md"), { id: "T-9013", title: "heavy, just queued", agent: "lead", weight: "heavy", priority: "urgent", planned: now, created: now }, "y");
  if (!Bun.which("claude") && !Bun.which("codex")) return; // no AI CLI here: nothing is pickable
  expect(pickTask(cfg, 0.2, false)).toContain("T-9011"); // waited long enough: the gate lapses, the fresh copy still waits
  expect(pickTask(cfg, 0.95, false) ?? "").not.toContain("T-9011"); // saturated host: still no heavy work
  rmSync(P("tasks", "inbox", "T-9011.md"));
  expect(pickTask(cfg, 0.2, false) ?? "").not.toContain("T-9013");
  rmSync(P("tasks", "inbox", "T-9013.md"));
});

test("a reply to an agent's message goes to the brain with that task, never as an amendment of the last decision", async () => {
  const { handleOwnerMessage, setOwnerTask, pendingInbound, ackInbound } = await import("../src/server");
  const calls: [string, { reply?: string; answered?: string }][] = [];
  setOwnerTask(async (text, o) => { calls.push([text, { reply: o.reply, answered: o.answered }]); });
  await handleOwnerMessage("D-0001 A"); // just answered a decision: the brain hears it may be amended
  await handleOwnerMessage("为何我看图片不清晰呢", "T-0125"); // a reply names its task: never an amendment
  expect(calls).toEqual([["为何我看图片不清晰呢", { reply: "T-0125", answered: undefined }]]);
  await handleOwnerMessage("等等，选 B");
  expect(calls.at(-1)).toEqual(["等等，选 B", { reply: undefined, answered: "D-0001" }]);
  expect(pendingInbound()).toEqual([{ id: "D-0001", answer: "A", source: "chat" }]);
  ackInbound(1);
});

test("words to an answered card reach the brain; the same answer again stays a duplicate (T-12417)", async () => {
  const { handleOwnerMessage, setOwnerTask, pendingInbound, ackInbound, wordsToAnsweredCard } = await import("../src/server");
  const { P } = await import("../src/core");
  const card = P("decisions", "closed", "D-0765.md");
  mkdirSync(dirname(card), { recursive: true });
  writeFileSync(card, "---\nid: D-0765\ntask: T-0405\nquestion: NSH #3822 怎么处理？\nanswer: B\n---\n");
  const calls: [string, string | undefined][] = [];
  setOwnerTask(async (text, o) => { calls.push([text, o.reply]); });
  const before = pendingInbound().length;
  // 2026-12-01 18:28: a request sent as a reply on an answered card was ignored as a duplicate answer, no task, no reply
  await handleOwnerMessage("我仍为不能接受，快捷键应该始终保持英文，他是一个标识，不需要翻译。", "D-0765");
  await handleOwnerMessage("D-0765 还有标题也要改");
  expect(calls).toEqual([["我仍为不能接受，快捷键应该始终保持英文，他是一个标识，不需要翻译。", "D-0765"], ["还有标题也要改", "D-0765"]]);
  // a second tap on the card (the same letter, any letter, 忽略) is still just an answer, handled as before
  await handleOwnerMessage("B", "D-0765");
  await handleOwnerMessage("D-0765 b");
  expect(calls.length).toBe(2);
  expect(pendingInbound().length).toBe(before + 2);
  ackInbound(pendingInbound().length);
  expect(wordsToAnsweredCard("D-0765", "忽略")).toBe(false);
  expect(wordsToAnsweredCard("D-0766", "还没同步的卡")).toBe(false); // unknown card: the tick decides
  rmSync(card);
});

test("an answer in words to a proposals card goes to the brain; numbers, all and none go straight to the card", async () => {
  const { handleOwnerMessage, setOwnerTask, pendingInbound, ackInbound } = await import("../src/server");
  const calls: string[] = [];
  setOwnerTask(async (text) => { calls.push(text); });
  await handleOwnerMessage("只做文档那项，另一个先不做", "P-0005");
  await handleOwnerMessage("P-0006 1、不做 2、做");
  await handleOwnerMessage("1，3", "P-0008");
  await handleOwnerMessage("P-0009 all");
  expect(calls).toEqual(["P-0005 只做文档那项，另一个先不做", "P-0006 1、不做 2、做"]);
  expect(pendingInbound()).toEqual([{ id: "P-0008", answer: "1，3", source: "chat" }, { id: "P-0009", answer: "all", source: "chat" }]);
  ackInbound(2);
});

test("a result block survives a later turn from a background task notification", async () => {
  const lines = [
    { type: "result", result: "still compiling" },
    { type: "result", result: '```json\n{"status":"done","summary":"tested"}\n```' },
    { type: "result", result: "that notification changes nothing" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const cfg = { clis: { fake: { command: [shellBash(), "-c", 'printf "%s\\n" "$1"', "stream-json", lines] } } } as unknown as Cfg;
  const log = `${tmpdir()}/noop-run-${process.pid}.log`;
  const res = parseResult(await runAgent("fake", "", tmpdir(), cfg, log));
  rmSync(log, { force: true });
  expect(res).toMatchObject({ status: "done", summary: "tested" });
});

test("run logs keep screenshot events but not their base64 payloads", () => {
  const png = "iVBORw0KGgo".repeat(400);
  const event = {
    type: "user",
    message: { role: "user", content: [{ tool_use_id: "t1", type: "tool_result",
      content: [{ type: "image", source: { type: "base64", data: png, media_type: "image/png" } }] }] },
    parent_tool_use_id: null,
    tool_use_result: { type: "image", file: { base64: png, type: "image/png", originalSize: 3300 } },
  };
  const out = stripImages(JSON.stringify(event));
  expect(out).not.toContain(png);
  const e = JSON.parse(out);
  expect(e.message.content[0].content[0].source).toEqual({ type: "base64", data: "[image/png, 3300 bytes omitted]", media_type: "image/png" });
  expect(e.tool_use_result.file).toEqual({ base64: "[image/png, 3300 bytes omitted]", type: "image/png", originalSize: 3300 });
  const text = '{"type":"assistant","message":{"content":[{"type":"text","text":"base64","note":"caf\\u00e9"}]}}'; // parsed, no image: kept byte for byte
  expect(stripImages(text)).toBe(text);
  const broken = '{"type":"user","source":{"type":"base64","data":"iVBOR';
  expect(stripImages(broken)).toBe(broken);
  expect(stripImages("plain codex output")).toBe("plain codex output");
});

test("a run log exists and grows while the agent runs, and has the usual layout at exit", async () => {
  const dir = mkdtempSync(`${tmpdir()}/noop-live-log-`);
  const go = `${dir}/go`;
  const first = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });
  const last = JSON.stringify({ type: "result", result: '```json\n{"status":"done","summary":"ok"}\n```' });
  // prints one line, then waits for the test to release it before printing the result
  const script = `const fs = require("node:fs");`
    + `process.stdout.write(${JSON.stringify(`${first}\n`)});`
    + `const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) { clearInterval(t);`
    + `process.stdout.write(${JSON.stringify(`${last}\n`)}); process.stderr.write("warn"); } }, 20);`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script, "stream-json"] } } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const run = runAgent("fake", "prompt", dir, cfg, log);
    let mid = "";
    for (let i = 0; i < 250 && !mid.endsWith(`${first}\n`); i++) { // the header holds the script, so it contains the text too
      await Bun.sleep(20);
      mid = existsSync(log) ? readFileSync(log, "utf8") : "";
    }
    expect(mid).toBe(`$ ${process.execPath} -e ${script} stream-json\n\n${first}\n`);
    writeFileSync(go, "");
    expect(parseResult(await run)).toMatchObject({ status: "done", summary: "ok" });
    expect(readFileSync(log, "utf8")).toBe(`$ ${process.execPath} -e ${script} stream-json\n(exit 0)\n\n${first}\n${last}\n\n\n[stderr]\nwarn`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("an empty completion (no text, no tool call, exit 0) is retried once instead of failing the task", async () => {
  // The provider sometimes answers with nothing at all and the CLI still exits 0; Claude Code's own
  // "no visible output" retry gets nothing either. runAgent must not hand that back as the task's result.
  const dir = mkdtempSync(`${tmpdir()}/noop-empty-`);
  const mark = `${dir}/ran`;
  const block = JSON.stringify({ type: "result", result: '```json\n{"status":"done","summary":"second try"}\n```' });
  // first spawn: no output at all; second one: the normal result line (a marker file carries the state)
  const script = `const fs = require("node:fs");`
    + `if (fs.existsSync(${JSON.stringify(mark)})) process.stdout.write(${JSON.stringify(`${block}\n`)});`
    + `else fs.writeFileSync(${JSON.stringify(mark)}, "");`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script, "stream-json"] } } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const res = parseResult(await runAgent("fake", "prompt", dir, cfg, log));
    expect(res).toMatchObject({ status: "done", summary: "second try" });
    expect(readFileSync(log, "utf8")).toContain("[retried after an empty response]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test.each(["failed", "timed out"])("a run whose workspace routing discovery %s is retried once instead of failing the task", async (how) => {
  // Workspace routing discovery can fail or time out before the CLI reaches the API, burning no tokens or touching anything.
  const dir = mkdtempSync(`${tmpdir()}/noop-unreachable-`);
  const mark = `${dir}/ran`;
  const block = JSON.stringify({ type: "result", result: '```json\n{"status":"done","summary":"second try"}\n```' });
  // first spawn: the routing error on stderr and exit 1; second one: the normal result (a marker file carries the state)
  const script = `const fs = require("node:fs");`
    + `if (fs.existsSync(${JSON.stringify(mark)})) process.stdout.write(${JSON.stringify(`${block}\n`)});`
    + `else { fs.writeFileSync(${JSON.stringify(mark)}, ""); process.stderr.write(${JSON.stringify(`ERROR: Reconnecting... 5/5 (workspace routing discovery ${how})\n`)}); process.exit(1); }`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script, "stream-json"] } } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const res = parseResult(await runAgent("fake", "prompt", dir, cfg, log));
    expect(res).toMatchObject({ status: "done", summary: "second try" });
    expect(readFileSync(log, "utf8")).toContain("[retried after an unreachable API]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("a run stopped by its work limit uses a distinct checkpoint marker", async () => {
  const dir = mkdtempSync(`${tmpdir()}/noop-run-limit-`);
  const script = `setTimeout(() => {}, 5000)`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script] }, timeout_minutes: 0.001 } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const out = await runAgent("fake", "prompt", dir, cfg, log);
    expect(out).toContain(RUN_LIMIT);
    expect(out).not.toContain("[stalled]");
    expect(readFileSync(log, "utf8")).toContain("[stderr]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 5_000);

test("time the host slept does not count against the work limit", async () => {
  const dir = mkdtempSync(`${tmpdir()}/noop-slept-`);
  const block = '```json\n{"status":"done","summary":"finished after the wake"}\n```';
  // finishes after its 4 s limit: only a deadline that moved out by the sleep lets it
  const script = `setTimeout(() => console.log(${JSON.stringify(block)}), 5000)`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script] }, timeout_minutes: 4 / 60 } } as unknown as Cfg;
  const clock = Date.now;
  let slept = 0;
  Date.now = () => clock() + slept;
  try {
    const run = runAgent("fake", "prompt", dir, cfg, `${dir}/run.log`);
    await Bun.sleep(200);
    slept = 60 * 60_000; // the lid closes for an hour
    expect(parseResult(await run)).toMatchObject({ status: "done", summary: "finished after the wake" });
  } finally {
    Date.now = clock;
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("a work-limit run hands off to a checkpoint-only run end to end", async () => {
  const dir = mkdtempSync(`${tmpdir()}/noop-checkpoint-e2e-`);
  const script = `let input = "";
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  if (input.includes("# Checkpoint-only recovery")) {
    console.log('\`\`\`json\\n{"status":"waiting","wait_kind":"ci","wait_minutes":5,"wait_check":"test -f /tmp/noop-ready","waiting_on":"saved checkpoint","summary":"progress saved"}\\n\`\`\`');
  } else setTimeout(() => {}, 5000);
});`;
  const workCfg = { clis: { fake: { command: [process.execPath, "-e", script] }, timeout_minutes: 0.001 } } as unknown as Cfg;
  const checkpointCfg = { clis: { fake: { command: [process.execPath, "-e", script] }, timeout_minutes: 1 } } as unknown as Cfg;
  const workLog = `${dir}/work.log`;
  const checkpointLog = `${dir}/checkpoint.log`;
  try {
    const work = await runAgent("fake", "do work", dir, workCfg, workLog);
    expect(work).toContain(RUN_LIMIT);
    const body = checkpointRecoveryBody("do work", workLog, Date.now() + 300_000, 5);
    const checkpoint = parseResult(await runAgent("fake", body, dir, checkpointCfg, checkpointLog));
    expect(checkpoint).toMatchObject({ status: "waiting", wait_kind: "ci", wait_minutes: 5, waiting_on: "saved checkpoint" });
    expect(checkpoint.wait_check).toBe("test -f /tmp/noop-ready");
    expect(readFileSync(checkpointLog, "utf8")).toContain("progress saved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000); // under load the 60 ms kill can land while the child Bun is still starting and be lost; it then sleeps its 5 s out

test("a failed run that already did work is not retried, however its text reads", async () => {
  // The medic reports connection errors in its own result text. Replaying a run that ran a tool would repeat its
  // side effects, so only a run that did nothing at all may be spawned again.
  const dir = mkdtempSync(`${tmpdir()}/noop-unreachable-work-`);
  const counter = `${dir}/n`;
  const lines = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "curl api" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "down" }] } },
    { type: "result", result: "the host could not resolve the API (ENOTFOUND)" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const script = `const fs = require("node:fs");`
    + `const p = ${JSON.stringify(counter)};`
    + `fs.writeFileSync(p, String(Number(fs.existsSync(p) ? fs.readFileSync(p, "utf8") : 0) + 1));`
    + `process.stdout.write(${JSON.stringify(`${lines}\n`)}); process.exit(1);`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script, "stream-json"] } } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const out = await runAgent("fake", "prompt", dir, cfg, log);
    expect(out).toContain("ENOTFOUND");
    expect(Number(readFileSync(counter, "utf8"))).toBe(1);
    expect(readFileSync(log, "utf8")).not.toContain("[retried after");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("a completed tool call with an empty result is not retried", async () => {
  // A stream that already ran a tool and then ended with result:"" must not be replayed: the first run may have
  // posted, committed, or done other work, and a fresh prompt would repeat it.
  const dir = mkdtempSync(`${tmpdir()}/noop-tool-empty-`);
  const counter = `${dir}/n`;
  const lines = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "echo hi" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "hi" }] } },
    { type: "result", result: "" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const script = `const fs = require("node:fs");`
    + `const p = ${JSON.stringify(counter)};`
    + `fs.writeFileSync(p, String(Number(fs.existsSync(p) ? fs.readFileSync(p, "utf8") : 0) + 1));`
    + `process.stdout.write(${JSON.stringify(`${lines}\n`)});`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script, "stream-json"] } } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const out = await runAgent("fake", "prompt", dir, cfg, log);
    expect(out.trim()).toBe("");
    expect(Number(readFileSync(counter, "utf8"))).toBe(1);
    expect(readFileSync(log, "utf8")).not.toContain("[retried after an empty response]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("visible assistant text with an empty result is not retried", async () => {
  // An empty result currently masks earlier visible assistant text via `resultText ?? assistantText`; that must not
  // trigger a replay either.
  const dir = mkdtempSync(`${tmpdir()}/noop-text-empty-`);
  const counter = `${dir}/n`;
  const lines = [
    { type: "assistant", message: { content: [{ type: "text", text: "I looked around" }] } },
    { type: "result", result: "" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const script = `const fs = require("node:fs");`
    + `const p = ${JSON.stringify(counter)};`
    + `fs.writeFileSync(p, String(Number(fs.existsSync(p) ? fs.readFileSync(p, "utf8") : 0) + 1));`
    + `process.stdout.write(${JSON.stringify(`${lines}\n`)});`;
  const cfg = { clis: { fake: { command: [process.execPath, "-e", script, "stream-json"] } } } as unknown as Cfg;
  const log = `${dir}/run.log`;
  try {
    const out = await runAgent("fake", "prompt", dir, cfg, log);
    expect(out.trim()).toBe("");
    expect(Number(readFileSync(counter, "utf8"))).toBe(1);
    expect(readFileSync(log, "utf8")).not.toContain("[retried after an empty response]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("status: a task parked on something slow stays listed however many tasks finished after it", async () => {
  const { status } = await import("../src/server");
  const { P } = await import("../src/core");
  const { mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const doc = (id: string, extra: string) => `---\nid: ${id}\ntitle: ${id}\nsource: routine:macos-check\n${extra}\n---\n\nbody\n`;
  mkdirSync(P("tasks", "waiting"), { recursive: true });
  mkdirSync(P("tasks", "done"), { recursive: true });
  const files = [P("tasks", "waiting", "T-9900.md")];
  writeFileSync(files[0], doc("T-9900", "started: 2020-01-01T00:00:00Z\nwake_at: 2999-01-01T00:00:00Z"));
  for (let i = 1; i <= 15; i++) {
    const f = P("tasks", "done", `T-99${String(i).padStart(2, "0")}.md`);
    files.push(f);
    writeFileSync(f, doc(`T-99${String(i).padStart(2, "0")}`, "finished: 2999-01-01T00:00:00Z"));
  }
  try {
    expect(status().recent.find((t) => t.id === "T-9900")?.state).toBe("parked");
  } finally {
    for (const f of files) rmSync(f);
  }
});

test("codex can write to project checkouts and scratch, not only its cwd", async () => {
  const { cliCommand, codexWritableDirs } = await import("../src/runner");
  const { mkdtempSync, mkdirSync, symlinkSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = realpathSync(mkdtempSync(join(tmpdir(), "noop-home-")));
  mkdirSync(join(home, "work"));
  mkdirSync(join(home, ".noop", "work"), { recursive: true });
  symlinkSync(join(home, ".noop"), join(home, ".agent-hub"));
  const dirs = codexWritableDirs(home);
  expect(dirs).toContain(join(home, "work"));
  expect(dirs.filter((d) => d === join(home, ".noop", "work")).length).toBe(1); // the symlinked alias collapses
  expect(dirs).not.toContain(join(home, ".cargo")); // missing dirs are left out
  const cmd = cliCommand("codex", {} as any);
  expect(cmd.at(-1)).toBe("-");
  expect(cmd).toContain("--add-dir");
});

test("checkWaits: a waiting task wakes early once its wait_check exit code changes", async () => {
  const { writeDoc, P } = await import("../src/core");
  const { checkWaits } = await import("../src/cli");
  // The check runs in bash, which reads a Windows "C:\..." path as an escape, so keep it POSIX-style.
  const flag = `${tmpdir()}/noop-waitcheck-${process.pid}`.replace(/\\/g, "/");
  rmSync(flag, { force: true });
  const wake = new Date(Date.now() + 3600_000).toISOString();
  writeDoc(P("tasks", "waiting", "T-9101.md"), { id: "T-9101", title: "wait for CI", wake_at: wake, wait_check: `test -f ${flag}` }, "x");
  const t0 = Date.now();
  expect((await checkWaits(t0, 1000)).size).toBe(0); // baseline: still pending
  expect((await checkWaits(t0 + 10, 1000)).size).toBe(0); // throttled
  await Bun.write(flag, "1");
  expect([...(await checkWaits(t0 + 2000, 1000))]).toEqual(["T-9101"]);
  rmSync(flag, { force: true });
});

// A release in many batches finished one batch after another, yet its early timer wakes stayed on the count and parked it
// as blocked: only wakes in a row without progress may trip the cap.
test("wakeParents: a changed wait_check restarts the no-progress count; seven timer wakes in a row still block", async () => {
  const { P, readDoc, writeDoc } = await import("../src/core");
  const { wakeParents } = await import("../src/cli");
  mkdirSync(P("journal"), { recursive: true });
  const id = "T-9105", at = (f: string) => P("tasks", f, `${id}.md`);
  const meta = { id, title: "publish in batches", waiting_on: "batch", stuck_notified: "yes" }; // stuck_notified: no owner notice from a test
  // park like finishTask does (it carries `wakes` over), then let the clock or the changed check wake it
  const wake = (wakes: string | undefined, flipped = false) => {
    writeDoc(at("waiting"), { ...meta, wait_kind: "ci", wake_at: new Date(Date.now() - 1000).toISOString(), wakes }, "x");
    wakeParents("pc", new Set(flipped ? [id] : []));
    const to = ["inbox", "blocked"].find((f) => existsSync(at(f)))!;
    const { wakes: n } = readDoc(at(to)).meta;
    rmSync(at(to));
    return { to, n };
  };
  let r: { to: string; n?: string } = { to: "inbox" };
  for (let i = 1; i <= 6; i++) expect(r = wake(r.n)).toEqual({ to: "inbox", n: String(i) });
  expect(r = wake(r.n, true)).toEqual({ to: "inbox", n: "0" }); // a batch finished
  for (let i = 1; i <= 6; i++) expect(r = wake(r.n)).toEqual({ to: "inbox", n: String(i) });
  expect(wake(r.n)).toEqual({ to: "blocked", n: "7" });
});

test("checkWaits: a wait that finished while the daemon was down still wakes after a restart", async () => {
  const { writeDoc, P } = await import("../src/core");
  const { checkWaits } = await import("../src/cli");
  const flag = `${tmpdir()}/noop-waitcheck-r-${process.pid}`.replace(/\\/g, "/");
  rmSync(flag, { force: true });
  const wake = new Date(Date.now() + 3600_000).toISOString();
  const cmd = `test -f ${flag}`;
  // An earlier daemon saw the check pending (exit 1) and recorded that baseline in the task.
  writeDoc(P("tasks", "waiting", "T-9102.md"), { id: "T-9102", title: "wait", wake_at: wake, wait_check: cmd, wait_check_base: `1 ${cmd}` }, "x");
  await Bun.write(flag, "1"); // finished during the restart
  expect([...(await checkWaits(Date.now() + 999_999_999, 1000))]).toContain("T-9102");
  rmSync(flag, { force: true });
});

test("checkWaits: a wait whose condition came true before the daemon's first check still wakes (T-J0186)", async () => {
  const { writeDoc, P } = await import("../src/core");
  const { checkWaits, parkedWaitBase } = await import("../src/cli");
  const flag = `${tmpdir()}/noop-waitcheck-p-${process.pid}`.replace(/\\/g, "/");
  rmSync(flag, { force: true });
  const cmd = `test -f ${flag}`;
  // T-11872: parked at 16:10:47, the awaited task finished at 16:11:25, before the daemon first ran the check.
  const base = await parkedWaitBase(cmd);
  expect(base).toBe(`1 ${cmd}`);
  writeDoc(P("tasks", "waiting", "T-9103.md"), { id: "T-9103", title: "wait", wait_kind: "event", wait_check: cmd, wait_check_base: base }, "x");
  await Bun.write(flag, "1");
  expect([...(await checkWaits(Date.now(), 1000))]).toContain("T-9103");
  expect(await parkedWaitBase(undefined)).toBeUndefined();
  rmSync(flag, { force: true });
});

test("checkWaits: a missing command (exit 127) ends a wait only on the host that parked it", async () => {
  const { writeDoc, P } = await import("../src/core");
  const { checkWaits } = await import("../src/cli");
  const cmd = "noop-no-such-tool -q DONE progress.log"; // parked with exit 1 by a host that has the tool
  writeDoc(P("tasks", "waiting", "T-9106.md"), { id: "T-9106", title: "wait", wait_kind: "human", host_caps: "os:linux,host:worker", wait_check: cmd, wait_check_base: `1 ${cmd}` }, "x");
  try {
    expect([...(await checkWaits(Date.now(), 0, "primary"))]).not.toContain("T-9106"); // never had the tool
    expect([...(await checkWaits(Date.now() + 1, 0, "worker"))]).toContain("T-9106"); // had it: a real change
  } finally { rmSync(P("tasks", "waiting", "T-9106.md")); }
});

test("checkWaits: a re-park of the same check uses its new baseline, not the daemon's old one", async () => {
  const { writeDoc, readDoc, P } = await import("../src/core");
  const { checkWaits } = await import("../src/cli");
  const flag = `${tmpdir()}/noop-waitcheck-q-${process.pid}`.replace(/\\/g, "/");
  rmSync(flag, { force: true });
  const cmd = `test ! -f ${flag}`; // exits 0 until the flag exists
  const path = P("tasks", "waiting", "T-9104.md");
  writeDoc(path, { id: "T-9104", title: "wait", wait_kind: "event", wait_check: cmd }, "x");
  const t0 = Date.now() + 10_000_000;
  expect((await checkWaits(t0, 1000)).size).toBe(0); // first check records 0
  expect(readDoc(path).meta.wait_check_base).toBe(`0 ${cmd}`);
  // Woken some other way (timer), the agent re-parks on the same check after the flag appeared: parking records 1.
  await Bun.write(flag, "1");
  writeDoc(path, { id: "T-9104", title: "wait", wait_kind: "event", wait_check: cmd, wait_check_base: `1 ${cmd}` }, "x");
  expect((await checkWaits(t0 + 2000, 1000)).size).toBe(0); // still 1: no change, the old in-memory 0 must not count
  rmSync(flag, { force: true }); // now it changes back
  expect([...(await checkWaits(t0 + 4000, 1000))]).toContain("T-9104");
});

test("Claude prompt hook failures keep the submitted text out of results and logs", async () => {
  const { classify } = await import("../src/accounts");
  const echoed = [
    "UserPromptSubmit operation blocked by hook: local preflight failed",
    "Private prompt marker",
    '```json',
    '{"status":"done","summary":"example from the prompt"}',
    '```',
    "An example error: not logged in",
  ].join("\n");
  const events = [
    { type: "system", subtype: "informational", level: "warning", content: echoed },
    { type: "result", subtype: "success", is_error: false, num_turns: 0, result: echoed },
  ].map((event) => JSON.stringify(event)).join("\n");
  const echoStdin = 'process.stdout.write(require("node:fs").readFileSync(0))';
  const cfg = { clis: { claude: { command: [process.execPath, "-e", echoStdin, "--", "stream-json"] } } } as Cfg;
  const dir = mkdtempSync(join(tmpdir(), "noop-claude-hook-"));
  const log = join(dir, "run.log");
  try {
    const out = await runAgent("claude", events, dir, cfg, log);
    expect(parseResult(out)).toEqual({
      status: "failed",
      summary: "Claude’s prompt hook blocked the request before it reached the model",
    });
    expect(classify(out)).toBeNull();
    expect(out).not.toContain("Private prompt marker");
    const transcript = readFileSync(log, "utf8");
    expect(transcript).toContain("prompt hook blocked the request");
    expect(transcript).not.toContain("Private prompt marker");

    const genuine = JSON.stringify({ type: "result", num_turns: 1, result: echoed });
    const reply = await runAgent("claude", genuine, dir, cfg, log);
    expect(parseResult(reply)).toEqual({ status: "done", summary: "example from the prompt" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Codex keeps the completed result before an empty hook turn and ignores tool output", async () => {
  const { codexMessages } = await import("../src/codex-output");
  const result = '```json\n{"status":"done","summary":"captured"}\n```';
  const lines = [
    { type: "item.completed", item: { type: "agent_message", text: result } },
    { type: "item.completed", item: { type: "command_execution", aggregated_output: '```json\n{"status":"failed"}\n```' } },
    { type: "item.completed", item: { type: "agent_message", text: "" } },
    { type: "turn.completed" },
  ].map((e) => JSON.stringify(e)).join("\n");
  const cfg = { clis: { codex: { command: [shellBash(), "-c", 'printf "%s\\n" "$1"', "--json", lines] } } } as unknown as Cfg;
  const log = `${tmpdir()}/noop-codex-${process.pid}.log`;
  try {
    expect(parseResult(await runAgent("codex", "", tmpdir(), cfg, log))).toMatchObject({ status: "done", summary: "captured" });
    expect(parseResult(codexMessages(lines))).toMatchObject({ status: "done", summary: "captured" });
  } finally { rmSync(log, { force: true }); }
});

test("a Codex workspace credit error reaches classify instead of looking like a missing result", async () => {
  // T-0455: stdout was error/turn.failed ("out of credits") and stderr was only models-manager timeouts.
  // Assistant-text-only extraction left classify with the timeouts, so the account was not cooled down,
  // the run was "no result block", and the medic was woken.
  const { classify } = await import("../src/accounts");
  const { codexMessages } = await import("../src/codex-output");
  const message = "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.";
  const lines = [
    { type: "thread.started", thread_id: "01a217db-206d-7400-9887-b0254ecf4d52" },
    { type: "turn.started" },
    { type: "error", message },
    { type: "turn.failed", error: { message } },
  ].map((e) => JSON.stringify(e)).join("\n");
  const stderr = "2026-11-26T12:36:11.380112Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out";
  const cfg = { clis: { codex: { command: [shellBash(), "-c", 'printf "%s\\n" "$1"; printf "%s\\n" "$2" >&2; exit 1', "--json", lines, stderr] } } } as unknown as Cfg;
  const log = `${tmpdir()}/noop-codex-credits-${process.pid}.log`;
  try {
    const out = await runAgent("codex", "", tmpdir(), cfg, log);
    expect(out).toContain(`ERROR: ${message}`);
    expect(out.match(/out of credits/g)?.length).toBe(1); // error and turn.failed are one wall
    expect(out).toContain("failed to refresh available models");
    expect(classify(out)).toBe("quota");
    expect(parseResult(out).summary).toContain("agent returned no result block");
    expect(codexMessages(lines)).toBe(`ERROR: ${message}`);
    // a real reply still wins when a turn error is absent, and tool output stays ignored
    expect(classify("tests failed: 3 of 40\n" + stderr)).toBeNull();
  } finally { rmSync(log, { force: true }); }
});

test("gate_override relaxes only the approvable gates", () => {
  const cfg = { gates: { extra: ["Bash(kubectl delete:*)"] } } as unknown as Cfg;
  const full = cliCommand("claude", cfg);
  for (const g of ["Bash(gh pr merge:*)", "Bash(gh repo delete:*)", "Bash(gh secret:*)", "Bash(rm -rf ~:*)", "Bash(gh api repos/:*)", "Bash(kubectl delete:*)", "Bash(pkill:*)", "Bash(killall:*)"])
    expect(full).toContain(g);
  const relaxed = cliCommand("claude", cfg, true);
  expect(relaxed).not.toContain("Bash(gh pr merge:*)");
  expect(relaxed).not.toContain("Bash(gh release create:*)");
  expect(relaxed).not.toContain("Bash(gh api repos/:*)");
  for (const g of ["--disallowedTools", "Bash(rm -rf /:*)", "Bash(rm -rf ~:*)", "Bash(gh repo delete:*)", "Bash(gh secret:*)", "Bash(kubectl delete:*)"])
    expect(relaxed).toContain(g);
});

// Claude Code's Bash rule matching as documented: `cmd:*` at the end is a legacy prefix rule; otherwise every `*` is a
// wildcard over the rest of the (single, already split) subcommand.
const ruleHits = (rule: string, command: string) => {
  const body = rule.match(/^Bash\((.*)\)$/)![1]!;
  if (body.endsWith(":*") && !body.slice(0, -2).includes("*")) return command.startsWith(body.slice(0, -2));
  const re = body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${re}$`, "s").test(command);
};

test("every way of pushing to main or master is gated; agent branches and noop push are not", () => {
  const deny = cliCommand("claude", {} as Cfg);
  const rules = deny.filter((a) => a.startsWith("Bash("));
  const gated = (c: string) => rules.some((r) => ruleHits(r, c));
  for (const c of [
    "git push origin main", "git push origin master", "git push -u origin main", "git push --set-upstream origin main",
    "git push origin HEAD:main", "git push origin HEAD:refs/heads/main", "git push origin HEAD:master",
    "git push origin agent/T-1-x:main", "git push origin +main", "git push origin +HEAD:main", "git push origin :main",
    "git push origin refs/heads/main", "git push origin main --tags", "git push --force-with-lease origin HEAD:main",
    "git push upstream main", "git -C /tmp/repo push origin HEAD:main", "git -C /tmp/repo push origin main",
    "git push origin HEAD:refs/heads/master --no-verify", "git push origin +refs/heads/main", "git push --all origin",
    "git push --mirror origin", "git push --force origin agent/x", "git push -f origin agent/x",
  ]) expect([c, gated(c)]).toEqual([c, true]);
  for (const c of [
    "git push origin agent/T-J0438-push-gate", "git push -u origin agent/fix-main", "git push origin HEAD:agent/main-docs",
    "git push origin HEAD:refs/heads/agent/x", "git push origin main-docs", "git -C /tmp/repo push origin agent/x",
    "git push", "git pull --rebase origin main", "noop push", "noop push --dry-run", "git log origin/main",
  ]) expect([c, gated(c)]).toEqual([c, false]);
  // a `*` rule must never end in the legacy `:*`, or Claude Code would read its `*` literally
  for (const r of rules) expect(r.includes("*") && /:\*\)$/.test(r) && r.slice(0, -3).includes("*")).toBe(false);
  // an owner decision relaxes them like any other approvable gate
  const relaxed = cliCommand("claude", {} as Cfg, true).filter((a) => a.startsWith("Bash("));
  expect(relaxed.some((r) => ruleHits(r, "git push origin HEAD:main"))).toBe(false);
});

test("a model-emitted followup without a title cannot abort the run", async () => {
  const { asText, newTask, readDoc, P } = await import("../src/core");
  const { followupsOf } = await import("../src/cli");
  // what the model actually sent when the daemon died: no title, only a body
  const res = parseResult('```json\n{"status":"delegated","summary":"ok","followups":[{"body":"no title here"},{"title":"real work","agent":"lead"},"a bare string",null,{"title":42}]}\n```');
  expect(followupsOf(res, 8).map((f) => f.title)).toEqual(["real work", "a bare string", "42"]);
  expect(followupsOf({ status: "done", summary: "" }, 8)).toEqual([]); // no followups at all
  expect(followupsOf({ status: "delegated", summary: "", followups: "nope" as any }, 8)).toEqual([]);
  expect(followupsOf(res, 1).map((f) => f.title)).toEqual(["real work"]); // the depth cap still applies
  // and the boundary itself no longer throws when a title is missing or not a string
  for (const title of [undefined, null, 7, { a: 1 }]) expect(newTask(title as any, "")).toMatch(/^T-/);
  expect(readDoc(P("tasks", "inbox", `${newTask("kept", "")}.md`)).meta.title).toBe("kept");
  expect(asText({ a: 1 })).toBe('{"a":1}');
});

test("a followup whose requires is a list or another non-string cannot abort the run", async () => {
  const { newTask, readDoc, P } = await import("../src/core");
  const read = (id: string) => readDoc(P("tasks", "inbox", `${id}.md`)).meta;
  // an agent told "leave requires empty" sent `"requires": []`; `.split` on an array killed the worker three times
  // (each time after a long run, so the whole run was requeued)
  expect(read(newTask("empty list", "", { requires: [] as any })).requires).toBe("");
  expect(read(newTask("listed", "", { requires: ["os:macos", " cli:claude "] as any })).requires).toBe("os:macos,cli:claude");
  expect(read(newTask("string still works", "", { requires: "os:macos, host:Mac" })).requires).toBe("os:macos,host:Mac");
  // the other string-typed fields come from the same untrusted JSON
  const odd = read(newTask("odd fields", "", { requires: 7 as any, repo: [] as any, agent: 3 as any, host: ["a"] as any, priority: { p: 1 } as any }));
  expect(odd.requires).toBe("7");
  expect(odd.repo).toBe("");
  expect(odd.agent).toBe("3");
  expect(odd.host).toBe("a");
  expect(odd.priority).toBe('{"p":1}');
});

test("lessons sent as a bare string are kept, not fatal", async () => {
  const { readIf, remember, P } = await import("../src/core");
  const dir = P("agents", "crashguard-test", "memory.md");
  rmSync(dir, { force: true });
  expect(() => remember("crashguard-test", "one lesson" as any, "T-1")).not.toThrow();
  expect(readIf(dir)).toContain("- one lesson _(T-1");
  rmSync(dir, { force: true });
  remember("crashguard-test", ["first", "", 5 as any], "T-2");
  expect(readIf(dir)).toContain("- first _(T-2");
  expect(readIf(dir)).toContain("- 5 _(T-2");
  expect(readIf(dir)).not.toContain("-  _("); // blanks dropped
  rmSync(dir, { force: true });
  expect(() => remember("crashguard-test", undefined, "T-3")).not.toThrow();
  expect(() => remember("crashguard-test", { length: 2 } as any, "T-4")).not.toThrow(); // no write, no crash
});

test("agent memory over budget moves its oldest entries verbatim to a dated archive", async () => {
  const { remember, P, today, AGENT_MEMORY_BUDGET, AGENT_MEMORY_KEEP } = await import("../src/core");
  const dir = P("agents", "archive-test");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const f = join(dir, "memory.md");
  const entries = Array.from({ length: 400 }, (_, i) => `- 经验 ${i} ${"字".repeat(10)} _(T-${i}, 2026-11-01)_`);
  writeFileSync(f, `# archive-test memory\n\n## standing rule\nkeep me\n- curated rule without a remember() tag (T-1)\n\n${entries.join("\n")}\n`);
  remember("archive-test", ["newest lesson"], "T-9");
  const kept = readFileSync(f, "utf8");
  expect(kept.length).toBeLessThanOrEqual(AGENT_MEMORY_KEEP);
  expect(kept).toContain("## standing rule\nkeep me"); // non-entry lines stay
  expect(kept).toContain("- curated rule without a remember() tag (T-1)\n"); // a hand-written rule is not a lesson
  expect(kept).toContain("- newest lesson _(T-9");
  expect(kept).toContain(entries[399]);
  expect(kept).not.toContain(entries[0]);
  const archives = readdirSync(dir).filter((n) => n.startsWith(`memory-archive-${today()}`)).sort();
  expect(archives.length).toBeGreaterThan(1); // more than 140 entries moved: split, each file < 150 lines
  const moved = archives.map((n) => readFileSync(join(dir, n), "utf8"));
  for (const m of moved) expect(m.split("\n").length).toBeLessThan(150);
  const all = moved.join("\n");
  for (const e of entries) expect(kept.includes(e) || all.includes(e)).toBe(true); // nothing is lost
  // under budget: untouched
  writeFileSync(f, "# small\n\n- one\n");
  remember("archive-test", ["two"], "T-10");
  expect(readFileSync(f, "utf8").length).toBeLessThan(AGENT_MEMORY_BUDGET);
  expect(readFileSync(f, "utf8")).toContain("- one\n- two");
  rmSync(dir, { recursive: true, force: true });
});

test("CJK memory is measured in characters, the unit of the prompt tail", async () => {
  const { remember, P } = await import("../src/core");
  const dir = P("agents", "archive-cjk-test");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const f = join(dir, "memory.md");
  // 250 entries ≈ 6.5k characters but ≈ 11 KB of UTF-8: over a byte budget, under the 8000-character prompt tail
  const entries = Array.from({ length: 250 }, (_, i) => `- 经验 ${i} ${"字".repeat(6)} _(T-${i})_`);
  const text = `# archive-cjk-test memory\n\n${entries.join("\n")}\n`;
  expect(text.length).toBeLessThan(7500);
  expect(Buffer.byteLength(text)).toBeGreaterThan(9000);
  writeFileSync(f, text);
  remember("archive-cjk-test", ["newest"], "T-1");
  const kept = readFileSync(f, "utf8");
  expect(kept.length).toBeLessThanOrEqual(8000); // still fits readTail(…, 8000) whole
  expect(kept).toContain(entries[0]); // nothing moved: the bytes are irrelevant to the prompt
  expect(kept).toContain("- newest _(T-1");
  expect(readdirSync(dir).filter((n) => n.startsWith("memory-archive-"))).toHaveLength(0);
  rmSync(dir, { recursive: true, force: true });
});

test("runsCheckHere: the host that parked a wait runs its check; the primary runs the rest it can", async () => {
  const { runsCheckHere } = await import("../src/cli");
  const mac = { host_caps: "os:macos,host:mbp", wait_check: "test -f /Users/j/done" };
  expect(runsCheckHere(mac, "mbp", false, "linux")).toBe(true);
  expect(runsCheckHere(mac, "lb", true, "linux")).toBe(false); // macOS path: the primary can't answer it
  expect(runsCheckHere({ host_caps: "host:mbp", wait_check: "gh pr checks 1 -R o/r" }, "lb", true, "linux")).toBe(true);
  expect(runsCheckHere({ host_caps: "host:mbp", wait_check: "gh pr checks 1 -R o/r" }, "win", false, "linux")).toBe(false);
});

test("a prompt says when it cuts the start of a file", async () => {
  const { readTail } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-tail-"));
  try {
    const f = join(dir, "memory.md");
    writeFileSync(f, "STANDING-RULES\n" + "x".repeat(100) + "\nnewest lesson\n");
    expect(readTail(f, 1000)).toBe(readFileSync(f, "utf8")); // fits: untouched, no notice
    const cut = readTail(f, 40);
    expect(cut.split("\n")[0]).toContain(f); // the notice says where the rest is
    expect(cut.split("\n")[0]).toContain("cut");
    expect(cut.endsWith("newest lesson\n")).toBe(true); // the newest text is still there
    expect(cut).not.toContain("STANDING-RULES");
    expect(readTail(join(dir, "missing.md"))).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readAll names the files that no longer fit instead of dropping them silently", async () => {
  const { readAll } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-readall-"));
  try {
    writeFileSync(join(dir, "a-principles.md"), "A".repeat(300));
    writeFileSync(join(dir, "b-focus.md"), "B".repeat(300));
    writeFileSync(join(dir, "c-taste.md"), "C".repeat(300));
    expect(readAll(dir, 5000)).not.toContain("cut to the last"); // fits: no notice
    const out = readAll(dir, 400);
    const first = out.split("\n")[0];
    expect(first).toContain("not shown: a-principles.md");
    expect(first).toContain("partly shown: b-focus.md");
    expect(first).not.toContain("c-taste.md"); // fully shown
    expect(out.endsWith("C".repeat(300))).toBe(true);
    expect(out.length).toBeLessThan(400 + first.length + 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readAll keeps the named files and cuts the others first", async () => {
  const { readAll } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-readall-keep-"));
  try {
    writeFileSync(join(dir, "focus.md"), "F".repeat(200));
    writeFileSync(join(dir, "lessons.md"), "L".repeat(300));
    writeFileSync(join(dir, "principles.md"), "P".repeat(300));
    writeFileSync(join(dir, "taste.md"), "T".repeat(300));
    const out = readAll(dir, 560, ["principles.md", "focus.md"]);
    const first = out.split("\n")[0];
    expect(first).toContain("not inlined (logs and archives): lessons.md"); // an append-only log is named, never inlined
    expect(out).not.toContain("L".repeat(10));
    expect(out).toContain("partly shown: taste.md"); // alphabetical order alone would drop focus.md
    expect(out).toContain("P".repeat(300));
    expect(out.endsWith("F".repeat(200))).toBe(true);
    const all = readAll(dir, 5000, ["principles.md"]);
    expect(all).not.toContain("cut to the last"); // fits: everything shown, the kept file just moves to the end
    expect(all.indexOf("### principles.md")).toBeGreaterThan(all.indexOf("### taste.md"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("policies keep autonomy.md, the alphabetically first file, when the folder outgrows its window", async () => {
  const { readAll, POLICY_BUDGET, POLICY_KEEP } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-policies-"));
  try {
    writeFileSync(join(dir, "autonomy.md"), "MUST ASK\n" + "A".repeat(4000));
    for (const f of ["experiments.md", "review.md", "verification.md", "writing-code.md"]) writeFileSync(join(dir, f), f + "\n" + "x".repeat(6000));
    const out = readAll(dir, POLICY_BUDGET, POLICY_KEEP);
    expect(out).toContain("### autonomy.md\nMUST ASK"); // was the file cut away whole at 12000 (T-16282)
    expect(out).toContain("cut to the last"); // 28k: something else is cut, and named
    expect(out).not.toContain("not shown: autonomy.md");
    // five files of 4.5k, the 22.5k the hub had on 2026-12-28: all of it fits (T-17529)
    for (const f of ["autonomy.md", "experiments.md", "review.md", "verification.md", "writing-code.md"]) writeFileSync(join(dir, f), "y".repeat(4500));
    expect(readAll(dir, POLICY_BUDGET, POLICY_KEEP)).not.toContain("cut to the last");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("memory prompts keep principles.md last, so it is the last kept file cut", async () => {
  const { readAll, MEMORY_BUDGET, MEMORY_KEEP } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-memory-"));
  try {
    writeFileSync(join(dir, "principles.md"), "HARD RULE\n" + "P".repeat(8000) + "\nLAST RULE");
    writeFileSync(join(dir, "focus.md"), "F".repeat(9000));
    writeFileSync(join(dir, "owner.md"), "O".repeat(1500));
    const out = readAll(dir, MEMORY_BUDGET, MEMORY_KEEP);
    expect(out).toContain("LAST RULE"); // at 12000 focus.md and owner.md left principles.md ~1000 characters (T-16282)
    expect(out.endsWith("LAST RULE")).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("memory prompts keep the owner's standing instructions (work-style.md) whole next to the kept files", async () => {
  const { readAll, MEMORY_BUDGET, MEMORY_KEEP } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-memory-style-"));
  try {
    // sizes of the hub on 2026-12-28 (T-17529)
    for (const [f, n] of [["focus.md", 3000], ["owner.md", 1600], ["principles.md", 8000], ["taste.md", 15300], ["release-cadence.md", 12300]] as const)
      writeFileSync(join(dir, f), "x".repeat(n));
    writeFileSync(join(dir, "work-style.md"), "FIRST INSTRUCTION\n" + "w".repeat(13200) + "\nNEWEST INSTRUCTION");
    const out = readAll(dir, MEMORY_BUDGET, MEMORY_KEEP);
    expect(out).toContain("### work-style.md\nFIRST INSTRUCTION");
    expect(out).toContain("NEWEST INSTRUCTION");
    expect(out).toContain("not shown: release-cadence.md");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("readAll cuts a kept file at its end, so its opening rules stay, and skips archives", async () => {
  const { readAll } = await import("../src/core");
  const dir = mkdtempSync(join(tmpdir(), "noop-readall-head-"));
  try {
    writeFileSync(join(dir, "principles.md"), ["HARD RULE", ...Array.from({ length: 40 }, (_, i) => `rule ${i}`), "CLOSING STATS"].join("\n"));
    writeFileSync(join(dir, "focus.md"), "F".repeat(100));
    writeFileSync(join(dir, "principles-archive-old.md"), "OLD".repeat(100));
    writeFileSync(join(dir, "taste.md"), "T".repeat(100));
    const out = readAll(dir, 300, ["principles.md", "focus.md"]);
    expect(out).toContain("not inlined (logs and archives): principles-archive-old.md");
    expect(out).not.toContain("OLDOLD");
    expect(out).toContain("not shown: taste.md");
    expect(out).toContain("partly shown: principles.md");
    expect(out).toContain("### principles.md\nHARD RULE\nrule 0\n"); // the opening stays
    expect(out).not.toContain("CLOSING STATS"); // the end goes
    expect(out).toContain(`the rest of principles.md is cut; read ${join(dir, "principles.md")}`);
    expect(out.endsWith("F".repeat(100))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a long paste uploads as Markdown; other text types stay refused", async () => {
  const { uploadProblem } = await import("../cloud/src/uploads");
  expect(uploadProblem("text/markdown", 10)).toBeNull();
  expect(uploadProblem("text/html", 10)?.status).toBe(415);
});

test("pickTask: an exclusive task starts only on an idle host and, as the top candidate, drains a busy one", async () => {
  const { pickTask, exclusiveRunning, writeDoc, P, hostName } = await import("../src/core");
  const cfg = { clis: { default: ["claude", "codex"] } } as any;
  const at = new Date(Date.now() - 3600_000).toISOString();
  writeDoc(P("tasks", "inbox", "T-9041.md"), { id: "T-9041", title: "benchmark", agent: "lead", weight: "exclusive", priority: "urgent", planned: at, created: at }, "x");
  writeDoc(P("tasks", "inbox", "T-9042.md"), { id: "T-9042", title: "other work", agent: "lead", priority: "urgent", planned: at, created: at }, "y");
  try {
    if (!Bun.which("claude") && !Bun.which("codex")) return; // no AI CLI here: nothing is pickable
    expect(pickTask(cfg, 0, true, 0)).toContain("T-9041"); // idle host: the exclusive task starts
    expect(pickTask(cfg, 0, true, 1)).toBeNull(); // busy host: it waits, and nothing else jumps ahead of it here
    writeDoc(P("tasks", "inbox", "T-9041.md"), { id: "T-9041", title: "benchmark", agent: "lead", weight: "exclusive", priority: "low", planned: at, created: at }, "x");
    expect(pickTask(cfg, 0, true, 1)).toContain("T-9042"); // a lower-ranked exclusive task does not hold the queue
  } finally {
    rmSync(P("tasks", "inbox", "T-9041.md"), { force: true });
    rmSync(P("tasks", "inbox", "T-9042.md"), { force: true });
  }
  const me = hostName(cfg);
  writeDoc(P("tasks", "active", "T-9043.md"), { id: "T-9043", title: "benchmark", agent: "lead", weight: "exclusive", claimed_by: me }, "z");
  try {
    expect(exclusiveRunning(me)).toBe("T-9043");
    expect(exclusiveRunning(me, new Set(["T-1"]))).toBeNull(); // only tasks this daemon is running count
    expect(exclusiveRunning("another-host")).toBeNull();
  } finally { rmSync(P("tasks", "active", "T-9043.md"), { force: true }); }
});

test("isExclusive/isBench: only weight exclusive holds a whole host; a bench task is a measurement task (T-15718)", async () => {
  const { isExclusive, isBench } = await import("../src/core");
  expect(isExclusive({ weight: "normal", requires: "bench,gpu" })).toBe(false);
  expect(isExclusive({ weight: "exclusive", requires: "" })).toBe(true);
  expect(isExclusive({ weight: "heavy" })).toBe(false);
  expect(isBench({ requires: " gpu , bench" })).toBe(true);
  expect(isBench({ requires: "os:linux,benchmark" })).toBe(false);
});

test("pickTask: a bench task runs beside other work, but never beside another bench task (T-15718)", async () => {
  const { pickTask, benchRunning, writeDoc, P, hostName } = await import("../src/core");
  const cfg = { clis: { default: ["claude", "codex"] }, host: { caps: ["bench"] } } as any;
  const at = new Date(Date.now() - 3600_000).toISOString();
  writeDoc(P("tasks", "inbox", "T-9051.md"), { id: "T-9051", title: "measure", agent: "lead", requires: "bench", priority: "urgent", planned: at, created: at }, "x");
  writeDoc(P("tasks", "inbox", "T-9052.md"), { id: "T-9052", title: "other work", agent: "lead", priority: "normal", planned: at, created: at }, "y");
  try {
    if (!Bun.which("claude") && !Bun.which("codex")) return;
    expect(pickTask(cfg, 0, true, 1)).toContain("T-9051"); // busy host: no drain, the bench task starts beside it
    const next = pickTask(cfg, 0, true, 1, () => true, true); // a bench task already runs: others still start
    expect(next).not.toBeNull();
    expect(next).not.toContain("T-9051");
  } finally {
    rmSync(P("tasks", "inbox", "T-9051.md"), { force: true });
    rmSync(P("tasks", "inbox", "T-9052.md"), { force: true });
  }
  const me = hostName(cfg);
  writeDoc(P("tasks", "active", "T-9053.md"), { id: "T-9053", title: "measure", agent: "lead", requires: "bench", claimed_by: me }, "z");
  try {
    expect(benchRunning(me)).toBe("T-9053");
    expect(benchRunning(me, new Set(["T-1"]))).toBeNull();
    expect(benchRunning("another-host")).toBeNull();
  } finally { rmSync(P("tasks", "active", "T-9053.md"), { force: true }); }
});

test("bench lease: pauses other agents' trees, never the measuring agent's ancestors (T-15718)", async () => {
  const { pauseTargets } = await import("../src/bench");
  // 1 daemon → 10 measuring agent → 11 bash → 12 noop bench (self); 1 → 20 other agent → 21 cargo → 22 rustc; 30 unrelated
  const table = new Map([[1, 0], [10, 1], [11, 10], [12, 11], [20, 1], [21, 20], [22, 21], [30, 1]]);
  expect(pauseTargets([10, 20], table, 12).sort()).toEqual([20, 21, 22]);
  expect(pauseTargets([10, 99], table, 12)).toEqual([]); // the agent itself and a gone pid: nothing to pause
});

// noop bench cannot pause agents on Windows (no SIGSTOP)
test.skipIf(process.platform === "win32")("bench lease: a lease left by a dead holder resumes what it paused", async () => {
  const { recoverLease, leaseHeld, LEASE_FILE } = await import("../src/bench");
  const { mkdirSync, writeFileSync, existsSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const victim = Bun.spawn(["sleep", "30"]);
  const dead = Bun.spawn(["true"]);
  await dead.exited;
  try {
    process.kill(victim.pid, "SIGSTOP");
    mkdirSync(dirname(LEASE_FILE()), { recursive: true });
    writeFileSync(LEASE_FILE(), JSON.stringify({ pid: dead.pid, since: new Date().toISOString(), until: new Date(Date.now() + 60_000).toISOString(), paused: [victim.pid], cmd: "x" }));
    expect(leaseHeld()).toBeNull();
    expect(recoverLease()).toEqual([victim.pid]);
    expect(existsSync(LEASE_FILE())).toBe(false);
    const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(victim.pid)]).stdout.toString().trim();
    expect(state.startsWith("T")).toBe(false); // running again, not stopped
  } finally { victim.kill(); }
});

test("bench lease: a lease past its deadline is void even while its holder pid is alive (reused pid)", async () => {
  const { recoverLease, leaseHeld, LEASE_FILE } = await import("../src/bench");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  mkdirSync(dirname(LEASE_FILE()), { recursive: true });
  const lease = (until: number) => JSON.stringify({ pid: process.pid, since: new Date().toISOString(), until: new Date(until).toISOString(), paused: [], cmd: "x" });
  writeFileSync(LEASE_FILE(), lease(Date.now() + 60_000));
  expect(leaseHeld()?.pid).toBe(process.pid);
  expect(recoverLease()).toEqual([]); // live: left alone
  writeFileSync(LEASE_FILE(), lease(Date.now() - 1000));
  expect(leaseHeld()).toBeNull();
  recoverLease();
  expect(leaseHeld()).toBeNull();
});

test("bench lease: noop bench refuses a --max outside 1-120 minutes", async () => {
  const { benchCmd } = await import("../src/bench");
  expect(await benchCmd(["--max", "5000", "--", "true"])).toBe(2);
  expect(await benchCmd(["--"])).toBe(2);
});

test.skipIf(process.platform === "win32")("bench lease: noop bench pauses a registered agent only for the command", async () => {
  const { benchCmd, registerAgent, unregisterAgent, LEASE_FILE } = await import("../src/bench");
  const { existsSync } = await import("node:fs");
  const other = Bun.spawn(["sleep", "30"]);
  registerAgent("T-9060", other.pid);
  const stat = () => Bun.spawnSync(["ps", "-o", "stat=", "-p", String(other.pid)]).stdout.toString().trim();
  try {
    const code = await benchCmd(["--", "sh", "-c", `ps -o stat= -p ${other.pid} | grep -q '^T'`]);
    expect(code).toBe(0); // stopped while the command ran
    expect(stat().startsWith("T")).toBe(false); // resumed afterwards
    expect(existsSync(LEASE_FILE())).toBe(false);
  } finally { unregisterAgent("T-9060", other.pid); other.kill(); }
});

test("pickTask: a higher-priority online machine with room takes the task first; a saturated one or a long wait does not hold it", async () => {
  const { pickTask, writeDoc, P, hostName } = await import("../src/core");
  const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
  if (!Bun.which("claude") && !Bun.which("codex")) return;
  const cfg: any = { clis: { default: ["claude", "codex"] }, fleet: { host_priority: { "prio-big": 10 } } };
  mkdirSync(P("fleet", "hosts"), { recursive: true });
  const beat = (stats: any) => writeFileSync(P("fleet", "hosts", "prio-big.json"), JSON.stringify({ host: "prio-big", caps: [], seen: new Date().toISOString(), busy: 0, version: "1", stats }));
  const now = new Date().toISOString();
  writeDoc(P("tasks", "inbox", "T-9031.md"), { id: "T-9031", title: "fresh", agent: "lead", priority: "urgent", planned: now, created: now }, "x");
  try {
    beat({ cpuBusyPct: 5, memFreePct: 60 });
    expect(pickTask(cfg) ?? "").not.toContain("T-9031"); // the idle higher-priority machine gets it
    beat({ cpuBusyPct: 95, memFreePct: 60 });
    expect(pickTask(cfg)).toContain("T-9031"); // it is saturated: this machine runs it
    cfg.fleet.host_priority[hostName(cfg)] = 20;
    beat({ cpuBusyPct: 5, memFreePct: 60 });
    expect(pickTask(cfg)).toContain("T-9031"); // this machine ranks higher
  } finally { rmSync(P("fleet", "hosts", "prio-big.json"), { force: true }); rmSync(P("tasks", "inbox", "T-9031.md"), { force: true }); }
});

test("pasted long text attachments are inlined for the chat brain", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { withAttachments } = await import("../src/server");
  const root = mkdtempSync(join(tmpdir(), "noop-paste-"));
  const md = join(root, "pasted-3.md");
  writeFileSync(md, "第一点：修复滚动\n第二点：改图标\n");
  const text = withAttachments("", [md]);
  expect(text.startsWith("(the owner pasted a long text, below)")).toBe(true);
  expect(text).toContain("第二点：改图标");
  expect(text).toContain(`- ${md}`);
  rmSync(root, { recursive: true, force: true });
});

test("a parked run reports progress to the chat once per new summary", () => {
  expect(waitProgressIsNew({}, { summary: "Fixed the click; PR #514 pushed", waiting_on: "CI" })).toBe(true);
  expect(waitProgressIsNew({ wait_note: "Fixed the click; PR #514 pushed" }, { summary: "Fixed the click; PR #514 pushed ", waiting_on: "CI" })).toBe(false);
  expect(waitProgressIsNew({ wait_note: "old" }, { summary: "CI green, merge card next", waiting_on: "owner" })).toBe(true);
  expect(waitProgressIsNew({}, { summary: "", waiting_on: "CI" })).toBe(false);
  expect(waitProgressIsNew({}, checkpointFallback("T-1", "/tmp/r.log"))).toBe(false);
});

test("an update overrides local edits, commits and branches, keeping a copy of each", async () => {
  const { $ } = await import("bun");
  const { existsSync, readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { forceToUpstream } = await import("../src/setup");
  const root = mkdtempSync(join(tmpdir(), "noop-force-"));
  const origin = join(root, "origin.git"), dev = join(root, "dev"), install = join(root, "install"), backup = join(root, "backup");
  const git = (dir: string, ...a: string[]) => $`git -c user.name=t -c user.email=t@t -c commit.gpgSign=false -c init.defaultBranch=main ${a}`.cwd(dir).quiet();
  await $`git init -q --bare -b main ${origin}`.quiet();
  await $`git clone -q ${origin} ${dev}`.quiet();
  writeFileSync(join(dev, "a.ts"), "v1\n");
  await git(dev, "add", "."); await git(dev, "commit", "-qm", "v1"); await git(dev, "push", "-q", "origin", "HEAD:main");
  await $`git clone -q -c core.autocrlf=false ${origin} ${install}`.quiet(); // Git for Windows would check out CRLF
  writeFileSync(join(dev, "a.ts"), "v2\n");
  await git(dev, "commit", "-qam", "v2"); await git(dev, "push", "-q", "origin", "HEAD:main");
  await git(install, "fetch", "-q");

  // an uncommitted edit on main: saved as a patch, then origin wins
  writeFileSync(join(install, "a.ts"), "hand edit\n");
  let r = await forceToUpstream(install, null, "@{u}", backup);
  expect(r.ok).toBe(true);
  expect(readFileSync(join(install, "a.ts"), "utf8")).toBe("v2\n");
  expect(r.note).toContain("a.ts");
  expect(readFileSync(join(backup, readdirSync(backup)[0]), "utf8")).toContain("+hand edit");

  // a branch with its own commit and an edit: back on main at origin, the branch keeps its commit
  await git(install, "checkout", "-qb", "agent/x");
  writeFileSync(join(install, "a.ts"), "branch work\n");
  await git(install, "commit", "-qam", "branch work");
  writeFileSync(join(install, "a.ts"), "more\n");
  r = await forceToUpstream(install, "main", "origin/main", backup);
  expect(r.ok).toBe(true);
  expect((await git(install, "rev-parse", "--abbrev-ref", "HEAD")).stdout.toString().trim()).toBe("main");
  expect(readFileSync(join(install, "a.ts"), "utf8")).toBe("v2\n");
  expect((await git(install, "log", "-1", "--format=%s", "agent/x")).stdout.toString().trim()).toBe("branch work");

  // an unpushed commit on main: kept on a noop/local-* branch
  writeFileSync(join(install, "a.ts"), "local commit\n");
  await git(install, "commit", "-qam", "local");
  const sha = (await git(install, "rev-parse", "--short=7", "HEAD")).stdout.toString().trim();
  r = await forceToUpstream(install, null, "@{u}", backup);
  expect(r.ok).toBe(true);
  expect(readFileSync(join(install, "a.ts"), "utf8")).toBe("v2\n");
  expect(r.note).toContain(`noop/local-${sha}`);
  expect(existsSync(join(install, ".git", "refs", "heads", "noop", `local-${sha}`))).toBe(true);

  await git(install, "checkout", "--detach", "-q", "main");
  writeFileSync(join(install, "a.ts"), "detached work\n");
  await git(install, "commit", "-qam", "detached work");
  const detached = (await git(install, "rev-parse", "HEAD")).stdout.toString().trim();
  const short = (await git(install, "rev-parse", "--short=7", "HEAD")).stdout.toString().trim();
  const saved = `noop/local-${short}`;

  await git(install, "branch", saved, "main");
  r = await forceToUpstream(install, "main", "origin/main", backup);
  expect(r.ok).toBe(false);
  expect(r.error).toContain(saved);
  expect((await git(install, "rev-parse", "HEAD")).stdout.toString().trim()).toBe(detached);
  expect((await git(install, "rev-parse", saved)).stdout.toString().trim()).not.toBe(detached);
  await git(install, "branch", "-d", saved);

  r = await forceToUpstream(install, "main", "origin/main", backup);
  expect(r.ok).toBe(true);
  expect(r.note).toContain(saved);
  expect((await git(install, "rev-parse", saved)).stdout.toString().trim()).toBe(detached);
  expect((await git(install, "symbolic-ref", "--short", "HEAD")).stdout.toString().trim()).toBe("main");
  expect(readFileSync(join(install, "a.ts"), "utf8")).toBe("v2\n");

  await git(install, "checkout", "--detach", "-q", detached);
  r = await forceToUpstream(install, "main", "origin/main", backup);
  expect(r.ok).toBe(true);
  expect((await git(install, "rev-parse", saved)).stdout.toString().trim()).toBe(detached);
}, 180_000); // dozens of git spawns: ~5 s idle, but over 60 s on this suite's self-update runs at load 20-40/8 cores with swap full

test("a TodoWrite list becomes the run's plan, the step in progress named by its active form", () => {
  expect(planOf({ todos: [
    { content: "Read the screenshots", status: "completed", activeForm: "Reading" },
    { content: "Build the checklist", status: "in_progress", activeForm: "Building the checklist" },
    { content: "Open the PR", status: "pending", activeForm: "Opening" },
    { content: "  ", status: "pending" },
  ] })).toEqual([
    { text: "Read the screenshots", state: "done" },
    { text: "Building the checklist", state: "active" },
    { text: "Open the PR", state: "todo" },
  ]);
  expect(planOf({})).toBeNull();
  expect(planOf({ todos: [{ content: "x".repeat(300), status: "pending" }] })![0].text.length).toBe(120);
});
