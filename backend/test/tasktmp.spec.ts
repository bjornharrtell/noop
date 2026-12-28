import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runWaitCheck } from "../src/cli";
import { workspaceNote } from "../src/runner";
import { reapTaskTmp, taskTmpEnv, taskTmpRoot } from "../src/tasktmp";

const newRoot = () => join(mkdtempSync(join(tmpdir(), "tasktmp-")), "tmp");

test("a Linux task gets a private temp folder of its own; elsewhere the system's stays", () => {
  const root = newRoot();
  const env = taskTmpEnv("T-1", "linux", root);
  expect(env).toEqual({ TMPDIR: join(root, "T-1"), CLAUDE_CODE_TMPDIR: join(root, "T-1") });
  if (process.platform !== "win32") expect(statSync(env.TMPDIR).mode & 0o777).toBe(0o700); // Windows has no mode bits
  writeFileSync(join(env.TMPDIR, "kept"), "x");
  expect(taskTmpEnv("T-1", "linux", root)).toEqual(env); // the next run of a waiting task
  expect(existsSync(join(env.TMPDIR, "kept"))).toBe(true);
  expect(taskTmpEnv("T-1", "darwin", root)).toEqual({});
  expect(taskTmpEnv("T-1", "win32", root)).toEqual({});
  writeFileSync(join(root, "file"), "");
  expect(taskTmpEnv("T-1", "linux", join(root, "file"))).toEqual({}); // cannot be made: run with the default
});

test("a Noop on another data folder has another root", () => {
  const home = join("/h", ".noop"); // join: Windows paths have backslashes
  expect(taskTmpRoot(home, join(home, "data"))).toBe(join(home, "tmp"));
  const other = taskTmpRoot(home, join("/x", "data"));
  expect(dirname(other)).toBe(home);
  expect(basename(other)).toMatch(/^tmp-[0-9a-f]{6}$/);
});

test("folders of closed tasks go once they stayed closed for the grace period, read-only parts and old leftovers too", async () => {
  const root = newRoot();
  for (const id of ["T-open", "T-closed", ".trash-T-0-1"]) mkdirSync(join(root, id, "deep"), { recursive: true });
  writeFileSync(join(root, "T-closed", "deep", "f"), "");
  chmodSync(join(root, "T-closed", "deep"), 0o500);
  const open = (id: string) => id === "T-open";
  await reapTaskTmp(open, root);
  expect(readdirSync(root).sort()).toEqual(["T-closed", "T-open"]);
  await Bun.sleep(60);
  await reapTaskTmp(() => true, root, 50); // reopened: the clock starts over
  await reapTaskTmp(open, root, 50);
  expect(readdirSync(root).sort()).toEqual(["T-closed", "T-open"]);
  await Bun.sleep(60);
  await reapTaskTmp(open, root, 50);
  expect(readdirSync(root)).toEqual(["T-open"]);
  await reapTaskTmp(() => false, join(root, "missing")); // nothing made yet
});

test.skipIf(process.platform !== "linux")("a wait_check sees the $TMPDIR of the run that wrote it", async () => {
  writeFileSync(join(taskTmpEnv("T-9").TMPDIR, "build.done"), "");
  expect(await runWaitCheck("test -f $TMPDIR/build.done", undefined, "T-9")).toBe(0);
  expect(await runWaitCheck("test -f $TMPDIR/build.done", undefined, "T-10")).toBe(1);
});

test("the prompt names $TMPDIR only where Noop sets it", () => {
  expect(workspaceNote({ id: "T-8" }, "/h/data", "linux")).toContain("Temporary files go in $TMPDIR");
  expect(workspaceNote({ id: "T-8" }, "/h/data", "darwin")).not.toContain("TMPDIR");
});
