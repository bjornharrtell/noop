/** Quiet-run watchdog with sleep compensation.
 *  When a laptop sleeps, timers stop but the wall clock keeps going; on wake every running agent looked silent for the
 *  whole sleep and was killed at once (huacnlee-macbook, 2026-12-05 16:10 and 23:58: three tasks in the same minute,
 *  T-J0401/T-J0388/T-13374 → T-13510). A tick that arrives far later than its interval means the host was suspended:
 *  that gap is not silence of the agent, so it is credited back to the last-activity time. */
export function stallCheck(state: { lastActivity: number; lastTick: number }, now: number, tickMs: number, stallMs: number): boolean {
  const gap = now - state.lastTick;
  if (gap > tickMs * 3) state.lastActivity += gap - tickMs; // suspended: discount the sleep
  state.lastTick = now;
  return now - state.lastActivity > stallMs;
}
