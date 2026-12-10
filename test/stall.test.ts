import { expect, test } from "bun:test";
import { stallCheck } from "../src/stall";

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
