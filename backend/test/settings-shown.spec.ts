import { expect, mock, test } from "bun:test";

// src/state/hub.ts reaches "nsh" only through i18n's language signal; a plain stand-in is enough here
mock.module("nsh", () => ({ signal: <T>(v: T) => Object.assign(() => v, { set: (n: T) => { v = n; } }) }));
const { settingsShown } = await import("../../src/state/hub");

// The cloud answers PUT /api/settings with the patch merged into `current` but the old `effective`
// (backend/cloud/src/index.ts) until the primary pushes its next snapshot. The screen must show what was saved.
const stale = () => ({
  current: {} as Record<string, unknown>,
  effective: {
    agents: [], autonomy: "onboarding", routines: [], max_parallel: 2,
    hosts: [
      { host: "mini", priority: 0, tags: ["-ios"], caps: ["os:macos", "android"] },
      { host: "box", priority: 3, tags: ["bench"], caps: ["os:linux", "bench"] },
    ],
  },
  options: { clis: [], autonomy: [] },
}) as any;

test("saved machine tags show before the primary reports them", () => {
  const v = stale();
  v.current = { fleet: { host_tags: { mini: ["ios", "mac"] } } };
  const hosts = settingsShown(v).effective.hosts!;
  expect(hosts.find((h) => h.host === "mini")!.tags).toEqual(["ios", "mac"]);
  expect(hosts.find((h) => h.host === "box")!.tags).toEqual(["bench"]); // untouched machines keep theirs
});

test("an emptied tag list shows empty, not the old tags", () => {
  const v = stale();
  v.current = { fleet: { host_tags: { mini: [] } } };
  expect(settingsShown(v).effective.hosts!.find((h) => h.host === "mini")!.tags).toEqual([]);
});

test("saved priority and tags overlay together", () => {
  const v = stale();
  v.current = { fleet: { host_priority: { box: 7 }, host_tags: { box: ["bench", "gpu"] } } };
  const box = settingsShown(v).effective.hosts!.find((h) => h.host === "box")!;
  expect(box).toMatchObject({ priority: 7, tags: ["bench", "gpu"] });
});

test("an older primary's single agent name is left out; a list shows", () => {
  const v = stale();
  v.effective.slack = { state: "connected", rules: { enabled: true, cli: "codex" } };
  v.effective.discord = { state: "connected", rules: { enabled: true, cli: ["codex"] } };
  v.current = { slack: { cli: "codex" }, discord: { cli: ["claude", "codex"] } };
  const e = settingsShown(v).effective;
  expect(e.slack!.rules.cli).toBeUndefined();
  expect(e.discord!.rules.cli).toEqual(["claude", "codex"]);
  v.current = { slack: { cli: ["codex"] } }; // saved, then the primary went back to the older version
  expect(settingsShown(v).effective.slack!.rules.cli).toBeUndefined();
});
