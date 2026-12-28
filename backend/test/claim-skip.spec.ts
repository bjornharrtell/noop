import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("a task whose claim fails is skipped for the rest of the tick, and a tick stops after two failed claims", () => {
  // Isolate module mocks and daemon counters from the rest of the suite. pickTask is the real one: the skip lives there.
  const proc = Bun.spawnSync([process.execPath, "--preload", "./test/preload.ts", "--eval", `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
    import { basename } from "node:path";
    const core = { ...await import("./src/core") };
    const accounts = { ...await import("./src/accounts") };
    const resources = { ...await import("./src/resources") };
    const github = { ...await import("./src/github") };
    mkdirSync(core.P("journal"), { recursive: true });
    const queue = (...ids) => {
      rmSync(core.P("tasks", "inbox"), { recursive: true, force: true });
      mkdirSync(core.P("tasks", "inbox"), { recursive: true });
      for (const id of ids) writeFileSync(core.P("tasks", "inbox", id + ".md"), "---\\nid: " + id + "\\nagent: lead\\ncli: bun\\nplanned: yes\\n---\\nwork");
    };
    let claims = [], claimable = new Set();
    mock.module("./src/core", () => ({
      ...core,
      hostName: () => "worker",
      heartbeat: () => {},
      // a missing active file: the worker fails to read it and no agent ever starts
      claim: async (path) => {
        const id = basename(path, ".md");
        claims.push(id);
        if (!claimable.has(id)) return null;
        rmSync(path); // claimed: it leaves the inbox
        return core.P("tasks", "active", id + ".md");
      },
    }));
    mock.module("./src/accounts", () => ({
      ...accounts,
      pickAccount: () => ({ cli: "codex", name: "test", dir: "" }),
      taskAccount: () => ({ cli: "codex", name: "test", dir: "" }),
      pendingLoginIds: () => new Set(),
      retryLogins: async () => {},
    }));
    mock.module("./src/resources", () => ({
      ...resources,
      sample: () => ({ loadRatio: 0 }),
      allowedParallel: () => 3,
      canRunHeavy: () => true,
      ensureDisk: async () => {},
    }));
    mock.module("./src/github", () => ({ ...github, githubStarved: async () => ({ starved: false }) }));
    console.error = () => {};
    const read = () => readdirSync(core.P("journal")).map((f) => readFileSync(core.P("journal", f), "utf8")).join("\\n");
    const { tick } = await import("./src/cli");
    const cfg = { fleet: { primary: "primary" } };

    // The first task in line cannot be claimed: the one behind it still starts in the same tick.
    queue("T-example-a", "T-example-b");
    claimable = new Set(["T-example-b"]);
    await tick(cfg, false);
    assert.deepEqual(claims, ["T-example-a", "T-example-b"]);

    // Every claim fails (the Hub is down): two tries, not one per queued task, and the journal names them.
    queue("T-example-c", "T-example-d", "T-example-e");
    claims = []; claimable = new Set();
    await tick(cfg, false);
    assert.deepEqual(claims, ["T-example-c", "T-example-d"]);
    assert.match(read(), /could not claim T-example-c, T-example-d|无法领取 T-example-c、T-example-d/);

    // A file named apart from its id escapes the skip and is picked again: the tick still stops at two tries.
    queue();
    writeFileSync(core.P("tasks", "inbox", "T-example-f.md"), "---\\nid: T-example-g\\nagent: lead\\ncli: bun\\nplanned: yes\\n---\\nwork");
    claims = [];
    await tick(cfg, false);
    assert.deepEqual(claims, ["T-example-f", "T-example-f"]);
  `], { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", timeout: 90_000 });
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
}, 120_000); // The child imports the whole CLI; under host load that alone has taken over 20 s.
