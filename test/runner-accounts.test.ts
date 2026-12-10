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
      timeout: 20_000,
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}, 30_000);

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
      assert.match(args, /--model claude-opus-5-5/);
      assert.doesNotMatch(args, /gpt-custom-judge/);
    `], {
      cwd: resolve(import.meta.dir, ".."),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}, 30_000);
