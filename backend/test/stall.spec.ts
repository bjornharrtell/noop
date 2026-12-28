import { expect, test } from "bun:test";
import { WakeWatch, stallCheck, suspendedMs } from "../src/stall";

const TICK = 30_000, STALL = 20 * 60_000;

test("a genuinely quiet run is still stopped", () => {
  const s = { lastActivity: 0, lastTick: 0 };
  let stalled = false;
  for (let t = TICK; t <= STALL + TICK; t += TICK) stalled = stallCheck(s, t, TICK, STALL);
  expect(stalled).toBe(true);
});

test("host sleep is not counted as agent silence", () => {
  const s = { lastActivity: 0, lastTick: 0 };
  expect(stallCheck(s, TICK, TICK, STALL)).toBe(false);
  // laptop suspended for an hour: the next tick arrives 60 minutes late
  expect(stallCheck(s, TICK + 60 * 60_000, TICK, STALL)).toBe(false);
  // quiet for 20 more real minutes after waking: now it is a stall
  let stalled = false;
  for (let t = TICK + 60 * 60_000; t <= TICK + 60 * 60_000 + STALL + TICK; t += TICK) stalled = stallCheck(s, t, TICK, STALL);
  expect(stalled).toBe(true);
});

const MIN = 60_000;

test("a late tick is not a sleep, a missing hour is", () => {
  expect(suspendedMs(0, 80_000, TICK)).toBe(0);
  expect(suspendedMs(0, 60 * MIN, TICK)).toBe(60 * MIN - TICK);
});

test("a machine that wakes for a few minutes every hour starts nothing", () => {
  const w = new WakeWatch(0);
  const queued = { created: new Date(0).toISOString(), source: "owner@chat" };
  expect(w.mayStart(queued, MIN)).toBe(true);
  for (let hour = 1; hour <= 3; hour++) for (let m = 0; m < 6; m++) expect(w.mayStart(queued, (hour * 60 + m) * MIN)).toBe(false);
});

test("it takes queued work again once it stays awake, and a new request from the owner at once", () => {
  const w = new WakeWatch(0);
  const woke = 8 * 60 * MIN;
  const old = { created: new Date(MIN).toISOString(), source: "owner@chat" };
  expect(w.mayStart(old, woke)).toBe(false);
  expect(w.mayStart({ created: new Date(woke + MIN).toISOString(), source: "owner@chat" }, woke + MIN)).toBe(true);
  // a follow-up the fleet made from the owner's task is not a request from the owner
  expect(w.mayStart({ created: new Date(woke + MIN).toISOString(), source: "followup:T-1", origin: "owner" }, woke + MIN)).toBe(false);
  for (let m = 2; m < 10; m++) expect(w.mayStart(old, woke + m * MIN)).toBe(false);
  expect(w.mayStart(old, woke + 10 * MIN)).toBe(true);
});

test("a daemon held up for a few minutes did not sleep", () => {
  const w = new WakeWatch(0);
  expect(w.mayStart({ created: new Date(0).toISOString() }, 5 * MIN)).toBe(true);
});
