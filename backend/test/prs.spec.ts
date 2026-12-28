import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filterPrs, isPrReadyToMerge, isStaleRc, prCounts, prExcerpt, sortPrs } from "../../src/state/prs";
import { P, writeDoc } from "../src/core";
import {
  buildPrGraphqlQueries,
  configuredPrRepos,
  detectBodyRisks,
  dispatchPrAction,
  getPrSnapshot,
  hydratePrDetail,
  ledgerPath,
  normalizePrNode,
  ownerMergePr,
  ownerOverridePr,
  parseProjectRepos,
  parseReviewLedger,
  refreshPrSnapshot,
  resetPrCacheForTest,
  resolveReviewStatus,
  setPrRunners,
  syncPrReposWithConfig,
} from "../src/prs";

let tmp = "";
let savedReviews = new Map<string, string>();

beforeEach(() => {
  resetPrCacheForTest();
  tmp = mkdtempSync(join(tmpdir(), "noop-prs-test-"));
  mkdirSync(P("tasks", "inbox"), { recursive: true });
  mkdirSync(P("tasks", "active"), { recursive: true });
  mkdirSync(P("tasks", "waiting"), { recursive: true });
  mkdirSync(P("tasks", "blocked"), { recursive: true });
  mkdirSync(P("decisions", "open"), { recursive: true });
  mkdirSync(P("decisions", "closed"), { recursive: true });
  mkdirSync(P("reviews"), { recursive: true });
  mkdirSync(P("journal"), { recursive: true });
});

afterEach(() => {
  setPrRunners({});
  resetPrCacheForTest();
  savedReviews.clear();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});

describe("repo discovery & GraphQL builder", () => {
  test("extracts repos from projects.md table and links", () => {
    const md = `## Core
| repo | local | notes |
|---|---|---|
| longbridge/nsh | ~/work/nsh | main |
| longbridge/gpui-kit | ~/work/gpui-kit | |
See also https://github.com/huacnlee/nex and https://github.com/longbridge/gpui-fast.git
`;
    expect(parseProjectRepos(md)).toEqual([
      "longbridge/nsh",
      "longbridge/gpui-kit",
      "huacnlee/nex",
      "longbridge/gpui-fast",
    ]);
  });

  test("batches repos into single GraphQL query with personal aliases", () => {
    const qs = buildPrGraphqlQueries(["longbridge/nsh", "longbridge/gpui-kit"]);
    expect(qs.length).toBe(1);
    expect(qs[0]).toContain("mine: search");
    expect(qs[0]).toContain("reviewRequested: search");
    expect(qs[0]).toContain('r0: repository(owner: "longbridge", name: "nsh")');
    expect(qs[0]).toContain('r1: repository(owner: "longbridge", name: "gpui-kit")');
  });
});

describe("ledger parsing & authoritative review status", () => {
  test("parses multi-round NSH ledger with perf regression replacing earlier approve", () => {
    const ledger = `# longbridge/nsh#8559
## 2026-12-28 · T-17530 · head 95b78b76c9 · ✅ Approve · round 2
- Tight lines keep their height. No API.
## 2026-12-28 · T-17560 · head 95b78b76c9 · ❌ Request Changes · round 3 (owner: zero regression; replaces the ✅ of round 2)
- Important: every text pays for the check: measure +10 instructions, prepare +2.8–5% with views.
- security: S1 (text_view test path) · nothing found
`;
    const parsed = parseReviewLedger(ledger, "95b78b76c9abcdef0123456789");
    expect(parsed.entry?.verdict).toBe("changes_requested");
    expect(parsed.entry?.round).toBe(3);
    expect(parsed.entry?.matchesHead).toBe(true);
    expect(parsed.risks.perfRegression).toBe(true);
    expect(parsed.risks.security).toContain("S1");
  });

  test("detects Public API changes from ledger or PR body unless explicitly cleared", () => {
    const ledger = `# longbridge/gpui-kit#5259
## 2026-12-28 · T-17566 · head e2aaa17d6b · 💡 comment · round 1
- Public API: CarouselContent::spring. Recommend not adding.
`;
    const parsed = parseReviewLedger(ledger, "e2aaa17d6b123456");
    expect(parsed.entry?.verdict).toBe("decision");
    expect(parsed.risks.apiChange).toBe(true);
    expect(parsed.risks.apiSummary).toContain("CarouselContent::spring");

    const fromBody = detectBodyRisks("## Summary\nFix\n\n## Public API\nAdds `Tree::onItemPress`.\n", { apiChange: false, perfRegression: false });
    expect(fromBody.apiChange).toBe(true);

    const clearedByLedger = detectBodyRisks("## Public API\nNone\n", { apiChange: false, perfRegression: false }, "No API change");
    expect(clearedByLedger.apiChange).toBe(false);
  });

  test("NEVER trusts spoofable GitHub Approved label without real review or trusted ledger", () => {
    const r = resolveReviewStatus({
      author: "contributor",
      reviewDecision: null,
      opinionatedReviews: [],
      labels: ["Approved"],
      headSha: "abcdef1234567",
    });
    expect(r.status).toBe("pending");
    expect(r.source).toBe("none");
    expect(r.labelUnverified).toBe(true);
  });

  test("authoritative precedence: owner override > real GitHub review > trusted local ledger for own PR", () => {
    // 1. Own PR approved via trusted local ledger matching head SHA (GitHub forbids self-approve)
    const own = resolveReviewStatus({
      author: "huacnlee",
      reviewDecision: null,
      opinionatedReviews: [],
      ledger: { date: "2026-12-28", headSha: "1111111", verdict: "approve", summary: "ok", matchesHead: true },
      headSha: "1111111aaaa",
    });
    expect(own.status).toBe("approved");
    expect(own.source).toBe("ledger");

    // 2. Real GitHub APPROVED review on contributor PR
    const gh = resolveReviewStatus({
      author: "alice",
      reviewDecision: "APPROVED",
      opinionatedReviews: [{ state: "APPROVED", author: { login: "huacnlee" }, submittedAt: "2026-12-28T01:00:00Z" }],
      headSha: "2222222aaaa",
    });
    expect(gh.status).toBe("approved");
    expect(gh.source).toBe("github");

    // 3. Owner override on current head beats GitHub APPROVED
    const overridden = resolveReviewStatus({
      author: "alice",
      reviewDecision: "APPROVED",
      opinionatedReviews: [{ state: "APPROVED", author: { login: "bot" }, submittedAt: "2026-12-28T01:00:00Z" }],
      ledger: { date: "2026-12-28", headSha: "2222222", verdict: "changes_requested", summary: "perf", ownerOverride: true, matchesHead: true },
      headSha: "2222222aaaa",
    });
    expect(overridden.status).toBe("changes_requested");
    expect(overridden.source).toBe("owner");
  });
});

describe("sorting, filtering & excerpt", () => {
  test("ranks clean green Approved first, surfaces conflicts & stale RC (>7d)", () => {
    const nowMs = Date.parse("2026-12-28T12:00:00Z");
    const mk = (overrides: any) =>
      normalizePrNode(
        {
          number: 1,
          url: "https://github.com/longbridge/nsh/pull/1",
          title: "PR",
          body: "<!-- comment -->\n## Summary\nFixes edge case cleanly.\n",
          isDraft: false,
          createdAt: "2026-12-20T00:00:00Z",
          updatedAt: "2026-12-28T10:00:00Z",
          baseRefName: "main",
          headRefName: "fix/a",
          headRefOid: "aaaaaaa1111111",
          mergeable: "MERGEABLE",
          reviewDecision: null,
          author: { login: "alice" },
          repository: { nameWithOwner: "longbridge/nsh", squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false },
          labels: { nodes: [] },
          reviewThreads: { nodes: [] },
          latestOpinionatedReviews: { nodes: [] },
          reviews: { nodes: [] },
          comments: { nodes: [] },
          commits: { nodes: [{ commit: { committedDate: "2026-12-28T09:00:00Z", statusCheckRollup: { state: "PENDING", contexts: { nodes: [] } } } }] },
          ...overrides,
        },
        { ownerGithub: "huacnlee", involvesMe: false, links: { tasks: new Map(), decisions: new Map() }, readLedger: () => null, nowMs },
      )!;

    const approvedClean = mk({ number: 10, reviewDecision: "APPROVED" });
    const conflicting = mk({ number: 11, mergeable: "CONFLICTING", reviewDecision: "APPROVED" });
    const staleRc = mk({
      number: 12,
      reviewDecision: "CHANGES_REQUESTED",
      commits: { nodes: [{ commit: { committedDate: "2026-12-15T00:00:00Z", statusCheckRollup: null } }] },
    });
    const draft = mk({ number: 13, isDraft: true });

    expect(isPrReadyToMerge(approvedClean)).toBe(true); // CI pending does NOT block ready-to-merge!
    expect(isPrReadyToMerge(conflicting)).toBe(false);
    expect(isStaleRc(staleRc)).toBe(true);
    expect(staleRc.staleRcDays).toBeGreaterThanOrEqual(13);
    expect(prExcerpt(approvedClean.body)).toBe("Fixes edge case cleanly.");

    const ordered = sortPrs([draft, staleRc, conflicting, approvedClean]);
    expect(ordered.map((x) => x.number)).toEqual([10, 11, 12, 13]);

    expect(filterPrs(ordered, { filter: "ready" }).map((x) => x.number)).toEqual([10]);
    expect(filterPrs(ordered, { filter: "conflicts" }).map((x) => x.number)).toEqual([11]);
    expect(filterPrs(ordered, { filter: "stale_rc" }).map((x) => x.number)).toEqual([12]);
    expect(prCounts(ordered)).toMatchObject({ total: 4, ready: 1, conflicts: 1, staleRc: 1 });
  });
});

describe("ownerMergePr, ownerOverridePr & dispatchPrAction", () => {
  test("merges pinned to headRefOid without waiting for CI, and withdraws pure-merge decision card", async () => {
    const cardPath = P("decisions", "open", "D-9901.md");
    writeDoc(cardPath, {
      id: "D-9901",
      task: "T-9901",
      question: "Merge https://github.com/longbridge/nsh/pull/8631?",
      options: "A: Merge | B: Wait",
    }, "Merge PR #8631");

    const calls: string[][] = [];
    setPrRunners({
      gh: async (args) => {
        calls.push(args);
        if (args[0] === "pr" && args[1] === "view") {
          return {
            code: 0,
            out: JSON.stringify({ state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: "deadbeef1234567890", title: "Fix attach" }),
            err: "",
          };
        }
        if (args[0] === "pr" && args[1] === "merge") {
          return { code: 0, out: "Merged", err: "" };
        }
        return { code: 0, out: "{}", err: "" };
      },
    });

    const notices: string[] = [];
    const res = await ownerMergePr(
      { github: { default_merge_method: "squash" } },
      { repo: "longbridge/nsh", number: 8631, headSha: "deadbeef1234567890", method: "squash" },
      { onNotice: (t) => notices.push(t) },
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.withdrawnCards).toEqual(["D-9901"]);
    expect(calls.some((c) => c.includes("--match-head-commit") && c.includes("deadbeef1234567890"))).toBe(true);
    expect(existsSync(cardPath)).toBe(false);
    expect(existsSync(P("decisions", "closed", "D-9901.md"))).toBe(true);
    expect(notices.length).toBe(1);
    try { rmSync(P("decisions", "closed", "D-9901.md"), { force: true }); } catch {}
  });

  test("refuses merge when head SHA moved or PR has conflicts", async () => {
    setPrRunners({
      gh: async (args) => {
        if (args[0] === "pr" && args[1] === "view") {
          return { code: 0, out: JSON.stringify({ state: "OPEN", isDraft: false, mergeable: "CONFLICTING", headRefOid: "abcdef1234567" }), err: "" };
        }
        return { code: 0, out: "", err: "" };
      },
    });
    const r1 = await ownerMergePr({}, { repo: "longbridge/nsh", number: 100, headSha: "abcdef1234567" });
    expect(r1.ok).toBe(false);

    setPrRunners({
      gh: async (args) => {
        if (args[0] === "pr" && args[1] === "view") {
          return { code: 0, out: JSON.stringify({ state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: "9999999999999" }), err: "" };
        }
        return { code: 0, out: "", err: "" };
      },
    });
    const r2 = await ownerMergePr({}, { repo: "longbridge/nsh", number: 100, headSha: "abcdef1234567" });
    expect(r2.ok).toBe(false);
  });

  test("ownerOverridePr submits real GitHub review and writes authoritative owner override into ledger", async () => {
    const calls: string[][] = [];
    setPrRunners({
      gh: async (args) => {
        calls.push(args);
        if (args[0] === "pr" && args[1] === "view") {
          return { code: 0, out: JSON.stringify({ headRefOid: "cafebabe123456", author: { login: "contrib" }, title: "Perf" }), err: "" };
        }
        return { code: 0, out: "", err: "" };
      },
    });

    const r = await ownerOverridePr(
      { owner: { github: "huacnlee" } },
      { repo: "longbridge/nsh", number: 99999, status: "changes_requested", reason: "Slower hot path by 4%" },
    );
    expect(r.ok).toBe(true);
    expect(calls.some((c) => c[0] === "pr" && c[1] === "review" && c.includes("--request-changes"))).toBe(true);
    const fp = ledgerPath("longbridge/nsh", 99999);
    expect(existsSync(fp)).toBe(true);
    const content = readFileSync(fp, "utf8");
    expect(content).toContain("owner override");
    expect(content).toContain("Slower hot path by 4%");
    try { rmSync(fp, { force: true }); } catch {}
  });

  test("dispatchPrAction deduplicates open tasks for same PR & action (saves tokens)", async () => {
    setPrRunners({
      gh: async () => ({ code: 0, out: "{}", err: "" }),
      git: async () => ({ code: 1, out: "tree\nsrc/conflict.rs\n", err: "" }),
    });
    const r1 = await dispatchPrAction({}, { repo: "longbridge/nsh", number: 88888, action: "resolve_conflict" });
    expect(r1.ok).toBe(true);
    const r2 = await dispatchPrAction({}, { repo: "longbridge/nsh", number: 88888, action: "resolve_conflict" });
    expect(r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r2.reused).toBe(true);
      expect(r2.taskId).toBe(r1.taskId);
      const taskFile = P("tasks", "inbox", `${r1.taskId}.md`);
      expect(existsSync(taskFile)).toBe(true);
      const body = readFileSync(taskFile, "utf8");
      expect(body).toContain("NEVER rebase or force-push");
      expect(body).toContain("wait_kind");
      try { rmSync(taskFile, { force: true }); } catch {}
    }
  });

  test("refreshPrSnapshot fetches GraphQL once and populates snapshot", async () => {
    setPrRunners({
      gh: async (args) => {
        if (args[0] === "api" && args[1] === "graphql") {
          return {
            code: 0,
            out: JSON.stringify({
              data: {
                mine: { nodes: [] },
                reviewRequested: {
                  nodes: [
                    {
                      number: 42,
                      url: "https://github.com/longbridge/nsh/pull/42",
                      title: "engine: Clean text cache",
                      body: "Short description of text cache fix.",
                      isDraft: false,
                      createdAt: "2026-12-27T00:00:00Z",
                      updatedAt: "2026-12-28T05:00:00Z",
                      baseRefName: "main",
                      headRefName: "fix/cache",
                      headRefOid: "1234567890abcdef",
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      author: { login: "alice" },
                      repository: { nameWithOwner: "longbridge/nsh", squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true },
                      labels: { nodes: [] },
                      reviewThreads: { nodes: [] },
                      latestOpinionatedReviews: { nodes: [{ state: "APPROVED", submittedAt: "2026-12-28T04:00:00Z", author: { login: "huacnlee" }, body: "✅ LGTM" }] },
                      reviews: { nodes: [] },
                      comments: { nodes: [] },
                      commits: { nodes: [{ commit: { committedDate: "2026-12-28T03:00:00Z", statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } } } }] },
                    },
                  ],
                },
              },
            }),
            err: "",
          };
        }
        return { code: 0, out: "{}", err: "" };
      },
    });
    const snap = await refreshPrSnapshot({ github: { repos: ["longbridge/nsh"] } }, { force: true });
    expect(snap.items.length).toBe(1);
    expect(snap.items[0].id).toBe("longbridge/nsh#42");
    expect(snap.items[0].reviewStatus).toBe("approved");
    expect(getPrSnapshot().items.length).toBe(1);
  });

  test("2-tier incremental sync reuses unchanged PR details, sorts discussions newest-first, and supports per-repo refresh", async () => {
    let gqlCalls: string[] = [];
    const indexNode = (repo: string, num: number, updatedAt: string, sha: string) => ({
      number: num,
      url: `https://github.com/${repo}/pull/${num}`,
      title: `PR #${num}`,
      isDraft: false,
      createdAt: "2026-12-27T00:00:00Z",
      updatedAt,
      baseRefName: "main",
      headRefName: `feat/${num}`,
      headRefOid: sha,
      mergeable: "MERGEABLE",
      reviewDecision: "APPROVED",
      author: { login: "alice" },
      repository: { nameWithOwner: repo, squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false },
      labels: { nodes: [] },
      latestOpinionatedReviews: { nodes: [{ state: "APPROVED", submittedAt: "2026-12-28T04:00:00Z", author: { login: "huacnlee" }, body: "LGTM" }] },
    });
    const detailNode = {
      body: "Full body for #10",
      commits: { nodes: [{ commit: { committedDate: "2026-12-28T03:00:00Z", statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] } } } }] },
      reviews: { nodes: [{ id: "rev-1", state: "APPROVED", submittedAt: "2026-12-28T04:00:00Z", author: { login: "huacnlee" }, body: "LGTM!" }] },
      comments: { nodes: [{ id: "cmt-1", createdAt: "2026-12-28T06:00:00Z", author: { login: "alice" }, body: "Thanks, addressed!" }] },
      reviewThreads: {
        nodes: [{
          isResolved: false,
          path: "src/app.ts",
          comments: { nodes: [{ id: "inl-1", createdAt: "2026-12-28T05:00:00Z", author: { login: "bob" }, body: "Nit: rename helper" }] },
        }],
      },
    };
    setPrRunners({
      gh: async (args) => {
        if (args[0] === "api" && args[1] === "graphql") {
          const qArg = args.find((a) => a.startsWith("query=")) ?? "";
          gqlCalls.push(qArg);
          if (qArg.includes("pullRequest(number:")) {
            return { code: 0, out: JSON.stringify({ data: { rateLimit: { remaining: 4990, cost: 1 }, d0: { pullRequest: detailNode }, d1: { pullRequest: detailNode } } }), err: "" };
          }
          if (qArg.includes('name: "gpui-kit"') && !qArg.includes('name: "nsh"')) {
            return {
              code: 0,
              out: JSON.stringify({
                data: {
                  rateLimit: { remaining: 4989, cost: 1 },
                  r0: { pullRequests: { nodes: [indexNode("longbridge/gpui-kit", 20, "2026-12-28T07:00:00Z", "bbbbbbbb11111111")] } },
                },
              }),
              err: "",
            };
          }
          return {
            code: 0,
            out: JSON.stringify({
              data: {
                rateLimit: { remaining: 4995, cost: 1 },
                mine: { nodes: [] },
                reviewRequested: { nodes: [] },
                r0: { pullRequests: { nodes: [indexNode("longbridge/nsh", 10, "2026-12-28T06:00:00Z", "aaaaaaaa11111111")] } },
                r1: { pullRequests: { nodes: [indexNode("longbridge/gpui-kit", 20, "2026-12-28T05:00:00Z", "bbbbbbbb00000000")] } },
              },
            }),
            err: "",
          };
        }
        return { code: 0, out: "{}", err: "" };
      },
    });

    const cfg = { github: { repos: ["longbridge/nsh", "longbridge/gpui-kit"] } };
    // 1st sync: Fast Tier-1 index ONLY (0 blocking Tier-2 detail queries!)
    const s1 = await refreshPrSnapshot(cfg, { force: true });
    expect(s1.items.length).toBe(2);
    expect(gqlCalls.filter((q) => q.includes("pullRequest(number:")).length).toBe(0);
    expect(s1.rateLimit?.remaining).toBeGreaterThan(4900);

    // On-demand single PR detail hydration loads discussions sorted strictly newest-first (06:00 > 05:00 > 04:00)
    const hydrated = await hydratePrDetail(cfg, "longbridge/nsh", 10);
    expect(hydrated?.id).toBe("longbridge/nsh#10");
    expect(hydrated?.detailFetchedAt).toBeTruthy();
    expect(hydrated?.discussions?.map((d) => `${d.kind}:${d.author}`)).toEqual(["comment:alice", "inline:bob", "review:huacnlee"]);

    // 2nd sync with identical (updatedAt, headSha): carries forward hydrated discussions with 0 Tier-2 queries!
    gqlCalls = [];
    const s2 = await refreshPrSnapshot(cfg, { force: true });
    expect(gqlCalls.filter((q) => q.includes("pullRequest(number:")).length).toBe(0);
    expect(s2.items.find((x) => x.id === "longbridge/nsh#10")!.discussions?.length).toBe(3);

    // Single-repo refresh updates gpui-kit while preserving nsh from local cache
    gqlCalls = [];
    const s3 = await refreshPrSnapshot(cfg, { force: true, repo: "longbridge/gpui-kit" });
    expect(s3.items.map((x) => x.id).sort()).toEqual(["longbridge/gpui-kit#20", "longbridge/nsh#10"]);
    expect(s3.items.find((x) => x.id === "longbridge/gpui-kit#20")!.headSha).toBe("bbbbbbbb11111111");

    // Merged or closed PRs are strictly excluded by normalizePrNode and evicted immediately by hydratePrDetail
    expect(
      normalizePrNode(
        { ...indexNode("longbridge/nsh", 99, "2026-12-28T06:00:00Z", "cccccccc11111111"), state: "MERGED" },
        { ownerGithub: "huacnlee", involvesMe: false, links: { tasks: new Map(), decisions: new Map() }, readLedger: () => null },
      ),
    ).toBeNull();
    setPrRunners({
      gh: async () => ({
        code: 0,
        out: JSON.stringify({ data: { rateLimit: { remaining: 4988 }, d0: { pullRequest: { ...detailNode, state: "MERGED" } } } }),
        err: "",
      }),
    });
    expect(await hydratePrDetail(cfg, "longbridge/nsh", 10)).toBeNull();
    expect(getPrSnapshot().items.some((x) => x.id === "longbridge/nsh#10")).toBe(false);

    // Explicit github.repos list in settings is authoritative and syncPrReposWithConfig immediately prunes removed repos
    expect(configuredPrRepos({ github: { repos: ["longbridge/nsh"] } })).toEqual(["longbridge/nsh"]);
    const afterPrune = syncPrReposWithConfig({ github: { repos: ["longbridge/nsh"] } });
    expect(afterPrune.repos).toEqual(["longbridge/nsh"]);
    expect(afterPrune.items.some((x) => x.repo === "longbridge/gpui-kit")).toBe(false);
  });
});
