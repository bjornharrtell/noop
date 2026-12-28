import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test.skipIf(process.platform === "win32")("quickAsk injects shared Claude OAuth token via onAccounts", () => {
  const bin = mkdtempSync(join(tmpdir(), "noop-bin-"));
  const claude = join(bin, "claude");
  writeFileSync(claude, `#!/bin/sh
cat >/dev/null
if [ "$CLAUDE_CODE_OAUTH_TOKEN" = "sk-ant-oat01-shared" ]; then
  printf '\`\`\`json\\n{"ok":true,"token":"shared"}\\n\`\`\`\\n'
else
  echo "Not logged in · Please run /login" >&2
  exit 1
fi
`);
  chmodSync(claude, 0o755);
  try {
    const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `
      import assert from "node:assert/strict";
      import { mkdirSync } from "node:fs";
      import { _resetSecretCache, sharedSecrets } from "./src/secrets";
      import { quickAsk } from "./src/runner";
      import { P, ROOT } from "./src/core";
      mkdirSync(ROOT, { recursive: true });
      _resetSecretCache();
      const cfg = { cloud: { url: "https://hub.test" }, server: { token: "tok" }, router: { cli: "claude" } };
      await sharedSecrets(cfg, (async () => Response.json({ values: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-shared" } })) as any);
      const res = await quickAsk("plan this", cfg, P("logs", "runs", "quick.log"));
      assert.deepEqual(res, { ok: true, token: "shared" });
    `], {
      cwd: resolve(import.meta.dir, ".."),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 90_000,
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}, 120_000); // Let the child reach its 90 s timeout: 20 s was too short under self-update load, and its kill is not reported as a timeout.

test.skipIf(process.platform === "win32")("ask (judge) falls back to another installed CLI when the configured CLI hits quota", () => {
  const bin = mkdtempSync(join(tmpdir(), "noop-bin-"));
  const codex = join(bin, "codex");
  const claude = join(bin, "claude");
  writeFileSync(codex, `#!/bin/sh
cat >/dev/null
echo "You've hit your usage limit. Try again later." >&2
exit 1
`);
  writeFileSync(claude, `#!/bin/sh
cat >/dev/null
printf '%s' "$*" > "$0.args"
printf '\`\`\`json\\n{"verdict":"hold","answer":"A","reason":"fallback claude ran"}\\n\`\`\`\\n'
`);
  chmodSync(codex, 0o755);
  chmodSync(claude, 0o755);
  try {
    const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `
      import assert from "node:assert/strict";
      import { mkdirSync, readFileSync } from "node:fs";
      import { ask } from "./src/runner";
      import { P, ROOT } from "./src/core";
      mkdirSync(P("journal"), { recursive: true });
      const cfg = { judge: { cli: "codex", model: "gpt-custom-judge" } };
      const res = await ask("judge this", cfg, P("logs", "runs", "judge.log"));
      assert.equal(res?.verdict, "hold");
      assert.equal(res?.reason, "fallback claude ran");
      const args = readFileSync(${JSON.stringify(claude + ".args")}, "utf8");
      assert.match(args, /--model claude-opus-5-6/);
      assert.doesNotMatch(args, /gpt-custom-judge/);
    `], {
      cwd: resolve(import.meta.dir, ".."),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 90_000,
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}, 120_000); // Let the child reach its 90 s timeout: 20 s was too short under self-update load, and its kill is not reported as a timeout.

test.skipIf(process.platform === "win32")("inbox planning waits out cooldowns across ticks while a one-shot judge can still try", () => {
  const bin = mkdtempSync(join(tmpdir(), "noop-bin-"));
  try {
    for (const cli of ["claude", "codex"]) {
      writeFileSync(join(bin, cli), `#!/bin/sh
cat >/dev/null
echo '{"cli":"${cli}"}'
`, { mode: 0o755 });
    }
    const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `
      import assert from "node:assert/strict";
      import { existsSync, mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { ask, quickAsk } from "./src/runner";
      import { HOME_DIR, P, ROOT } from "./src/core";
      mkdirSync(ROOT, { recursive: true });
      mkdirSync(join(HOME_DIR, "accounts"), { recursive: true });
      const cfg = { accounts: ["claude", "codex"].map(cli => ({ cli, name: "test" })) };
      const log = P("logs", "runs", "plan.log");
      const cooling = { cooldown_until: new Date(Date.now() + 3600_000).toISOString() };
      const state = join(HOME_DIR, "accounts", "state.json");
      writeFileSync(state, JSON.stringify({ accounts: { "claude-test": cooling, "codex-test": cooling } }));
      for (let i = 0; i < 2; i++) assert.equal(await quickAsk("plan", cfg, log), null);
      assert.equal(existsSync(log), false);
      assert.deepEqual(await ask("judge", cfg, P("logs", "runs", "judge.log")), { cli: "claude" });
      writeFileSync(state, JSON.stringify({ accounts: { "claude-test": cooling } }));
      assert.deepEqual(await quickAsk("plan", cfg, log), { cli: "codex" });
    `], {
      cwd: resolve(import.meta.dir, ".."),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 90_000,
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}, 120_000);
