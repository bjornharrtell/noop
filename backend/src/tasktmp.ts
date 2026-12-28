// A temp folder of its own for each task (Linux). /tmp there is usually a tmpfs of half the memory with a per-user quota
// of 80%, shared by every agent, and nothing empties it: on 2026-12-24 it was full on huacnlee-omarchy-lb (5 GB of it
// Bun's compile cache of the website builds), and every agent lost its commands' output and could not compile.
// ~/.noop/tmp/<task id> is on the home disk, survives the waits of a task, and goes once the task closes.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DATA, homeDir } from "./core";

/** Short on purpose: agents' tools make Unix sockets below it, and a socket path holds 107 bytes at most.
 *  A Noop on another data folder has its own root, so it never removes the folders of this one's running tasks. */
export const taskTmpRoot = (home = homeDir(), data = DATA): string =>
  join(home, data === join(home, "data") ? "tmp" : `tmp-${createHash("sha1").update(data).digest("hex").slice(0, 6)}`);

export const usesTaskTmp = (platform: string = process.platform): boolean => platform === "linux";

/** The variables that send a run's temp files to its task's folder; none where the system's own temp folder is fine. */
export function taskTmpEnv(id: string, platform?: string, root = taskTmpRoot()): Record<string, string> {
  if (!usesTaskTmp(platform)) return {};
  const dir = join(root, id);
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return {}; } // a full disk must not stop the run
  // Claude Code keeps its commands' output in /tmp/claude-<uid> whatever TMPDIR says
  return { TMPDIR: dir, CLAUDE_CODE_TMPDIR: dir };
}

const TRASH = ".trash-";
let removing: Promise<void> | null = null;
/** When each folder was first seen without an open task. Its own mtime says little: it moves only with its top level. */
const closedAt = new Map<string, number>();

/** rm -rf that also gets through read-only folders (Go's module cache). */
async function remove(dir: string): Promise<void> {
  try { await rm(dir, { recursive: true, force: true }); return; } catch {}
  await Bun.spawn(["chmod", "-R", "u+rwX", dir], { stdout: "ignore", stderr: "ignore" }).exited.catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

/** Removes the folders of tasks that `inUse` does not know, a few minutes after they closed. Each is renamed first, so
 *  a reopened task gets an empty folder, and deleted in the background: the daemon tick must not wait for gigabytes. */
export function reapTaskTmp(inUse: (id: string) => boolean, root = taskTmpRoot(), graceMs = 10 * 60_000): Promise<void> {
  if (removing) return removing;
  let names: string[] = [];
  try { names = readdirSync(root); } catch { return Promise.resolve(); }
  const trash: string[] = [];
  for (const name of names) {
    const dir = join(root, name);
    if (name.startsWith(TRASH)) { trash.push(dir); continue; } // left by a daemon that stopped halfway
    try {
      if (inUse(name)) { closedAt.delete(dir); continue; }
      if (!closedAt.has(dir)) closedAt.set(dir, Date.now());
      if (Date.now() - closedAt.get(dir)! < graceMs) continue;
      const gone = join(root, `${TRASH}${name}-${Date.now()}`);
      renameSync(dir, gone);
      closedAt.delete(dir);
      trash.push(gone);
    } catch {}
  }
  if (!trash.length) return Promise.resolve();
  removing = (async () => { for (const dir of trash) await remove(dir); })()
    .finally(() => { removing = null; });
  return removing;
}
