/** Host pins (`host:<name>` in `requires`).
 *  A pin the task arrived with (written by the agent or owner who created it) is a hard need: the work is about that
 *  machine (its real mouse, its 120Hz screen, its simulator). It stays pinned while the machine is offline — moving it
 *  elsewhere only produced runs that verified nothing (T-J0414, T-J0419 → T-13510).
 *  A pin the planner added on its own is a preference: after a grace period it may move to another capable machine. */

const split = (s?: string) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** Host pins in `req` that were not in the task's original `requires`: the planner's own picks, recorded as soft. */
export function plannerPins(original: string | undefined, req: string): string[] {
  const had = new Set(split(original));
  return split(req).filter((r) => r.startsWith("host:") && !had.has(r));
}

/** Which of the task's host pins may be relaxed into `prefer` while their machine is offline. */
export function relaxablePins(meta: { requires?: string; soft_pins?: string }): string[] {
  const soft = new Set(split(meta.soft_pins));
  return split(meta.requires).filter((r) => r.startsWith("host:") && soft.has(r));
}
