import { describe, expect, test } from "nsh/test";
import { requestLine } from "../src/state/hub";

const status = (at?: string) => ({ hosts: [], ...(at ? { update: { at } } : {}) }) as never;

describe("requestLine", () => {
  const since = Date.parse("2026-12-02T08:00:00Z");

  test("busy from the click until the hub reports a new request", () => {
    const req = { since, prev: "2026-12-01T00:00:00Z" };
    expect(requestLine(req, status("2026-12-01T00:00:00Z"), since + 1000)?.busy).toBe(true);
    expect(requestLine(req, status(), since + 1000)?.busy).toBe(true);
    expect(requestLine(req, status("2026-12-02T08:00:05Z"), since + 6000)).toBe(null);
  });

  test("a request the primary never picks up stops waiting and says so", () => {
    const line = requestLine({ since }, status(), since + 4 * 60_000);
    expect(line?.busy).toBe(false);
    expect(line?.tone).toBe("bad");
  });

  test("a failed request reads as a problem and can be sent again", () => {
    const line = requestLine({ since, error: "the server answered 503" }, status(), since + 1000);
    expect(line).toMatchObject({ tone: "bad", busy: false });
    expect(line?.text).toContain("503");
    expect(requestLine(null, status(), since)).toBe(null);
  });
});
