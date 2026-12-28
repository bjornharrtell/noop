import { expect, test } from "bun:test";
import { capOk, hostCaps, hostName, matches, normalizeRequires, ownerTags } from "../src/core";

test("invented spellings of a tag map to the shared word", () => {
  expect(normalizeRequires("os:android")).toBe("android");
  expect(normalizeRequires("os:macos, os:ios")).toBe("os:macos,ios");
  expect(normalizeRequires("os:windows")).toBe("os:windows|windows-vm");
  expect(normalizeRequires("bench,bench")).toBe("bench");
  expect(normalizeRequires("")).toBe("");
  expect(normalizeRequires("os:windows|windows-vm")).toBe("os:windows|windows-vm"); // stable on a second pass
  expect(normalizeRequires("Android,host:Mac-Mini")).toBe("android,host:Mac-Mini");
});

test("a bare operating system name becomes its tag; a tag for a real device is never mapped or dropped", () => {
  for (const w of ["macos", "mac", "macOS", "darwin", "os:mac"]) expect(normalizeRequires(w)).toBe("os:macos");
  expect(normalizeRequires("macos,os:macos,bench")).toBe("os:macos,bench");
  expect(normalizeRequires("linux")).toBe("os:linux");
  expect(normalizeRequires("iPhone 真机,ios")).toBe("iphone 真机,ios");
});

test("the owner's tags join this machine's caps and can hide a detected one", () => {
  const cfg: any = { host: {}, fleet: { host_tags: {} } };
  const me = hostName(cfg);
  cfg.fleet.host_tags[me] = ["Bench", "windows-vm"];
  const caps = hostCaps(cfg);
  expect(caps).toContain("bench");
  expect(matches({ requires: normalizeRequires("os:windows") }, caps)).toBe(true);
  cfg.fleet.host_tags[me] = ["-bench", "bench"];
  expect(hostCaps(cfg)).not.toContain("bench");
});

test("owner tags accept a list or a comma string and drop junk", () => {
  expect(ownerTags({ fleet: { host_tags: { a: "android, ios  bench" } } }, "a")).toEqual(["android", "ios", "bench"]);
  expect(ownerTags({ fleet: { host_tags: { a: ["Ändroid!", ""] } } }, "a")).toEqual(["ndroid"]);
  expect(ownerTags({}, "a")).toEqual([]);
  expect(capOk("android|ios", ["ios"])).toBe(true);
});
