import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agyError, agyInitModel, agyMessages, agyResult, agySettingsJson, agyTextDelta, agyToolStep, agyUserMessage,
} from "../src/agy-output";
import { agyDenied, toAgyDenyRule } from "../src/gates";
import { cliCommand, parseResult, runAgent } from "../src/runner";
import { accountEnv, classify } from "../src/accounts";
import { AGENT_CLIS, HOME_DIR, P, cliName } from "../src/core";

const RESULT_OK = '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"done ```json\\n{\\"status\\":\\"done\\"}\\n```","error":"","finished_reason":"stop"}}';
const RESULT_REGION = '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.","finished_reason":"error"}}';

test("toAgyDenyRule and agyDenied enforce hard gates and relax approvable gates on override", () => {
  const translate = (rule: string) => toAgyDenyRule(rule, "linux");
  expect(translate("Bash(gh pr merge:*)")).toBe("command(gh pr merge)");
  expect(translate("Bash(gh api repos/:*)")).toBe("command(regex:gh api repos/.*)");
  expect(translate("Bash(rm -rf /:*)")).toBe("command(regex:rm -rf /.*)");
  expect(translate("Bash(git push * main)")).toBe("command(git push)");
  expect(translate("Bash(git -C * push * main)")).toBe("command(git -C)");
  expect(translate("Bash(curl https://example.test/* --output *)")).toBe("command(regex:curl https://example\\.test/.*)");
  expect(translate("Bash(* publish)")).toBe("command(*)");
  expect(translate("command(kubectl delete)")).toBe("command(kubectl delete)");
  expect(translate("Write(/etc/*)")).toBeNull();

  const cfg = { gates: { extra: ["Bash(kubectl * delete)", "command(npm access)"] } } as any;
  const full = agyDenied(cfg, false, "linux");
  expect(full).toContain("command(gh pr merge)");
  expect(full).toContain("command(gh repo delete)");
  expect(full).toContain("command(kubectl)");

  const relaxed = agyDenied(cfg, true, "linux");
  expect(relaxed).not.toContain("command(gh pr merge)");
  expect(relaxed).toContain("command(gh repo delete)");
  expect(relaxed).toContain("command(pkill)");
  expect(relaxed).toContain("command(kubectl)");
  expect(relaxed).toContain("command(npm access)");
  const customPush = { gates: { extra: ["Bash(git push * main)"] } } as any;
  expect(agyDenied(customPush, true, "linux")).toContain("command(git push)");
});

test("agy push gates deny protected destinations and allow ordinary Git commands on POSIX", () => {
  // Model agy's documented POSIX matcher for these unquoted test commands.
  // It checks each subcommand and anchors each regex token independently.
  const denies = (line: string, override = false) => {
    return line.split(" && ").some((command) => {
      const tokens = command.split(" ");
      return agyDenied({} as any, override, "linux").some((rule) => {
        if (rule === "command(*)") return true;
        const [, regex, pattern] = rule.match(/^command\((regex:)?(.*)\)$/) ?? [];
        if (!pattern) return false;
        return pattern.split(" ").every((part, i) => tokens[i] !== undefined
          && (regex ? new RegExp(`^(?:${part})$`).test(tokens[i]!) : part === tokens[i]));
      });
    });
  };

  for (const push of [
    "git push origin main",
    "git push origin master",
    "cd . && git push origin main",
    "git push -u origin main",
    "git push origin HEAD:main --tags",
    "git -C project push -u origin main",
    "git push origin +master",
    "git -C project push origin HEAD:refs/heads/master",
    "git -C project -C nested push origin HEAD:refs/heads/main",
    "git push origin agent/fix HEAD:master",
    "git push -u --atomic --porcelain upstream +refs/heads/main",
    "git push origin --delete master",
    "git push --all upstream",
    "git push upstream --mirror",
    "git -C project push -f origin agent/fix",
    "git push origin :",
    "git push origin refs/heads/*:refs/heads/*",
    `git push origin${" --verbose".repeat(10)} master`,
    `git push origin${" --verbose".repeat(11)} agent/fix`,
  ]) {
    expect([push, denies(push)]).toEqual([push, true]);
    expect([push, denies(push, true)]).toEqual([push, false]);
  }
  for (const command of [
    "git status", "git checkout -b agent/fix", "noop push",
    "git push origin agent/fix", "git push -u origin HEAD:agent/fix",
    "git -C project status --short", "git -C project log -1",
    "git -C project -C nested status --short",
    "git -C project push origin agent/fix", "git push origin main-docs",
    "git push origin HEAD:refs/heads/agent/main",
    `git push origin${" --verbose".repeat(10)} agent/fix`,
  ]) {
    expect([command, denies(command)]).toEqual([command, false]);
  }
});

test("agy push gates match full command lines on Windows", () => {
  const denies = (line: string, override = false) => agyDenied({} as any, override, "win32").some((rule) => {
    const [, pattern] = rule.match(/^command\(regex:(.*)\)$/) ?? [];
    return pattern ? new RegExp(`^(?:${pattern})$`).test(line) : rule === `command(${line})`;
  });

  for (const push of [
    "git push -u origin main", "git push origin HEAD:main --tags",
    'git -C "C:/my project" push origin "HEAD:refs/heads/master"',
    "git push origin agent/fix HEAD:master", "git -C project push origin --mirror",
  ]) {
    expect([push, denies(push)]).toEqual([push, true]);
    expect([push, denies(push, true)]).toEqual([push, false]);
  }
  expect(denies("noop push")).toBe(false);
  expect(denies("git status")).toBe(false);
  expect(denies("git -C project status --short")).toBe(false);
  expect(denies('git -C "C:/my project" status --short')).toBe(false);
  expect(denies("git -C project push origin agent/fix")).toBe(false);
  expect(denies("git push -u origin HEAD:agent/fix")).toBe(false);
  expect(denies("git push-extra")).toBe(false);
});

test("agy stream-json: parses init, tool steps, text deltas, result, and failures", () => {
  expect(JSON.parse(agyUserMessage("hello"))).toEqual({ event: "user", message: { content: "hello" } });
  expect(agyInitModel({ event: "init", init: { model: "gemini-4-neon-high" } })).toBe("gemini-4-neon-high");
  expect(agyToolStep({
    event: "step_update",
    step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { parameters: { CommandLine: "bun test" } } },
  })).toEqual({ id: "2", state: "ACTIVE", name: "run_command", input: { CommandLine: "bun test" }, isSubagent: false });
  expect(agyToolStep({
    event: "step_update",
    step_update: { step_index: 3, state: "ACTIVE", step_type: "tool", tool_name: "invoke_subagent", subagent_info: { subagents: [] } },
  })?.isSubagent).toBe(true);
  expect(agyTextDelta({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "hi" } })).toBe("hi");

  expect(agyResult(JSON.parse(RESULT_OK))).toContain('"status":"done"');
  expect(agyError(JSON.parse(RESULT_OK))).toBeUndefined();
  expect(agyResult({ event: "step" })).toBeUndefined();
  expect(agyError(JSON.parse(RESULT_REGION))).toContain("not eligible for Antigravity");
  expect(agyMessages(`{"event":"step"}\n${RESULT_REGION}\nnoise`)).toStartWith("ERROR: Eligibility");
  expect(JSON.parse(agySettingsJson(["command(gh pr merge)"])).permissions.deny).toEqual(["command(gh pr merge)"]);
});

test("agy failures: a region refusal is a network block, a missing sign-in is auth, a quota is quota", () => {
  expect(classify(agyMessages(RESULT_REGION))).toBeNull();
  expect(classify("Error: No valid authentication found (none). Starting login...")).toBe("auth");
  expect(classify("AGY_ACCOUNT=\"work\" matches no signed-in account")).toBe("auth");
  expect(classify("ERROR: quota exhausted, try again in 2h")).toBe("quota");
  const quotaOut =
    'ERROR: Individual quota reached. Resets in 2h6m7s.\n' +
    '[exit 3] error: Individual quota reached. Resets in 2h6m7s.\n' +
    'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h6m7s.","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true}';
  // AGY_ERROR's bare JSON has a "status" field; parseResult must not mistake it for an agent result,
  // or cli.ts skips classify() and kills the task instead of parking the account on cooldown.
  expect(parseResult(quotaOut).status).toBe("failed");
  expect(classify(quotaOut)).toBe("quota");
});

test("agy command: stream-json stdin/stdout, session-only --settings with hard gates, model from config", () => {
  const cmd = cliCommand("agy", { clis: { agy: { model: "gemini-x" } } } as any);
  expect(cmd.slice(0, 6)).toEqual(["agy", "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands"]);
  expect(cmd).not.toContain("--dangerously-skip-permissions");
  expect(cmd).toContain("--add-dir");
  expect(cmd[cmd.indexOf("--model") + 1]).toBe("gemini-x");
  expect(cmd.some((c) => c.startsWith("-p"))).toBe(false);

  const settings = JSON.parse(cmd[cmd.indexOf("--settings") + 1]!);
  expect(settings.toolPermission).toBe("always-proceed");
  expect(settings.allowNonWorkspaceAccess).toBe(true);
  expect(settings.artifactReviewPolicy).toBe("always-proceed");
  expect(settings.permissions.deny).toContain(toAgyDenyRule("Bash(gh pr merge:*)"));
  expect(settings.permissions.deny).toEqual(agyDenied({} as any));

  const overrideCmd = cliCommand("agy", {} as any, true);
  const overrideSettings = JSON.parse(overrideCmd[overrideCmd.indexOf("--settings") + 1]!);
  expect(overrideSettings.permissions.deny).not.toContain(toAgyDenyRule("Bash(gh pr merge:*)"));
  expect(overrideSettings.permissions.deny).toContain(toAgyDenyRule("Bash(gh repo delete:*)"));
});

test("agy accounts: a named account picks agy's signed-in account by name", () => {
  expect(accountEnv({ cli: "agy", name: "work", dir: "/nonexistent" })).toEqual({ AGY_ACCOUNT: "work" });
  expect(accountEnv({ cli: "agy", name: "default", dir: "", default: true })).toEqual({});
  expect(AGENT_CLIS).toContain("agy");
  expect(cliName("agy")).toBe("Antigravity");
});

test.skipIf(process.platform === "win32")("runAgent streams a 200 KB prompt over agy stream-json stdin with no temp files", async () => {
  const bin = mkdtempSync(join(tmpdir(), "noop-agy-"));
  // a fake agy: reads the NDJSON user message from stdin, checks the full prompt arrived, prints init + step_update + result
  writeFileSync(join(bin, "agy"), `#!/usr/bin/env bun
const line = (await Bun.stdin.text()).trim();
const msg = JSON.parse(line);
const content = msg?.event === "user" && typeof msg?.message?.content === "string" ? msg.message.content : "";
console.log(JSON.stringify({ event: "init", init: { model: "gemini-4-neon-high" } }));
console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { parameters: { CommandLine: "bun test" } } } }));
console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "tool", tool_name: "run_command" } }));
const r = content.endsWith("END-OF-PROMPT") ? "ok " + content.length : "missing";
console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: r, error: "" } }));
`);
  chmodSync(join(bin, "agy"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const prompt = "x".repeat(200_000) + " END-OF-PROMPT"; // past Linux's 128 KB single-argument limit
    const out = await runAgent("agy", prompt, tmpdir(), {} as any, P("logs", "runs", "T-9999-1234567890-agy.log"));
    expect(out.trim()).toBe(`ok ${prompt.length}`);
    const run = join(HOME_DIR, "run");
    expect(existsSync(run) ? readdirSync(run).filter((f) => f.startsWith("agy-prompt-")) : []).toEqual([]); // never created
  } finally { process.env.PATH = path; }
});
