import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unshim } from "../src/core";

// npm's Windows shim for `codex`: Bun will not pass `approval_policy="never"` through it (cmd.exe special character)
const SHIM = String.raw`@ECHO off
GOTO start
:start
SETLOCAL
CALL :find_dp0
IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
)
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
`;

test("unshim runs an npm .cmd shim's Node entry directly on Windows, so quoted args survive", () => {
  const dir = mkdtempSync(join(tmpdir(), "noop-shim-"));
  const bin = join(dir, "codex.cmd");
  writeFileSync(bin, SHIM);
  const node = String.raw`C:\node\node.exe`;
  const find = (b: string) => (b === "codex" ? bin : b === "node" ? node : null);
  const cmd = ["codex", "exec", "-c", 'approval_policy="never"', "-"];
  expect(unshim(cmd, "win32", find)).toEqual([node, join(dir, String.raw`node_modules\@openai\codex\bin\codex.js`), "exec", "-c", 'approval_policy="never"', "-"]);
  // a node.exe next to the shim wins, as in the shim itself
  writeFileSync(join(dir, "node.exe"), "");
  expect(unshim(cmd, "win32", find)[0]).toBe(join(dir, "node.exe"));
});

test("unshim leaves other platforms, real executables and unknown shims alone", () => {
  const cmd = ["codex", "exec", "-"];
  expect(unshim(cmd, "darwin", () => "/usr/local/bin/codex")).toBe(cmd);
  expect(unshim(cmd, "win32", () => String.raw`C:\bin\codex.exe`)).toBe(cmd);
  expect(unshim(cmd, "win32", () => null)).toBe(cmd);
  const dir = mkdtempSync(join(tmpdir(), "noop-shim-"));
  writeFileSync(join(dir, "codex.cmd"), "@echo off\r\nsomething.exe %*\r\n");
  expect(unshim(cmd, "win32", () => join(dir, "codex.cmd"))).toBe(cmd);
});
