import { expect, test } from "bun:test";
import { prioritized } from "../src/priority";

const yes = () => true;

test("only a Mac marked unattended lifts its agents out of Background", () => {
  const cmd = ["claude", "-p"];
  expect(prioritized(cmd, { host: { unattended: true } }, "darwin", yes)).toEqual(["/usr/sbin/taskpolicy", "-a", "-c", "utility", "claude", "-p"]);
  expect(prioritized(cmd, {}, "darwin", yes)).toEqual(cmd);
  expect(prioritized(cmd, { host: { unattended: "false" } }, "darwin", yes)).toEqual(cmd);
  expect(prioritized(cmd, { host: { unattended: true } }, "linux", yes)).toEqual(cmd);
  expect(prioritized(cmd, { host: { unattended: true } }, "darwin", () => false)).toEqual(cmd);
});

test.skipIf(process.platform !== "darwin")("taskpolicy hands over pid, stdin, arguments and the exit code, and lifts Background for children too", async () => {
  const pri = 'ps -o pri= -p $$';
  const script = `read x; echo "$$ $x $1"; ${pri}; /bin/bash -c '${pri}'; exit 7`;
  // from inside Background, as launchd starts the daemon
  const cmd = prioritized(["/bin/bash", "-c", script, "_", "a $HOME $$"], { host: { unattended: true } });
  const p = Bun.spawn(["/usr/sbin/taskpolicy", "-c", "background", ...cmd], { stdin: new Blob(["hi\n"]), stdout: "pipe" });
  const [line, own, child] = (await new Response(p.stdout).text()).trim().split("\n").map((l) => l.trim());
  expect(await p.exited).toBe(7);
  expect(line).toBe(`${p.pid} hi a $HOME $$`);
  expect([Number(own) > 4, Number(child) > 4]).toEqual([true, true]);
});
