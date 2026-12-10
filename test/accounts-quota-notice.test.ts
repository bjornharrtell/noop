// A Codex weekly wall told the owner "back around 15:40" for a reset two days out (2026-12-08): the notice names the day.
import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { reportFailure, type Account } from "../src/accounts";
import { P } from "../src/core";
import * as notifications from "../src/notify";

test("a quota notice for a reset on another day names that day", async () => {
  mkdirSync(P("journal"), { recursive: true });
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  try {
    const a: Account = { cli: "codex", name: "weekly", dir: join(P(), "no-codex-home") };
    const reset = new Date(Date.now() + 2 * 86_400_000);
    const h = reset.getHours();
    const at = `${reset.toLocaleString("en-US", { month: "short" })} ${reset.getDate()}th, ${reset.getFullYear()} ${h % 12 || 12}:05 ${h < 12 ? "AM" : "PM"}`;
    await reportFailure(a, "quota", `You've hit your usage limit. Upgrade to Pro or try again at ${at}.`, {} as any);
    const text = String(notify.mock.calls.at(-1)?.[0]);
    const days = ["en-US", "zh-CN"].map((loc) => reset.toLocaleDateString(loc, { month: "short", day: "numeric" }));
    expect(days.some((d) => text.includes(d))).toBe(true);
  } finally {
    notify.mockRestore();
  }
});
