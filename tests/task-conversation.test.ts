import { expect, test } from "nsh/test";
import { sentAt, taskConversation, type TaskInfo, type HubEvent } from "../src/state/hub";

test("task request, intervening results and follow-ups share chronological order", () => {
  const task: TaskInfo = { id: "T-1004", title: "Thread", agent: "lead", created: "2026-11-08T01:00:00Z", request: "Original request", runs: [
    { ts: "2026-11-08T02:00:00Z", host: "linux", cli: "codex", status: "waiting", summary: "First result" },
    { ts: "2026-11-09T02:00:00Z", host: "linux", cli: "codex", status: "done", summary: "Final result" },
  ] };
  const events: HubEvent[] = [{ id: "followup", ts: "2026-11-09T09:00:00+08:00", from: "owner", kind: "owner", text: "Follow-up" },
    { id: "final", ts: "2026-11-09T02:00:00Z", from: "lead", kind: "notice", text: "Final result" }];
  expect(taskConversation(task, events).map((e) => e.text)).toEqual(["Original request", "First result", "Follow-up", "Final result"]);
  expect(events).toHaveLength(2);
});

test("shows a request's attached images as media, not host paths", () => {
  const request = "Images do not show\n\nAttached images from the owner (absolute paths on the primary host; open them to see; a .md is a long text the owner pasted, already included above):\n- /home/u/.noop/attachments/k/1796-a-image.png\n- /home/u/.noop/attachments/k/1797-b-image.png";
  const [e] = taskConversation({ id: "T-1", title: "t", agent: "lead", request, created: "2026-12-04T00:00:00Z" } as TaskInfo, []);
  expect(e.text).toBe("Images do not show");
  expect(e.attachments).toEqual(["/media/1796-a-image.png", "/media/1797-b-image.png"]);
});

test("a waiting notice already carrying a run's summary is not shown twice", () => {
  const task: TaskInfo = { id: "T-1005", title: "Parked", agent: "lead", created: "2026-11-08T01:00:00Z", runs: [
    { ts: "2026-11-08T02:00:00Z", host: "linux", cli: "codex", status: "waiting", summary: "Still reviewing" },
  ] };
  // what notify() posts for a parked run: the summary, then the waiting line; non-chat tasks also get the title first
  const events: HubEvent[] = [{ id: "notice", ts: "2026-11-08T02:00:01Z", from: "lead@linux", kind: "notice", ref: "T-1005", text: "Still reviewing\n等待: 下一轮评审" },
    { id: "titled", ts: "2026-11-08T03:00:00Z", from: "lead@linux", kind: "notice", ref: "T-1005", text: "Parked\nStill reviewing\n等待: 下一轮评审" }];
  expect(taskConversation(task, events).map((e) => e.id)).toEqual(["notice", "titled"]);
});

test("a message sent now sorts after everything shown, though the device's clock is behind", () => {
  const now = Date.parse("2026-12-23T01:00:00.000Z");
  expect(sentAt([], now)).toBe("2026-12-23T01:00:00.000Z");
  expect(sentAt([{ ts: "2026-12-23T00:59:00.000Z" }], now)).toBe("2026-12-23T01:00:00.000Z");
  expect(sentAt([{ ts: "2026-12-23T01:01:30.000Z" }, { ts: "bad" }], now)).toBe("2026-12-23T01:01:30.001Z");
});
