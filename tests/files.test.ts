import { expect, test } from "nsh/test";
import { docTitle, recentDocs } from "../src/state/files";

test("recentDocs lists the last 7 days of reports, newest first, once each", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  const docs = recentDocs([
    { ts: "2026-11-20T00:00:00Z", attachments: ["/m/old.md"] },
    { ts: "2026-11-28T00:00:00Z", attachments: ["/m/1731000000-a.md", "/m/x.png"] },
    { ts: "2026-11-30T00:00:00Z" },
    { ts: "2026-12-01T00:00:00Z", attachments: ["/m/b.md", "/m/1731000000-a.md"] },
  ], now);
  expect(docs.map((d) => d.name)).toEqual(["a.md", "b.md"]);
  expect(docs[0].ts).toBe("2026-12-01T00:00:00Z");
});

test("recentDocs lists a report uploaded twice once, keeping the newest upload", () => {
  const now = Date.parse("2026-12-07T06:00:00Z");
  const docs = recentDocs([
    { ts: "2026-12-07T01:53:00Z", attachments: ["/m/1796600000-2026-12-07-host.md"] },
    { ts: "2026-12-07T01:56:00Z", attachments: ["/m/1796600180-2026-12-07-host.md"] },
  ], now);
  expect(docs.map((d) => d.path)).toEqual(["/m/1796600180-2026-12-07-host.md"]);
});

test("docTitle reads a report's first level-1 heading as plain text", () => {
  expect(docTitle("intro\n\n# GPUI Kit **pending** list (`T-12673`)\n\n## Later\n# Second")).toBe("GPUI Kit pending list (T-12673)");
  expect(docTitle("# [Plan](https://x.test) for Q4 #")).toBe("Plan for Q4");
  expect(docTitle("```\n# not a title\n```\n## Sub only")).toBe(null);
  expect(docTitle("#hashtag\nplain")).toBe(null);
});

test("recentDocs with no day limit lists every report", () => {
  const now = Date.parse("2026-12-16T00:00:00Z");
  const docs = recentDocs([
    { ts: "2026-01-01T00:00:00Z", attachments: ["/media/1762000000000-old.md"] },
    { ts: "2026-12-15T00:00:00Z", attachments: ["/media/1762650000000-new.md", "/media/1762650000001-shot.png"] },
  ], now, Infinity);
  expect(docs.map((d) => d.name)).toEqual(["new.md", "old.md"]);
});

test("recentDocs keeps two conversations' reports of the same name apart", () => {
  const docs = recentDocs([
    { ts: "2026-12-15T00:00:00Z", ref: "T-1", attachments: ["/media/1762650000000-report.md"] },
    { ts: "2026-12-15T01:00:00Z", ref: "T-2", attachments: ["/media/1762650000001-report.md"] },
    { ts: "2026-12-15T02:00:00Z", ref: "T-2", attachments: ["/media/1762650000002-report.md"] },
  ], Date.parse("2026-12-16T00:00:00Z"), Infinity);
  expect(docs.map((d) => d.path)).toEqual(["/media/1762650000002-report.md", "/media/1762650000000-report.md"]);
});
