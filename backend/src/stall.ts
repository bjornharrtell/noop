/** Quiet-run watchdog with sleep compensation.
 *  When a laptop sleeps, timers stop but the wall clock keeps going; on wake every running agent looked silent for the
 *  whole sleep and was killed at once (huacnlee-macbook, 2026-12-05 16:10 and 23:58: three tasks in the same minute,
 *  T-J0401/T-J0388/T-13374 → T-13510). A tick that arrives far later than its interval means the host was suspended:
 *  that gap is not silence of the agent, so it is credited back to the last-activity time. */
export function stallCheck(state: { lastActivity: number; lastTick: number }, now: number, tickMs: number, stallMs: number): boolean {
  state.lastActivity += suspendedMs(state.lastTick, now, tickMs); // suspended: discount the sleep
  state.lastTick = now;
  return now - state.lastActivity > stallMs;
}

/** How long the host was suspended between two ticks of a `tickMs` timer; 0 when the tick was on time or merely late. */
export function suspendedMs(lastTick: number, now: number, tickMs: number): number {
  const gap = now - lastTick;
  return gap > tickMs * 3 ? gap - tickMs : 0;
}

/** When this host last woke from sleep. A closed MacBook on battery sleeps whatever Noop holds against it, and wakes for a
 *  few minutes about once an hour to do maintenance. Tasks claimed in such a wake went straight back to sleep with it, and
 *  no other machine could take them meanwhile (huacnlee-macbook, 2026-12-26 21:46 to 2026-12-27 02:40: 9 starts, 0 results).
 *  So a machine that has just woken starts queued work only once it has stayed awake for a while. */
export class WakeWatch {
  wokeAt = -Infinity;
  private timer?: ReturnType<typeof setInterval>;
  /** A two-minute tick: only six minutes without one count as sleep, so a daemon held up by slow commands does not. */
  constructor(private lastTick = Date.now(), private tickMs = 2 * 60_000, private settleMs = 10 * 60_000) {}
  /** Note one tick. Also called on every read: after a wake the daemon loop can run before the timer does. */
  beat(now = Date.now()) {
    if (suspendedMs(this.lastTick, now, this.tickMs)) this.wokeAt = now;
    this.lastTick = now;
  }
  start() { this.timer ??= setInterval(() => this.beat(), this.tickMs); this.timer.unref(); }
  justWoke(now = Date.now()): boolean {
    this.beat(now);
    return now - this.wokeAt < this.settleMs;
  }
  /** May this queued task start now? What the owner asks after the wake may: they are at the machine, or waiting.
   *  `source`, not `origin`: follow-ups the fleet makes from the owner's tasks inherit the latter. */
  mayStart(meta: Record<string, string>, now = Date.now()): boolean {
    return !this.justWoke(now) || (/^owner/.test(meta.source ?? "") && Date.parse(meta.created) >= this.wokeAt);
  }
}
