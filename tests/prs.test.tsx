import { describe, expect, open, test } from "nsh/test";
import { createDemoHub } from "../src/state/demo";
import type { PrSnapshot } from "../src/state/prs";

describe("PRs demo API", () => {
  test("lists seeded PRs, merges without waiting for CI, dispatches conflict fix, and overrides review status", async () => {
    const hub = createDemoHub({ pace: 0 });
    const snap = (await hub.handle("GET", "/api/prs")).data as PrSnapshot;
    expect(snap.items.length).toBe(10);
    // Clean green Approved PR (#8625, even with CI pending) ranks first
    expect(snap.items[0].id).toBe("longbridge/nsh#8625");
    expect(snap.items[0].reviewStatus).toBe("approved");
    expect(snap.items[0].ci.state).toBe("pending");
    expect(snap.items[0].privateReports?.length).toBeGreaterThan(0);
    expect(snap.items[0].linkedTasks?.length).toBeGreaterThan(0);

    // Edit PR title updates immediately in snapshot
    const edited = await hub.handle("POST", "/api/prs/title", {
      repo: "longbridge/nsh",
      number: 8625,
      title: "android: Skip predictive-back preview for side & top modal panels",
    });
    expect(edited.status).toBe(200);
    const afterTitle = (await hub.handle("GET", "/api/prs")).data as PrSnapshot;
    expect(afterTitle.items[0].title).toBe("android: Skip predictive-back preview for side & top modal panels");

    // Direct merge works even while CI is pending
    const merged = await hub.handle("POST", "/api/prs/merge", {
      repo: "longbridge/nsh",
      number: 8625,
      headSha: snap.items[0].headSha,
      method: "squash",
    });
    expect(merged.status).toBe(200);
    const afterMerge = (await hub.handle("GET", "/api/prs")).data as PrSnapshot;
    expect(afterMerge.items.some((p) => p.id === "longbridge/nsh#8625")).toBe(false);

    // Conflicting PR cannot be merged directly, dispatches agent task instead
    const conflictMerge = await hub.handle("POST", "/api/prs/merge", {
      repo: "longbridge/nsh",
      number: 8631,
      headSha: "1122334455667788",
      method: "squash",
    });
    expect(conflictMerge.status).toBe(400);
    const conflictFix = await hub.handle("POST", "/api/prs/action", {
      repo: "longbridge/nsh",
      number: 8631,
      action: "resolve_conflict",
    });
    expect(conflictFix.status).toBe(200);
    expect(String((conflictFix.data as { taskId?: string }).taskId)).toMatch(/^T-/);

    // Owner override flips status immediately
    const ov = await hub.handle("POST", "/api/prs/override", {
      repo: "longbridge/nsh",
      number: 8559,
      status: "approved",
      reason: "Perf fix verified",
    });
    expect(ov.status).toBe(200);
    const afterOv = (await hub.handle("GET", "/api/prs")).data as PrSnapshot;
    expect(afterOv.items.find((p) => p.id === "longbridge/nsh#8559")?.reviewStatus).toBe("approved");
  });
});

describe("Pull Requests workspace in the app", () => {
  test("opens Pull Requests from sidebar, shows internal review & private reports, filters conflicts/stale RC, and merges", async () => {
    const app = await open("../App.tsx", { network: {}, width: 1280, height: 820, platform: "macos" });
    await app.waitFor("id:try-demo");
    await app.press("id:try-demo");
    await app.waitFor("id:sidebar-prs");

    // Sidebar has Pull Requests elevated and Channels removed
    expect(app.shows("id:side-channels")).toBe(false);
    await app.press("id:sidebar-prs");
    await app.waitFor("id:prs-page");
    await app.waitFor("id:pr-detail-title");
    // Description tab is first & default — shows full untruncated PR description immediately; no All tab, no duplicate Edit icon
    await app.waitFor("id:pr-description-pane");
    await app.waitFor("id:pr-desc-text");
    await app.waitFor("id:prs-repo-menu");
    expect(app.shows("id:prs-filter-all")).toBe(false);
    expect(app.shows("id:pr-edit-title-btn")).toBe(false);
    await app.waitFor("id:pr-row-longbridge-nsh-8625");

    // Zoom right detail pane hides PR list for wider reading while keeping zoom button at the exact same screen coordinates
    await app.waitFor("id:pr-detail-zoom");
    expect(app.shows("id:prs-list-column")).toBe(true);
    const zoomBefore = app.layout("id:pr-detail-zoom")!;
    await app.press("id:pr-detail-zoom");
    await app.waitUntil(() => !app.shows("id:prs-list-column"));
    const zoomAfter = app.layout("id:pr-detail-zoom")!;
    expect(zoomAfter.x).toBe(zoomBefore.x);
    expect(zoomAfter.y).toBe(zoomBefore.y);
    await app.press("id:pr-detail-zoom");
    await app.waitFor("id:prs-list-column");
    if (process.env.NOOP_SHOT) {
      await app.screenshot(`${process.env.NOOP_SHOT}/prs-dark.png`);
      await app.keyboard.press("mod+shift+l");
      await app.wait(250);
      await app.screenshot(`${process.env.NOOP_SHOT}/prs-light.png`);
      await app.keyboard.press("mod+shift+l");
      await app.wait(200);
    }

    // Reviews tab shows internal review & newest-first discussions (reviews + author/other replies)
    await app.press("id:pr-tab-review");
    await app.waitFor("id:pr-ledger-summary");
    await app.waitFor("id:pr-discussions");
    await app.waitFor("id:pr-discussion-d-8625-1");

    // Persistent PR chat composer dispatches/continues Task conversation directly in the embedded Chat tab
    await app.waitFor("id:pr-composer-input");
    await app.type("id:pr-composer-input", "Double check Android 16 edge-to-edge padding");
    await app.press("id:pr-composer-send");
    await app.waitFor("id:pr-chat-pane");
    await app.waitFor("text:/Double check Android 16 edge-to-edge padding/");

    // Details tab holds linked Noop tasks, private reports, and CI; open linked task directly
    await app.press("id:pr-tab-details");
    await app.waitFor("id:pr-linked-task-T-0116");
    await app.press("id:pr-linked-task-T-0116");
    await app.waitFor("text:/T-0116/");
    await app.press("label:Back to Pull Requests");
    await app.waitFor("id:prs-page");

    // Filter to conflicts within default first repo (nsh) → shows #8631 and Resolve conflicts primary action
    await app.press("id:prs-filter-conflicts");
    await app.waitFor("id:pr-row-longbridge-nsh-8631");
    // Leaving Pull Requests and returning remembers the last selected filter tab (Conflicts)
    await app.press("text:Channel");
    await app.waitFor("id:sidebar-prs");
    await app.press("id:sidebar-prs");
    await app.waitFor("id:pr-row-longbridge-nsh-8631");
    await app.press("id:pr-row-longbridge-nsh-8631");
    await app.waitFor("id:pr-resolve-conflict-btn");
    await app.press("id:pr-resolve-conflict-btn");

    // Switch project via Dropdown Menu (no "All repos" option) → gpui-kit → Stale RC shows #5259 with API risk banner
    await app.press("id:prs-repo-menu");
    await app.waitFor("id:prs-repo-longbridge-gpui-kit");
    expect(app.shows("id:prs-repo-all")).toBe(false);
    await app.press("id:prs-repo-longbridge-gpui-kit");
    await app.press("id:prs-filter-stale");
    await app.waitFor("id:pr-row-longbridge-gpui-kit-5259");
    await app.press("id:pr-row-longbridge-gpui-kit-5259");
    await app.waitFor("id:pr-risk-banner");
    await app.waitFor("id:pr-followup-stale-btn");

    // Switch back to nsh → non-Approved PR (#8559) lives under Review tab, hides green Merge button and requires explicit bypass via ··· menu
    await app.press("id:prs-repo-menu");
    await app.waitFor("id:prs-repo-longbridge-nsh");
    await app.press("id:prs-repo-longbridge-nsh");
    await app.press("id:prs-filter-pending");
    await app.waitFor("id:pr-row-longbridge-nsh-8559");
    await app.press("id:pr-row-longbridge-nsh-8559");
    await app.waitFor("id:pr-ask-review-btn");
    expect(app.shows("id:pr-merge-btn")).toBe(false);
    await app.press("id:pr-more-btn");
    await app.waitFor("id:pr-bypass-merge-item");
    await app.press("id:pr-bypass-merge-item");
    await app.waitFor("id:pr-merge-bypass-warn");
    await app.keyboard.press("Escape");

    // Ready (Approved) → green Merge button opens confirmation dialog and merges without waiting for CI
    await app.press("id:prs-filter-ready");
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    await app.press("id:pr-row-longbridge-nsh-8625");
    await app.waitFor("id:pr-merge-btn");
    await app.press("id:pr-merge-btn");
    await app.waitFor("id:pr-merge-confirm-btn");
    await app.press("id:pr-merge-confirm-btn");
    await app.waitUntil(() => !app.shows("id:pr-row-longbridge-nsh-8625"));
  });

  test("iOS PR detail stays strictly within 390pt viewport without horizontal page overflow", async () => {
    const app = await open("../App.tsx", { network: {}, width: 390, height: 844, platform: "ios" });
    await app.waitFor("id:try-demo");
    await app.press("id:try-demo");
    await app.waitFor("label:Menu");
    await app.press("label:Menu");
    await app.waitFor("id:sidebar-prs");
    await app.press("id:sidebar-prs");
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    await app.press("id:pr-row-longbridge-nsh-8625");
    await app.waitFor("id:pr-desc-text");

    const scrollBox = app.layout("id:pr-detail-scroll")!;
    const paneBox = app.layout("id:pr-description-pane")!;
    const descBox = app.layout("id:pr-desc-text")!;
    const headerBox = app.layout("id:pr-sticky-header")!;
    expect(scrollBox.width).toBeLessThanOrEqual(390);
    expect(headerBox.width).toBeLessThanOrEqual(390);
    expect(paneBox.width).toBeLessThanOrEqual(358);
    expect(descBox.width).toBeLessThanOrEqual(358);

    await app.drag("id:pr-desc-text", { x: -120, y: 0 });
    expect(app.layout("id:pr-desc-text")!.x).toBe(descBox.x);
  });
});
