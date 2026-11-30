// The judge must run on a usable account like a task does: the bare default login sat on a quota cooldown and
// every judge call came back empty, so each decision card reached the owner as a judge "error" (2026-11-27 →).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts, onAccounts, usable } from "../src/accounts";
import { P } from "../src/core";

const dir = mkdtempSync(join(tmpdir(), "judge-ask-"));
mkdirSync(P("journal"), { recursive: true }); // reportFailure journals the cooldown
const cfg = (names: string[]) => ({ accounts: names.map((name) => ({ cli: "claude", name, dir: join(dir, name) })) }) as any;

test("onAccounts moves to the next account when the first hits its usage limit, and parks the first", async () => {
  const c = cfg(["judge-sub", "judge-spare"]);
  const seen: string[] = [];
  const attempt = async (a: { name: string }) => {
    seen.push(a.name);
    return a.name === "judge-sub" ? { result: null, output: "Claude AI usage limit reached" } : { result: { verdict: "hold", answer: "A" }, output: "" };
  };
  expect(await onAccounts(c, "claude", attempt)).toEqual({ verdict: "hold", answer: "A" });
  expect(seen).toEqual(["judge-sub", "judge-spare"]);
  const [sub, spare] = accounts(c, "claude");
  expect(usable(sub)).toBe(false);
  expect(usable(spare)).toBe(true);
  seen.length = 0;
  await onAccounts(c, "claude", attempt); // the next call starts on the spare
  expect(seen).toEqual(["judge-spare"]);
});

test("onAccounts does not try other accounts after a miss that is not an account wall", async () => {
  let calls = 0;
  expect(await onAccounts(cfg(["judge-a", "judge-b"]), "claude", async () => { calls++; return { result: null, output: "I am not sure." }; })).toBeNull();
  expect(calls).toBe(1);
});

test("onAccounts still tries the first account when every account is parked", async () => {
  const c = cfg(["judge-x"]);
  await onAccounts(c, "claude", async () => ({ result: null, output: "usage limit reached" }));
  let calls = 0;
  expect(await onAccounts(c, "claude", async () => { calls++; return { result: 1, output: "" }; })).toBe(1);
  expect(calls).toBe(1);
});
