// CoreSimulator can hang on a Mac that has Xcode and an `ios` tag: every simulator command then waits forever, and each task
// sent there for the simulator ends unverified. The daemon asks simctl in the background; while it does not answer, hostCaps
// leaves `ios` out, whether detected or set by the owner, and the heartbeat carries the reason.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "./core";

const STATE = () => join(HOME_DIR, "simulator.json"); // on disk, so a restarted daemon and `noop status` know the last answer
const EVERY_MS = 10 * 60_000;

function state(): { fault?: string; /** When they stopped answering (this machine's clock). */ since?: string } {
  try { return JSON.parse(readFileSync(STATE(), "utf8")) ?? {}; } catch { return {}; }
}
/** Why this machine's iOS simulators are unusable, "" when they answered the last probe or were never probed. */
export const simulatorFault = (): string => String(state().fault ?? "");
/** When the current fault began, across changes of its reason; undefined without a fault or when that was not recorded. */
export const simulatorFaultSince = (): string | undefined => (simulatorFault() ? state().since : undefined);

/** Asks simctl once and records the answer. Resolves by `timeoutMs` even when the command hangs. True when the state flipped. */
export async function probeSimulator(cmd = ["xcrun", "simctl", "list", "devices"], timeoutMs = 60_000): Promise<boolean> {
  let fault = "", timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const code = await Promise.race([p.exited, new Promise<null>((r) => { timer = setTimeout(() => r(null), timeoutMs); })]);
    if (code === null) p.kill("SIGKILL"); // not awaited: a process stuck in the kernel may never exit
    if (code !== 0) fault = `simctl ${code === null ? `did not answer in ${Math.round(timeoutMs / 1000)} s` : `failed with exit code ${code}`}`;
  } catch (e) {
    fault = `simctl did not start: ${(e as Error).message}`;
  } finally { clearTimeout(timer); }
  const was = simulatorFault();
  if (fault !== was) {
    mkdirSync(HOME_DIR, { recursive: true });
    writeFileSync(STATE(), JSON.stringify({ fault, since: !fault ? undefined : was ? simulatorFaultSince() : new Date().toISOString() }));
  }
  return !fault !== !was;
}

let next = 0;
/** The daemon's probe, at most every 10 minutes, on a Mac that offers `ios` (without Xcode, xcrun opens an install dialog).
 *  Call it without awaiting: it can take as long as the timeout. */
export async function watchSimulator(offersIos: boolean, changed: (fault: string) => void) {
  if (process.platform !== "darwin" || Date.now() < next || !(offersIos || simulatorFault())) return;
  next = Date.now() + EVERY_MS;
  if (await probeSimulator()) changed(simulatorFault());
}
