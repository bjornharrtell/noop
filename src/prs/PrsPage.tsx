/**
 * Pull Requests Decision Workspace.
 *
 * Calm, editorial, non-technical layout inspired by Noob's executive decision sheets and Nex's refined precision:
 * - Left column: serene PR list with a compact single-row segmented filter, on-demand search toggle, clean 2-line rows,
 *   and unmistakable high-contrast green `Approved` / red `Request Changes` pills (derived strictly from authoritative
 *   GitHub reviews + trusted local Noop `reviews/` ledger — never spoofable labels).
 * - Right column: generous editorial decision sheet:
 *   1. Human header (author, repo#number, clean title, authoritative verdict).
 *   2. Exception-only risk callout (Public API change or Performance regression — silent when clean).
 *   3. Private Noop internal review conclusion as clean readable prose (never boxed like a log console).
 *   4. Compact collapsible PR summary.
 *   5. One crisp inset-grouped Evidence card linking GitHub PR (with branch/diff stats tucked quietly here),
 *      linked Noop Tasks, private Markdown reports, open decision card, and quiet collapsed CI details.
 *   6. Concise "How we got here" timeline.
 *   7. Balanced single-row bottom action bar with numbered shortcuts (`1 / 2 / 3`) that never wraps.
 */
import type { InputRef, ViewStyle } from "nsh";
import { cleanup, computed, effect, Image, keymap, List, openUrl, reduceMotion, Scroll, signal, Storage, Text, untracked, View } from "nsh";
import { Dialog, Input as BaseInput, Menu, Submenu, TextView } from "nsh/base";
import { parseHubMarkdown } from "../state/markdown";
import type { HubEvent } from "../state/hub";
import { liquidGlassButton } from "../ui/glass";
import { menuBox, menuEnter, MenuPanel, menuRow, menuRowCorner, menuRowHover, MenuRow, MenuSep } from "../ui/menu";
import { L } from "../state/i18n";
import {
  filterPrs,
  hasPrRisk,
  isPrReadyToMerge,
  isStaleRc,
  prCounts,
  type PrActionKind,
  type PrDiscussionItem,
  type PrFilter,
  type PrItem,
  type PrMergeMethod,
  type PrPrivateReport,
  type PrSnapshot,
  shortRepoName,
} from "../state/prs";
import {
  alpha,
  Badge,
  Button,
  colors,
  composerGlass,
  corner,
  duration,
  focusRing,
  Icon,
  IconButton,
  Input,
  isDark,
  mono,
  SearchField,
  Segmented,
  Spinner,
  Switch,
  tints,
  touch,
} from "../ui";

export type PrsHubBridge = {
  prs: () => PrSnapshot;
  /** Authoritative configured repos from Settings (keeps the Dropdown Menu 100% in sync with Settings → GitHub). */
  configuredRepos?: () => string[];
  events?: () => HubEvent[];
  api: (method: string, path: string, body?: unknown) => Promise<{ ok: boolean; status: number; data: Record<string, unknown> }>;
  onRefresh: (force?: boolean, repo?: string) => Promise<void>;
  onLoadDetail?: (repo: string, number: number) => Promise<void>;
  onSendToTask?: (taskId: string, text: string) => Promise<void>;
  onRemovePrOptimistic?: (prId: string) => void;
  onPatchPrOptimistic?: (prId: string, patch: Partial<PrItem>) => void;
  onOpenTask: (id: string) => void;
  onOpenDocFile: (path: string) => void;
  onOpenMediaDoc: (path: string, name: string) => void;
  onOpenDecision: (id: string) => void;
  onOpenGithubSettings?: () => void;
  onToast?: (msg: string) => void;
};

/** Clean display copy: strip markdown inline backticks and leading status emojis so the UI stays refined and editorial. */
function cleanTitle(raw: string): string {
  return raw.replace(/`([^`]+)`/g, "$1").trim();
}

function cleanProse(raw: string): string {
  return raw
    .replace(/^[\s✅❌⚠️💡🟢🔴🟡]+/u, "")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

function agoShort(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return L("just now", "刚刚");
  if (min < 60) return L(`${min}m`, `${min}分钟前`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return L(`${hr}h`, `${hr}小时前`);
  const d = Math.floor(hr / 24);
  return L(`${d}d`, `${d}天前`);
}

function agoPhrase(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return L("just now", "刚刚");
  if (min < 60) return L(`${min}m ago`, `${min} 分钟前`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return L(`${hr}h ago`, `${hr} 小时前`);
  const d = Math.floor(hr / 24);
  return L(`${d}d ago`, `${d} 天前`);
}

/** High-contrast scannable pill matching the owner's workflow (green Approved / red Request Changes). */
function PrVerdictPill(props: { pr: PrItem }) {
  const kind = () => {
    const p = props.pr;
    if (p.isDraft) return "draft" as const;
    if (p.reviewStatus === "approved") return "approved" as const;
    if (p.reviewStatus === "changes_requested") return "rc" as const;
    if (p.reviewStatus === "needs_decision") return "decision" as const;
    return "none" as const;
  };
  const rcLabel = () =>
    isStaleRc(props.pr)
      ? L(`Request Changes · ${props.pr.staleRcDays}d`, `Request Changes · ${props.pr.staleRcDays}天`)
      : "Request Changes";
  const pill = (bg: string, fg: string, icon: Parameters<typeof Icon>[0]["name"] | null, label: string) => (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 24,
        paddingHorizontal: 10,
        borderRadius: 999,
        borderCurve: "circular",
        backgroundColor: bg,
      }}
    >
      <If when={icon !== null}>
        <Icon name={icon!} size={13} tint={fg} />
      </If>
      <Text style={{ fontSize: 12, fontWeight: "600", color: fg }}>{label}</Text>
    </View>
  );
  return (
    <>
      <If when={kind() === "draft"}>{pill(alpha(colors.text, 0.06), colors.muted, null, "Draft")}</If>
      <If when={kind() === "approved"}>{pill(tints.up, colors.up, "check-circle", "Approved")}</If>
      <If when={kind() === "rc"}>{pill(tints.danger, colors.danger, "x-circle", rcLabel())}</If>
      <If when={kind() === "decision"}>{pill(tints.warn, colors.warn, "clock", L("Needs call", "待拍板"))}</If>
    </>
  );
}

/** Compact per-repo PR count helper for the project dropdown menu. */
function repoPrCount(items: PrItem[], repo: string): number {
  let n = 0;
  for (const p of items) if (p.repo === repo) n++;
  return n;
}

const AVATAR_TONES = ["#4f6d9a", "#5f7d6e", "#8c6d5a", "#6e6292", "#4c7b8b", "#8a5c72"];
function avatarFallbackBg(login: string): string {
  let h = 0;
  for (let i = 0; i < login.length; i++) h = (h * 31 + login.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

/** Crisp circular GitHub avatar with deterministic initial monogram fallback underneath. */
function GithubAvatar(props: { login: string; avatarUrl?: string; size?: number }) {
  const sz = props.size ?? 28;
  const cleanLogin = () => props.login.replace(/\[bot\]$/i, "").trim();
  const uri = () => {
    if (props.avatarUrl) return props.avatarUrl;
    const handle = cleanLogin();
    if (!handle || handle === "unknown" || !/^[\w-]+$/.test(handle)) return "";
    return `https://github.com/${handle}.png?size=64`;
  };
  const initial = () => (cleanLogin()[0] ?? "?").toUpperCase();
  return (
    <View
      style={{
        width: sz,
        height: sz,
        borderRadius: sz / 2,
        borderCurve: "circular",
        overflow: "hidden",
        backgroundColor: avatarFallbackBg(props.login),
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        borderWidth: 0.5,
        borderColor: alpha(colors.text, isDark() ? 0.16 : 0.10),
      }}
    >
      <Text style={{ fontSize: Math.max(9, Math.round(sz * 0.42)), fontWeight: "600", color: "#ffffff" }}>
        {initial()}
      </Text>
      <If when={!!uri()}>
        <Image
          src={uri()}
          accessibilityLabel={props.login}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: sz,
            height: sz,
            borderRadius: sz / 2,
            objectFit: "cover",
          }}
        />
      </If>
    </View>
  );
}

/** Native Markdown renderer using NSH `TextView` (headings, inline code, code blocks, GFM tables, lists, clickable links). */
function PrMarkdown(props: { text: string; compact?: boolean; testID?: string }) {
  const fs = () => (props.compact ? 13.5 : 14);
  const lh = () => (props.compact ? 21 : 22);
  const doc = () => parseHubMarkdown(props.text, true);
  return (
    <View testID={props.testID} style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}>
      <TextView
        document={doc()}
        selectable
        onLinkPress={({ url }) => {
          if (/^(https?|mailto):/i.test(url)) void openUrl(url).catch(() => {});
        }}
        styles={{
          root: { width: "100%", minWidth: 0, gap: props.compact ? 7 : 9, fontSize: fs(), lineHeight: lh(), color: colors.text },
          code: { fontFamily: mono, fontSize: props.compact ? 12.5 : 13, color: colors.text, backgroundColor: alpha(colors.text, isDark() ? 0.12 : 0.065) },
          emphasis: { fontStyle: "normal", fontWeight: "600" },
          link: { color: colors.accent },
        }}
      />
    </View>
  );
}

/** One refined row in the inset-grouped Evidence card (Noob-style calm hierarchy). */
function EvidenceRow(props: {
  icon: Parameters<typeof Icon>[0]["name"];
  iconTint?: string;
  title: string;
  subtitle?: string;
  trailing?: string;
  first?: boolean;
  onPress?: () => void;
  chevron?: boolean;
  testID?: string;
}) {
  return (
    <View
      role={props.onPress ? "button" : undefined}
      testID={props.testID}
      onPress={props.onPress}
      hoverStyle={props.onPress ? { backgroundColor: colors.glassHover } : undefined}
      activeStyle={props.onPress ? { backgroundColor: colors.glassPressed } : undefined}
      focusStyle={props.onPress ? focusRing() : undefined}
      style={{
        minHeight: touch ? 52 : 48,
        paddingHorizontal: 16,
        paddingVertical: 11,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        cursor: "default",
      }}
    >
      {/* Inset hairline divider aligned to text column */}
      <If when={!props.first}>
        <View style={{ position: "absolute", top: 0, left: 44, right: 0, height: 0.5, backgroundColor: colors.line }} />
      </If>
      <View style={{ width: 18, alignItems: "center" }}>
        <Icon name={props.icon} size={16} tint={props.iconTint ?? colors.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: touch ? 15 : 13.5, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>{props.title}</Text>
        <If when={props.subtitle}>
          <Text style={{ fontSize: touch ? 13 : 12.5, color: colors.muted, numberOfLines: 1 }}>{props.subtitle}</Text>
        </If>
      </View>
      <If when={props.trailing}>
        <Text style={{ fontSize: 12.5, color: colors.faint, fontFamily: /^[TD]-/.test(props.trailing!) ? mono : undefined, fontVariant: ["tabular-nums"] }}>{props.trailing}</Text>
      </If>
      <If when={props.chevron !== false && !!props.onPress}>
        <Icon name="chevron" size={14} tint={colors.faint} />
      </If>
    </View>
  );
}

const LAST_REPO_KEY = "noop.prs.lastRepo";
const LAST_FILTER_KEY = "noop.prs.lastFilter";
const VALID_FILTERS = new Set<PrFilter>(["ready", "conflicts", "stale_rc", "pending"]);
let rememberedRepo = "";
let rememberedFilter: PrFilter = "ready";

export function PrsPage(props: { bridge: PrsHubBridge; wide: boolean; selectedId?: string | null; onSelect?: (id: string | null) => void }) {
  const b = props.bridge;
  const filter = signal<PrFilter>(rememberedFilter);
  const savedRepo = signal<string>(rememberedRepo);
  const query = signal("");
  const searchOpen = signal(false);
  let searchRef: InputRef | undefined;
  const selectedId = signal<string | null>(props.selectedId ?? null);
  const detailTab = signal<"description" | "review" | "chat" | "details">("description");
  const detailZoomed = signal(false);
  const zoomed = () => props.wide && detailZoomed();
  const ciExpanded = signal(true);
  const roundsExpanded = signal(false);
  const mergeMethod = signal<PrMergeMethod>("squash");
  const busyOp = signal<string | null>(null);
  const splitHover = signal<"left" | "right" | null>(null);
  const feedback = signal<{ tone: "info" | "success" | "danger"; text: string } | null>(null);

  // Embedded PR Task Chat & persistent bottom composer state
  const composerText = signal("");
  const composerFocused = signal(false);
  const composerSending = signal(false);
  const activeChatTaskId = signal<string | null>(null);
  const taskHistory = signal<{ id: string; events: HubEvent[]; decisions: string[]; loading: boolean }>({
    id: "",
    events: [],
    decisions: [],
    loading: false,
  });
  const localChat = signal<HubEvent[]>([]);
  let localChatSeq = 0;

  // Restore last selected repository & filter tab from local storage
  let filterPicked = false;
  effect(() => {
    void Storage.getItem(LAST_REPO_KEY).then((v) => {
      if (v && !untracked(savedRepo)) {
        rememberedRepo = v;
        savedRepo.set(v);
      }
    }).catch(() => {});
    void Storage.getItem(LAST_FILTER_KEY).then((v) => {
      if (!filterPicked && v && VALID_FILTERS.has(v as PrFilter)) {
        rememberedFilter = v as PrFilter;
        filter.set(v as PrFilter);
      }
    }).catch(() => {});
  });

  const pickFilter = (next: PrFilter) => {
    filterPicked = true;
    rememberedFilter = next;
    filter.set(next);
    void Storage.setItem(LAST_FILTER_KEY, next).catch(() => {});
  };

  // Dialog states
  const mergeConfirmOpen = signal(false);
  const mergeSubjectDraft = signal("");
  const mergeBodyDraft = signal("");
  const editTitleOpen = signal(false);
  const editTitleDraft = signal("");
  const overrideOpen = signal(false);
  const overrideTarget = signal<"approved" | "changes_requested">("changes_requested");
  const overrideReason = signal("");
  const overrideDispatch = signal(true);

  const snap = () => b.prs();
  // Single source of truth: follow Settings → GitHub repository list strictly (never pollute with stray PR repos)
  const reposList = computed(() => {
    const fromSettings = b.configuredRepos?.() ?? [];
    const base = fromSettings.length > 0 ? fromSettings : (snap().repos ?? []);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const r of base) {
      const k = r.trim().toLowerCase();
      if (k && !seen.has(k)) { seen.add(k); out.push(k); }
    }
    return out;
  });

  // Single-project view: prefer remembered last repo if valid, otherwise default to the first configured repo
  const activeRepo = computed(() => {
    const list = reposList();
    if (!list.length) return "";
    const pref = savedRepo();
    return pref && list.includes(pref) ? pref : list[0];
  });

  const pickRepo = (repo: string) => {
    rememberedRepo = repo;
    savedRepo.set(repo);
    void Storage.setItem(LAST_REPO_KEY, repo).catch(() => {});
    // Reset selection so the newly picked project selects its top PR cleanly
    selectedId.set(null);
    props.onSelect?.(null);
  };

  // Lazy per-repo sync: only fetch the currently selected repo if not synced yet (never burst all 8 repos!)
  const autoSyncedRepos = new Set<string>();
  effect(() => {
    const r = activeRepo();
    const s = snap();
    if (!r) {
      if (!s.updatedAt && !s.refreshing && !autoSyncedRepos.has("__init__")) {
        autoSyncedRepos.add("__init__");
        void b.onRefresh(false);
      }
      return;
    }
    const repoFresh = Boolean(s.repoUpdatedAt?.[r] || (s.updatedAt && s.items.some((x) => x.repo === r)));
    if (!repoFresh && !s.refreshing && !autoSyncedRepos.has(r)) {
      autoSyncedRepos.add(r);
      void b.onRefresh(false, r);
    }
  });

  const repoItems = computed(() => {
    const r = activeRepo();
    return r ? snap().items.filter((p) => p.repo === r) : snap().items;
  });
  const counts = computed(() => prCounts(repoItems()));
  const filtered = computed(() =>
    filterPrs(repoItems(), { filter: filter(), query: query() }),
  );

  // Preserve selection by domain ID across filter/refresh; auto-select first on wide desktop
  const current = computed<PrItem | null>(() => {
    const list = filtered();
    const id = selectedId();
    if (id) {
      const hit = list.find((p) => p.id === id);
      if (hit) return hit;
    }
    return props.wide ? (list[0] ?? null) : null;
  });

  // Auto-exit zoom if there is no PR selected (e.g. after merging the last item in a filter)
  effect(() => {
    if (detailZoomed() && !current()) detailZoomed.set(false);
  });

  // Escape restores split view while zoomed (only when no modal dialog is open)
  effect(() => {
    if (touch || !zoomed() || mergeConfirmOpen() || editTitleOpen() || overrideOpen()) return;
    const unbind = keymap.bind({ escape: () => detailZoomed.set(false) }, { when: "always" });
    cleanup(unbind);
  });

  // Reset per-PR toggles, align merge method, and hydrate full discussions/CI on demand when opening a PR
  let lastPrId = "";
  effect(() => {
    const pr = current();
    if (!pr) return;
    if (pr.id !== lastPrId) {
      lastPrId = pr.id;
      detailTab.set("description");
      ciExpanded.set(true);
      roundsExpanded.set(false);
      feedback.set(null);
      composerText.set("");
      activeChatTaskId.set(null);
      localChat.set([]);
      const pref = snap().defaultMergeMethod ?? "squash";
      mergeMethod.set(pr.allowedMethods.includes(pref) ? pref : pr.allowedMethods[0] ?? "squash");
    }
    if (!pr.detailFetchedAt || (pr.updatedAt && pr.detailFetchedAt < pr.updatedAt)) {
      void b.onLoadDetail?.(pr.repo, pr.number);
    }
  });

  // Load full Task conversation whenever the focused task for the current PR changes
  const focusedTaskId = computed(() => {
    const pr = current();
    if (!pr) return "";
    return activeChatTaskId() || pr.activeTask?.id || pr.linkedTasks?.[0]?.id || "";
  });
  let lastLoadedTaskId = "";
  effect(() => {
    const tid = focusedTaskId();
    if (!tid) {
      lastLoadedTaskId = "";
      taskHistory.set({ id: "", events: [], decisions: [], loading: false });
      return;
    }
    if (tid === lastLoadedTaskId) return;
    lastLoadedTaskId = tid;
    taskHistory.set({ id: tid, events: [], decisions: [], loading: true });
    void b.api("GET", `/api/tasks/get?id=${encodeURIComponent(tid)}`).then((r) => {
      if (lastLoadedTaskId !== tid) return;
      if (r.ok) {
        const events = Array.isArray(r.data.events) ? (r.data.events as HubEvent[]) : [];
        const decisions = Array.isArray(r.data.decisions) ? (r.data.decisions as string[]) : [];
        taskHistory.set({ id: tid, events, decisions, loading: false });
      } else {
        taskHistory.set({ id: tid, events: [], decisions: [], loading: false });
      }
    }).catch(() => {
      if (lastLoadedTaskId === tid) taskHistory.set({ id: tid, events: [], decisions: [], loading: false });
    });
  });

  const pickPr = (id: string | null) => {
    selectedId.set(id);
    props.onSelect?.(id);
  };

  function openMergeConfirm(pr: PrItem) {
    mergeSubjectDraft.set(`${cleanTitle(pr.title)} (#${pr.number})`);
    mergeBodyDraft.set(pr.body || "");
    mergeConfirmOpen.set(true);
  }

  function openEditTitle(pr: PrItem) {
    editTitleDraft.set(pr.title);
    editTitleOpen.set(true);
  }

  // ---- Actions
  async function runMerge(pr: PrItem, opts?: { subject?: string; body?: string }) {
    if (busyOp()) return;
    busyOp.set("merge");
    feedback.set(null);
    const subject = opts?.subject?.trim();
    try {
      const r = await b.api("POST", "/api/prs/merge", {
        repo: pr.repo,
        number: pr.number,
        headSha: pr.headSha,
        method: mergeMethod(),
        ...(subject ? { subject } : {}),
        ...(opts?.body !== undefined ? { body: opts.body } : {}),
      });
      if (!r.ok) {
        feedback.set({ tone: "danger", text: String(r.data.error ?? L("Merge failed.", "合并失败。")) });
      } else {
        mergeConfirmOpen.set(false);
        // Instant optimistic removal so the user can rapid-fire merge PRs without waiting 5s for the primary roundtrip
        b.onRemovePrOptimistic?.(pr.id);
        const msg = r.data.queued
          ? L(`Merging ${shortRepoName(pr.repo)}#${pr.number}…`, `正在合并 ${shortRepoName(pr.repo)}#${pr.number}…`)
          : String(r.data.message ?? L("Merged.", "已合并。"));
        b.onToast?.(msg);
      }
    } finally {
      busyOp.set(null);
    }
  }

  async function submitEditTitle(pr: PrItem) {
    const next = editTitleDraft().trim();
    if (!next || busyOp()) return;
    if (next === pr.title.trim()) { editTitleOpen.set(false); return; }
    busyOp.set("title");
    feedback.set(null);
    try {
      const r = await b.api("POST", "/api/prs/title", { repo: pr.repo, number: pr.number, title: next });
      if (!r.ok) {
        feedback.set({ tone: "danger", text: String(r.data.error ?? L("Failed to update title.", "修改标题失败。")) });
      } else {
        editTitleOpen.set(false);
        b.onPatchPrOptimistic?.(pr.id, { title: next });
        const msg = L(`Updated title for ${shortRepoName(pr.repo)}#${pr.number}`, `已更新 ${shortRepoName(pr.repo)}#${pr.number} 标题`);
        b.onToast?.(msg);
      }
    } finally {
      busyOp.set(null);
    }
  }

  async function runAction(pr: PrItem, action: PrActionKind, note = "") {
    if (busyOp()) return;
    busyOp.set(action);
    feedback.set(null);
    try {
      const r = await b.api("POST", "/api/prs/action", { repo: pr.repo, number: pr.number, action, note });
      if (!r.ok) {
        feedback.set({ tone: "danger", text: String(r.data.error ?? L("Dispatch failed.", "派发失败。")) });
      } else {
        const taskId = typeof r.data.taskId === "string" ? r.data.taskId : "";
        if (taskId) activeChatTaskId.set(taskId);
        const msg = r.data.queued
          ? L("Dispatched to primary…", "已发送指令给主机…")
          : taskId
            ? L(`Assigned to ${taskId}`, `已派发任务 ${taskId}`)
            : String(r.data.message ?? L("Dispatched.", "已派发。"));
        feedback.set({ tone: "info", text: msg });
        b.onToast?.(msg);
      }
    } finally {
      busyOp.set(null);
    }
  }

  /** Send a chat instruction directly from the bottom PR composer: continues the PR's open Task or dispatches a new PR-linked Task. */
  async function sendComposer(pr: PrItem) {
    const text = untracked(composerText).trim();
    if (!text || untracked(composerSending)) return;
    composerText.set("");
    composerSending.set(true);
    feedback.set(null);
    detailTab.set("chat");

    const openStates = new Set(["active", "inbox", "waiting", "parked", "blocked"]);
    const picked = untracked(activeChatTaskId);
    const pickedOpen = picked && (pr.activeTask?.id === picked || pr.linkedTasks?.some((t) => t.id === picked && openStates.has(t.state))) ? picked : "";
    const targetTaskId = pickedOpen || pr.activeTask?.id || "";
    const tempId = `local-pr:${++localChatSeq}`;
    const optimistic: HubEvent = {
      id: tempId,
      ts: new Date().toISOString(),
      from: "owner",
      kind: "owner",
      ref: targetTaskId || pr.id,
      thread: true,
      text,
    };
    localChat.update((arr) => [...arr, optimistic]);

    try {
      if (targetTaskId && b.onSendToTask) {
        await b.onSendToTask(targetTaskId, text);
        activeChatTaskId.set(targetTaskId);
        b.onToast?.(L(`Sent to ${targetTaskId}`, `已发送到 ${targetTaskId}`));
      } else {
        const r = await b.api("POST", "/api/prs/action", {
          repo: pr.repo,
          number: pr.number,
          action: "custom",
          note: text,
        });
        if (!r.ok) {
          composerText.set(text);
          localChat.update((arr) => arr.filter((x) => x.id !== tempId));
          feedback.set({ tone: "danger", text: String(r.data.error ?? L("Failed to dispatch instruction.", "派发指令失败。")) });
          return;
        }
        const taskId = typeof r.data.taskId === "string" ? r.data.taskId : "";
        if (taskId) {
          activeChatTaskId.set(taskId);
          localChat.update((arr) => arr.map((x) => (x.id === tempId ? { ...x, ref: taskId } : x)));
        }
        const msg = taskId
          ? L(`Dispatched ${taskId}`, `已派发任务 ${taskId}`)
          : L(`Sent to Agent for ${shortRepoName(pr.repo)}#${pr.number}`, `已通知 Agent 跟进 ${shortRepoName(pr.repo)}#${pr.number}`);
        b.onToast?.(msg);
      }
    } catch (e) {
      composerText.set(text);
      localChat.update((arr) => arr.filter((x) => x.id !== tempId));
      feedback.set({ tone: "danger", text: e instanceof Error ? e.message : String(e) });
    } finally {
      composerSending.set(false);
    }
  }

  async function submitOverride(pr: PrItem) {
    if (busyOp()) return;
    busyOp.set("override");
    feedback.set(null);
    const status = untracked(overrideTarget);
    const reason = untracked(overrideReason).trim();
    const dispatchFix = status === "changes_requested" && untracked(overrideDispatch);
    overrideOpen.set(false);
    try {
      const r = await b.api("POST", "/api/prs/override", { repo: pr.repo, number: pr.number, status, reason, dispatchFix });
      if (!r.ok) {
        feedback.set({ tone: "danger", text: String(r.data.error ?? L("Update failed.", "改判失败。")) });
      } else {
        b.onPatchPrOptimistic?.(pr.id, { reviewStatus: status, reviewSource: "owner", reviewStale: false, staleRcDays: 0 });
        const msg = String(r.data.message ?? L("Review state updated.", "评审状态已更新。"));
        b.onToast?.(msg);
      }
    } finally {
      overrideReason.set("");
      busyOp.set(null);
    }
  }

  function openOverride(pr: PrItem) {
    overrideTarget.set(pr.reviewStatus === "approved" ? "changes_requested" : "approved");
    overrideReason.set("");
    overrideDispatch.set(pr.reviewStatus === "approved");
    overrideOpen.set(true);
  }

  function openPrivateReport(r: PrPrivateReport) {
    if (r.kind === "media") b.onOpenMediaDoc(r.path, r.name);
    else b.onOpenDocFile(r.path);
  }

  // Keyboard navigation & quick action shortcuts (Alt+1 / 2 / 3 / Alt+j / Alt+k)
  effect(() => {
    if (touch) return;
    const move = (delta: number) => {
      const list = untracked(filtered);
      if (!list.length) return;
      const cur = untracked(current);
      const idx = cur ? list.findIndex((x) => x.id === cur.id) : -1;
      const next = list[Math.max(0, Math.min(list.length - 1, idx < 0 ? 0 : idx + delta))];
      if (next) pickPr(next.id);
    };
    const act = (slot: 1 | 2 | 3) => {
      if (untracked(mergeConfirmOpen) || untracked(editTitleOpen) || untracked(overrideOpen)) return;
      const pr = untracked(current);
      if (!pr) return;
      if (pr.mergeable === "CONFLICTING") {
        if (slot === 1) void runAction(pr, "resolve_conflict");
        else if (slot === 2) void runAction(pr, "resolve_conflict_and_merge");
        else if (slot === 3) openOverride(pr);
      } else if (isPrReadyToMerge(pr)) {
        if (slot === 1) openMergeConfirm(pr);
        else if (slot === 2) openOverride(pr);
        else if (slot === 3) void runAction(pr, "review");
      } else if (isStaleRc(pr)) {
        if (slot === 1) void runAction(pr, "followup_stale");
        else if (slot === 2) openOverride(pr);
        else if (slot === 3) detailTab.set("chat");
      } else {
        if (slot === 1) void runAction(pr, "review");
        else if (slot === 2) openOverride(pr);
        else if (slot === 3 && !pr.isDraft) openMergeConfirm(pr);
      }
    };
    const unbind = keymap.bind(
      {
        "alt+j": () => move(1),
        "alt+k": () => move(-1),
        "alt+z": () => { if (props.wide && untracked(current)) detailZoomed.set(!untracked(detailZoomed)); },
        "alt+1": () => act(1),
        "alt+2": () => act(2),
        "alt+3": () => act(3),
      },
      { when: "always" },
    );
    cleanup(unbind);
  });

  // ---- List column (minimal, high-signal, zero redundant counts)
  const prRow = (pr: () => PrItem) => {
    const isSel = () => props.wide && current()?.id === pr().id;
    const conflict = () => pr().mergeable === "CONFLICTING";
    const statusIcon = (): { fg: string; icon: Parameters<typeof Icon>[0]["name"]; weight: number } => {
      const p = pr();
      // Distinct scannable semantics: Approved = green, Open = blue, RC = red, Needs call = amber, Draft = grey.
      if (p.isDraft) return { fg: colors.faint, icon: "git-pr-draft", weight: 2.2 };
      if (p.reviewStatus === "approved") return { fg: colors.up, icon: "check-circle", weight: 2.5 };
      if (p.reviewStatus === "changes_requested") return { fg: colors.danger, icon: "x-circle", weight: 2.5 };
      if (p.reviewStatus === "needs_decision") return { fg: colors.warn, icon: "clock", weight: 2.35 };
      return { fg: colors.info, icon: "git-pr", weight: 2.3 };
    };
    const rowBg = (): ViewStyle =>
      isSel()
        ? {
            backgroundColor: alpha(colors.text, isDark() ? 0.10 : 0.065),
          }
        : {};
    return (
      <View
        role="button"
        testID={`pr-row-${pr().repo.replace("/", "-")}-${pr().number}`}
        accessibilityLabel={`${pr().repo}#${pr().number} ${cleanTitle(pr().title)}`}
        accessibilityState={{ selected: isSel() }}
        onPress={() => pickPr(pr().id)}
        hoverStyle={isSel() ? undefined : { backgroundColor: alpha(colors.text, isDark() ? 0.045 : 0.03) }}
        activeStyle={{ backgroundColor: alpha(colors.text, isDark() ? 0.12 : 0.085) }}
        focusStyle={focusRing()}
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 10,
          paddingHorizontal: 12,
          paddingVertical: touch ? 12 : 10,
          marginHorizontal: 8,
          marginVertical: 2,
          borderRadius: 10,
          borderCurve: "continuous",
          cursor: "default",
          transitionProperty: "background-color",
          transitionDuration: reduceMotion() ? 0 : duration.quick,
          ...rowBg(),
        }}
      >
        {/* Crisp 14px bold hollow-ring status icon (CircleCheck / CircleX / Clock / GitPR) */}
        <View style={{ marginTop: 2.5, flexShrink: 0 }}>
          <Icon name={statusIcon().icon} size={14} weight={statusIcon().weight} tint={statusIcon().fg} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text
            style={{
              fontSize: touch ? 15 : 13.5,
              lineHeight: touch ? 20 : 18.5,
              fontWeight: (pr().reviewStatus === "approved" && !conflict()) || isSel() ? "600" : "500",
              color: colors.text,
              numberOfLines: 2,
            }}
          >
            {cleanTitle(pr().title)}
          </Text>

          {/* Quiet metadata + uniform 12px exception micro-icons (no clashing solid dots) */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 15 }}>
            <Text
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 11.5,
                lineHeight: 15,
                color: colors.faint,
                fontVariant: ["tabular-nums"],
                numberOfLines: 1,
              }}
            >
              {`#${pr().number} · ${pr().author} · ${agoShort(pr().updatedAt)}`}
            </Text>
            <If when={pr().activeTask?.state === "active" || conflict() || pr().risks.perfRegression || pr().risks.apiChange || isStaleRc(pr())}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, height: 15, flexShrink: 0 }}>
                <If when={pr().activeTask?.state === "active"}>
                  <Spinner size={11} tint={colors.info} />
                </If>
                <If when={conflict()}>
                  <Icon name="alert-triangle" size={12} weight={2} tint={colors.warn} />
                </If>
                <If when={pr().risks.perfRegression}>
                  <Icon name="gauge" size={12} weight={2} tint={colors.danger} />
                </If>
                <If when={pr().risks.apiChange}>
                  <Icon name="shield-alert" size={12} weight={2} tint={colors.warn} />
                </If>
                <If when={isStaleRc(pr())}>
                  <Icon name="clock" size={12} weight={2} tint={colors.danger} />
                </If>
              </View>
            </If>
          </View>
        </View>
      </View>
    );
  };

  const listColumn = () => (
    <View
      testID="prs-list-column"
      style={{
        width: props.wide ? 336 : undefined,
        flex: props.wide ? undefined : 1,
        flexShrink: 0,
        minWidth: 0,
        backgroundColor: colors.background,
        borderRightWidth: props.wide ? 0.5 : 0,
        borderRightColor: colors.line,
      }}
    >
      {/* Compact filter + repo/search toolbar — zero redundant summary noise */}
      <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        {/* Nex-style Liquid Glass capsule Segmented TabBar (Mergeable first, remembers last tab) */}
        <Segmented<PrFilter>
          fill
          accessibilityLabel={L("Filter pull requests", "筛选 PR")}
          value={filter()}
          onChange={pickFilter}
          options={[
            { value: "ready", label: L("Mergeable", "可合并"), count: counts().ready, testID: "prs-filter-ready" },
            { value: "conflicts", label: L("Conflicts", "冲突"), count: counts().conflicts, testID: "prs-filter-conflicts" },
            { value: "stale_rc", label: L("Stale", "滞留"), count: counts().staleRc, testID: "prs-filter-stale" },
            { value: "pending", label: L("Review", "待审"), count: counts().pending, testID: "prs-filter-pending" },
          ]}
        />

        {/* Single compact row: per-project Dropdown Menu (no cross-repo "All" view) + search & single-repo refresh */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28 }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
            <If when={reposList().length > 0}>
              <Menu
                placement="bottom"
                align="start"
                offset={6}
                margin={8}
                popupStyle={menuBox()}
                popupStartingStyle={menuEnter("bottom")}
                trigger={
                  <View
                    role="button"
                    testID="prs-repo-menu"
                    accessibilityLabel={L("Switch repository", "切换项目")}
                    hoverStyle={{ backgroundColor: colors.glassHover }}
                    activeStyle={{ backgroundColor: colors.glassPressed }}
                    focusStyle={focusRing()}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      height: 26,
                      paddingLeft: 8,
                      paddingRight: 7,
                      borderRadius: 7,
                      borderCurve: "continuous",
                      backgroundColor: alpha(colors.text, isDark() ? 0.08 : 0.05),
                      maxWidth: "100%",
                      cursor: "default",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: "600",
                        color: colors.text,
                        numberOfLines: 1,
                      }}
                    >
                      {activeRepo() ? shortRepoName(activeRepo()) : L("Select repo", "选择项目")}
                    </Text>
                    <Icon name="chevron-down" size={12} tint={colors.muted} />
                  </View>
                }
              >
                <MenuPanel style={{ minWidth: 210 }}>
                  <If
                    when={reposList().length > 10}
                    else={
                      <Each of={reposList()} key={(r) => r}>
                        {(r) => {
                          const n = () => repoPrCount(snap().items, r());
                          return (
                            <MenuRow
                              testID={`prs-repo-${r().replace("/", "-")}`}
                              label={shortRepoName(r())}
                              right={n() ? <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{String(n())}</Text> : undefined}
                              checked={activeRepo() === r()}
                              onSelect={() => pickRepo(r())}
                            />
                          );
                        }}
                      </Each>
                    }
                  >
                    <Scroll
                      style={{ maxHeight: 300, marginHorizontal: -4, marginVertical: -4 }}
                      contentStyle={{ padding: 4, paddingRight: 10 }}
                    >
                      <Each of={reposList()} key={(r) => r}>
                        {(r) => {
                          const n = () => repoPrCount(snap().items, r());
                          return (
                            <MenuRow
                              testID={`prs-repo-${r().replace("/", "-")}`}
                              label={shortRepoName(r())}
                              right={n() ? <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{String(n())}</Text> : undefined}
                              checked={activeRepo() === r()}
                              onSelect={() => pickRepo(r())}
                            />
                          );
                        }}
                      </Each>
                    </Scroll>
                  </If>
                </MenuPanel>
              </Menu>
            </If>
          </View>
          <IconButton
            testID="prs-search-toggle"
            icon="search"
            size="sm"
            selected={searchOpen() || !!query()}
            label={L("Search PRs", "搜索 PR")}
            onPress={() => {
              if (searchOpen() && !query()) {
                searchOpen.set(false);
              } else if (searchOpen()) {
                searchRef?.focus();
              } else {
                searchOpen.set(true);
                setTimeout(() => searchRef?.focus(), 20);
              }
            }}
          />
          <If
            when={!!snap().refreshing}
            else={
              <IconButton
                testID="prs-refresh"
                icon="refresh"
                size="sm"
                label={activeRepo()
                  ? L(`Refresh ${shortRepoName(activeRepo())}`, `刷新 ${shortRepoName(activeRepo())}`)
                  : L("Refresh PRs", "刷新 PR 列表")}
                onPress={() => void b.onRefresh(true, activeRepo() || undefined)}
              />
            }
          >
            <View
              testID="prs-refresh"
              accessibilityLabel={L("Refreshing pull requests…", "正在刷新 PR…")}
              style={{
                width: touch ? 36 : 28,
                height: touch ? 36 : 28,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Spinner size={14} tint={colors.muted} />
            </View>
          </If>
        </View>

        {/* On-demand search field (auto-focuses when opened) */}
        <If when={searchOpen() || !!query()}>
          <SearchField
            pill
            autoFocus
            inputRef={(r) => { searchRef = r; }}
            testID="prs-search"
            value={query()}
            onChange={query.set}
            onSubmit={() => {}}
            onClear={() => { query.set(""); searchOpen.set(false); }}
            placeholder={L("Filter by #number, title or author…", "按 #编号、标题或作者筛选…")}
          />
        </If>
      </View>

      <If when={snap().error}>
        <View style={{ marginHorizontal: 14, marginBottom: 8, padding: 10, borderRadius: corner.item, backgroundColor: tints.danger }}>
          <Text style={{ fontSize: 12, color: colors.danger }}>{snap().error}</Text>
        </View>
      </If>

      {/* Virtualized PR List */}
      <List
        testID="prs-list"
        each={filtered()}
        keyExtractor={(pr) => pr.id}
        estimatedItemSize={74}
        fadingEdgeLength={16}
        contentStyle={{ paddingTop: 2, paddingBottom: 24 }}
        style={{ flex: 1 }}
        empty={() => {
          const initialSyncing = () => !!snap().refreshing && repoItems().length === 0 && !query();
          return (
            <View style={{ padding: 36, alignItems: "center", gap: 10 }}>
              <If when={initialSyncing()} else={<Icon name="git-pr" size={24} tint={colors.faint} />}>
                <Spinner size={20} tint={colors.muted} />
              </If>
              <Text style={{ fontSize: 13.5, color: colors.muted, textAlign: "center", lineHeight: 20 }}>
                {initialSyncing()
                  ? activeRepo()
                    ? L(`Fetching PRs for ${shortRepoName(activeRepo())}…`, `正在同步 ${shortRepoName(activeRepo())} 的 PR…`)
                    : L("Fetching open pull requests…", "正在同步 GitHub PR…")
                  : repoItems().length || !!query()
                    ? L("Nothing in this view.", "当前筛选下没有 PR。")
                    : activeRepo()
                      ? L(`No open pull requests in ${shortRepoName(activeRepo())}.`, `${shortRepoName(activeRepo())} 暂无待处理 PR。`)
                      : L("No open pull requests yet. Configure GitHub repositories in Settings.", "暂无待处理 PR。可在全局设置的 GitHub 中管理关联仓库。")}
              </Text>
              <If when={!initialSyncing() && !reposList().length && !!b.onOpenGithubSettings}>
                <Button size="sm" variant="secondary" pill icon="sliders" label={L("GitHub settings…", "前往 GitHub 设置…")} onPress={() => b.onOpenGithubSettings?.()} />
              </If>
            </View>
          );
        }}
      >
        {(item) => prRow(item)}
      </List>
    </View>
  );

  // ---- Editorial Decision Detail pane (Noob-style calm hierarchy)
  const detailPane = (pr: () => PrItem) => {
    const conflict = () => pr().mergeable === "CONFLICTING";
    const ready = () => isPrReadyToMerge(pr());
    const staleRc = () => isStaleRc(pr());
    const hasRisk = () => hasPrRisk(pr());
    const runningOp = () => (snap().ops ?? []).find((o) => o.prId === pr().id && o.state === "running");
    const lastOp = () => (snap().ops ?? []).find((o) => o.prId === pr().id);
    const ci = () => pr().ci;
    const ciLabel = () => {
      const c = ci();
      return c.state === "none" ? L("No CI checks reported", "暂无 CI 检查")
        : c.state === "passed" ? L(`CI passed (${c.passed}/${c.total})`, `CI 全部通过（${c.passed}/${c.total}）`)
          : c.state === "failed" ? L(`CI · ${c.failed} failed, ${c.passed}/${c.total} passed`, `CI · ${c.failed} 项失败，${c.passed}/${c.total} 通过`)
            : L(`CI running · ${c.passed}/${c.total} passed`, `CI 运行中 · ${c.passed}/${c.total} 已通过`);
    };
    const ciTint = () => {
      const s = ci().state;
      return s === "passed" ? colors.up : s === "failed" ? colors.danger : s === "pending" ? colors.pending : colors.faint;
    };
    const verdictCaption = () => {
      const p = pr();
      const round = p.ledger?.round ? L(` · Round ${p.ledger.round}`, ` · 第 ${p.ledger.round} 轮`) : "";
      if (p.reviewSource === "owner") return L("Set by you", "由你改判");
      if (p.reviewSource === "ledger") return L(`Reviewed by Noop${round}`, `Noop 内部评审${round}`);
      if (p.reviewSource === "github") return L(`Reviewed on GitHub${round}`, `GitHub 评审${round}`);
      return L("Awaiting review", "待评审");
    };
    const discussions = (): PrDiscussionItem[] => {
      const list = pr().discussions ?? [];
      if (list.length > 0) {
        return [...list].sort((a, c) => (Date.parse(c.at) || 0) - (Date.parse(a.at) || 0));
      }
      if (pr().latestReview?.body) {
        return [{
          id: "latest-review",
          kind: "review",
          author: pr().latestReview!.author,
          state: pr().latestReview!.state,
          body: pr().latestReview!.body,
          at: pr().latestReview!.at,
        }];
      }
      return [];
    };
    const detailLinkCount = () =>
      (pr().linkedTasks?.length ?? 0) + (pr().privateReports?.length ?? 0) + (pr().decisionId ? 1 : 0);
    const prTaskList = () => {
      const seen = new Set<string>();
      const out: { id: string; title: string; state: string; agent: string }[] = [];
      const push = (t?: { id: string; title: string; state: string; agent: string }) => {
        if (!t || !t.id || seen.has(t.id)) return;
        seen.add(t.id);
        out.push(t);
      };
      push(pr().activeTask);
      for (const t of pr().linkedTasks ?? []) push(t);
      const customId = activeChatTaskId();
      if (customId && !seen.has(customId)) {
        push({ id: customId, title: `${shortRepoName(pr().repo)}#${pr().number}`, state: "active", agent: "lead" });
      }
      return out;
    };
    const chatMessages = (): HubEvent[] => {
      const tid = focusedTaskId();
      const hist = taskHistory();
      const refs = new Set<string>();
      if (tid) refs.add(tid);
      for (const d of hist.id === tid ? hist.decisions : []) refs.add(d);
      if (pr().decisionId) refs.add(pr().decisionId!);
      const byId = new Map<string, HubEvent>();
      const addAll = (list: HubEvent[]) => {
        for (const e of list) {
          if (!e?.id || !e.text?.trim()) continue;
          if (tid) {
            if (!e.ref || !refs.has(e.ref)) continue;
            if (/^hub/i.test(e.from) && e.kind === "system" && !e.thread) continue;
          } else {
            if (e.ref !== pr().id) continue;
          }
          byId.set(e.id, e);
        }
      };
      if (hist.id === tid) addAll(hist.events);
      addAll(b.events?.() ?? []);
      const serverTexts = new Set([...byId.values()].filter((e) => e.from === "owner").map((e) => e.text.trim()));
      for (const loc of localChat()) {
        if (loc.ref !== (tid || pr().id)) continue;
        if (!serverTexts.has(loc.text.trim())) byId.set(loc.id, loc);
      }
      return [...byId.values()].sort((a, c) => (a.ts || "").localeCompare(c.ts || ""));
    };
    const discussionBadge = (d: PrDiscussionItem): { label: string; fg: string; bg: string } | null => {
      if (d.state === "APPROVED") return { label: "Approved", fg: colors.up, bg: tints.up };
      if (d.state === "CHANGES_REQUESTED") return { label: "Request Changes", fg: colors.danger, bg: tints.danger };
      if (d.kind === "inline") return { label: d.path ? d.path.split("/").pop()! : L("Inline", "行内评论"), fg: colors.muted, bg: alpha(colors.text, 0.06) };
      if (d.author === pr().author) return { label: L("Author", "作者"), fg: colors.muted, bg: alpha(colors.text, 0.06) };
      return null;
    };
    const diffSubtitle = () =>
      `${pr().headRef} → ${pr().baseRef} · +${pr().additions} −${pr().deletions} · ${pr().changedFiles} ${L("files", "个文件")}`;
    const hasPrivateContent = () =>
      !!pr().ledger || !!pr().ledgerPath || (pr().privateReports?.length ?? 0) > 0;
    const cardElevation = (): ViewStyle => ({
      backgroundColor: isDark() ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.032)",
      borderWidth: 0,
    });

    const mergeMethodLabel = (m: PrMergeMethod) =>
      m === "squash" ? L("Squash and merge", "Squash 合并")
        : m === "rebase" ? L("Rebase and merge", "Rebase 合并")
          : L("Create a merge commit", "Merge commit");

    const prActionButtons = () => (
      <View testID="pr-action-bar" style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        {/* Primary action adapts strictly to PR state: only Approved PRs get the green Merge primary button */}
        <If when={conflict()} else={
          <If when={staleRc()} else={
            <If when={ready()} else={
              <Button
                testID="pr-ask-review-btn"
                size="sm"
                variant="secondary"
                pill
                glass
                label={pr().reviewStatus === "changes_requested"
                  ? L("Re-review", "重新审查")
                  : L("Ask Agent to review", "派 Agent 审查")}
                loading={busyOp() === "review"}
                disabled={!!busyOp()}
                onPress={() => void runAction(pr(), "review")}
              />
            }>
              <View
                role="button"
                testID="pr-merge-btn"
                accessibilityLabel={L("Merge pull request", "合并 PR")}
                onPress={() => !busyOp() && openMergeConfirm(pr())}
                activeStyle={{ transform: [{ scale: 0.98 }], opacity: 0.88 }}
                focusStyle={focusRing()}
                style={{
                  minWidth: 92,
                  height: touch ? 34 : 30,
                  paddingHorizontal: 18,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  opacity: !!busyOp() ? 0.5 : 1,
                  cursor: "default",
                  ...liquidGlassButton("success", !!busyOp()),
                }}
              >
                <If when={busyOp() === "merge"}>
                  <Spinner size={12} tint={colors.prApprovedFg} />
                </If>
                <Text style={{ fontSize: 13, fontWeight: "600", color: colors.prApprovedFg, numberOfLines: 1 }}>
                  {L("Merge", "合并")}
                </Text>
              </View>
            </If>
          }>
            <Button
              testID="pr-followup-stale-btn"
              size="sm"
              variant="primary"
              pill
              glass
              label={L("Push to Approve", "派 Agent 推进通过")}
              loading={busyOp() === "followup_stale"}
              disabled={!!busyOp()}
              onPress={() => void runAction(pr(), "followup_stale")}
            />
          </If>
        }>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              height: touch ? 34 : 30,
              padding: 2,
              overflow: "hidden",
              opacity: !!busyOp() ? 0.5 : 1,
              ...liquidGlassButton("primary", !!busyOp()),
            }}
          >
            <View
              role="button"
              testID="pr-resolve-conflict-btn"
              accessibilityLabel={L("Resolve conflicts", "派 Agent 解决冲突")}
              onPress={() => !busyOp() && void runAction(pr(), "resolve_conflict")}
              onMouseEnter={() => splitHover.set("left")}
              onMouseLeave={() => splitHover.set(null)}
              hoverStyle={{ backgroundColor: isDark() ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.14)" }}
              activeStyle={{ opacity: 0.82 }}
              focusStyle={focusRing()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                height: "100%",
                paddingLeft: 12,
                paddingRight: 9,
                borderRadius: 999,
                borderCurve: "circular",
                cursor: "default",
                transitionProperty: "background-color, opacity",
                transitionDuration: 120,
              }}
            >
              <If when={busyOp() === "resolve_conflict" || busyOp() === "resolve_conflict_and_merge"}>
                <Spinner size={12} tint={colors.onAccent} />
              </If>
              <Text style={{ fontSize: 12.5, fontWeight: "600", color: colors.onAccent, numberOfLines: 1 }}>
                {L("Resolve conflicts", "解决冲突")}
              </Text>
            </View>
            <View
              style={{
                width: 0.5,
                height: 13,
                backgroundColor: isDark() ? "rgba(13,17,23,0.22)" : "rgba(255,255,255,0.28)",
                opacity: splitHover() ? 0 : 1,
                transitionProperty: "opacity",
                transitionDuration: 120,
              }}
            />
            <Menu
              placement="bottom"
              align="end"
              offset={6}
              margin={8}
              popupStyle={menuBox()}
              popupStartingStyle={menuEnter("bottom")}
              trigger={
                <View
                  role="button"
                  testID="pr-conflict-more"
                  accessibilityLabel={L("More conflict actions", "更多解冲突选项")}
                  onMouseEnter={() => splitHover.set("right")}
                  onMouseLeave={() => splitHover.set(null)}
                  hoverStyle={{ backgroundColor: isDark() ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.14)" }}
                  activeStyle={{ opacity: 0.78 }}
                  focusStyle={focusRing()}
                  style={{
                    height: "100%",
                    paddingLeft: 7,
                    paddingRight: 9,
                    borderRadius: 999,
                    borderCurve: "circular",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "default",
                    transitionProperty: "background-color, opacity",
                    transitionDuration: 120,
                  }}
                >
                  <Icon name="chevron-down" size={12} tint={colors.onAccent} />
                </View>
              }
            >
              <MenuPanel style={{ minWidth: 164 }}>
                <MenuRow
                  testID="pr-resolve-and-merge-btn"
                  icon="git-merge"
                  label={L("Resolve & merge", "解决冲突并合并")}
                  onSelect={() => void runAction(pr(), "resolve_conflict_and_merge")}
                />
              </MenuPanel>
            </Menu>
          </View>
        </If>

        <Menu
          placement="bottom"
          align="end"
          offset={6}
          margin={8}
          popupStyle={menuBox()}
          popupStartingStyle={menuEnter("bottom")}
          trigger={
            <View
              role="button"
              testID="pr-more-btn"
              accessibilityLabel={L("More actions", "更多操作")}
              activeStyle={{ transform: [{ scale: 0.96 }] }}
              focusStyle={focusRing()}
              style={{
                width: touch ? 34 : 30,
                height: touch ? 34 : 30,
                alignItems: "center",
                justifyContent: "center",
                cursor: "default",
                ...liquidGlassButton("secondary", !!busyOp()),
              }}
            >
              <Icon name="ellipsis" size={15} tint={colors.text} />
            </View>
          }
        >
          <MenuPanel style={{ minWidth: 156 }}>
            <If when={!ready() && !conflict() && !pr().isDraft}>
              <MenuRow
                testID="pr-bypass-merge-item"
                icon="git-merge"
                label={L("Merge without approval…", "跳过评审直接合并…")}
                disabled={!!busyOp()}
                onSelect={() => openMergeConfirm(pr())}
              />
            </If>
            <If when={!conflict() && !pr().isDraft && pr().allowedMethods.length > 1}>
              <Submenu
                offset={4}
                trigger={
                  <View
                    testID="pr-merge-method"
                    hoverStyle={menuRowHover()}
                    activeStyle={menuRowHover()}
                    style={{
                      minHeight: menuRow.height,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: menuRow.gap,
                      paddingHorizontal: menuRow.padX,
                      borderRadius: menuRowCorner,
                      borderCurve: "continuous",
                      cursor: "default",
                    }}
                  >
                    <Icon name="git-merge" size={menuRow.icon} tint={colors.muted} />
                    <Text style={{ flex: 1, minWidth: 0, ...menuRow.label, color: colors.text, numberOfLines: 1 }}>{L("Merge method", "合并方式")}</Text>
                    <Text style={{ fontSize: 12, color: colors.muted }}>{mergeMethod()}</Text>
                    <Icon name="chevron" size={12} tint={colors.faint} />
                  </View>
                }
                back={
                  <View
                    style={{
                      minHeight: menuRow.height,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: menuRow.gap,
                      paddingHorizontal: menuRow.padX,
                      borderRadius: menuRowCorner,
                      borderCurve: "continuous",
                    }}
                  >
                    <Icon name="back" size={menuRow.icon} tint={colors.muted} />
                    <Text style={{ ...menuRow.label, color: colors.text }}>{L("Back", "返回")}</Text>
                  </View>
                }
              >
                <MenuPanel style={{ minWidth: 180 }}>
                  <Each of={pr().allowedMethods} key={(m) => m}>
                    {(m) => (
                      <MenuRow
                        testID={`pr-method-${m()}`}
                        label={mergeMethodLabel(m())}
                        checked={mergeMethod() === m()}
                        onSelect={() => mergeMethod.set(m())}
                      />
                    )}
                  </Each>
                </MenuPanel>
              </Submenu>
              <MenuSep />
            </If>
            <MenuRow
              testID="pr-edit-title-item"
              icon="pencil"
              label={L("Edit title…", "修改标题…")}
              onSelect={() => openEditTitle(pr())}
            />
            <MenuRow
              testID="pr-override-btn"
              icon="sliders"
              label={pr().reviewStatus === "approved" ? L("Request changes…", "改为打回…") : L("Approve…", "改为通过…")}
              onSelect={() => openOverride(pr())}
            />
            <MenuRow
              testID="pr-review-btn"
              icon="refresh"
              label={L("Re-review", "重新审查")}
              disabled={!!busyOp()}
              onSelect={() => void runAction(pr(), "review")}
            />
            <If when={ci().state === "failed" && !conflict()}>
              <MenuRow
                testID="pr-fix-ci-btn"
                icon="alert-triangle"
                label={L("Fix CI", "修复 CI")}
                disabled={!!busyOp()}
                onSelect={() => void runAction(pr(), "fix_ci")}
              />
            </If>
          </MenuPanel>
        </Menu>
      </View>
    );

    const colMaxWidth = () => (zoomed() ? 1080 : 780);
    const colPadX = () => (zoomed() ? 36 : props.wide ? 24 : 16);
    const prIndex = () => filtered().findIndex((x) => x.id === pr().id);
    const stepPr = (delta: number) => {
      const list = filtered();
      const next = list[prIndex() + delta];
      if (next) pickPr(next.id);
    };

    return (
      <View testID="prs-detail" style={{ flex: 1, minWidth: 0, overflow: "hidden", backgroundColor: colors.background }}>
        {/* Pinned Sticky Top Header: Author/Meta + PR Title + Status + Compact Tabs */}
        <View
          testID="pr-sticky-header"
          style={{
            position: "relative",
            borderBottomWidth: 0.5,
            borderBottomColor: colors.line,
            backgroundColor: colors.background,
            paddingHorizontal: colPadX(),
            paddingTop: props.wide ? 18 : 10,
            paddingBottom: 12,
          }}
        >
          {/* Fixed top-right toolbar anchored to prs-detail's top-right edge so Zoom button never shifts under the cursor */}
          <If when={props.wide}>
            <View
              style={{
                position: "absolute",
                top: 13,
                right: 20,
                zIndex: 2,
                flexDirection: "row",
                alignItems: "center",
                gap: 2,
              }}
            >
              <If when={zoomed() && filtered().length > 1}>
                <IconButton
                  testID="pr-zoom-prev"
                  icon="chevron-up"
                  size="sm"
                  disabled={prIndex() <= 0}
                  label={L("Previous PR", "上一条 PR")}
                  onPress={() => stepPr(-1)}
                />
                <IconButton
                  testID="pr-zoom-next"
                  icon="chevron-down"
                  size="sm"
                  disabled={prIndex() < 0 || prIndex() >= filtered().length - 1}
                  label={L("Next PR", "下一条 PR")}
                  onPress={() => stepPr(1)}
                />
              </If>
              <IconButton
                testID="pr-open-github"
                icon="external-link"
                size="sm"
                label={L("Open on GitHub", "在 GitHub 中打开")}
                onPress={() => void openUrl(pr().url).catch(() => {})}
              />
              <IconButton
                testID="pr-detail-zoom"
                icon={zoomed() ? "minimize" : "maximize"}
                size="sm"
                selected={zoomed()}
                pop={false}
                label={zoomed() ? L("Restore split view", "还原分栏") : L("Expand detail", "放大阅读")}
                onPress={() => detailZoomed.set(!detailZoomed())}
              />
            </View>
          </If>
          <View
            style={{
              maxWidth: colMaxWidth(),
              width: "100%",
              alignSelf: "center",
              gap: 10,
            }}
          >
            {/* Mobile back bar */}
            <If when={!props.wide}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Button size="sm" variant="ghost" icon="back" label={L("Pull Requests", "返回列表")} onPress={() => pickPr(null)} />
                <Button size="sm" variant="ghost" icon="external-link" label="GitHub" onPress={() => void openUrl(pr().url).catch(() => {})} />
              </View>
            </If>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, paddingRight: props.wide ? (zoomed() && filtered().length > 1 ? 124 : 64) : 0 }}>
              <GithubAvatar login={pr().author} avatarUrl={pr().authorAvatar} size={18} />
              <Text style={{ fontSize: 13, fontWeight: "500", color: colors.muted, flexShrink: 0 }}>{pr().author}</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 0 }}>·</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 1, minWidth: 0, numberOfLines: 1 }}>{`${pr().repo} #${pr().number}`}</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 0 }}>·</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 0 }}>{agoPhrase(pr().updatedAt)}</Text>
            </View>

            <Text
              testID="pr-detail-title"
              role="header"
              style={{
                fontSize: touch ? 20 : 22,
                lineHeight: touch ? 26 : 29,
                fontWeight: "700",
                letterSpacing: -0.4,
                color: colors.text,
                userSelect: "text",
                numberOfLines: 2,
              }}
            >
              {cleanTitle(pr().title)}
            </Text>

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                <PrVerdictPill pr={pr()} />
                <If when={conflict()}>
                  <Badge label={L("Merge conflict", "存在代码冲突")} variant="warn" pill />
                </If>
                <If when={pr().reviewStale}>
                  <Badge label={L("New commits since review", "评审后有新提交")} variant="warn" pill />
                </If>
                <If when={pr().labelUnverified}>
                  <Badge label={L("Unverified label", "未验证标签")} variant="warn" pill />
                </If>
                <Text style={{ fontSize: 12.5, color: colors.faint }}>{verdictCaption()}</Text>
              </View>
              {prActionButtons()}
            </View>

            <View style={{ marginTop: 2 }}>
              <Segmented<"description" | "review" | "chat" | "details">
                fill
                accessibilityLabel={L("PR detail sections", "PR 详情分区")}
                value={detailTab()}
                onChange={detailTab.set}
                options={[
                  { value: "description", label: L("Overview", "描述"), testID: "pr-tab-description" },
                  { value: "review", label: L("Reviews", "评审"), count: discussions().length || undefined, testID: "pr-tab-review" },
                  { value: "chat", label: L("Chat", "会话"), count: chatMessages().length || undefined, testID: "pr-tab-chat" },
                  { value: "details", label: L("Links", "关联"), count: detailLinkCount() || undefined, testID: "pr-tab-details" },
                ]}
              />
            </View>
          </View>
        </View>

        <Scroll
          testID="pr-detail-scroll"
          fadingEdgeLength={{ start: 10, end: 28 }}
          style={{ flex: 1, minWidth: 0 }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: colMaxWidth(),
              alignSelf: "center",
              minWidth: 0,
              overflow: "hidden",
              paddingHorizontal: colPadX(),
              paddingTop: 16,
              paddingBottom: 92,
              gap: 16,
            }}
          >

          {/* 2. Exception-only Risk Callout (borderless soft tonal fill, silent when clean!) */}
          <If when={hasRisk()}>
            <View
              testID="pr-risk-banner"
              style={{
                gap: 8,
                paddingVertical: 11,
                paddingHorizontal: 14,
                borderRadius: 12,
                borderCurve: "continuous",
                borderWidth: 0,
                backgroundColor: pr().risks.perfRegression ? tints.danger : tints.warn,
              }}
            >
              <If when={pr().risks.apiChange}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <View style={{ marginTop: 2 }}><Icon name="shield-alert" size={15} tint={colors.warn} /></View>
                  <Text style={{ flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.text }}>
                    <Text style={{ fontWeight: "600", color: colors.warn }}>{L("Public API change — ", "涉及 Public API 变更：")}</Text>
                    {cleanProse(pr().risks.apiSummary || L("Confirm the API surface is necessary before merging.", "合并前请确认 API 设计是否必要且简洁。"))}
                  </Text>
                </View>
              </If>
              <If when={pr().risks.perfRegression}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <View style={{ marginTop: 2 }}><Icon name="gauge" size={15} tint={colors.danger} /></View>
                  <Text style={{ flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.text }}>
                    <Text style={{ fontWeight: "600", color: colors.danger }}>{L("Performance concern — ", "性能回退警示：")}</Text>
                    {cleanProse(pr().risks.perfSummary || L("Slower path or unmeasured hot path noted in review.", "评审中发现变慢或未实测热路径。"))}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          {/* Active Agent Task compact single-line pill (no extra dot or secondary metadata) */}
          <If when={!!pr().activeTask}>
            <View
              role="button"
              onPress={() => b.onOpenTask(pr().activeTask!.id)}
              hoverStyle={{ opacity: 0.92 }}
              focusStyle={focusRing()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: 10,
                borderCurve: "continuous",
                backgroundColor: tints.info,
                cursor: "default",
              }}
            >
              <Text style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>
                {pr().activeTask!.title}
              </Text>
              <Text style={{ fontSize: 12, fontWeight: "500", color: colors.info, fontFamily: mono }}>{pr().activeTask!.id}</Text>
              <Icon name="chevron" size={14} tint={colors.info} />
            </View>
          </If>

          {/* TAB 2: Private Noop Conclusion + Separate Card-per-Reply GitHub Reviews (newest first, with avatars & TextView Markdown) */}
          <If when={detailTab() === "review"}>
            <View style={{ width: "100%", minWidth: 0, gap: 20 }}>
              {/* Private Noop Review Conclusion — calm tonal card, zero AI-style left accent bars */}
              <View
                style={{
                  borderRadius: 12,
                  borderCurve: "continuous",
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  gap: 8,
                  backgroundColor: pr().ledger?.verdict === "approve"
                    ? tints.up
                    : pr().ledger?.verdict === "changes_requested"
                      ? tints.danger
                      : isDark() ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.032)",
                }}
              >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: colors.text }}>
                      {L("Noop internal review", "Noop 内部评审结论")}
                    </Text>
                    <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 999, backgroundColor: alpha(colors.text, isDark() ? 0.12 : 0.07) }}>
                      <Text style={{ fontSize: 10.5, fontWeight: "500", color: colors.muted }}>{L("Private", "仅内部可见")}</Text>
                    </View>
                    <If when={(pr().ledgerRounds?.length ?? 0) > 1}>
                      <View
                        role="button"
                        onPress={() => roundsExpanded.set(!roundsExpanded())}
                        focusStyle={focusRing()}
                        style={{ marginLeft: "auto", cursor: "default" }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: "500", color: colors.accent }}>
                          {roundsExpanded()
                            ? L("Hide earlier", "收起历史轮次")
                            : L(`${pr().ledgerRounds!.length - 1} earlier`, `前 ${pr().ledgerRounds!.length - 1} 轮`)}
                        </Text>
                      </View>
                    </If>
                  </View>

                  <If when={pr().ledger} else={
                    <Text testID="pr-ledger-summary" style={{ fontSize: 13.5, lineHeight: 21, color: colors.muted }}>
                      {L("No internal Noop review yet. You can ask the reviewer to verify this PR.", "尚无 Noop 内部评审结论，可让 Agent 审查并产出私有分析报告。")}
                    </Text>
                  }>
                    <PrMarkdown testID="pr-ledger-summary" text={cleanProse(pr().ledger!.summary)} compact />
                  </If>

                  <If when={roundsExpanded() && (pr().ledgerRounds?.length ?? 0) > 1}>
                    <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 0.5, borderTopColor: colors.line }}>
                      <Each of={pr().ledgerRounds!.slice(1)} key={(r, i) => `${r.date}-${r.headSha ?? i}`}>
                        {(r) => (
                          <View style={{ gap: 2 }}>
                            <Text style={{ fontSize: 11.5, fontWeight: "500", color: colors.faint }}>
                              {`${r().date}${r().round ? ` · Round ${r().round}` : ""}`}
                            </Text>
                            <Text style={{ fontSize: 13, lineHeight: 19, color: colors.muted }}>{cleanProse(r().summary)}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
              </View>

              {/* GitHub Reviews, Comments & Inline Replies — EACH reply in its own separate card, newest first, with GitHub avatar & TextView Markdown */}
              <View testID="pr-discussions" style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: colors.faint }}>
                    {L("Reviews & replies (newest first)", "评审与讨论回复（最新在前）")}
                  </Text>
                  <If when={!pr().detailFetchedAt && discussions().length === 0}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Spinner size={11} tint={colors.faint} />
                      <Text style={{ fontSize: 11.5, color: colors.faint }}>{L("Loading replies…", "加载回复中…")}</Text>
                    </View>
                  </If>
                </View>

                <If when={discussions().length > 0} else={
                  <If when={!!pr().detailFetchedAt}>
                    <Text style={{ fontSize: 13.5, color: colors.muted, lineHeight: 20 }}>
                      {L("No review comments or replies on GitHub yet.", "GitHub 上暂无评审意见或讨论回复。")}
                    </Text>
                  </If>
                }>
                  <View style={{ gap: 12 }}>
                    <Each of={discussions()} key={(d) => d.id}>
                      {(d) => {
                        const badge = () => discussionBadge(d());
                        const kindLabel = () =>
                          d().kind === "inline" ? L("Inline comment", "行内评论")
                            : d().kind === "review" ? L("Review", "评审")
                              : L("Comment", "评论");
                        return (
                          <View
                            testID={`pr-discussion-${d().id}`}
                            style={{
                              borderRadius: 12,
                              borderCurve: "continuous",
                              paddingHorizontal: 14,
                              paddingVertical: 12,
                              gap: 10,
                              ...cardElevation(),
                            }}
                          >
                            {/* Distinct author row with circular GitHub avatar, role/verdict pill, and timestamp */}
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                              <GithubAvatar login={d().author} avatarUrl={d().avatarUrl} size={28} />
                              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <Text style={{ fontSize: 13.5, fontWeight: "600", color: colors.text }}>{d().author}</Text>
                                  <If when={badge()}>
                                    {(bg) => (
                                      <View style={{ paddingHorizontal: 7, paddingVertical: 1.5, borderRadius: 999, backgroundColor: bg().bg }}>
                                        <Text style={{ fontSize: 11, fontWeight: "500", color: bg().fg, fontFamily: d().kind === "inline" ? mono : undefined }}>
                                          {bg().label}
                                        </Text>
                                      </View>
                                    )}
                                  </If>
                                </View>
                                <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>
                                  {`${kindLabel()} · ${agoPhrase(d().at)}`}
                                </Text>
                              </View>
                            </View>

                            {/* Markdown-rendered reply body via native TextView */}
                            <If when={d().body.trim().length > 0}>
                              <PrMarkdown text={d().body.trim()} compact />
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </View>
            </View>
          </If>

          {/* TAB 1: Full PR Description rendered with native TextView Markdown */}
          <If when={detailTab() === "description"}>
            <View testID="pr-description-pane" style={{ width: "100%", minWidth: 0, gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
                <Text style={{ flex: 1, minWidth: 0, fontSize: 12, color: colors.faint, fontFamily: mono, numberOfLines: 1 }}>
                  {diffSubtitle()}
                </Text>
              </View>
              <If when={pr().body.trim().length > 0} else={
                <If when={!pr().detailFetchedAt} else={
                  <Text style={{ fontSize: 14, lineHeight: 22, color: colors.muted }}>
                    {L("No description provided for this pull request.", "该 PR 未填写描述。")}
                  </Text>
                }>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 }}>
                    <Spinner size={13} tint={colors.faint} />
                    <Text style={{ fontSize: 13.5, color: colors.muted }}>{L("Loading description…", "加载描述中…")}</Text>
                  </View>
                </If>
              }>
                <PrMarkdown testID="pr-desc-text" text={pr().body.trim()} />
              </If>
            </View>
          </If>

          {/* TAB 3: Live Embedded Task Conversation (Chat directly with the Agent on this PR) */}
          <If when={detailTab() === "chat"}>
            <View testID="pr-chat-pane" style={{ width: "100%", minWidth: 0, gap: 14 }}>
              <If when={prTaskList().length > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Each of={prTaskList()} key={(t) => t.id}>
                    {(t) => {
                      const active = () => focusedTaskId() === t().id;
                      return (
                        <View
                          role="button"
                          testID={`pr-chat-task-${t().id}`}
                          onPress={() => activeChatTaskId.set(t().id)}
                          hoverStyle={{ opacity: 0.85 }}
                          focusStyle={focusRing()}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            borderRadius: 999,
                            backgroundColor: active() ? alpha(colors.text, isDark() ? 0.14 : 0.09) : alpha(colors.text, isDark() ? 0.05 : 0.035),
                            cursor: "default",
                          }}
                        >
                          <If when={t().state === "active"}>
                            <Spinner size={10} tint={colors.info} />
                          </If>
                          <Text style={{ fontSize: 12, fontWeight: active() ? "600" : "500", fontFamily: mono, color: active() ? colors.text : colors.muted }}>
                            {t().id}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={!!focusedTaskId()}>
                    <View
                      role="button"
                      testID="pr-chat-open-task"
                      onPress={() => b.onOpenTask(focusedTaskId())}
                      hoverStyle={{ opacity: 0.8 }}
                      focusStyle={focusRing()}
                      style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 6, cursor: "default" }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: "500", color: colors.accent }}>
                        {L("Open task", "完整任务页")}
                      </Text>
                      <Icon name="chevron" size={12} tint={colors.accent} />
                    </View>
                  </If>
                </View>
              </If>

              <If when={taskHistory().loading && chatMessages().length === 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12 }}>
                  <Spinner size={13} tint={colors.faint} />
                  <Text style={{ fontSize: 13.5, color: colors.muted }}>{L("Loading task conversation…", "正在加载任务会话…")}</Text>
                </View>
              </If>

              <If when={!taskHistory().loading && chatMessages().length === 0}>
                <View style={{ paddingVertical: 20, gap: 6 }}>
                  <Text style={{ fontSize: 14, color: colors.muted, lineHeight: 22 }}>
                    {focusedTaskId()
                      ? L(`No messages in ${focusedTaskId()} yet. Send an instruction below to follow up with the Agent.`, `${focusedTaskId()} 暂无对话记录。直接在下方输入框发消息即可指示 Agent 跟进。`)
                      : L(`No Agent conversation for ${shortRepoName(pr().repo)}#${pr().number} yet. Type below to dispatch an Agent directly on this PR.`, `还没有针对 ${shortRepoName(pr().repo)}#${pr().number} 的 Agent 会话。直接在下方输入框发送说明或打回原因，即可调度 Agent 跟进。`)}
                  </Text>
                </View>
              </If>

              <If when={chatMessages().length > 0}>
                <View style={{ gap: 12 }}>
                  <Each of={chatMessages()} key={(m) => m.id}>
                    {(m) => {
                      const isOwner = () => m().from === "owner";
                      return (
                        <If
                          when={isOwner()}
                          else={
                            <View style={{ gap: 4, paddingVertical: 2 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <Text style={{ fontSize: 12.5, fontWeight: "600", color: colors.text }}>{m().from}</Text>
                                <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{agoPhrase(m().ts)}</Text>
                              </View>
                              <PrMarkdown text={m().text.trim()} compact />
                            </View>
                          }
                        >
                          <View style={{ alignItems: "flex-end", gap: 3 }}>
                            <View
                              style={{
                                maxWidth: "85%",
                                paddingHorizontal: 14,
                                paddingVertical: 9,
                                borderRadius: 16,
                                borderCurve: "continuous",
                                backgroundColor: isDark() ? "rgba(255,255,255,0.10)" : "rgba(15,23,42,0.065)",
                              }}
                            >
                              <Text style={{ fontSize: 13.5, lineHeight: 20, color: colors.text, userSelect: "text" }}>
                                {m().text.trim()}
                              </Text>
                            </View>
                            <Text style={{ fontSize: 11, color: colors.faint, paddingRight: 4, fontVariant: ["tabular-nums"] }}>
                              {agoPhrase(m().ts)}
                            </Text>
                          </View>
                        </If>
                      );
                    }}
                  </Each>
                </View>
              </If>

              <If when={pr().activeTask?.state === "active" && pr().activeTask?.step}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}>
                  <Spinner size={12} tint={colors.info} />
                  <Text style={{ flex: 1, fontSize: 12.5, color: colors.muted, numberOfLines: 1 }}>
                    {pr().activeTask!.step}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          {/* TAB 4: Linked Tasks, Private Reports, CI Checks & Timeline */}
          <If when={detailTab() === "details"}>
            <View testID="pr-details-pane" style={{ width: "100%", minWidth: 0, gap: 16 }}>
              <View style={{ gap: 8 }}>
                <View style={{ borderRadius: 14, borderCurve: "continuous", overflow: "hidden", ...cardElevation() }}>
                  <EvidenceRow
                    first
                    icon={pr().isDraft ? "git-pr-draft" : "git-pr"}
                    iconTint={pr().isDraft ? colors.faint : pr().reviewStatus === "approved" ? colors.up : colors.info}
                    title={`PR #${pr().number}`}
                    subtitle={diffSubtitle()}
                    trailing={pr().repo}
                    onPress={() => void openUrl(pr().url).catch(() => {})}
                  />
                  <Each of={pr().linkedTasks ?? []} key={(t) => t.id}>
                    {(t) => (
                      <EvidenceRow
                        testID={`pr-linked-task-${t().id}`}
                        icon="layers"
                        iconTint={t().state === "active" ? colors.info : colors.muted}
                        title={t().title}
                        subtitle={t().summary ? cleanProse(t().summary!) : `${t().agent} · ${t().state}`}
                        trailing={t().id}
                        onPress={() => b.onOpenTask(t().id)}
                      />
                    )}
                  </Each>
                  <Each of={pr().privateReports ?? []} key={(r) => r.path}>
                    {(r) => (
                      <EvidenceRow
                        testID={`pr-private-report-${r().name}`}
                        icon="document"
                        title={r().name}
                        subtitle={r().subtitle?.startsWith("reviews/") ? L("Private internal review notes", "Noop 私有内部评审记录") : r().subtitle}
                        onPress={() => openPrivateReport(r())}
                      />
                    )}
                  </Each>
                  <If when={!!pr().decisionId}>
                    <EvidenceRow
                      icon="message-square"
                      iconTint={colors.warn}
                      title={L("Open decision card", "关联待拍板决策卡")}
                      trailing={pr().decisionId}
                      onPress={() => b.onOpenDecision(pr().decisionId!)}
                    />
                  </If>
                  <EvidenceRow
                    testID="pr-ci-toggle"
                    icon={ci().state === "passed" ? "check-circle" : ci().state === "failed" ? "x-circle" : "clock"}
                    iconTint={ciTint()}
                    title={ciLabel()}
                    trailing={ci().checks.length ? (ciExpanded() ? L("Hide", "收起") : L("Details", "展开")) : undefined}
                    chevron={false}
                    onPress={ci().checks.length ? () => ciExpanded.set(!ciExpanded()) : undefined}
                  />
                  <If when={ciExpanded() && ci().checks.length > 0}>
                    <View style={{ paddingHorizontal: 16, paddingBottom: 12, paddingTop: 6, gap: 6, backgroundColor: colors.inset, borderTopWidth: 0.5, borderTopColor: colors.line }}>
                      <Each of={ci().checks} key={(c, i) => `${c.name}-${i}`}>
                        {(c) => (
                          <View
                            role={c().url ? "button" : undefined}
                            onPress={c().url ? () => void openUrl(c().url!).catch(() => {}) : undefined}
                            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2, cursor: "default" }}
                          >
                            <Icon
                              name={c().status === "passed" ? "check" : c().status === "failed" ? "close" : "clock"}
                              size={12}
                              tint={c().status === "passed" ? colors.up : c().status === "failed" ? colors.danger : colors.pending}
                            />
                            <Text style={{ flex: 1, fontSize: 12.5, color: c().status === "failed" ? colors.text : colors.muted, numberOfLines: 1 }}>{c().name}</Text>
                            <Text style={{ fontSize: 11.5, color: colors.faint }}>{c().status}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>

                <If when={hasPrivateContent()}>
                  <Text style={{ fontSize: 12, color: colors.faint, paddingHorizontal: 4 }}>
                    {L("Internal review notes stay private in Noop and are never posted to GitHub.", "内部 Review 报告仅在 Noop 内可见，不会对外发布到 GitHub。")}
                  </Text>
                </If>
              </View>

              {/* Concise Timeline ("How we got here" / "经过") */}
              <If when={(pr().story?.length ?? 0) > 0}>
                <View style={{ gap: 10, paddingTop: 4 }}>
                  <Text role="header" style={{ fontSize: 13.5, fontWeight: "600", color: colors.text }}>
                    {L("How we got here", "经过")}
                  </Text>
                  <View style={{ gap: 10 }}>
                    <Each of={pr().story!} key={(s, i) => `${s.at}-${s.taskId ?? i}`}>
                      {(s) => (
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
                          <Text style={{ width: 50, fontSize: 12, lineHeight: 20, color: colors.faint, fontVariant: ["tabular-nums"] }}>
                            {s().at.length > 10 ? agoShort(s().at) : s().at}
                          </Text>
                          <View style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1.5, borderColor: s().kind === "override" ? colors.warn : colors.faint, marginTop: 7, flexShrink: 0 }} />
                          <Text style={{ flex: 1, minWidth: 0, fontSize: 13.5, lineHeight: 20, color: colors.muted }}>
                            {cleanProse(s().text)}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </If>
            </View>
          </If>

          {/* Live feedback banner */}
          <If when={feedback() || runningOp() || (lastOp()?.state === "error")}>
            <View
              style={{
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: 10,
                borderCurve: "continuous",
                backgroundColor: feedback()?.tone === "danger" || lastOp()?.state === "error" ? tints.danger : feedback()?.tone === "success" ? tints.up : tints.info,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <If when={!!runningOp()}><Spinner size={13} tint={colors.info} /></If>
              <Text style={{ flex: 1, fontSize: 13, color: feedback()?.tone === "danger" || lastOp()?.state === "error" ? colors.danger : feedback()?.tone === "success" ? colors.up : colors.text }}>
                {runningOp()?.message ?? feedback()?.text ?? lastOp()?.message ?? ""}
              </Text>
            </View>
          </If>
          </View>
        </Scroll>

        {/* Floating Noop Adaptive Liquid Glass Composer (identical feel to Main Chat & TaskDetail) */}
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            paddingHorizontal: colPadX(),
            paddingBottom: touch ? 12 : 16,
            paddingTop: 6,
            pointerEvents: "box-none",
          }}
        >
          <View
            testID="pr-composer"
            style={{
              maxWidth: colMaxWidth(),
              width: "100%",
              alignSelf: "center",
              flexDirection: "row",
              alignItems: "flex-end",
              gap: 8,
              paddingLeft: 16,
              paddingRight: 7,
              paddingVertical: 6,
              ...composerGlass(composerFocused()),
            }}
          >
            <BaseInput
              testID="pr-composer-input"
              autoComplete="off"
              multiline
              value={composerText()}
              onFocus={() => composerFocused.set(true)}
              onBlur={() => composerFocused.set(false)}
              onChange={({ value }) => composerText.set(value)}
              submitBehavior={touch ? "newline" : "submit"}
              onSubmit={() => void sendComposer(pr())}
              placeholder={
                pr().activeTask
                  ? L(`Follow up in ${pr().activeTask!.id}…`, `在 ${pr().activeTask!.id} 中继续说…`)
                  : L(`Message Agent about #${pr().number}…`, `针对 #${pr().number} 指示 Agent…`)
              }
              class="placeholder:text-faint"
              style={{
                flex: 1,
                minHeight: 32,
                maxHeight: 128,
                paddingHorizontal: 0,
                paddingVertical: 6,
                fontSize: 14.5,
                lineHeight: 20,
                color: colors.text,
                borderWidth: 0,
                backgroundColor: "transparent",
              }}
            />
            <IconButton
              testID="pr-composer-send"
              variant="primary"
              icon="arrow-up"
              size="sm"
              label={L("Send to Agent", "发送给 Agent")}
              disabled={!composerText().trim() || composerSending()}
              onPress={() => void sendComposer(pr())}
            />
          </View>
        </View>

        {/* GitHub-style Confirm Merge Dialog */}
        <Dialog
          open={mergeConfirmOpen()}
          animation="fade"
          backdropClass="bg-scrim"
          onOpenChange={({ open }) => !open && mergeConfirmOpen.set(false)}
          style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
        >
          <View
            testID="pr-merge-confirm"
            style={{
              width: "100%",
              maxWidth: 560,
              borderRadius: 16,
              borderCurve: "continuous",
              backgroundColor: colors.popover,
              overflow: "hidden",
              boxShadow: isDark()
                ? "0 20px 56px rgba(0,0,0,0.58), 0 0 0 0.5px rgba(255,255,255,0.10)"
                : "0 18px 48px rgba(15,23,42,0.16), 0 0 0 0.5px rgba(15,23,42,0.08)",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 10, height: 48, borderBottomWidth: 0.5, borderBottomColor: colors.line }}>
              <Text role="header" style={{ flex: 1, fontSize: 15, fontWeight: "600", color: colors.text }}>
                {L("Confirm merge", "确认合并")}
              </Text>
              <IconButton icon="close" size="sm" label={L("Close", "关闭")} onPress={() => mergeConfirmOpen.set(false)} />
            </View>
            <View style={{ padding: 20, gap: 16 }}>
              <If when={!ready()}>
                <View
                  testID="pr-merge-bypass-warn"
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    backgroundColor: tints.warn,
                  }}
                >
                  <View style={{ marginTop: 1.5 }}><Icon name="alert-triangle" size={14} tint={colors.warn} /></View>
                  <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, color: colors.text }}>
                    {pr().reviewStatus === "changes_requested"
                      ? L("This PR currently has Request Changes. Confirm to bypass review and merge anyway.", "该 PR 当前为 Request Changes 状态，确认跳过评审直接合并。")
                      : L("This PR has not been approved yet. Confirm to bypass review and merge anyway.", "该 PR 尚未通过 Approved 评审，确认跳过评审直接合并。")}
                  </Text>
                </View>
              </If>
              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>
                  {L("Commit message", "提交标题")}
                </Text>
                <View
                  style={{
                    borderRadius: 10,
                    borderCurve: "continuous",
                    backgroundColor: isDark() ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)",
                    paddingHorizontal: 12,
                    height: 36,
                    justifyContent: "center",
                  }}
                >
                  <BaseInput
                    testID="pr-merge-subject-input"
                    value={mergeSubjectDraft()}
                    placeholder={pr().title}
                    autoCorrect={false}
                    class="placeholder:text-faint"
                    onChange={({ value }) => mergeSubjectDraft.set(value)}
                    style={{
                      height: 36,
                      paddingHorizontal: 0,
                      paddingVertical: 0,
                      borderWidth: 0,
                      backgroundColor: "transparent",
                      color: colors.text,
                      fontSize: 13.5,
                    }}
                  />
                </View>
              </View>

              <If when={mergeMethod() !== "rebase"}>
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>
                    {L("Extended description", "详细说明")}
                  </Text>
                  <View
                    style={{
                      borderRadius: 10,
                      borderCurve: "continuous",
                      backgroundColor: isDark() ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)",
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                    }}
                  >
                    <BaseInput
                      testID="pr-merge-body-input"
                      multiline
                      value={mergeBodyDraft()}
                      placeholder={L("Add an optional extended description…", "可选的提交详细说明…")}
                      class="placeholder:text-faint"
                      onChange={({ value }) => mergeBodyDraft.set(value)}
                      style={{
                        minHeight: 112,
                        maxHeight: 200,
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                        borderWidth: 0,
                        backgroundColor: "transparent",
                        color: colors.text,
                        fontSize: 13.5,
                        lineHeight: 20,
                      }}
                    />
                  </View>
                </View>
              </If>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
                <Button
                  testID="pr-merge-confirm-btn"
                  pill
                  variant={ready() ? "success" : "danger"}
                  label={
                    !ready()
                      ? (mergeMethod() === "squash"
                        ? L("Bypass & squash merge", "跳过评审并 Squash 合并")
                        : mergeMethod() === "rebase"
                          ? L("Bypass & rebase merge", "跳过评审并 Rebase 合并")
                          : L("Bypass & merge", "跳过评审并合并"))
                      : (mergeMethod() === "squash"
                        ? L("Confirm squash and merge", "确认 Squash 合并")
                        : mergeMethod() === "rebase"
                          ? L("Confirm rebase and merge", "确认 Rebase 合并")
                          : L("Confirm merge", "确认合并"))
                  }
                  loading={busyOp() === "merge"}
                  disabled={!mergeSubjectDraft().trim() || !!busyOp()}
                  onPress={() => void runMerge(pr(), { subject: mergeSubjectDraft(), body: mergeBodyDraft() })}
                />
                <Button variant="secondary" pill label={L("Cancel", "取消")} onPress={() => mergeConfirmOpen.set(false)} />
              </View>
            </View>
          </View>
        </Dialog>

        {/* Clean Borderless Edit PR Title Dialog */}
        <Dialog
          open={editTitleOpen()}
          animation="fade"
          backdropClass="bg-scrim"
          onOpenChange={({ open }) => !open && editTitleOpen.set(false)}
          style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
        >
          <View
            testID="pr-edit-title-dialog"
            style={{
              width: "100%",
              maxWidth: 480,
              padding: 20,
              gap: 14,
              borderRadius: 16,
              borderCurve: "continuous",
              backgroundColor: colors.popover,
              boxShadow: isDark()
                ? "0 20px 56px rgba(0,0,0,0.58), 0 0 0 0.5px rgba(255,255,255,0.10)"
                : "0 18px 48px rgba(15,23,42,0.16), 0 0 0 0.5px rgba(15,23,42,0.08)",
            }}
          >
            <Text role="header" style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>
              {L(`Edit title · #${pr().number}`, `修改标题 · #${pr().number}`)}
            </Text>
            <View
              style={{
                borderRadius: 10,
                borderCurve: "continuous",
                backgroundColor: isDark() ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)",
                paddingHorizontal: 12,
                paddingVertical: 10,
              }}
            >
              <BaseInput
                testID="pr-edit-title-input"
                multiline
                value={editTitleDraft()}
                autoCorrect={false}
                class="placeholder:text-faint"
                onChange={({ value }) => editTitleDraft.set(value)}
                onSubmit={() => void submitEditTitle(pr())}
                placeholder={L("Pull request title…", "输入 PR 标题…")}
                style={{
                  minHeight: 54,
                  maxHeight: 120,
                  paddingHorizontal: 0,
                  paddingVertical: 0,
                  borderWidth: 0,
                  backgroundColor: "transparent",
                  color: colors.text,
                  fontSize: 13.5,
                  lineHeight: 20,
                }}
              />
            </View>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Button variant="ghost" pill label={L("Cancel", "取消")} onPress={() => editTitleOpen.set(false)} />
              <Button
                testID="pr-edit-title-save"
                pill
                variant="primary"
                label={L("Save", "保存")}
                loading={busyOp() === "title"}
                disabled={!editTitleDraft().trim() || !!busyOp()}
                onPress={() => void submitEditTitle(pr())}
              />
            </View>
          </View>
        </Dialog>

        {/* Owner Override Dialog (centered over scrim) */}
        <Dialog
          open={overrideOpen()}
          animation="fade"
          backdropClass="bg-scrim"
          onOpenChange={({ open }) => !open && overrideOpen.set(false)}
          style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
        >
          <View style={{ width: "100%", maxWidth: 440, borderRadius: 16, borderCurve: "continuous", backgroundColor: colors.popover, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
            <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 10, height: 50, borderBottomWidth: 0.5, borderBottomColor: colors.line }}>
              <Text role="header" style={{ flex: 1, fontSize: 15, fontWeight: "600", color: colors.text }}>
                {L(`Override review · #${pr().number}`, `改判评审状态 · #${pr().number}`)}
              </Text>
              <IconButton icon="close" size="sm" label={L("Close", "关闭")} onPress={() => overrideOpen.set(false)} />
            </View>
            <View style={{ padding: 20, gap: 14 }}>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button
                  grow
                  pill
                  variant={overrideTarget() === "changes_requested" ? "danger" : "secondary"}
                  label="Request Changes"
                  onPress={() => overrideTarget.set("changes_requested")}
                />
                <Button
                  grow
                  pill
                  variant={overrideTarget() === "approved" ? "success" : "secondary"}
                  label="Approved"
                  onPress={() => overrideTarget.set("approved")}
                />
              </View>
              <Input
                testID="pr-override-reason"
                value={overrideReason()}
                onChange={overrideReason.set}
                placeholder={L("Reason (e.g. perf regression, API needs simplification)…", "原因（如：性能回退、Public API 需简化）…")}
              />
              <If when={overrideTarget() === "changes_requested"}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <Text style={{ flex: 1, fontSize: 13, color: colors.muted }}>
                    {L("Also ask an agent to fix this", "同时派 Agent 按此原因跟进修改")}
                  </Text>
                  <Switch
                    checked={overrideDispatch()}
                    onChange={overrideDispatch.set}
                    label={L("Dispatch agent to fix", "同时派 Agent 跟进修改")}
                  />
                </View>
              </If>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <Button variant="ghost" pill label={L("Cancel", "取消")} onPress={() => overrideOpen.set(false)} />
                <Button
                  testID="pr-override-confirm"
                  pill
                  variant={overrideTarget() === "approved" ? "success" : "primary"}
                  label={L("Apply", "确认改判")}
                  onPress={() => void submitOverride(pr())}
                />
              </View>
            </View>
          </View>
        </Dialog>
      </View>
    );
  };

  const emptyDetail = () => (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 36, gap: 10 }}>
      <Icon name="git-pr" size={28} tint={colors.faint} />
      <Text style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>{L("Pick a Pull Request", "选择一条 Pull Request")}</Text>
      <Text style={{ fontSize: 13.5, color: colors.muted, textAlign: "center", maxWidth: 320, lineHeight: 20 }}>
        {L("Approved PRs sit at the top so you can review internal notes and merge in one click.", "已通过评审的 PR 排在最前面，点开即可浏览内部结论并一键合并。")}
      </Text>
    </View>
  );

  // Desktop wide: side-by-side list + decision detail (or zoomed full-width detail). Mobile/narrow: list OR detail.
  return (
    <View testID="prs-page" style={{ flex: 1, flexDirection: "row", minWidth: 0 }}>
      <If when={(!props.wide && !current()) || (props.wide && !detailZoomed())}>{listColumn()}</If>
      <If when={props.wide || !!current()}>
        <If when={!!current()} else={emptyDetail()}>
          <Each of={current() ? [current()!] : []} key={(p) => p.id}>
            {(p) => detailPane(p)}
          </Each>
        </If>
      </If>
    </View>
  );
}
