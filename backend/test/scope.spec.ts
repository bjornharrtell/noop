import { afterEach, expect, test } from "bun:test";
import { scopeCommand, scopePrefix, scoped, startScopes } from "../src/scope";

const ok = () => ({ exitCode: 0 });
afterEach(() => { startScopes(ok, "darwin"); }); // off again for the other test files in this process

test("agents run unwrapped until the daemon turns scopes on, and always outside Linux", () => {
  expect(scoped(["claude", "-p"], "T-1")).toEqual(["claude", "-p"]);
  expect(startScopes(ok, "darwin")).toBe(false);
  expect(scoped(["claude", "-p"], "T-1")).toEqual(["claude", "-p"]);
});

test.skipIf(!Bun.which("systemd-run"))("the daemon ends agents left by a killed one, then probes; no user manager means no scopes", () => {
  const ran: string[][] = [];
  expect(startScopes((c) => { ran.push(c); return { exitCode: 0 }; }, "linux")).toBe(true);
  expect(ran[0]).toEqual(["systemctl", "--user", "stop", `${scopePrefix()}*.scope`]);
  expect(ran[1].at(-1)).toBe("true");
  expect(scoped(["claude", "-p"], "T-1").slice(-3)).toEqual(["--", "claude", "-p"]);
  expect(startScopes((c) => ({ exitCode: c[0] === "systemd-run" ? 1 : 0 }), "linux")).toBe(false);
  expect(scoped(["claude", "-p"], "T-1")).toEqual(["claude", "-p"]);
});

test("a scope belongs to one install and its name is a valid unit name", () => {
  expect(scopePrefix("/a")).not.toBe(scopePrefix("/b"));
  const unit = scopeCommand(["x"], "T-1/é 2", "/a").find((a) => a.startsWith("--unit="))!;
  expect(unit).toMatch(/^--unit=noop-agent-[0-9a-f]{8}-[\w-]+$/);
});

// The real thing, where a user manager runs (a developer's machine; CI containers have none)
const manager = process.platform === "linux" && !!Bun.which("systemd-run") && startScopes(undefined, "linux");
startScopes(ok, "darwin");
test.skipIf(!manager)("systemd-run hands over pid, stdin, arguments and the exit code, and killing the scope spares the caller", async () => {
  const id = `test-${process.pid}`;
  const p = Bun.spawn(scopeCommand(["bash", "-c", 'read x; echo "$$ $x $1"; exit 7', "_", "a $HOME $$ %h"], id), { stdin: new Blob(["hi\n"]), stdout: "pipe" });
  expect((await new Response(p.stdout).text()).trim()).toBe(`${p.pid} hi a $HOME $$ %h`);
  expect(await p.exited).toBe(7);

  const s = Bun.spawn(scopeCommand(["bash", "-c", "echo up; sleep 30 & wait"], `${id}-2`), { stdout: "pipe" });
  await s.stdout.getReader().read(); // the scope exists once its command runs
  Bun.spawnSync(["systemctl", "--user", "kill", "--signal=SIGKILL", `${scopePrefix()}${id}-2.scope`]);
  expect(await s.exited).toBe(137);
});
