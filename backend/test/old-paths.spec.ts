import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CODE } from "../src/core";

// Installed copies use these paths and an update does not rewrite them: a machine's background service starts src/cli.ts,
// a one-click deployment's wrangler.jsonc builds cloud/src/index.ts, and a daemon from before backend/ still runs its
// old code while it finishes updating itself: it lists templates/ and deploys the Worker from cloud/.

test("a service installed before backend/ still starts the CLI", () => {
  const help = (entry: string) => Bun.spawnSync([process.execPath, join(CODE, entry), "help"], { env: process.env, stdout: "pipe", stderr: "pipe" });
  const old = help("src/cli.ts");
  expect(old.exitCode).toBe(0);
  expect(old.stdout.toString()).toContain("noop");
  expect(old.stdout.toString()).toBe(help("backend/src/cli.ts").stdout.toString());
});

test("a one-click deployment's entry builds the Worker", async () => {
  const built = await Bun.build({ entrypoints: [join(CODE, "cloud/src/index.ts")], external: ["cloudflare:*"], target: "browser" });
  expect(built.success).toBe(true);
  expect(await built.outputs[0].text()).toMatch(/export\s*\{[^}]*\bdefault\b[^}]*\bHub\b|export\s*\{[^}]*\bHub\b[^}]*\bdefault\b/);
});

test("a daemon from before backend/ can finish its update", () => {
  // seeded into the hub's data folder, where journal/.gitkeep is what an empty folder gets anyway
  expect(readdirSync(join(CODE, "templates"), { recursive: true }).sort()).toEqual(["journal", join("journal", ".gitkeep")]);
  expect(existsSync(join(CODE, "bunfig.toml")) && existsSync(join(CODE, "bun.lock"))).toBe(true);

  const read = (dir: string) => Bun.TOML.parse(readFileSync(join(CODE, dir, "wrangler.toml"), "utf8")) as any;
  const old = read("cloud"), current = read("backend/cloud");
  expect(old.assets.directory).toBe("../app/dist/web/noop");
  old.assets.directory = current.assets.directory;
  expect(old).toEqual(current);
});
