// A machine whose clock is hours off still counts as online: heartbeats are stamped in the server's time (T-12561).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
const core = await import("../src/core");
const sync = await import("../src/sync");
if (!core.DATA.startsWith(tmpdir())) throw new Error(`refusing to run: DATA=${core.DATA} is not a temp dir`);
afterAll(() => { const t = Date.now(); sync.noteServerDate(new Date(t).toUTCString(), t, t); rmSync(core.DATA, { recursive: true, force: true }); });

test("small differences are network noise and stay 0", () => {
  const t = Date.now();
  sync.noteServerDate(new Date(t + 20_000).toUTCString(), t, t);
  expect(sync.clockSkewMs()).toBe(0);
  sync.noteServerDate("not a date", t, t);
  expect(sync.clockSkewMs()).toBe(0);
});

test("a clock 8 hours behind still writes a fresh heartbeat", () => {
  const t = Date.now(), eight = 8 * 3600_000;
  // the server is 8h ahead of this machine (Windows reading a UTC hardware clock as local time in UTC+8)
  sync.noteServerDate(new Date(t + eight).toUTCString(), t, t);
  expect(Math.abs(sync.clockSkewMs() - eight)).toBeLessThan(2000);
  mkdirSync(core.P("fleet", "hosts"), { recursive: true });
  const before = Date.now();
  core.heartbeat({ host: { name: "pc" } } as any, 0);
  const beat = JSON.parse(readFileSync(core.P("fleet", "hosts", "pc.json"), "utf8"));
  // the other machines compare `seen` with their own (correct) clock; it is stamped at some point during the call,
  // which runs git and can take half a minute on a loaded host
  expect(Date.parse(beat.seen)).toBeGreaterThan(before + eight - 5000);
  expect(Date.parse(beat.seen)).toBeLessThan(Date.now() + eight + 5000);
  sync.noteServerDate(null, 0, 0); // a missing header keeps the last value
  expect(sync.clockSkewMs()).not.toBe(0);
});
