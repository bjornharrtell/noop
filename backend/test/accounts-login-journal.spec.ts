import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reportFailure, usable, type Account } from "../src/accounts";
import { HOME_DIR, P, today } from "../src/core";
import * as notifications from "../src/notify";

test("a parked account's repeated login refusals journal 'needs login' once per episode", async () => {
  const dir = join(HOME_DIR, "accounts");
  const stateFile = join(dir, "state.json");
  mkdirSync(dir, { recursive: true });
  mkdirSync(P("journal"), { recursive: true });
  const previous = existsSync(stateFile) ? readFileSync(stateFile) : undefined;
  const account = { cli: "codex", name: "quiet", dir: mkdtempSync(join(dir, "quiet-")), auth: "oauth" } satisfies Account;
  const cfg = { clis: { preference: ["codex"] }, accounts: [account] };
  const journalFile = P("journal", `${today()}.md`);
  const count = () => existsSync(journalFile) ? readFileSync(journalFile, "utf8").split("\n").filter((l) => l.includes("codex-quiet needs login")).length : 0;
  const which = spyOn(Bun, "which").mockImplementation((cli) => cli === "codex" ? "/fake/codex" : null);
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  const finishers: ((code: number) => void)[] = [];
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
    const empty = () => new ReadableStream({ start: (controller) => controller.close() });
    const exited = new Promise<number>((resolve) => { finishers.push(resolve); });
    return { stdout: empty(), stderr: empty(), exited } as ReturnType<typeof Bun.spawn>;
  });
  try {
    writeFileSync(stateFile, JSON.stringify({ seq: 0, accounts: {} }));
    const before = count();
    for (let i = 0; i < 5; i++) await reportFailure(account, "auth", "unauthorized", cfg);
    expect(count() - before).toBe(1);
    expect(JSON.parse(readFileSync(stateFile, "utf8")).accounts["codex-quiet"].needs_login).toBe(true);

    // The owner signs in again (newer credentials file), the account is retried and refused once more: a new episode.
    writeFileSync(join(account.dir, "auth.json"), "{}");
    expect(usable(account)).toBe(true);
    await reportFailure(account, "auth", "unauthorized", cfg);
    expect(count() - before).toBe(2);
  } finally {
    for (const finish of finishers) finish(1);
    await Promise.resolve();
    which.mockRestore();
    notify.mockRestore();
    spawn.mockRestore();
    rmSync(account.dir, { recursive: true, force: true });
    if (previous) writeFileSync(stateFile, previous);
    else rmSync(stateFile, { force: true });
  }
});
