import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyError, agyMessages, agyResult } from "../src/agy-output";
import { cliCommand, runAgent } from "../src/runner";
import { accountEnv, classify } from "../src/accounts";
import { AGENT_CLIS, HOME_DIR, P, cliName } from "../src/core";

const RESULT_OK = '{"event":"result","result":{"conversation_id":"c1","status":"OK","response":"done ```json\\n{\\"status\\":\\"done\\"}\\n```","error":"","finished_reason":"stop"}}';
const RESULT_REGION = '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.","finished_reason":"error"}}';

test("agy stream-json: the result event carries the reply or the failure", () => {
  expect(agyResult(JSON.parse(RESULT_OK))).toContain('"status":"done"');
  expect(agyError(JSON.parse(RESULT_OK))).toBeUndefined();
  expect(agyResult({ event: "step" })).toBeUndefined();
  expect(agyError(JSON.parse(RESULT_REGION))).toContain("not eligible for Antigravity");
  expect(agyMessages(`{"event":"step"}\n${RESULT_REGION}\nnoise`)).toStartWith("ERROR: Eligibility");
});

test("agy failures: a region refusal is a network block, a missing sign-in is auth, a quota is quota", () => {
  expect(classify(agyMessages(RESULT_REGION))).toBeNull();
  expect(classify("Error: No valid authentication found (none). Starting login...")).toBe("auth");
  expect(classify("AGY_ACCOUNT=\"work\" matches no signed-in account")).toBe("auth");
  expect(classify("ERROR: quota exhausted, try again in 2h")).toBe("quota");
});

test("agy command: print mode, auto-approved tools, the shared writable dirs, model from config", () => {
  const cmd = cliCommand("agy", { clis: { agy: { model: "gemini-x" } } } as any);
  expect(cmd.slice(0, 4)).toEqual(["agy", "--output-format", "stream-json", "--dangerously-skip-permissions"]);
  expect(cmd).toContain("--add-dir");
  expect(cmd[cmd.indexOf("--model") + 1]).toBe("gemini-x");
  expect(cmd.some((c) => c.startsWith("-p"))).toBe(false); // runAgent adds the prompt
});

test("agy accounts: a named account picks agy's signed-in account by name", () => {
  expect(accountEnv({ cli: "agy", name: "work", dir: "/nonexistent" })).toEqual({ AGY_ACCOUNT: "work" });
  expect(accountEnv({ cli: "agy", name: "default", dir: "", default: true })).toEqual({});
  expect(AGENT_CLIS).toContain("agy");
  expect(cliName("agy")).toBe("Antigravity");
});

test.skipIf(process.platform === "win32")("runAgent hands agy the full prompt through a private file and reads its result", async () => {
  const bin = mkdtempSync(join(tmpdir(), "noop-agy-"));
  // a fake agy: finds the prompt file named in -p=…, checks the prompt is complete, prints a result event
  writeFileSync(join(bin, "agy"), `#!/bin/sh
for a in "$@"; do case "$a" in -p=*) f=$(printf '%s' "$a" | sed -n 's/.*file \\(\\/[^ ]*\\.md\\)\\..*/\\1/p');; esac; done
if [ -n "$f" ] && grep -q "END-OF-PROMPT" "$f"; then r="ok $(wc -c < "$f" | tr -d ' ')"; else r="missing"; fi
printf '{"event":"step"}\\n{"event":"result","result":{"status":"OK","response":"%s","error":""}}\\n' "$r"
`);
  chmodSync(join(bin, "agy"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const prompt = "x".repeat(200_000) + " END-OF-PROMPT"; // past the 128 KB single-argument limit
    const out = await runAgent("agy", prompt, tmpdir(), {} as any, P("logs", "runs", "T-9999-1234567890-agy.log"));
    expect(out.trim()).toBe(`ok ${prompt.length}`);
    const run = join(HOME_DIR, "run");
    expect(existsSync(run) ? readdirSync(run).filter((f) => f.startsWith("agy-prompt-")) : []).toEqual([]); // removed after the run
  } finally { process.env.PATH = path; }
});
