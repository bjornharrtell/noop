import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { noteUnservable, unrunnableReason } from "../src/cli";
import { heartbeat, hostCaps, hostName, HOME_DIR, knownHostCaps, matches, P, pausedTags, readDoc, whyUnservable, writeDoc } from "../src/core";
import { probeSimulator, simulatorFault } from "../src/simulator";

// The fleet as it was on 2026-12-23, when T-H0232..T-H0234 and T-16469 sat in the queue with nothing but a "parked" line.
const linux = { host: "linux-box", caps: ["os:linux", "host:linux-box", "docker", "windows-vm", "gpu", "windows"] };
const macbook = { host: "macbook", caps: ["os:macos", "host:macbook", "xcode", "ios", "android", "gpu", "mac", "bench"] };
const mini = { host: "mini", caps: ["os:macos", "host:mini", "xcode", "ios", "android", "mac"] };
const cfg: any = { host: { name: "linux-box" }, fleet: { primary: "linux-box" }};

const beat = (h: { host: string; caps: string[] }, ageMinutes = 0, extra = {}) => {
  mkdirSync(P("fleet", "hosts"), { recursive: true });
  writeFileSync(P("fleet", "hosts", `${h.host}.json`), JSON.stringify({ ...h, busy: 0, version: "1", seen: ago(ageMinutes), ...extra }));
};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const inbox = (id: string) => P("tasks", "inbox", `${id}.md`);
/** A queued card, parked and impossible for `minutes`. */
const add = (id: string, requires: string, minutes?: number, extra = {}) => writeDoc(inbox(id), { id, title: `Title of ${id}`, agent: "lead", host: "any", requires,
  created: new Date().toISOString(), ...(minutes === undefined ? {} : { parked: ago(minutes), unservable_since: ago(minutes) }), ...extra }, "body");
const fixes = () => readdirSync(P("tasks", "inbox")).filter((f) => f.startsWith("T-")).map((f) => readDoc(inbox(basename(f, ".md")))).filter((d) => d.meta.source === "unservable");
const journalText = () => readdirSync(P("journal")).map((f) => readFileSync(P("journal", f), "utf8")).join("");

const wipe = () => { for (const d of ["tasks", "fleet", "journal"]) rmSync(P(d), { recursive: true, force: true }); rmSync(`${HOME_DIR}/simulator.json`, { force: true }); };
beforeEach(() => { wipe(); mkdirSync(P("journal"), { recursive: true }); mkdirSync(P("logs"), { recursive: true }); beat(linux); beat(macbook); beat(mini); });
afterEach(wipe);

test("the reason names which machine has which part of the set", () => {
  expect(whyUnservable({ requires: "windows-vm,bench" }, [linux, macbook, mini])).toBe("没有一台机器同时带「windows-vm」（linux-box）和「bench」（macbook）");
});

test("a machine named in host takes a bench task without the bench tag, but nothing else it lacks", () => {
  expect(matches({ requires: "bench", host: "linux-box" }, linux.caps)).toBe(true);
  expect(matches({ requires: "bench", host: "linux-box" }, macbook.caps)).toBe(false);
  expect(matches({ requires: "bench,os:macos", host: "linux-box" }, linux.caps)).toBe(false);
  expect(matches({ requires: "bench", host: "any" }, linux.caps)).toBe(false);
  expect(matches({ requires: "bench" }, macbook.caps)).toBe(true);
});

test("a queued card with a misspelled tag is corrected in place", () => {
  add("T-0001", "macos,os:macos,bench");
  noteUnservable(cfg, "linux-box");
  expect(readDoc(inbox("T-0001")).meta.requires).toBe("os:macos,bench");
  expect(matches(readDoc(inbox("T-0001")).meta, macbook.caps)).toBe(true);
  expect(readDoc(inbox("T-0001")).meta.parked).toBeFalsy();
});

test("tasks no machine can take go to lead once, in one task, with the reason", () => {
  add("T-0001", "iphone 真机,ios,bench", 11);
  add("T-0002", "windows-vm,bench", 11);
  add("T-0003", "iphone 真机", 2); // too fresh: a heartbeat with the tag may still be on its way
  noteUnservable(cfg, "linux-box");
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(1);
  const { meta, body } = fixes()[0]!;
  expect(meta.agent).toBe("lead");
  expect(body).toContain("- T-0001 Title of T-0001");
  expect(body).toContain("「iphone 真机」");
  expect(body).toContain("「windows-vm」（linux-box）");
  expect(body).toContain("- macbook: os:macos");
  expect(body).not.toContain("T-0003");
  expect(journalText()).toContain("🚫 T-0002");
  expect(readDoc(inbox("T-0001")).meta.requires).toBe("iphone 真机,ios,bench"); // nothing dropped
});

test("tags that are still impossible after a correction reach the owner, not another task", () => {
  add("T-0001", "windows-vm,ios", 11, { unservable: "windows-vm,bench" });
  const told: string[] = [];
  for (let i = 0; i < 2; i++) noteUnservable(cfg, "linux-box", (text) => told.push(text));
  expect(fixes()).toHaveLength(0);
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("- T-0001 Title of T-0001：没有一台机器同时带「windows-vm」（linux-box）和「ios」（macbook、mini）");
});

test("a machine that comes and goes parks a card in the journal once", () => {
  add("T-0001", "bench");
  const lines = () => journalText().split("🅿️ T-0001").length - 1;
  for (let i = 0; i < 3; i++) {
    beat(macbook, 3 * 24 * 60);
    noteUnservable(cfg, "linux-box");
    expect(readDoc(inbox("T-0001")).meta.parked).toBeTruthy();
    beat(macbook);
    noteUnservable(cfg, "linux-box");
    expect(readDoc(inbox("T-0001")).meta.parked).toBeFalsy();
  }
  expect(lines()).toBe(1);
  const { meta, body } = readDoc(inbox("T-0001"));
  writeDoc(inbox("T-0001"), { ...meta, requires: "ios,bench" }, body); // other tags: news again
  beat(macbook, 3 * 24 * 60);
  noteUnservable(cfg, "linux-box");
  expect(lines()).toBe(2);
});

test("an offline machine that has the tags is a normal wait; one that runs no tasks is not", () => {
  beat(macbook, 3 * 24 * 60);
  add("T-0001", "os:macos,bench", undefined, { parked: ago(600) });
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(0);
  expect(readDoc(inbox("T-0001")).meta.unservable_since).toBeUndefined();
  // it stops having them: the grace starts now, not when the task was parked
  beat(macbook, 0, { worker_disabled: true });
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(0);
  const { meta, body } = readDoc(inbox("T-0001"));
  expect(meta.unservable_since).toBeTruthy();
  writeDoc(inbox("T-0001"), { ...meta, unservable_since: ago(11) }, body);
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(1);
});

test("a paused tag still counts as known, so a routine that needs it waits instead of being retired", () => {
  beat({ host: "mini", caps: ["os:macos", "host:mini"] }, 0, { paused: { ios: "simctl did not answer in 60 s" } });
  expect(unrunnableReason(["host:mini", "ios"], knownHostCaps())).toBe("");
  add("T-0001", "host:mini,ios", 11);
  noteUnservable(cfg, "linux-box");
  expect(fixes()[0]!.body).toContain("mini 的「ios」已暂停：simctl did not answer in 60 s");
});

test("a tag paused a short while ago is a normal wait; a long pause is reported once, with the machine and the reason", () => {
  const fault = { ios: "simctl did not answer in 60 s" }, without = (h: typeof mini) => ({ ...h, caps: h.caps.filter((c) => c !== "ios") });
  beat(without(mini), 0, { paused: fault, paused_since: { ios: ago(8 * 60) } });
  beat(without(macbook), 5, { paused: fault, paused_since: { ios: ago(20) } }); // 2026-12-24: load 93, back after 17 minutes
  add("T-0001", "ios", 11);
  noteUnservable(cfg, "linux-box");
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(0);
  expect(journalText()).not.toContain("🚫");
  expect(readDoc(inbox("T-0001")).meta.unservable_since).toBeUndefined();
  expect(readDoc(inbox("T-0001")).meta.parked).toBeTruthy();

  beat(macbook); // simctl answers again
  noteUnservable(cfg, "linux-box");
  expect(readDoc(inbox("T-0001")).meta.parked).toBeUndefined();
  expect(matches(readDoc(inbox("T-0001")).meta, macbook.caps)).toBe(true);

  beat(without(macbook), 0, { paused: fault, paused_since: { ios: ago(4 * 60) } });
  noteUnservable(cfg, "linux-box"); // the grace starts when the pause stops being a short one
  expect(fixes()).toHaveLength(0);
  const { meta, body } = readDoc(inbox("T-0001"));
  writeDoc(inbox("T-0001"), { ...meta, unservable_since: ago(11) }, body);
  noteUnservable(cfg, "linux-box");
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(1);
  expect(fixes()[0]!.body).toContain("macbook 的「ios」已暂停：simctl did not answer in 60 s");
});

test("a short pause does not excuse another tag that no machine has", () => {
  beat({ host: "mini", caps: ["os:macos", "host:mini"] }, 0, { paused: { ios: "simctl did not answer in 60 s" }, paused_since: { ios: ago(5) } });
  add("T-0001", "host:mini,ios,iphone 真机", 11);
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(1);
  expect(fixes()[0]!.body).toContain("没有机器带「iphone 真机」标签；mini 的「ios」已暂停"); // ios itself needs no correction
});

test("a planner's host pin that will be relaxed is not reported", () => {
  beat(mini, 60);
  add("T-0001", "host:gone,ios", 11, { soft_pins: "host:gone" });
  beat(macbook, 60);
  noteUnservable(cfg, "linux-box");
  expect(fixes()).toHaveLength(0);
});

test("a hanging simctl takes ios off this machine, the owner's tag included, until it answers", async () => {
  const c: any = { host: {}, fleet: { host_tags: {} } };
  c.fleet.host_tags[hostName(c)] = ["ios", "bench"];
  expect(hostCaps(c)).toContain("ios");
  const started = Date.now();
  expect(await probeSimulator([process.execPath, "-e", "setTimeout(() => {}, 60000)"], 1000)).toBe(true);
  expect(Date.now() - started).toBeLessThan(20_000);
  expect(simulatorFault()).toBe("simctl did not answer in 1 s");
  expect(hostCaps(c)).not.toContain("ios");
  expect(hostCaps(c)).toContain("bench");
  expect(pausedTags()).toEqual({ ios: "simctl did not answer in 1 s" });
  expect(whyUnservable({ requires: "host:mini,ios" }, [macbook, { ...mini, caps: ["host:mini"], paused: pausedTags() }]))
    .toContain("simctl did not answer in 1 s");
  const beaten = () => { heartbeat(c, 0); return JSON.parse(readFileSync(P("fleet", "hosts", `${hostName(c)}.json`), "utf8")); };
  const since = beaten().paused_since.ios;
  expect(Math.abs(Date.now() - Date.parse(since))).toBeLessThan(20_000);
  await Bun.sleep(5);
  expect(await probeSimulator([process.execPath, "-e", "process.exit(3)"])).toBe(false); // still down, another reason
  expect(simulatorFault()).toBe("simctl failed with exit code 3");
  expect(beaten().paused_since.ios).toBe(since); // the same pause
  expect(await probeSimulator([process.execPath, "-e", ""])).toBe(true);
  expect(hostCaps(c)).toContain("ios");
  expect(beaten().paused_since).toBeUndefined();
  await probeSimulator(["/nonexistent/xcrun"]);
  expect(simulatorFault()).toContain("simctl did not start");
});
