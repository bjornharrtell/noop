import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startModel } from "../src/runner";

test("startModel reads the explicit flag, else Codex's config default", () => {
  expect(startModel("claude", ["claude", "-p", "--model", "claude-opus-5-5"])).toBe("claude-opus-5-5");
  expect(startModel("codex", ["codex", "exec", "-m", "gpt-x", "-"])).toBe("gpt-x");
  const home = mkdtempSync(join(tmpdir(), "codex-"));
  writeFileSync(join(home, "config.toml"), 'model = "gpt-6"\n');
  expect(startModel("codex", ["codex", "exec", "-"], home)).toBe("gpt-6");
  expect(startModel("claude", ["claude", "-p"])).toBeUndefined();
});

test("an unset Claude model runs Noop's default, which the template no longer pins", async () => {
  const { cliCommand } = await import("../src/runner");
  const { DEFAULT_CLAUDE_MODEL } = await import("../src/core");
  const cmd = cliCommand("claude", {} as never);
  expect(startModel("claude", cmd)).toBe(DEFAULT_CLAUDE_MODEL);
  expect(startModel("claude", cliCommand("claude", { clis: { claude: { model: "claude-sonnet-5-6" } } } as never))).toBe("claude-sonnet-5-6");
  const tpl = Bun.TOML.parse(await Bun.file(join(import.meta.dir, "..", "templates", "config.toml")).text()) as any;
  expect(tpl.clis?.claude?.model).toBeUndefined();
  expect(tpl.judge?.model).toBeUndefined();
});
