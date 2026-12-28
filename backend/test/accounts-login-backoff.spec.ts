import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loginBackoffMs, pendingLoginIds, reportFailure, retryLogins, usable, type Account } from "../src/accounts";
import { HOME_DIR, P } from "../src/core";
import * as notifications from "../src/notify";

test("automatic OAuth login attempts share the parked account's persisted backoff", async () => {
  const dir = join(HOME_DIR, "accounts");
  const stateFile = join(dir, "state.json");
  mkdirSync(dir, { recursive: true });
  mkdirSync(P("journal"), { recursive: true });
  const previous = existsSync(stateFile) ? readFileSync(stateFile) : undefined;
  const account = { cli: "codex", name: "backoff", dir: mkdtempSync(join(dir, "backoff-")), auth: "oauth" } satisfies Account;
  const cfg = { clis: { preference: ["codex"] }, accounts: [account, { ...account, name: "fallback" }] };
  const accountKey = "codex-backoff";
  const loginTried = Date.now() - 60_000;
  const loginFails = 6;
  const readState = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const failAuth = () => reportFailure(account, "auth", "unauthorized", cfg);
  const clock = spyOn(Date, "now").mockReturnValue(loginTried + 60_000);
  const which = spyOn(Bun, "which").mockImplementation((cli) => cli === "codex" ? "/fake/codex" : null);
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  let finishLogin: (code: number) => void = () => {};
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
    const empty = () => new ReadableStream({ start: (controller) => controller.close() });
    const exited = new Promise<number>((resolve) => { finishLogin = resolve; });
    return { stdout: empty(), stderr: empty(), exited } as ReturnType<typeof Bun.spawn>;
  });
  try {
    writeFileSync(stateFile, JSON.stringify({
      seq: 0, accounts: { [accountKey]: { needs_login: true, login_tried: loginTried, login_fails: loginFails, cred: 0 } },
    }));
    await failAuth();
    await retryLogins(cfg);
    expect(spawn).not.toHaveBeenCalled();
    expect(readState().accounts[accountKey].login_tried).toBe(loginTried);

    clock.mockReturnValue(loginTried + loginBackoffMs(loginFails));
    await retryLogins(cfg);
    await failAuth();
    expect(spawn).toHaveBeenCalledTimes(1);
    const retryStarted = readState().accounts[accountKey].login_tried;
    finishLogin(1);
    await Promise.resolve();

    writeFileSync(join(account.dir, "auth.json"), "{}");
    expect(usable(account)).toBe(true);
    clock.mockReturnValue(retryStarted + 1);
    await failAuth();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(readState().accounts[accountKey].login_fails).toBeUndefined();
    expect(readState().accounts[accountKey].login_tried).toBe(retryStarted + 1);
  } finally {
    if (pendingLoginIds().size) {
      finishLogin(1);
      await Promise.resolve();
    }
    clock.mockRestore();
    which.mockRestore();
    notify.mockRestore();
    spawn.mockRestore();
    rmSync(account.dir, { recursive: true, force: true });
    if (previous) writeFileSync(stateFile, previous);
    else rmSync(stateFile, { force: true });
  }
});

test("a login that fails after its backoff was reset still arms the next retry's backoff", async () => {
  const dir = join(HOME_DIR, "accounts");
  const stateFile = join(dir, "state.json");
  mkdirSync(dir, { recursive: true });
  mkdirSync(P("journal"), { recursive: true });
  const previous = existsSync(stateFile) ? readFileSync(stateFile) : undefined;
  const account = { cli: "codex", name: "race", dir: mkdtempSync(join(dir, "race-")), auth: "oauth" } satisfies Account;
  const cfg = { clis: { preference: ["codex"] }, accounts: [account] };
  const accountKey = "codex-race";
  const t0 = Date.now();
  const readState = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const clock = spyOn(Date, "now").mockReturnValue(t0);
  const which = spyOn(Bun, "which").mockImplementation((cli) => cli === "codex" ? "/fake/codex" : null);
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  let finishLogin: (code: number) => void = () => {};
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
    const empty = () => new ReadableStream({ start: (controller) => controller.close() });
    const exited = new Promise<number>((resolve) => { finishLogin = resolve; });
    return { stdout: empty(), stderr: empty(), exited } as ReturnType<typeof Bun.spawn>;
  });
  const waitFor = async (fn: () => boolean) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); };
  try {
    // parked long enough that the backoff of six failed logins has expired → a login L starts and stays pending
    writeFileSync(stateFile, JSON.stringify({
      seq: 0, accounts: { [accountKey]: { needs_login: true, login_tried: t0 - 12 * 3600_000, login_fails: 6, cred: 0 } },
    }));
    await retryLogins(cfg);
    expect(spawn).toHaveBeenCalledTimes(1);
    // the owner signs in manually while L is pending: the fresh credential clears the flag
    writeFileSync(join(account.dir, "auth.json"), "{}");
    expect(usable(account)).toBe(true);

    // a task fails auth before L exits: reportFailure resets login_tried and the pending guard records nothing
    clock.mockReturnValue(t0 + 5_000);
    await reportFailure(account, "auth", "unauthorized", cfg);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(readState().accounts[accountKey].login_tried).toBeUndefined();

    // L then fails, and its attempt must re-arm the backoff instead of leaving login_tried unset
    finishLogin(1);
    await waitFor(() => readState().accounts[accountKey]?.login_fails === 1);
    const after = readState().accounts[accountKey];
    expect(after.needs_login).toBe(true);
    expect(after.login_tried).toBe(t0);
    clock.mockReturnValue(t0 + 6_000);
    await retryLogins(cfg);
    expect(spawn).toHaveBeenCalledTimes(1); // still inside the 30-minute backoff of the first failed login
  } finally {
    if (pendingLoginIds().size) {
      finishLogin(1);
      await Promise.resolve();
    }
    clock.mockRestore();
    which.mockRestore();
    notify.mockRestore();
    spawn.mockRestore();
    rmSync(account.dir, { recursive: true, force: true });
    if (previous) writeFileSync(stateFile, previous);
    else rmSync(stateFile, { force: true });
  }
});
