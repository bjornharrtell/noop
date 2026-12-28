// noop chat client: one TSX app for the web (served by the hub), macOS, Linux and phones.
// Design: the NSH gallery's (~/work/nsh/examples/gallery): its theme tokens (theme.json is the
// gallery's), its shared UI layer (nsh-gallery-ui: palette, icons, tooltips, scroll bars), its
// sidebar + toolbar layout; sized up for reading a chat all day (16 pt text, 40 pt controls).
import { composerBeam } from "./src/ui/composer-beam";
import { L, lang, LANG_KEY, LANGS } from "./src/state/i18n";

/** A sender's name in the current language (agents localized, others without the @host). */
const displayName = (from: string): string => agentDisplayName(from, lang() === "zh");
import {
  cleanup,
  createAnimatedValue,
  createMotion,
  colorScheme,
  computed,
  effect,
  host,
  Image,
  Overlay,
  Shader,
  keymap,
  lifecycle,
  locale,
  LayoutAnimation,
  List,
  type ListRef,
  mount,
  platform,
  reduceMotion,
  safeArea,
  Scroll,
  type Signal,
  setColorScheme,
  signal,
  Storage,
  Text,
  untracked,
  Video,
  AudioPlayer,
  View,
  windowSize, token, openUrl, keyboardFrame, Keyboard, Picker, Clipboard, Notifications } from "nsh";
import { Speech } from "nsh-extra";
import fs from "fs/promises";
import type { InputRef, InputStyle, JSX, ScrollRef, ViewStyle } from "nsh";
import type { SpeechSession } from "nsh-extra";
import { AlertDialog, Popover, Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, Toast, ToastStack, Button as BaseButton, ContextMenu, Dialog, Menu, MenuItem, Submenu, Input, NavPage, NavStack, NumberInput, Radio, RadioGroup, Scrollbar, Sheet, TextView, createNavStack, type MarkdownExtension, type TextViewBlock, type TextViewClasses, type TextViewCustomNode, type TextViewInline } from "nsh/base";
// MenuButton through the namespace: runtimes before NSH's native iOS controls (longbridge/nsh#1736) lack the export, and
// a missing named import would fail to link. Without it iOS keeps the drawn menu.
import * as nshBase from "nsh/base";
import { FileDialog, isAvailable as hasWindow, titleBar, currentWindow, Window, type WindowRef } from "nsh/desktop";
import { checkForPackage, checkForUpdate, downloadPackage, downloadUpdate, installAndRestart, restartToPackage, runningPackage } from "nsh/updater";
// shellInfo through the namespace: runtimes older than it lack the export, and a missing named import would fail to link
import * as nshUpdater from "nsh/updater";
import { CLIENT_VERSION } from "./src/state/version";
import { chatScreen, nsmetry } from "./src/state/analytics";
import { useNsMetry, useScreenTracking } from "nsmetry";

/** One row of the system menu `MenuButton` shows: an action, a submenu (`items`) or an inline group (`inline`). */
type MenuButtonItem = { id: string; label: string; icon?: string; disabled?: boolean; checked?: boolean; inline?: boolean; items?: MenuButtonItem[] };
type MenuButtonProps = { testID?: string; accessibilityLabel?: string; title?: string; items: MenuButtonItem[]; onSelect: (event: { id: string }) => void; style?: ViewStyle; children?: JSX.Element };
const MenuButton = (nshBase as { MenuButton?: (props: MenuButtonProps) => JSX.Element }).MenuButton;
import { createSettingsToast, SettingsToast } from "./src/settings/settings-toast";
import { agentDisplayName, avatarOf } from "./src/state/avatars";
import { badgeCount } from "./src/state/badge";
import { attachmentName, docTitle, isDoc, isImage, recentDocs } from "./src/state/files";
import logoDark from "./assets/logo/logo-dark.png";
import logoLight from "./assets/logo/logo-light.png";
import { parseHubMarkdown, wideTables } from "./src/state/markdown";
import { messageTags, taskTagId } from "./src/state/message-tags";
import { type Channel, channelDigest, sortChannels } from "./src/state/channels";
import { isRead, markRead, unreadEvents, toggleMessageRead, type MessageReadState as ReadState } from "./src/state/read";
import { keepMainWindow, setupTray, type TrayChat } from "./src/state/tray";
import { setupAppMenu, type MenuChat } from "./src/state/app-menu";
import { createTimelineWindow } from "./src/state/timeline";
import { ShellUpdate } from "./src/overlays/shell-update";
import { CHECK_EVERY_MS, createUpdates, shellLine, type ShellInfo, type ShellUpdateState, type UpdateState } from "./src/state/update";
import { PrsPage } from "./src/prs/PrsPage";
import { prCounts, type PrSnapshot } from "./src/state/prs";
import {
  alpha,
  clearGlassPill,
  colors,
  focusRing,
  fieldFocus,
  hovered,
  Icon,
  type IconName,
  isDark,
  paneGlassEdge,
  radius,
  scrollbarTheme,
  selectedGlass,
  Spinner,
  toastGlassSurface,
  tints,
  Tooltip,
  Badge,
  Button,
  composerGlass,
  corner,
  controlFont,
  seeThrough,
  edge,
  fill,
  menuGlass,
  iosGlass,
  Count,
  glass,
  IconButton,
  Indicator,
  TaskMark,
  type IndicatorStatus,
  Input as TextField,
  SearchField,
  Kbd,
  Separator,
  size,
  statusColor,
  Switch,
  touch,
  MenuRow,
  MenuLabel,
  menuRow,
  MenuSep,
  MenuPanel,
  PopIn,
  popupSurface,
  menuBox,
  menuEnter,
  menuPopup,
  menuRowHover,
  SidebarRow,
  SettingsGroup,
  cardEdge,
  SettingsItem,
  SettingsRow,
  SettingsNavPill,
  SettingsChoices,
  SettingsTile,
  sidebarBevel,
  type TileColor,
  NumberField,
  CodeField,
  PageHeader,
  pageContent,
  font,
  leading,
  Segmented,
  tileColors,
} from "./src/ui";
import {
  answeredIds,
  answerOf,
  withdrawalOf,
  choiceLabel,
  choicesOf,
  dayLabel,
  dayKey,
  groupByDay,
  dayRangeLabel,
  greeting,
  type HubEvent,
  initials,
  isAsk,
  isHub,
  isVideo,
  isAudio,
  loadOf,
  mediaUrl,
  merge,
  normalizeUrl,
  osOf,
  recommended,
  type Attachment,
  attachProblem,
  ATTACH_MAX_BYTES,
  textDocName,
  ATTACH_MAX_COUNT,
  insertText,
  pasteAsFile,
  filePath,
  imageType,
  rows,
  type Status,
  TAGS,
  timeOf,
  dateTimeOf,
  waiting,
  wsUrl,
  autonomyLabel,
  cliKey,
  cliLabel,
  intervalsWith,
  activityLine,
  everyLabel,
  patches,
  slackChannels,
  settingsShown,
  slackSignature,
  slackCreateUrl,
  type SlackCheck,
  type SlackCheckItem,
  type SlackView,
  type DiscordView,
  discordInviteUrl,
  discordSignature,
  toggleDiscordChannel,
  MEDIA_DAYS,
  mediaDaysOf,
  type SettingsView,
  NOTIFY_KINDS,
  type NotifyKind,
  type NotifyPrefs,
  notifyPrefsOf,
  notifyPatch,
  QUIET_PRESETS,
  quietKey,
  type Row,
  type DataFile,
  type RuleGroup,
  RULE_PREFIXES,
  groupRules,
  stripFrontMatter,
  type HostInfo,
  type Command,
  type CommandItem,
  commandItems,
  savedCommands,
  BUILTIN_COMMANDS,
  slashQuery,
  needsLabel,
  updateLine,
  updateSummary,
  requestLine,
  type FleetRequest,
  type UpdateLine,
  isQueued,
  taskConversation,
  sentAt,
  type TaskInfo,
} from "./src/state/hub";
import { notificationFor, type NotifyRules } from "./src/state/notify";
import { type McpServer, mcpServers, mcpProblem, mcpVars, formatPairs, parsePairs, splitCommand, joinCommand } from "./src/state/mcp-servers";
import { DEMO_CODE, DEMO_EMAIL, DEMO_TOKEN, DEMO_TOTP, DEMO_URL, hubFetch, isDemo, openSocket, type Socket } from "./src/state/demo";
// Email sign-in code length (backend/cloud/src/index.ts CODE_LEN): letters and digits, case-insensitive.
const CODE_LEN = 8;

type Config = { url: string; token: string };
/** `token` holds the login session (sent as `Bearer`, and `?token=` on the WebSocket and media URLs). */
const KEYS = { url: "hub.url", token: "hub.token", email: "hub.email", theme: "hub.theme", seen: "hub.lastSeen", notifyOff: "hub.notifyOff", draft: "hub.draft", channelsOpen: "hub.channelsOpen" };
/** iOS and Android draw the pages' headers (title, back, swipe back); the desktops and the web show the app's. */
const systemHeader = platform.os === "ios" || platform.os === "android";
const MONO = "monospace";


// ---------------------------------------------------------------- settings & connection

type Page = { origin?: string; theme?: string | null; ref?: string | null };

/** A function of the page's host (host.js on the web: push, badge, ...); null where there is none or it failed. */
async function hostCall<T>(name: string, args?: Record<string, unknown>): Promise<T | null> {
  try {
    if (!host.available()) return null;
    return ((await host.call(name, args ?? {})) ?? null) as T | null;
  } catch {
    return null;
  }
}

/** Where the app was served from on the web (nsh.json `web.host`); nothing elsewhere. */
async function pageInfo(): Promise<Page> {
  try {
    if (!host.available()) return {};
    return ((await host.call("page")) ?? {}) as Page;
  } catch {
    return {};
  }
}

type Boot = { config: Config | null; suggested: string; served: boolean; email: string; ref: string | null };

async function loadConfig(): Promise<Boot> {
  const page = await pageInfo();
  if (page.theme === "light" || page.theme === "dark") setColorScheme(page.theme);
  else {
    const saved = await Storage.getItem(KEYS.theme);
    if (saved === "light" || saved === "dark") { setColorScheme(saved); themePref.set(saved); }
  }
  const saved = await Storage.getItem(LANG_KEY);
  if (saved === "en" || saved === "zh") lang.set(saved);
  revealed.set((await Storage.getItem(PRIVATE_KEY)) === "1");
  let url = (await Storage.getItem(KEYS.url)) ?? "";
  const token = (await Storage.getItem(KEYS.token)) ?? "";
  if (!url && page.origin) url = page.origin;
  const suggested = url || page.origin || "";
  const email = (await Storage.getItem(KEYS.email)) ?? "";
  return { config: url && token ? { url: normalizeUrl(url), token } : null, suggested, served: !!page.origin, email, ref: page.ref ?? null };
}

/** Where the real session waits while the owner looks around the demo, so one tap brings it back. */
const REAL = { url: "hub.real.url", token: "hub.real.token", email: "hub.real.email" };
/** Whether a real session is currently parked while viewing Demo (reactive so Settings labels stay accurate). */
const parkedRealUrl = signal<string | null>(null);
/** When toggling Demo from inside Settings, reopen Settings on the same tab right after the hub swaps. */
let reopenSettingsTab: SettingsTab | null = null;
/** Set by App: swaps the connected hub without going through the login screen. */
let switchHub: (c: Config) => void = () => {};
/** Signed in: park the real session and open the on-device demo. In the demo: restore the parked session (or sign in). */
async function toggleDemo(cur: Config, opts?: { keepSettingsTab?: SettingsTab; onNeedLogin?: () => void }) {
  if (isDemo(cur.url)) {
    const url = await Storage.getItem(REAL.url);
    const token = await Storage.getItem(REAL.token);
    const savedEmail = await Storage.getItem(REAL.email);
    if (!url || !token) {
      opts?.onNeedLogin?.();
      return;
    }
    await Storage.removeItem(REAL.url);
    await Storage.removeItem(REAL.token);
    await Storage.removeItem(REAL.email);
    parkedRealUrl.set(null);
    await Storage.setItem(KEYS.url, url);
    await Storage.setItem(KEYS.token, token);
    if (savedEmail) await Storage.setItem(KEYS.email, savedEmail);
    reopenSettingsTab = opts?.keepSettingsTab ?? null;
    switchHub({ url, token });
  } else {
    const savedEmail = await Storage.getItem(KEYS.email);
    await Storage.setItem(REAL.url, cur.url);
    await Storage.setItem(REAL.token, cur.token);
    if (savedEmail) await Storage.setItem(REAL.email, savedEmail);
    parkedRealUrl.set(cur.url);
    await Storage.setItem(KEYS.url, DEMO_URL);
    await Storage.setItem(KEYS.token, DEMO_TOKEN);
    reopenSettingsTab = opts?.keepSettingsTab ?? null;
    switchHub({ url: DEMO_URL, token: DEMO_TOKEN });
  }
}
const demoLabel = (cur: Config) =>
  isDemo(cur.url)
    ? (parkedRealUrl() ? L("Back to my hub", "切回正式账号") : L("Sign in to live account", "登录正式账号"))
    : L("Switch to Demo", "切换到 Demo");

type Conn = "connecting" | "live" | "offline" | "unauthorized" | "blocked";
/** The Worker's IP allow-list (HUB_ALLOW_IPS) turned this device away; `ip` is its address as the Worker saw it. */
const ipBlocked = (status: number, data: unknown): string | null =>
  status === 403 && (data as { error?: unknown })?.error === "ip_blocked" ? String((data as { ip?: unknown }).ip ?? "?") : null;

/** Failed reconnects in a row before the owner hears about it; anything shorter recovers silently. */
const OFFLINE_AFTER = 5;
/** Heartbeat: a socket can die silently (sleep, network switch, idle NAT timeout) and never fire `close`, leaving the
 * chat "live" but frozen. Ping on this interval; no frame back within STALE_AFTER means the socket is dead. */
const PING_EVERY = 25_000;
const STALE_AFTER = 60_000;

function createHub(cfg: Config) {
  const events = signal<HubEvent[]>([]);
  const status = signal<Status | null>(null);
  const prs = signal<PrSnapshot>({ items: [], repos: [], updatedAt: "", ops: [] });
  const conn = signal<Conn>("connecting");
  const blockedIp = signal("");
  const loaded = signal(false);
  const headers = { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" };
  const prsCacheKey = `hub.prs.cache:${cfg.url}`;
  let disposed = false;
  let socket: Socket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let prsRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  const detailInflight = new Set<string>();
  const optimisticMerged = new Map<string, number>();
  let failures = 0;
  let lastFrame = 0;

  function applyPrs(next: PrSnapshot) {
    if (prsRefreshTimer) { clearTimeout(prsRefreshTimer); prsRefreshTimer = undefined; }
    const nowMs = Date.now();
    // Reconcile optimistic merges: if primary reported an error for a merge op, restore the PR; if primary removed it, clear guard.
    for (const [id, at] of [...optimisticMerged]) {
      const failed = (next.ops ?? []).some((o) => o.prId === id && o.kind === "merge" && o.state === "error" && (Date.parse(o.at) || 0) >= at - 5_000);
      const gone = !next.items.some((x) => x.id === id);
      if (failed || gone || nowMs - at > 45_000) optimisticMerged.delete(id);
    }
    const filtered: PrSnapshot = optimisticMerged.size
      ? { ...next, items: next.items.filter((x) => !optimisticMerged.has(x.id)) }
      : next;
    prs.set(filtered);
    if (!isDemo(cfg.url)) {
      try {
        void Storage.setItem(prsCacheKey, JSON.stringify({ ...filtered, refreshing: false }));
      } catch {
        /* ignore quota / storage errors */
      }
    }
  }

  function removePrOptimistic(prId: string) {
    optimisticMerged.set(prId, Date.now());
    const cur = untracked(prs);
    applyPrs({ ...cur, items: cur.items.filter((x) => x.id !== prId) });
  }

  function patchPrOptimistic(prId: string, patch: Partial<PrSnapshot["items"][number]>) {
    const cur = untracked(prs);
    applyPrs({ ...cur, items: cur.items.map((x) => (x.id === prId ? { ...x, ...patch } : x)) });
  }

  // Local-first offline cache: hydrate immediately on startup before the network answers
  if (!isDemo(cfg.url)) {
    void Storage.getItem(prsCacheKey).then((raw) => {
      if (disposed || !raw) return;
      try {
        const cached = JSON.parse(raw) as PrSnapshot;
        if (Array.isArray(cached.items) && !untracked(prs).updatedAt) {
          prs.set({ ...cached, refreshing: false });
        }
      } catch {
        /* corrupt cache */
      }
    }).catch(() => {});
  }

  const last = () => {
    const evs = untracked(events);
    return evs.length ? evs[evs.length - 1].ts : "";
  };

  async function loadFeed() {
    const since = last();
    try {
      const r = await hubFetch(`${cfg.url}/api/feed${since ? `?since=${encodeURIComponent(since)}` : ""}`, { headers });
      if (r.status === 401) return conn.set("unauthorized");
      const body = (await r.json()) as { events: HubEvent[] };
      const ip = ipBlocked(r.status, body);
      if (ip) { blockedIp.set(ip); return conn.set("blocked"); } // retried with the socket: the device may change networks
      if (untracked(conn) === "blocked") conn.set("connecting");
      events.update((evs) => merge(evs, body.events));
    } catch {
      /* the socket's retries decide when this counts as offline */
    } finally {
      loaded.set(true);
    }
  }

  async function loadStatus() {
    try {
      const r = await hubFetch(`${cfg.url}/api/status`, { headers });
      if (r.ok) status.set((await r.json()) as Status);
    } catch {
      /* the feed reports the connection */
    }
  }

  async function loadPrs() {
    try {
      const r = await hubFetch(`${cfg.url}/api/prs`, { headers });
      if (r.ok) {
        const snap = (await r.json()) as PrSnapshot;
        // Don't clobber a populated local-first cache with an empty cold-start Worker snapshot
        if (snap.updatedAt || !untracked(prs).items.length) applyPrs(snap);
      } else if (r.status === 404) {
        prs.update((p) => ({
          ...p,
          refreshing: false,
          error: L(
            "This hub doesn't support Pull Requests yet. Deploy the updated Worker & restart the primary host.",
            "当前连接的服务端尚未支持 Pull Requests 接口，请部署新版云端 Worker 并更新主机服务。",
          ),
        }));
      }
    } catch {
      /* offline: keep local-first cached snapshot intact */
    }
  }

  async function refreshPrs(force = false, repo?: string) {
    if (prsRefreshTimer) clearTimeout(prsRefreshTimer);
    prs.update((p) => ({ ...p, refreshing: true, error: undefined }));
    // Safety valve: never leave the UI stuck on a spinner if primary is offline or throttled
    prsRefreshTimer = setTimeout(() => {
      prsRefreshTimer = undefined;
      if (!disposed) prs.update((p) => (p.refreshing ? { ...p, refreshing: false } : p));
    }, 20_000);
    try {
      const r = await hubFetch(`${cfg.url}/api/prs/refresh`, {
        method: "POST",
        headers,
        body: JSON.stringify({ force, ...(repo ? { repo } : {}) }),
      });
      if (r.ok) {
        const data = (await r.json()) as PrSnapshot & { queued?: boolean };
        if (Array.isArray(data.items)) applyPrs(data);
        else if (!data.queued) await loadPrs();
      } else if (r.status === 404) {
        if (prsRefreshTimer) { clearTimeout(prsRefreshTimer); prsRefreshTimer = undefined; }
        prs.update((p) => ({
          ...p,
          refreshing: false,
          error: L(
            "This hub doesn't support Pull Requests yet. Deploy the updated Worker & restart the primary host.",
            "当前连接的服务端尚未支持 Pull Requests 接口，请部署新版云端 Worker 并更新主机服务。",
          ),
        }));
      } else {
        if (prsRefreshTimer) { clearTimeout(prsRefreshTimer); prsRefreshTimer = undefined; }
        const body = (await r.json().catch(() => ({}))) as { error?: string };
        prs.update((p) => ({ ...p, refreshing: false, error: body.error || `HTTP ${r.status}` }));
      }
    } catch (e) {
      if (prsRefreshTimer) { clearTimeout(prsRefreshTimer); prsRefreshTimer = undefined; }
      prs.update((p) => ({ ...p, refreshing: false, error: e instanceof Error ? e.message : String(e) }));
    }
  }

  async function loadPrDetail(repo: string, number: number) {
    const key = `${repo.toLowerCase()}#${number}`;
    if (detailInflight.has(key)) return;
    detailInflight.add(key);
    try {
      const r = await hubFetch(`${cfg.url}/api/prs/detail`, {
        method: "POST",
        headers,
        body: JSON.stringify({ repo, number }),
      });
      if (r.ok) {
        const data = (await r.json()) as { item?: PrSnapshot["items"][number] };
        if (data.item) {
          const cur = untracked(prs);
          const next: PrSnapshot = {
            ...cur,
            items: cur.items.map((x) => (x.id === data.item!.id ? data.item! : x)),
          };
          applyPrs(next);
        }
      }
    } catch {
      /* offline or unsupported hub — gracefully degrade to Tier-1 data */
    } finally {
      setTimeout(() => detailInflight.delete(key), 15_000);
    }
  }

  function setPrRepos(repos: string[]) {
    const clean = [...new Set(repos.map((r) => r.trim().toLowerCase()).filter(Boolean))];
    const allowed = new Set(clean);
    const cur = untracked(prs);
    const nextUpdatedAt: Record<string, string> = {};
    for (const [k, v] of Object.entries(cur.repoUpdatedAt ?? {})) {
      if (allowed.has(k)) nextUpdatedAt[k] = v;
    }
    applyPrs({
      ...cur,
      repos: clean,
      items: cur.items.filter((x) => allowed.has(x.repo.toLowerCase())),
      repoUpdatedAt: nextUpdatedAt,
    });
  }

  function stream() {
    if (disposed || untracked(conn) === "unauthorized") return;
    const ws = openSocket(wsUrl(cfg.url, cfg.token));
    socket = ws;
    ws.onopen = () => {
      failures = 0;
      lastFrame = Date.now();
      conn.set("live");
      loadStatus(); // whatever changed while disconnected; from here on the hub pushes it
      loadPrs();
    };
    ws.onmessage = (m: { data: unknown }) => {
      if (ws === socket) lastFrame = Date.now();
      if (m.data === "pong") return;
      try {
        const d = JSON.parse(String(m.data)) as HubEvent & { $status?: Status; $prs?: PrSnapshot };
        if (d.$status) status.set(d.$status);
        else if (d.$prs) applyPrs(d.$prs);
        else events.update((evs) => merge(evs, [d]));
      } catch {
        /* not JSON */
      }
    };
    ws.onclose = () => {
      if (disposed || ws !== socket) return; // a socket replaced by `revive` already reconnected
      socket = null;
      if (++failures >= OFFLINE_AFTER && untracked(conn) !== "unauthorized" && untracked(conn) !== "blocked") conn.set("offline");
      clearTimeout(retry);
      retry = setTimeout(async () => {
        await loadFeed();
        stream();
      }, 3000);
    };
  }

  /** Uploads one image the owner attaches; resolves with its media path ("/media/…"). */
  async function upload(a: Attachment): Promise<string> {
    const fd = new FormData();
    fd.append("file", a.file, a.name);
    const r = await hubFetch(`${cfg.url}/api/uploads`, { method: "POST", headers: { Authorization: headers.Authorization }, body: fd });
    if (r.status === 401) conn.set("unauthorized");
    if (!r.ok) throw new Error(L(`Image upload failed (${r.status})`, `图片上传失败（${r.status}）`));
    return ((await r.json()) as { url: string }).url;
  }

  async function send(text: string, replyTo: string | null, files: Attachment[] = [], thread = false, clientId?: string, channel?: string) {
    const attachments: string[] = [];
    for (const f of files) attachments.push(await upload(f));
    const r = await hubFetch(`${cfg.url}/api/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text, ...(clientId ? { client_id: clientId } : {}), ...(replyTo ? { reply_to: replyTo } : {}), ...(attachments.length ? { attachments } : {}), ...(thread ? { thread } : {}), ...(channel ? { channel } : {}) }),
    });
    if (r.status === 401) conn.set("unauthorized");
    if (!r.ok) throw new Error(L(`Send failed (${r.status})`, `发送失败（${r.status}）`));
    const ev = (await r.json()) as HubEvent;
    if (ev?.id) events.update((evs) => merge(evs, [ev]));
    return ev?.id;
  }

  async function settings(patch?: Record<string, unknown>): Promise<SettingsView> {
    const r = await hubFetch(`${cfg.url}/api/settings`, patch ? { method: "PUT", headers, body: JSON.stringify(patch) } : { headers });
    if (r.status === 401) conn.set("unauthorized");
    if (!r.ok) throw new Error(L(`Couldn’t ${patch ? "save" : "load"} settings (${r.status})`, `设置${patch ? "保存" : "读取"}失败（${r.status}）`));
    return (await r.json()) as SettingsView;
  }

  /** A JSON call of the hub's API: never throws (status 0 when unreachable); a 401 ends the session. */
  async function api(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    try {
      const r = await hubFetch(`${cfg.url}${path}`, method === "GET" ? { headers } : { method, headers, body: JSON.stringify(body ?? {}) });
      if (r.status === 401) conn.set("unauthorized");
      let data: Record<string, unknown> = {};
      try {
        data = ((await r.json()) ?? {}) as Record<string, unknown>;
      } catch {
        /* no body */
      }
      return { ok: r.ok, status: r.status, data };
    } catch {
      return { ok: false, status: 0, data: {} };
    }
  }

  async function logout() {
    try {
      await hubFetch(`${cfg.url}/api/auth/logout`, { method: "POST", headers });
    } catch {
      /* forgotten locally either way */
    }
  }

  /** Drops a silently dead socket and reconnects at once, catching up on what was missed. */
  function revive() {
    const dead = socket;
    socket = null;
    try { dead?.close(); } catch { /* already gone */ }
    clearTimeout(retry);
    void loadFeed().then(stream);
  }

  /** The socket's health: ping it, and replace it when nothing (pong or event) came back in time. */
  function heartbeat() {
    if (disposed || !socket || socket.readyState !== 1) return;
    if (Date.now() - lastFrame > STALE_AFTER) return revive();
    try { socket.send("ping"); } catch { revive(); }
  }

  loadFeed().then(stream);
  loadStatus();
  loadPrs();
  const pinger = setInterval(heartbeat, PING_EVERY);
  // back from the background (or a sleeping laptop): fetch what was missed and check the socket right away
  effect(() => {
    if (lifecycle() !== "active") return;
    untracked(() => {
      if (disposed) return;
      void loadFeed();
      if (socket?.readyState !== 1 || Date.now() - lastFrame < PING_EVERY) return;
      const sent = Date.now();
      try { socket.send("ping"); } catch { return revive(); }
      setTimeout(() => !disposed && lastFrame < sent && revive(), 10_000); // a live socket answers well within this
    });
  });
  // the socket pushes the dashboard; only without it does the app poll, and slowly (Cloudflare free plan)
  const timer = setInterval(() => untracked(conn) !== "live" && loadStatus(), 120_000);
  const dispose = () => {
    disposed = true;
    clearInterval(timer);
    clearInterval(pinger);
    clearTimeout(retry);
    if (prsRefreshTimer) clearTimeout(prsRefreshTimer);
    socket?.close();
  };
  return { events, status, prs, loadPrs, refreshPrs, loadPrDetail, setPrRepos, removePrOptimistic, patchPrOptimistic, conn, blockedIp, loaded, send, settings, api, logout, dispose, cfg };
}
type Hub = ReturnType<typeof createHub>;

function pickLang(id: string) {
  if (id !== "en" && id !== "zh") return;
  lang.set(id);
  Storage.setItem(LANG_KEY, id);
}

/** English or Chinese; the app speaks English until the owner picks. */
function LangChoices() {
  return (
    <Choices
      label={L("Language", "语言")}
      choices={LANGS.map((l) => ({ id: l.id, label: l.label, testID: `lang-${l.id}` }))}
      selected={lang()}
      onPick={pickLang}
    />
  );
}

/** The appearance the user chose: the system's (the default), or one of its own. */
type ThemePref = "system" | "light" | "dark";
const themePref = signal<ThemePref>("system");
function setTheme(pref: ThemePref) {
  themePref.set(pref);
  setColorScheme(pref);
  if (pref === "system") Storage.removeItem(KEYS.theme);
  else Storage.setItem(KEYS.theme, pref);
}
function toggleTheme() {
  setTheme(colorScheme() === "dark" ? "light" : "dark");
}
/** The three appearances, for the segmented controls (Auto first, as the system's own). */
const THEME_PREFS: ThemePref[] = ["system", "light", "dark"];
const themeTitle = (pref: ThemePref) => pref === "system" ? L("Auto", "自动") : pref === "light" ? L("Light", "浅色") : L("Dark", "深色");
/** The appearance as segments: Auto, Light, Dark. `glass`: on the account sheet. */
function AppearanceSegments(props: { glass?: boolean; testID: string }) {
  return (
    <Segmented
      fill
      glass={props.glass}
      accessibilityLabel={L("Appearance", "外观")}
      options={THEME_PREFS.map((t) => ({ value: t, label: themeTitle(t), testID: `${props.testID}-${t}` }))}
      value={themePref()}
      onChange={setTheme}
    />
  );
}

// ---------------------------------------------------------------- small pieces (the gallery's idioms)

/**
 * Masks for a scroll's edge where no hairline parts it from what is beside it: its content fades out over that edge
 * rather than being cut off at it. A view takes one mask; a scroll that fades at both ends takes the top one on a view
 * around it.
 */
/** One fade length everywhere, kept short so a screen has few blurred bands. */
/** Native fading edge length for scrollable lists and panes (keeps scrollbars unmasked). */
const LIST_FADE = 14;
/** Shared edge for controls and grouped settings surfaces. */
const surfaceEdge = () => colors.line;
/** The desktops whose window has a system material behind it (`nsh.json` `window.backdrop`): macOS's sidebar material,
 * Windows 11's Acrylic. */
const windowMaterial = hasWindow && (platform.os === "macos" || platform.os === "windows");
/**
 * The chat as a floating pane on the window's glass (macOS, wide): inset from the window's top, right and bottom
 * edges (and its left with the sidebar folded) as far as the sidebar's header is from the top, with corners nested in the window's. Its fill is
 * none: the card is a pane of clear Liquid Glass, so the window's material (the desktop blurred through it) shows
 * through as it does under the sidebar; a faint hairline rim marks its edge.
 */
const paneGlass = (): ViewStyle => {
  const glass = platform.os === "macos";
  // Nex-grade directional specular edge over clear Liquid Glass on macOS; clean thin wash on Windows Acrylic.
  const rim = alpha(colors.text, glass ? (isDark() ? 0.08 : 0.05) : (isDark() ? 0.12 : 0.08));
  return {
    marginTop: sidebarInset, marginRight: sidebarInset, marginBottom: sidebarInset,
    borderRadius: 12, borderTopLeftRadius: 12, borderBottomLeftRadius: 12, borderTopRightRadius: 12, borderBottomRightRadius: 12,
    borderCurve: "continuous",
    borderWidth: glass ? 0 : 1, borderLeftWidth: glass ? 0 : 1, borderColor: rim, borderLeftColor: rim,
    ...(glass ? { backgroundColor: "transparent", glassEffect: "clear", boxShadow: paneGlassEdge() }
      : windowMaterial ? { backgroundColor: alpha(colors.background, isDark() ? 0.28 : 0.32) }
      : { backgroundColor: colors.background, boxShadow: paneGlassEdge() }),
  };
};
/** The report reader's width when it first opens. */
const READER_WIDTH = 760;

/** Links use a quiet, underlined accent shared by the app's themes. */
const linkColor = () => token("link");

/** The app's mark: a dark square with a live dot (the hub). */
function Mark(props: { size?: number }) {
  const s = props.size ?? 24;
  return (
    <View style={{ width: s, height: s, borderRadius: s * 0.28, backgroundColor: colors.text, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: s * 0.38, height: s * 0.38, borderRadius: s, backgroundColor: colors.surface }} />
    </View>
  );
}

/** Opens a task's page from a T-0000 in any text (set by the channel). */
let taskLink: (id: string) => void = () => {};

/** A task's state from the hub's status (set by the channel), for the chips' dots. */
let taskState: (id: string) => string | undefined = () => undefined;

/** The app's syntax in messages (`extensions`, `pattern`): task ids and decision / proposal ids, shown by `renderCustom`. */
const EXTENSIONS: MarkdownExtension[] = [
  // ids minted on a non-primary host carry its letter (T-M0001, D-H0002)
  { name: "task", pattern: "\\bT-[A-Z]?\\d{4}\\b" },
  { name: "item", pattern: "\\b[DP]-[A-Z]?\\d{4}\\b" },
];
/**
 * An id inside a file path ("tasks/done/T-0930.md", "T-0930/notes") names the file, not the task: it stays plain
 * text, so the path reads and copies whole. The patterns cannot see past the match (Rust's `regex` has no
 * lookaround), so this looks at the text on either side of each chip.
 */
function pathInlines(inlines: TextViewInline[]): TextViewInline[] {
  const out: TextViewInline[] = [];
  const text = (t: string) => {
    const prev = out[out.length - 1];
    if (prev?.type === "text") out[out.length - 1] = { ...prev, text: prev.text + t };
    else out.push({ type: "text", text: t });
  };
  inlines.forEach((i, k) => {
    if (i.type === "custom" && (i.name === "task" || i.name === "item")) {
      const prev = out[out.length - 1];
      const next = inlines[k + 1];
      const before = prev?.type === "text" ? prev.text : "";
      const after = next?.type === "text" ? next.text : "";
      if (/[\w.-]\/$/.test(before) || /^(\.\w|\/[\w.-])/.test(after)) return text(i.text ?? "");
    }
    if (i.type === "text") return text(i.text);
    out.push("content" in i && Array.isArray(i.content) ? ({ ...i, content: pathInlines(i.content) } as TextViewInline) : i);
  });
  return out;
}
const GH = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d+)\/?$/;

/** A bare GitHub PR or issue link reads as "nsh#747": still a plain link, not a chip (GFM autolinks bare URLs). */
function ghInlines(inlines: TextViewInline[]): TextViewInline[] {
  return inlines.map((i): TextViewInline => {
    if (i.type === "link") {
      const m = i.url.match(GH);
      const bare = i.content.length === 1 && i.content[0].type === "text" && i.content[0].text.replace(/\/$/, "") === i.url.replace(/\/$/, "");
      return m && bare ? { ...i, content: [{ type: "text", text: `${m[2]}#${m[4]}` }] } : i;
    }
    return "content" in i && Array.isArray(i.content) ? ({ ...i, content: ghInlines(i.content) } as TextViewInline) : i;
  });
}
/** A link's target, so ".../pull/12" and ".../issues/12" (what "nsh #12" links to) count as the same one. */
const linkKey = (url: string) => { const m = url.match(GH); return m ? `${m[1]}/${m[2]}#${m[4]}`.toLowerCase() : url.replace(/\/$/, ""); };
const inlineText = (i: TextViewInline): string => ("text" in i && typeof i.text === "string" ? i.text : "content" in i && Array.isArray(i.content) ? i.content.map(inlineText).join("") : "");
/**
 * A paragraph gives each link once: a later link to the same target is dropped when it is only the bare URL
 * ("NSH #1394 https://github.com/longbridge/nsh/pull/1394"), and otherwise keeps its words as plain text.
 */
function onceInlines(inlines: TextViewInline[], seen = new Set<string>()): TextViewInline[] {
  const out: TextViewInline[] = [];
  for (const i of inlines) {
    if (i.type === "link") {
      const key = linkKey(i.url);
      if (!seen.has(key)) { seen.add(key); out.push(i); continue; }
      const words = inlineText(i);
      if (words.replace(/\/$/, "") === i.url.replace(/\/$/, "")) {
        // drop the repeat with the space that joined it
        const prev = out[out.length - 1];
        if (prev?.type === "text") out[out.length - 1] = { ...prev, text: prev.text.replace(/[ \t]+$/, "") };
        continue;
      }
      out.push(...i.content);
      continue;
    }
    out.push("content" in i && Array.isArray(i.content) ? ({ ...i, content: onceInlines(i.content, seen) } as TextViewInline) : i);
  }
  return out;
}
function ghBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
  return blocks.map((b): TextViewBlock => {
    const x = { ...b } as Record<string, unknown>;
    if (Array.isArray(x.content)) x.content = ghInlines(onceInlines(pathInlines(x.content as TextViewInline[])));
    if (Array.isArray(x.children)) x.children = ghBlocks(x.children as TextViewBlock[]);
    if (Array.isArray(x.items)) x.items = (x.items as { children: TextViewBlock[] }[]).map((it) => ({ ...it, children: ghBlocks(it.children) }));
    return x as TextViewBlock;
  });
}

/** Repositories the channel has linked so far, by name ("nsh" → "longbridge/nsh"; set by the channel). */
let knownRepos: () => Map<string, string> = () => new Map();

/** Every repository a GitHub link in `text` names, by lower-cased name. */
function reposIn(text: string, into = new Map<string, string>()): Map<string, string> {
  for (const m of text.matchAll(/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/\d+/g)) into.set(m[2].toLowerCase(), `${m[1]}/${m[2]}`);
  return into;
}

const REF = /(^|[^\w\/\[#&])(?:([A-Za-z][\w.-]*)( ?))?#(\d+)\b/g;
/** A word before "#N" naming a repository, not what the ref is: "docs#3", "video-tool #2" (not "PR #3", "and #4"). */
const repoWord = (name: string, sp: string) => !/^(pr|issue)s?$/i.test(name) && (!sp || /[-_.\d]/.test(name));
/** A line's or clause's label ("docs：#12", "- web-app: ..."), not a URL's scheme. */
const LABEL = /(?:^|[\n。；;，,])[\s*+\-\d.)]*([A-Za-z][\w.-]*)\**\s*[:：](?!\/\/)/g;

/**
 * A "#746" is a GitHub PR or issue: "nsh #747" / "NSH#747" links to that repository when the channel has linked it
 * before; a bare "#747" to the one repository the message, or what it is about (`context`: a card's options, the
 * thread it belongs to), names. Code spans and existing Markdown links are left alone.
 */
function linkRepoRefs(text: string, context = ""): string {
  const known = reposIn(`${text}\n${context}`, new Map(knownRepos()));
  if (!known.size) return text;
  // the repositories in play: linked ones, and "name#N" naming a known one
  const named = new Set<string>([...reposIn(`${text}\n${context}`).values()]);
  for (const m of `${text}\n${context}`.matchAll(REF)) {
    const slug = m[2] && known.get(m[2].toLowerCase());
    if (slug) named.add(slug);
  }
  const only = named.size === 1 ? [...named][0] : null;
  // where each known repository is named in the text ("NSH：", "GPUI Kit", "nsh#1", a link): a bare "#N" belongs to the
  // closest one before it, so a per-project summary links each line's refs to its own project
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = [...known.keys()].sort((a, b) => b.length - a.length);
  const mention = new RegExp(`(?<![\\w-])(${names.map((k) => esc(k).replace(/[-_]/g, "[-_ ]?")).join("|")})(?![\\w-])`, "gi");
  const flat = (k: string) => k.toLowerCase().replace(/[-_ ]/g, "");
  const slugOf = (name: string) => [...known].find(([k]) => flat(k) === flat(name))?.[1];
  const marks: [number, string][] = [];
  for (const m of text.matchAll(mention)) {
    const slug = slugOf(m[1]);
    if (slug) marks.push([m.index!, slug]);
  }
  // a repository it doesn't know, named before a ref or as a label ("video-tool #2", "docs：#12"), ends the one
  // before it: the refs after it aren't that one's
  for (const m of text.matchAll(REF)) if (m[2] && repoWord(m[2], m[3]) && !slugOf(m[2])) marks.push([m.index! + m[1].length, ""]);
  for (const m of text.matchAll(LABEL)) if (repoWord(m[1], "") && !slugOf(m[1])) marks.push([m.index! + m[0].lastIndexOf(m[1]), ""]);
  marks.sort((a, b) => a[0] - b[0]);
  const near = (at: number) => { let s: string | null = null; for (const [i, slug] of marks) { if (i >= at) break; s = slug; } return s; };
  const url = (slug: string, n: string) => `https://github.com/${slug}/issues/${n}`;
  let base = 0;
  return text.split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\))/).map((part, i) => { const off = base; base += part.length; return i % 2 ? part : part.replace(
    REF,
    (all, pre: string, name: string | undefined, sp: string, n: string, at: number) => {
      const slug = name && slugOf(name);
      if (slug) return `${pre}[${name}${sp}#${n}](${url(slug, n)})`;
      const repo = near(off + at + pre.length) ?? only;
      if (!repo || (name && repoWord(name, sp))) return all;
      return `${pre}${name ? name + sp : ""}[#${n}](${url(repo, n)})`;
    },
  ); }).join("");
}

/** Texts inside a pressable chip: a pointer, not the I-beam selectable texts force (per view on Linux). */
const chipText = { cursor: "pointer", userSelect: "none" } as const;
/** A message's first line, without markdown marks, for a one-line quote. */
const firstLine = (t: string) => (t.split("\n").find((l) => l.trim()) ?? "").replace(/^\s*(#+|>)\s*/, "").replace(/[*_`]/g, "").trim().slice(0, 80);
const chipFrame = (): ViewStyle => ({
  cursor: "pointer", verticalAlign: "middle", flexDirection: "row", alignItems: "center", gap: 5, marginHorizontal: 2, height: 20,
  borderRadius: corner.badge, borderCurve: "continuous", backgroundColor: alpha(colors.text, 0.07),
});
const chipHover = (): ViewStyle => ({ backgroundColor: alpha(colors.text, 0.12) });

function Custom(props: { node: TextViewCustomNode; small: boolean }) {
  const n = props.node;
  const fs = props.small ? 12 : 13;
  if (n.name === "task") {
    const st = () => STATE_OF()[taskState(n.text!) ?? ""];
    return (
      <View role="link" testID={`task-chip-${n.text}`} accessibilityLabel={L(`Task ${n.text}`, `任务 ${n.text}`)} onPress={() => taskLink(n.text!)}
        hoverStyle={chipHover()} style={{ ...chipFrame(), paddingHorizontal: 6 }}>
        <If when={st()}>
          <View style={{ cursor: "pointer", width: 6, height: 6, borderRadius: 3, backgroundColor: st()?.[1] ?? colors.muted }} />
        </If>
        <Text style={{ ...chipText, fontFamily: MONO, fontSize: fs, lineHeight: 16, color: colors.text }}>{n.text}</Text>
      </View>
    );
  }
  return (
    <View style={{ verticalAlign: "middle", height: 20, justifyContent: "center", marginHorizontal: 2, paddingHorizontal: 6, borderRadius: corner.badge, backgroundColor: alpha(colors.text, 0.07) }}>
      <Text style={{ fontFamily: MONO, fontSize: fs, lineHeight: 16, color: colors.muted }}>{n.text}</Text>
    </View>
  );
}

/** Selectable message Markdown. `classes`: of its parts (`wideTables`). */
function Rich(props: { text: string; muted?: boolean; quiet?: boolean; context?: string; scale?: number; report?: boolean; classes?: TextViewClasses }) {
  const small = !!(props.muted || props.quiet);
  const k = () => props.scale ?? 1;
  const fontSize = () => (props.quiet ? 13 : props.muted ? size.small : size.text) * k();
  const lineHeight = () => (props.quiet ? 19 : small ? 21 : size.line) * k();
  const doc = () => {
    // Reports preserve identifiers as text; chat-only chips can replace a heading prefix with an invisible attachment.
    const d = parseHubMarkdown(linkRepoRefs(props.text, props.context), props.report, props.report ? [] : EXTENSIONS);
    return messageTags({ ...d, blocks: ghBlocks(d.blocks) }, platform.os);
  };
  return (
    <View style={{ gap: 6 }}>
      <TextView
        document={doc()}
        selectable
        classes={props.classes}
        onLinkPress={({ url }) => {
          const task = taskTagId(url);
          if (task) taskLink(task);
          else if (/^(https?|mailto):/i.test(url)) void openUrl(url).catch(() => {});
        }}
        renderCustom={(node) => <Custom node={node} small={small} />}
        styles={{
          root: { gap: 8 * k(), fontSize: fontSize(), lineHeight: lineHeight(), color: small ? colors.muted : colors.text },
          code: { fontFamily: MONO, fontSize: (small ? 13 : 14.5) * k(), color: colors.text, backgroundColor: alpha(colors.text, 0.07) },
          emphasis: { fontStyle: "normal", fontWeight: "600" },
          link: { color: linkColor(), textDecorationColor: token("link-underline") },
        }}
      />
    </View>
  );
}

/** Says that copying or saving an image failed: the menu it was asked from has closed, so nothing else would show it. */
const imageFailed = (title: string) => void showAlert({ title, actions: [{ id: "ok", label: L("OK", "好"), role: "cancel" }] });

/** Puts an image (by URL) on the system clipboard as an image, not as its link. */
async function copyImage(src: string): Promise<void> {
  try {
    const r = await fetch(src);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const type = r.headers.get("content-type")?.split(";")[0] || "image/png";
    await Clipboard.writeImage(`data:${type};base64,${btoa(bin)}`);
  } catch {
    imageFailed(L("Couldn’t copy the image", "图片复制失败"));
  }
}

/**
 * Saves an image (by URL) where the user picks in the system's save dialog. When the dialog or the write fails, it opens
 * the image's link instead, which the browser or the default app downloads.
 */
async function saveImage(src: string, name: string): Promise<void> {
  try {
    let fileName = name;
    // a message just sent still shows its `blob:` previews, whose URLs carry no file name
    if (!/\.\w+$/.test(name)) {
      const type = (await fetch(src)).headers.get("content-type")?.match(/^image\/(\w+)/)?.[1] ?? "png";
      fileName = `image.${type === "jpeg" ? "jpg" : type}`;
    }
    const path = await FileDialog.saveFile({ fileName });
    if (!path) return;
    const r = await fetch(src);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await fs.writeFile(path, new Uint8Array(await r.arrayBuffer()));
  } catch {
    const opened = await openUrl(src).then((o) => o.opened, () => false);
    if (!opened) imageFailed(L("Couldn’t save the image", "图片保存失败"));
  }
}

/**
 * The menu of an image (`children`) about its pixels, wherever the app shows one: a message's thumbnail, the full-size
 * viewer, a thumbnail in the composer. A right click, or a long press on touch: copy the image itself (Android's
 * clipboard holds text only), save it (desktops, which have a save dialog), else open it in the browser, which can
 * save it (`https:` only, the one web scheme nsh.json lets the app open; an image not sent yet is a `blob:`). `onZoom`
 * adds the row that opens the viewer. With no row to show there is no menu.
 */
function ImageMenu(props: { src: string; name: string; onZoom?: () => void; children: JSX.Element }) {
  const copies = platform.os !== "android";
  const opens = () => !desktopChrome && /^https:/i.test(props.src);
  return (
    <ContextMenu disabled={!copies && !opens() && !props.onZoom} margin={8} popupStyle={menuBox()} popupStartingStyle={menuEnter()} trigger={props.children}>
      <MenuPanel>
        <If when={copies}>
          <MenuRow testID="copy-image" icon="copy" label={L("Copy", "复制")} onSelect={() => void copyImage(props.src)} />
        </If>
        <If when={desktopChrome}>
          <MenuRow testID="save-image" icon="download" label={L("Save as…", "另存为…")} onSelect={() => void saveImage(props.src, props.name)} />
        </If>
        <If when={opens()}>
          <MenuRow testID="open-image" icon="globe" label={L("Open in browser", "在浏览器中打开")} onSelect={() => void openUrl(props.src).catch(() => {})} />
        </If>
        <If when={props.onZoom}>
          <MenuRow testID="zoom-image" icon="zoom-in" label={L("Zoom", "查看大图")} onSelect={() => props.onZoom?.()} />
        </If>
      </MenuPanel>
    </ContextMenu>
  );
}

function Media(props: { hub: Hub; path: string; /** Every attachment of its message, to page through when zoomed. */ siblings?: string[] }) {
  const src = mediaUrl(props.hub.cfg.url, props.hub.cfg.token, props.path);
  const ratio = signal(16 / 10);
  const zoomed = signal(false);
  const frame: ViewStyle = { borderRadius: radius.inset, backgroundColor: colors.inset };
  const compact = (props.siblings ?? []).filter((path) => isImage(path) || isVideo(path)).length > 1;
  const tile = { width: 144, height: 108 };
  if (isDoc(props.path)) return <DocAttachment src={src} name={attachmentName(props.path)} />;
  if (isAudio(props.path)) return <AudioAttachment src={src} name={attachmentName(props.path)} />;
  // a log, a patch, a pptx: the image decoder can only fail on it, which reads as an expired image
  if (!isImage(props.path) && !isVideo(props.path)) return <FileAttachment src={src} name={attachmentName(props.path)} />;
  // a thumbnail that keeps the timeline readable; press it to see the full image or play the video full size
  const THUMB = 240;
  const size = () => compact ? tile : (ratio() >= 1 ? { width: THUMB, height: THUMB / ratio() } : { width: THUMB * ratio(), height: THUMB });
  // the message's images and videos, which the zoomed view pages through in a loop
  const media = () => (props.siblings ?? [props.path]).filter((p) => isImage(p) || isVideo(p));
  const viewer = (
    <Dialog
      open={zoomed()}
      animation="fade"
      onOpenChange={({ open }) => !open && zoomed.set(false)}
      {...viewerDialog()}
    >
      {/* laid out afresh at each opening: a pager kept from an earlier, smaller window sat off-center */}
      <If when={zoomed()}>
        <ImagePager urls={media().map((p) => mediaUrl(props.hub.cfg.url, props.hub.cfg.token, p))} start={() => Math.max(0, media().indexOf(props.path))} shown={zoomed} onClose={() => zoomed.set(false)} />
      </If>
    </Dialog>
  );
  if (isVideo(props.path)) {
    // the first frame as a still with a play badge: a video plays in the zoomed viewer, never at thumbnail size
    return (
      <>
        <View testID="video-thumb" role="button" accessibilityLabel={L("Play video", "播放视频")} onPress={() => zoomed.set(true)} style={{ cursor: "pointer" }}>
          <Video
            src={src}
            paused
            muted
            onLoad={({ size }) => size.width && size.height && ratio.set(size.width / size.height)}
            style={{ ...frame, ...size(), objectFit: "cover", backgroundColor: "#000000", pointerEvents: "none" }}
          />
          <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
            <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: alpha("#000000", 0.55) }}>
              <Icon name="play" size={20} tint="#ffffff" />
            </View>
          </View>
        </View>
        {viewer}
      </>
    );
  }
  const gone = signal(false); // past the media retention (or otherwise unavailable)
  return (
    <If
      when={!gone()}
      else={
        <View testID="media-gone" style={{ ...frame, ...(compact ? tile : { width: THUMB, height: 72 }), alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: 13.5, color: colors.faint }}>{L("Image expired", "图片已过期")}</Text>
        </View>
      }
    >
      <ImageMenu src={src} name={attachmentName(props.path)} onZoom={() => zoomed.set(true)}>
        <View accessibilityLabel={L("View full size", "查看大图")} onPress={() => zoomed.set(true)} style={{ cursor: "pointer" }}>
          <Image
            src={src}
            onLoad={({ size }) => size.width && size.height && ratio.set(size.width / size.height)}
            onError={() => gone.set(true)}
            style={{ ...frame, ...size(), objectFit: "cover" }}
          />
        </View>
      </ImageMenu>
      {viewer}
    </If>
  );
}

/**
 * An attachment the client cannot show inline (a log, a patch, a pptx, a pdf): a card that opens the authenticated file
 * itself, instead of handing it to the image decoder and reporting the load as an expired image.
 */
function FileAttachment(props: { src: string; name: string; testID?: string }) {
  return (
    <View
      testID={props.testID ?? "file-attachment"}
      role="button"
      accessibilityLabel={L(`Open ${props.name}`, `打开 ${props.name}`)}
      onPress={() => void openUrl(props.src).catch(() => {})}
      hoverStyle={hovered()}
      style={{
        flexDirection: "row", alignItems: "center", gap: 10, width: 480, maxWidth: "100%", paddingVertical: 8, paddingHorizontal: 10,
        borderRadius: radius.inset, borderCurve: "continuous", cursor: "pointer", backgroundColor: alpha(colors.text, 0.04),
      }}
    >
      <Icon name="document" size={18} tint={colors.muted} />
      <Text style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19, fontWeight: "600", color: colors.text, numberOfLines: 2 }}>{props.name}</Text>
      <Icon name="download" size={14} tint={colors.faint} />
    </View>
  );
}

/** "1:05" from seconds; nothing while the length is unknown. */
const playTime = (s: number) => Number.isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "";

/**
 * A sound attachment (a wav an agent made, a voice note): played right in the message, with its name, a progress bar
 * and the time, and still downloadable. The player is made at the first press, so a timeline of sounds opens nothing.
 */
function AudioAttachment(props: { src: string; name: string }) {
  let player: AudioPlayer | null = null;
  const state = signal<"idle" | "loading" | "playing" | "paused" | "ended" | "error">("idle");
  const time = signal(0);
  const length = signal(NaN);
  cleanup(() => player?.pause());
  const toggle = () => {
    try {
      if (!player) {
        player = new AudioPlayer(props.src);
        player.on("load", ({ duration }) => length.set(duration));
        player.on("progress", ({ currentTime, duration }) => { time.set(currentTime); length.set(duration); });
        player.on("end", () => { state.set("ended"); time.set(0); });
        player.on("error", () => state.set("error"));
      }
      if (state() === "playing") { player.pause(); state.set("paused"); return; }
      if (state() === "ended") player.seek(0);
      state.set("loading");
      player.play().then(() => state.set("playing"), () => state.set("error"));
    } catch {
      state.set("error");
    }
  };
  const playing = () => state() === "playing" || state() === "loading";
  const share = () => (Number.isFinite(length()) && length() > 0 ? Math.min(1, time() / length()) : 0);
  return (
    <View
      testID="audio-attachment"
      style={{
        flexDirection: "row", alignItems: "center", gap: 10, width: 480, maxWidth: "100%", paddingVertical: 8, paddingHorizontal: 10,
        borderRadius: radius.inset, borderCurve: "continuous", backgroundColor: alpha(colors.text, 0.04),
      }}
    >
      <View
        testID="audio-play"
        role="button"
        accessibilityLabel={playing() ? L(`Pause ${props.name}`, `暂停 ${props.name}`) : L(`Play ${props.name}`, `播放 ${props.name}`)}
        onPress={toggle}
        hoverStyle={{ opacity: 0.85 }}
        style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentFill, cursor: "pointer" }}
      >
        <Icon name={playing() ? "pause" : "play"} size={14} tint={colors.onAccent} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{props.name}</Text>
          <Text testID="audio-time" style={{ fontSize: 12, color: state() === "error" ? colors.danger : colors.faint, fontVariant: ["tabular-nums"] }}>
            {state() === "error" ? L("Can't play", "无法播放") : [playTime(time()), playTime(length())].filter(Boolean).join(" / ")}
          </Text>
        </View>
        <View style={{ height: 3, borderRadius: 1.5, backgroundColor: alpha(colors.text, 0.1), overflow: "hidden" }}>
          <View style={{ width: `${share() * 100}%`, height: 3, backgroundColor: colors.accent }} />
        </View>
      </View>
      <View
        testID="audio-download"
        role="button"
        accessibilityLabel={L(`Open ${props.name}`, `打开 ${props.name}`)}
        onPress={() => void openUrl(props.src).catch(() => {})}
        style={{ padding: 4, cursor: "pointer" }}
      >
        <Icon name="download" size={14} tint={colors.faint} />
      </View>
    </View>
  );
}

/**
 * A message's attachments on one line: a single one as is; several in NSH's `Carousel`, a row that scrolls (touchpad,
 * swipe) and pages with the side arrows on hover instead of wrapping onto more lines and stretching the timeline.
 */
function MediaRow(props: { hub: Hub; paths: string[]; gap: number; align?: "flex-start" | "flex-end" }) {
  // images and videos page in one row; files and reports never join it: each gets its own line, as wide as the column allows
  const media = props.paths.filter((p) => isImage(p) || isVideo(p));
  const files = props.paths.filter((p) => !isImage(p) && !isVideo(p));
  return (
    <View testID="attachments" style={{ gap: props.gap, alignItems: props.align ?? "flex-start", alignSelf: "stretch", minWidth: 0 }}>
      <If when={media.length}><MediaStrip hub={props.hub} paths={media} gap={props.gap} /></If>
      <Each of={files}>{(a) => <Media hub={props.hub} path={a()} siblings={props.paths} />}</Each>
    </View>
  );
}

function MediaStrip(props: { hub: Hub; paths: string[]; gap: number }) {
  if (props.paths.length <= 1) return <Each of={props.paths}>{(a) => <Media hub={props.hub} path={a()} siblings={props.paths} />}</Each>;
  const over = signal(false);
  const side = (left: boolean): ViewStyle => ({
    position: "absolute", top: "50%", marginTop: -14, [left ? "left" : "right"]: 6, width: 28, height: 28, borderRadius: 14,
    alignItems: "center", justifyContent: "center", backgroundColor: alpha("#000000", 0.5), cursor: "pointer",
  });
  // as wide as its tiles (144 each), never wider than the column; past that the row scrolls
  const natural = props.paths.length * 144 + (props.paths.length - 1) * props.gap;
  return (
    <Carousel testID="media-row" accessibilityLabel={L("Attachments", "附件")} onMouseEnter={() => over.set(true)} onMouseLeave={() => over.set(false)} style={{ width: natural, maxWidth: "100%", minWidth: 0 }}>
      <CarouselContent style={{ gap: props.gap, alignItems: "flex-start" }}>
        <Each of={props.paths}>
          {(a, i) => (
            <CarouselItem accessibilityLabel={`${i() + 1} / ${props.paths.length}`}>
              <Media hub={props.hub} path={a()} siblings={props.paths} />
            </CarouselItem>
          )}
        </Each>
      </CarouselContent>
      <If when={over()}>
        <CarouselPrevious testID="media-row-prev" accessibilityLabel={L("Previous", "上一个")} style={side(true)}><Icon name="back" size={14} tint="#ffffff" /></CarouselPrevious>
        <CarouselNext testID="media-row-next" accessibilityLabel={L("Next", "下一个")} style={side(false)}><Icon name="chevron" size={14} tint="#ffffff" /></CarouselNext>
      </If>
    </Carousel>
  );
}

/** The dialogs and system alerts on screen, newest last. Escape is the top one's: the page's own binding (a pending reply, the sidebar) stands back. */
type Layer = {
  /** Closes it where NSH does not (`appCloses`); a system alert has none. */
  close?: () => void;
  appCloses: boolean;
};
const layers = signal<Layer[]>([]);
/** Puts a layer on top; the result takes it away. */
function addLayer(layer: Layer) {
  layers.set([...untracked(layers), layer]);
  return () => layers.set(untracked(layers).filter((l) => l !== layer));
}
/**
 * Tells Escape about a `Dialog` or `Sheet`. NSH closes the newest one itself, but not on a hardware keyboard on Android, nor
 * (before NSH 0.11, longbridge/nsh#6374) on Windows while one of its fields has the focus (`fields`): there the app does.
 */
function dialogLayer(open: () => boolean, close: () => void, fields = false) {
  effect(() => {
    if (!open()) return;
    cleanup(addLayer({ close: () => untracked(close), appCloses: touch || (fields && platform.os === "windows") }));
  });
}
/** `AlertDialog.show`, on top of the layers while it shows. */
const showAlert: typeof AlertDialog.show = async (options) => {
  const done = addLayer({ appCloses: false });
  try {
    return await AlertDialog.show(options);
  } finally {
    done();
  }
};

/**
 * The full-size viewer's Dialog. Phones show it like the system photo viewer: full screen on black, no inset, border or
 * shadow. Desktops keep it inset over the scrim.
 */
function viewerDialog() {
  const phone = platform.os === "ios" || platform.os === "android";
  return phone
    ? { backdropStyle: { backgroundColor: "#000000" } as ViewStyle, style: { flex: 1, padding: 0, borderWidth: 0, borderRadius: 0, boxShadow: "none", backgroundColor: "#000000" } as ViewStyle }
    : { backdropClass: "bg-scrim", style: { flex: 1, padding: 24, pointerEvents: "box-none" } as ViewStyle };
}

/** The full-size viewer's zoom: up to 4x, the desktop buttons step by 1.5x. */
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.5;
const zoomButton = (off: boolean): ViewStyle => ({
  width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center",
  backgroundColor: alpha("#000000", 0.45), opacity: off ? 0.4 : 1, cursor: off ? "default" : "pointer",
});

/**
 * Images and videos full size, paged in a loop (NSH's `Carousel`; not on Android, see `loops`): swipe, the arrow keys or the side
 * buttons (desktop only) move on, past the last back to the first; a press on an image or the close button closes it. An image zooms (a zoomable `Scroll`):
 * a pinch on touch screens and trackpads, Control + wheel on macOS and the zoom buttons on desktops; zoomed in, a swipe pans
 * it, a press zooms back out, and leaving the page resets it (the pager is made afresh at each opening). A video plays with the system's
 * controls, mounted only while it is the page on screen and the viewer is open. A message's attachments and the composer's own
 * thumbnails both open it, so it takes ready URLs rather than hub paths.
 */
function ImagePager(props: { urls: string[]; /** The file names to save the images under, by page (by default the ones in the URLs). */ names?: string[]; start: () => number; /** The viewer is open: a video's player exists only then. */ shown?: () => boolean; onClose: () => void }) {
  dialogLayer(() => true, () => props.onClose()); // mounted only while its Dialog is open
  const index = signal(props.start());
  // the viewer stays mounted between openings: follow the image the caller last pressed
  effect(() => index.set(props.start()));
  const many = props.urls.length > 1;
  const touch = platform.os === "ios" || platform.os === "android";
  // NSH's looping Carousel opens blank on Android: the slides are placed for a scroll offset of 0 while the
  // content rests on the first slide's middle-period offset, until a swipe moves it. Page without the loop there.
  const loops = many && platform.os !== "android";
  // per page: the zoom scroll view, its scale, and the page's size (the zoomed content's unzoomed size)
  const zooms: (ScrollRef | undefined)[] = [];
  const scales = props.urls.map(() => signal(1));
  const page = signal({ width: 0, height: 0 });
  const zoomed = () => (scales[index()]?.() ?? 1) > 1.01;
  const atMax = () => (scales[index()]?.() ?? 1) >= ZOOM_MAX - 0.01;
  // a page left behind starts unzoomed when it comes back
  let shownAt = index();
  effect(() => {
    const at = index();
    if (at !== shownAt && untracked(() => scales[shownAt]?.() ?? 1) !== 1) {
      zooms[shownAt]?.zoomTo({ scale: 1, animated: false });
      scales[shownAt]?.set(1);
    }
    shownAt = at;
  });
  const zoomBy = (step: number) => {
    const at = index();
    zooms[at]?.zoomTo({ scale: Math.min(ZOOM_MAX, Math.max(1, (scales[at]?.() ?? 1) * step)) });
  };
  const side = (left: boolean): ViewStyle => ({
    position: "absolute", top: "50%", marginTop: -20, [left ? "left" : "right"]: 8, width: 40, height: 40, borderRadius: 20,
    alignItems: "center", justifyContent: "center", backgroundColor: alpha("#000000", 0.45), cursor: "pointer",
  });
  return (
    <Carousel testID="image-viewer" index={index()} looping={loops} onChange={({ index: i }) => index.set(i)} accessibilityLabel={L("Images", "图片")} style={{ flex: 1 }}>
      <CarouselContent style={{ flex: 1 }}>
        <Each of={props.urls}>
          {(p, i) => (
            <CarouselItem
              accessibilityLabel={`${i() + 1} / ${props.urls.length}`}
              onLayout={({ bounds }) => { if (i() === 0) page.set({ width: bounds.size.width, height: bounds.size.height }); }}
              style={{ width: "100%", height: "100%" }}
            >
              <If
                when={!isVideo(p())}
                else={
                  // a player only for the page on screen while the viewer is open: one plays, none waits hidden
                  <If when={(props.shown?.() ?? true) && index() === i()}>
                    <Video
                      testID="video-player"
                      src={p()}
                      controls
                      style={{ width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#000000" }}
                    />
                  </If>
                }
              >
                <Scroll
                  ref={(r: ScrollRef) => { zooms[i()] = r; }}
                  testID={`image-zoom-${i()}`}
                  minimumZoomScale={1}
                  maximumZoomScale={ZOOM_MAX}
                  centerContent
                  scrollEventThrottle={50}
                  onScroll={(e) => scales[i()]?.set(e.zoomScale)}
                  scrollbar={false}
                  style={{ flex: 1 }}
                >
                  <ImageMenu src={p()} name={props.names?.[i()] ?? attachmentName(p())}>
                    <View
                      accessibilityLabel={L("Close image", "关闭大图")}
                      // zoomed in, a press zooms back out; at full view it closes
                      onPress={() => ((scales[i()]?.() ?? 1) > 1.01 ? zooms[i()]?.zoomTo({ scale: 1 }) : props.onClose())}
                      style={{ width: page().width || "100%", height: page().height || "100%", alignItems: "center", justifyContent: "center", cursor: "zoom-out" }}
                    >
                      <Image src={p()} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                    </View>
                  </ImageMenu>
                </Scroll>
              </If>
            </CarouselItem>
          )}
        </Each>
      </CarouselContent>
      <If when={props.urls.some(isVideo)}>
        {/* a press on a video reaches its controls, so it closes from here */}
        <View
          testID="media-close"
          role="button"
          accessibilityLabel={L("Close", "关闭")}
          onPress={props.onClose}
          style={{ position: "absolute", top: 8, right: 8, width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: alpha("#000000", 0.45), backdropFilter: "blur(12px)", cursor: "pointer" }}
        >
          <Icon name="close" size={16} tint="#ffffff" />
        </View>
      </If>
      {/* phones page by swipe: the side arrows only cover the image there */}
      <If when={many && !touch}>
        <CarouselPrevious testID="image-prev" accessibilityLabel={L("Previous image", "上一张")} style={side(true)}><Icon name="back" size={18} tint="#ffffff" /></CarouselPrevious>
        <CarouselNext testID="image-next" accessibilityLabel={L("Next image", "下一张")} style={side(false)}><Icon name="chevron" size={18} tint="#ffffff" /></CarouselNext>
      </If>
      {/* desktops: a mouse has no pinch (only macOS zooms on Control + wheel), so zoom buttons; phones pinch */}
      <If when={!touch && !isVideo(props.urls[index()] ?? "")}>
        <View style={{ position: "absolute", bottom: 8, right: 8, flexDirection: "row", gap: 6 }}>
          <View testID="image-zoom-out" role="button" accessibilityLabel={L("Zoom out", "缩小")} disabled={!zoomed()} onPress={() => zoomBy(1 / ZOOM_STEP)} style={zoomButton(!zoomed())}>
            <Text style={{ fontSize: 18, lineHeight: 20, color: "#ffffff" }}>−</Text>
          </View>
          <View testID="image-zoom-in" role="button" accessibilityLabel={L("Zoom in", "放大")} disabled={atMax()} onPress={() => zoomBy(ZOOM_STEP)} style={zoomButton(atMax())}>
            <Text style={{ fontSize: 18, lineHeight: 20, color: "#ffffff" }}>+</Text>
          </View>
        </View>
      </If>
      <If when={many}>
        <View style={{ position: "absolute", bottom: 8, alignSelf: "center", paddingHorizontal: 10, height: 24, borderRadius: 12, justifyContent: "center", backgroundColor: alpha("#000000", 0.45), backdropFilter: "blur(12px)" }}>
          <Text style={{ fontSize: 12, color: "#ffffff", fontVariant: ["tabular-nums"] }}>{`${index() + 1} / ${props.urls.length}`}</Text>
        </View>
      </If>
    </Carousel>
  );
}

/** The report open in the chat's reader pane: one at a time, shared by every file card in the timeline. */
type DocRef = { src: string; name: string; at?: string };
const reading = signal<DocRef | null>(null);
/** The page the reader belongs to (a channel or a task); a report opened on one page never shows on another. */
const readerAt = signal("");
/** Report bodies already fetched, so reopening or switching back is instant. Bounded, newest kept; a failed one loads again when reopened or retried. */
type DocBody = { text: string | null; error: string };
const DOC_CACHE_MAX = 16;
const docCache = new Map<string, Signal<DocBody>>();
function clearDocCache() {
  docCache.clear();
  docTitles.clear();
  reading.set(null);
}
function loadDoc(src: string, body: Signal<DocBody>) {
  body.set({ text: null, error: "" });
  void hubFetch(src)
    .then(async (r) => {
      if (!r.ok) return body.set({ text: null, error: r.status === 404 ? L("This file has expired.", "这个文件已过期。") : L(`Couldn’t load (${r.status})`, `读取失败（${r.status}）`) });
      const text = stripFrontMatter(await r.text());
      noteTitle(src, text);
      body.set({ text, error: "" });
    })
    .catch(() => {
      body.set({ text: null, error: L("Can’t reach the server", "连不上服务器") });
    });
}
/** Report titles (first `# ` heading) for the reader's list, kept for the session: a string each, so never evicted. */
const docTitles = new Map<string, Signal<string | null>>();
function noteTitle(src: string, text: string) {
  const t = docTitle(text);
  const hit = docTitles.get(src);
  if (hit) hit.set(t);
  else docTitles.set(src, signal(t));
}
/** A report's title, fetched once when it is first listed; null until known or when it has no heading. */
function titleOf(src: string): string | null {
  let hit = docTitles.get(src);
  if (!hit) {
    hit = signal<string | null>(null);
    docTitles.set(src, hit);
    const cached = docCache.get(src);
    const text = cached && untracked(cached).text;
    if (text != null) hit.set(docTitle(text));
    else void hubFetch(src).then(async (r) => { if (r.ok) noteTitle(src, stripFrontMatter(await r.text())); }).catch(() => {});
  }
  return hit();
}
function docBody(src: string) {
  const hit = docCache.get(src);
  if (hit) {
    docCache.delete(src);
    docCache.set(src, hit);
    if (untracked(hit).error) loadDoc(src, hit);
    return hit;
  }
  const body = signal<DocBody>({ text: null, error: "" });
  docCache.set(src, body);
  while (docCache.size > DOC_CACHE_MAX) docCache.delete(docCache.keys().next().value!);
  loadDoc(src, body);
  return body;
}
function retryDoc(src: string, body: Signal<DocBody>) {
  if (!docCache.has(src)) {
    docCache.set(src, body);
    while (docCache.size > DOC_CACHE_MAX) docCache.delete(docCache.keys().next().value!);
  }
  loadDoc(src, body);
}

/** A Markdown report attached to a message: a file card that opens the report in the chat's reader pane. */
/** A long paste waiting in the composer: a Markdown file tile the size of an image thumbnail. */
function PastedDoc(props: { name: string; size: number }) {
  return (
    <View testID="pasted-doc" accessibilityLabel={props.name} style={{ width: props.size, height: props.size, borderRadius: radius.inset, borderCurve: "continuous", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center", gap: 3 }}>
      <Icon name="document" size={18} tint={colors.muted} />
    </View>
  );
}

function DocAttachment(props: { src: string; name: string; testID?: string }) {
  const active = () => reading()?.src === props.src && reading()?.at === readerAt();
  const stem = () => props.name.replace(/\.(md|markdown)$/i, "");
  return (
    <View
      testID={props.testID ?? "doc-attachment"}
      role="button"
      accessibilityLabel={L(`Open ${props.name}`, `打开 ${props.name}`)}
      accessibilityState={{ selected: active() }}
      onPress={() => reading.set(active() ? null : { src: props.src, name: props.name, at: readerAt() })}
      hoverStyle={active() ? undefined : { backgroundColor: alpha(colors.text, 0.07) }}
      style={{
        flexDirection: "row", alignItems: "center", gap: 10, width: 480, maxWidth: "100%", paddingVertical: 8, paddingHorizontal: 10,
        borderRadius: radius.inset, borderCurve: "continuous", cursor: "pointer",
        backgroundColor: active() ? alpha(colors.info, 0.08) : alpha(colors.text, 0.04),
      }}
    >
      <Icon name="document" size={18} tint={active() ? colors.info : colors.muted} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ fontSize: 14, lineHeight: 19, fontWeight: "600", color: colors.text, numberOfLines: 2 }}>{stem()}</Text>
        <Text style={{ fontSize: 12, lineHeight: 16, color: active() ? colors.info : colors.faint }}>
          {active() ? L("Markdown · Reading", "Markdown · 正在阅读") : L("Markdown · Report", "Markdown · 报告")}
        </Text>
      </View>
      <Icon name="chevron" size={14} tint={active() ? colors.info : colors.faint} />
    </View>
  );
}

/**
 * macOS sends Copy to the input that has the keyboard, so with a box still focused, text selected on the page above it
 * cannot be copied (NSH before #1410). A press on a page with no input of its own (a task's conversation, the reader)
 * gives the keyboard back to the window, as the main timeline does for its composer.
 */
const releaseKeyboard = () => { if (platform.os === "macos") Keyboard.dismiss(); };

const DOC_SCALES = [0.875, 1, 1.125, 1.25, 1.4];
/** The reader's text column, its side padding included. */
const DOC_COLUMN = 760;
/** The most a wide table reaches past the text on each side, so on a very wide window it still belongs to the text. */
const DOC_TABLE_ROOM = 200;
/** The narrowest reader that also lists recent reports: a 220pt list plus room for the text. */
const DOC_LIST_MIN_PANE = 600;
/** The reader's report list is folded away to give the text the whole pane; kept for the session. */
const docListShut = signal(false);
/** A report's day in the switcher: "12-01 14:05". */
const docDay = (ts: string) => { const d = new Date(ts); const p = (n: number) => String(n).padStart(2, "0"); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
/**
 * The report reader, with its own text zoom. A report in a message opens it in a dialog over the window (`dialog`, a
 * sheet on phones) that closes with Escape, a press beside it or its close button; the Reports page (`page`) shows it
 * inline beside the list of every report, with no close or maximize button.
 */
function DocPane(props: { doc: DocRef; wide: boolean; mode?: "dialog" | "page"; expanded?: boolean; onExpand?: () => void; onClose?: () => void; /** Reports to switch between, newest first. */ docs?: (DocRef & { ts: string })[]; onPick?: (d: DocRef) => void; /** The pane's width. */ width?: number }) {
  const others = () => props.docs ?? [];
  // the list beside the text only while the text keeps a reading width; narrower, the title switches reports
  const listable = () => props.wide && others().length > 1 && (props.width ?? Infinity) >= DOC_LIST_MIN_PANE;
  const listed = () => listable() && !docListShut();
  const at = () => others().findIndex((d) => d.src === props.doc.src);
  // older is further down the list; the buttons wrap at neither end
  const go = (by: number) => { const i = at() + by; const d = others()[i]; if (i >= 0 && d) props.onPick?.(d); };
  // maximized, the dialog fills the window and its bar shares the row with the window controls (traffic lights on the
  // left on macOS, caption buttons on the right on Windows and Linux): keep the buttons clear of them
  const edge = () => hasWindow && props.mode === "dialog" && !!props.expanded;
  const step = signal(1);
  const padding = () => (props.wide ? 28 : 20);
  // looked up once per report, so a re-render never fetches again by itself
  const cell = computed(() => { const src = props.doc.src; return untracked(() => docBody(src)); });
  const body = () => cell()();
  // a switch shows the new title and a loading line at once; the report's text renders on the next frame, so a long
  // report never holds up the click
  const shown = signal("");
  effect(() => {
    const src = props.doc.src;
    const t = setTimeout(() => shown.set(src), 16);
    cleanup(() => clearTimeout(t));
  });
  // only a report with a table takes the classes: TextView lays a very long list out in full when it has any
  const tables = () => (/\||<table/i.test(body().text ?? "") ? wideTables(DOC_COLUMN, padding(), DOC_TABLE_ROOM) : undefined);
  const ready = () => shown() === props.doc.src && body().text !== null;
  const btn = (p: { id: string; icon: IconName; label: string; on?: boolean; disabled?: boolean; pop?: boolean; onPress: () => void }) => (
    <IconButton testID={p.id} icon={p.icon} label={p.label} size="sm" selected={p.on} disabled={p.disabled} pop={p.pop} onPress={p.onPress} />
  );
  return (
    <View testID="doc-reader" style={{ flex: 1, minWidth: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, height: size.bar, paddingLeft: 14 + (edge() ? titleBar().left : 0), paddingRight: 8 + (edge() ? titleBar().right : 0), borderBottomWidth: 0.5, borderColor: surfaceEdge(), backgroundColor: colors.background }}>
        <If when={listable()} else={<Icon name="document" size={16} tint={colors.muted} />}>
          {btn({ id: "doc-list-toggle", icon: "contents", label: docListShut() ? L("Show report list", "显示报告列表") : L("Hide report list", "隐藏报告列表"), pop: false, onPress: () => docListShut.set(!docListShut()) })}
        </If>
        <If when={!listed() && others().length > 1} else={
          <Text testID="doc-title" style={{ flex: 1, minWidth: 0, marginLeft: 8, marginRight: 6, fontSize: 13.5, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{props.doc.name}</Text>
        }>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", marginLeft: 4, marginRight: 6 }}>
            <Menu
              align="start"
              offset={4}
              margin={8}
              popupStyle={touch ? menuPopup() : { ...menuBox(), maxWidth: 420, maxHeight: 420 }}
              popupStartingStyle={touch ? undefined : menuEnter("bottom")}
              trigger={
                <View role="button" testID="doc-switch" accessibilityLabel={L("Recent reports", "最近的报告")} hoverStyle={{ backgroundColor: alpha(colors.text, 0.05) }}
                  style={{ flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, height: 28, paddingHorizontal: 6, borderRadius: radius.control, cursor: "pointer" }}>
                  <Text testID="doc-title" style={{ flexShrink: 1, minWidth: 0, fontSize: 13.5, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{props.doc.name}</Text>
                  <Icon name="chevron-down" size={13} tint={colors.faint} />
                </View>
              }
            >
              <MenuPanel>
                {others().map((r) => { const d = () => r; return (
                    <MenuRow testID="doc-switch-item" icon={d().src === props.doc.src ? "check" : "document"} onSelect={() => props.onPick?.(d())}>
                      <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, fontSize: 13.5, color: colors.text, fontWeight: d().src === props.doc.src ? "600" : "400" }}>{titleOf(d().src) ?? d().name}</Text>
                      <Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{docDay(d().ts)}</Text>
                    </MenuRow>
                ); })}
              </MenuPanel>
            </Menu>
          </View>
        </If>
        <If when={others().length > 1}>
          {btn({ id: "doc-newer", icon: "chevron-up", label: L("Newer report", "较新的报告"), disabled: at() <= 0, onPress: () => go(-1) })}
          {btn({ id: "doc-older", icon: "chevron-down", label: L("Older report", "较早的报告"), disabled: at() < 0 || at() >= others().length - 1, onPress: () => go(1) })}
        </If>
        {btn({ id: "doc-zoom-out", icon: "zoom-out", label: L("Smaller text", "缩小文字"), disabled: step() === 0, onPress: () => step.set(Math.max(0, step() - 1)) })}
        <Text testID="doc-scale" style={{ width: 36, textAlign: "center", fontSize: 11.5, fontVariant: ["tabular-nums"], color: colors.faint }}>{`${Math.round(DOC_SCALES[step()] * 100)}%`}</Text>
        {btn({ id: "doc-zoom-in", icon: "zoom-in", label: L("Larger text", "放大文字"), disabled: step() === DOC_SCALES.length - 1, onPress: () => step.set(Math.min(DOC_SCALES.length - 1, step() + 1)) })}
        {/* the hub serves Markdown as an attachment (backend/cloud/src/uploads.ts), so opening the file saves it */}
        {btn({ id: "doc-download", icon: "download", label: L("Download", "下载"), onPress: () => void openUrl(props.doc.src).catch(() => {}) })}
        <If when={props.wide && props.mode !== "page" && props.onExpand}>
          {btn({ id: "doc-expand", icon: props.expanded ? "minimize" : "maximize", label: props.expanded ? L("Restore reader", "还原阅读栏") : L("Maximize reader", "放大阅读栏"), on: props.expanded, pop: false, onPress: () => props.onExpand?.() })}
        </If>
        <If when={props.mode !== "page"}>
          {btn({ id: "doc-close", icon: "close", label: L("Close reader", "关闭阅读栏"), onPress: () => props.onClose?.() })}
        </If>
      </View>
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
      <If when={listed()}>
        {/* every recent report stays listed beside the text, so switching is one click */}
        <Scroll testID="doc-list" fadingEdgeLength={LIST_FADE} style={{ width: 220, flexShrink: 0, borderRightWidth: 0.5, borderColor: surfaceEdge() }}>
          <View style={{ padding: 6, gap: 1 }}>
            {others().map((r) => { const d = () => r; const on = () => d().src === props.doc.src; return (
              <View role="button" testID="doc-list-item" accessibilityLabel={titleOf(d().src) ?? d().name} onPress={() => { if (!on()) props.onPick?.(d()); }}
                hoverStyle={{ backgroundColor: alpha(colors.text, 0.05) }}
                style={{ gap: 2, paddingHorizontal: 8, paddingVertical: 6, borderRadius: radius.control, cursor: "default", backgroundColor: on() ? alpha(colors.text, 0.08) : "transparent" }}>
                <Text style={{ fontSize: 13, color: colors.text, fontWeight: on() ? "600" : "400", numberOfLines: 2 }}>{titleOf(d().src) ?? d().name}</Text>
                <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{docDay(d().ts)}</Text>
              </View>
            ); })}
          </View>
        </Scroll>
      </If>
      <Scroll class="@container" style={{ flex: 1 }} onTouchStartCapture={releaseKeyboard}>
        <View selectable style={{ width: "100%", maxWidth: DOC_COLUMN, alignSelf: "center", gap: 12, paddingHorizontal: padding(), paddingTop: 28, paddingBottom: 48 }}>
          <If when={ready()} else={
            <View style={{ gap: 10, alignItems: "flex-start" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <If when={!body().error}><Spinner size={12} tint={colors.faint} /></If>
                <Text testID="doc-status" style={{ fontSize: 14, color: body().error ? colors.danger : colors.faint }}>{body().error || L("Loading…", "读取中…")}</Text>
              </View>
              <If when={body().error}>
                <Button label={L("Retry", "重试")} onPress={() => retryDoc(props.doc.src, cell())} testID="doc-retry" />
              </If>
            </View>
          }>
            <Rich text={body().text ?? ""} scale={DOC_SCALES[step()]} report classes={tables()} />
          </If>
        </View>
      </Scroll>
      </View>
    </View>
  );
}

/**
 * The Reports page, under the main chat in the sidebar: every Markdown report the team attached to a message, newest
 * first. Wide, the list sits beside the open report (the newest until another is picked); narrow, it is the whole page
 * and a report opens in the reader dialog or sheet.
 */
function ReportsPage(props: { docs: (DocRef & { ts: string })[]; wide: boolean; width: number; onOpen: (d: DocRef) => void }) {
  const picked = signal<string | null>(null);
  const current = () => props.docs.find((d) => d.src === picked()) ?? props.docs[0];
  return (
    <View testID="reports" style={{ flex: 1, minWidth: 0 }}>
      <If when={props.docs.length} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 6 }}>
          <Icon name="document" size={22} tint={colors.faint} />
          <Text testID="reports-empty" style={{ fontSize: 14, color: colors.muted, textAlign: "center" }}>{L("No reports yet", "还没有报告")}</Text>
          <Text style={{ fontSize: 12.5, color: colors.faint, textAlign: "center" }}>{L("Markdown reports the team attaches to messages are listed here.", "成员附在消息里的 Markdown 报告会列在这里。")}</Text>
        </View>
      }>
        <If when={props.wide} else={
          <Scroll testID="reports-list" fadingEdgeLength={LIST_FADE} style={{ flex: 1 }}>
            <View style={{ padding: 8, gap: 1 }}>
              {props.docs.map((r) => { const d = () => r; return (
                <View role="button" testID="reports-item" accessibilityLabel={titleOf(d().src) ?? d().name} onPress={() => props.onOpen(d())}
                  hoverStyle={{ backgroundColor: alpha(colors.text, 0.05) }}
                  style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 10, borderRadius: radius.control }}>
                  <Icon name="document" size={17} tint={colors.muted} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: 14.5, color: colors.text, numberOfLines: 2 }}>{titleOf(d().src) ?? d().name}</Text>
                    <Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{docDay(d().ts)}</Text>
                  </View>
                  <Icon name="chevron" size={14} tint={colors.faint} />
                </View>
              ); })}
            </View>
          </Scroll>
        }>
          <DocPane mode="page" doc={current()!} wide docs={props.docs} width={props.width} onPick={(d) => picked.set(d.src)} />
        </If>
      </If>
    </View>
  );
}

// ---------------------------------------------------------------- timeline

/** Messages the hub just confirmed: a quiet check beside their timestamp fades away. */
const justSent = signal<Set<string>>(new Set());
const SENT_CHECK_MS = 1600;
function markSent(id: string | undefined) {
  if (!id) return;
  justSent.update((s) => new Set(s).add(id));
  setTimeout(() => justSent.update((s) => { const n = new Set(s); n.delete(id); return n; }), SENT_CHECK_MS);
}

/** Delivery feedback shares the timestamp’s visual weight, without a badge or bounce. */
function SentCheck() {
  const still = reduceMotion();
  const fade = createAnimatedValue(still ? 1 : 0);
  if (!still) fade.timing(1, { duration: 150, easing: "easeOut" });
  const t = setTimeout(() => fade.timing(0, { duration: still ? 0 : 300, easing: "easeOut" }), SENT_CHECK_MS - 320);
  cleanup(() => clearTimeout(t));
  return (
    <View
      testID="sent-check"
      accessibilityLabel={L("Sent", "已发送")}
      style={{ width: 14, height: 16, alignItems: "center", justifyContent: "center", opacity: fade }}
    >
      <Icon name="check" size={14} weight={2.2} tint={colors.muted} />
    </View>
  );
}

/**
 * A notice floating over the timeline (回到底部, 已发送, the connection notices): Liquid Glass where it is drawn, a light
 * fill over it; Linux and Android before 12 draw no backdrop, so it stays opaque there or the messages show through.
 */
const noticeGlass = (cornerRadius: number): ViewStyle => clearGlassPill({ radius: cornerRadius, interactive: false, tone: "neutral" });

type SendState = "sent" | "failed";
/** How long the floating status stays once the message is sent (or failed), fade-out included. */
const SEND_STATUS_MS = 1600;
/**
 * Above the composer while the reader is up in the history: 已发送 as soon as the message joins the timeline below (or
 * 发送失败 when it could not be delivered), then fades away. Glass like the back-to-bottom pill; it rises in, and the check pops in.
 */
function SendStatusPill(props: { state: SendState }) {
  const still = reduceMotion();
  const show = createAnimatedValue(still ? 1 : 0);
  const rise = createAnimatedValue(still ? 0 : 8);
  if (!still) {
    show.timing(1, { duration: 180, easing: "easeOut" });
    rise.timing(0, { duration: 220, easing: "easeOut" });
  }
  const pop = createAnimatedValue(0);
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(fadeTimer));
  effect(() => {
    const st = props.state;
    untracked(() => {
      if (st === "failed") show.timing(1, { duration: 0 }); // it may have begun to fade as 已发送
      if (st === "sent") pop.timing(1, { duration: still ? 0 : 200, easing: "easeOut" });
      clearTimeout(fadeTimer);
      fadeTimer = setTimeout(() => show.timing(0, { duration: still ? 0 : 260, easing: "easeIn" }), SEND_STATUS_MS - 300);
    });
  });
  const tint = () => (props.state === "failed" ? colors.danger : colors.text);
  return (
    <View
      testID="send-status"
      accessibilityLabel={props.state === "sent" ? L("Sent", "已发送") : L("Failed to send", "发送失败")}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 32,
        paddingHorizontal: 14,
        ...noticeGlass(16),
        opacity: show,
        transform: [{ translateY: rise }],
      }}
    >
      <If when={props.state === "sent"}>
        <View style={{ opacity: pop, transform: [{ scale: pop }] }}><Icon name="check" size={14} weight={2.2} tint={colors.text} /></View>
      </If>
      <If when={props.state === "failed"}><Icon name="close" size={14} tint={colors.danger} /></If>
      <Text style={{ fontSize: 13, fontWeight: "500", color: tint() }}>
        {props.state === "sent" ? L("Sent", "已发送") : L("Failed to send", "发送失败")}
      </Text>
    </View>
  );
}

/** A message the owner sent that the hub has not confirmed yet: it reads as sent unless delivery fails. */
type Outgoing = { id: string; ts: string; text: string; ref: string | null; files: Attachment[]; state: "held" | "sending" | "failed"; channel?: string };

/** Each agent's own color and mark, the same everywhere it appears (stable by its id). */
const MARKS = ["★", "◆", "▲", "●", "✦", "☾", "✿", "♪"];
/** From this window width on, the app lays out for a desktop or tablet rather than a phone. */
const WIDE = 860;
/**
 * A touch screen roomy both ways (iOS's regular width and height: iPhone Duo's inner display, an iPad mini upright)
 * gets the sidebar beside the chat too, as Apple asks; a phone, or iPhone Duo's outer display, stays a phone.
 */
const ROOMY = 640;
/** Whether the window lays out wide (the sidebar beside the pages) rather than as a phone. */
const isWide = () => {
  const { width, height } = windowSize();
  return width >= WIDE || (touch && width >= ROOMY && height >= ROOMY);
};

function persona(from: string): { tint: string; mark: string } {
  const id = from.split("@")[0].toLowerCase();
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { tint: token(`agent-${(h % 8) + 1}` as "agent-1"), mark: MARKS[(h >>> 3) % MARKS.length] };
}

function Avatar(props: { from: string; small?: boolean; testID?: string }) {
  // The hub speaks as 顺风耳 (avatars.ts); the grey dot only if a hub sender ever has no avatar.
  const hubbed = isHub(props.from) && avatarOf(props.from) === null;
  const p = persona(props.from);
  const box = props.small ? 22 : 36;
  return (
    <View
      testID={props.testID}
      accessibilityLabel={displayName(props.from)}
      style={{
        width: box,
        height: box,
        borderRadius: box / 2,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hubbed ? colors.raised : alpha(p.tint, 0.16),
      }}
    >
      <If when={hubbed} else={
        <If when={avatarOf(props.from) !== null} else={<>
          <Text style={{ fontSize: props.small ? 12 : 16, fontWeight: "700", color: p.tint }}>{displayName(props.from).slice(0, 1).toUpperCase()}</Text>
          <If when={!props.small}>
            <View style={{ position: "absolute", right: -3, bottom: -3, width: 17, height: 17, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: colors.background }}>
              <Text style={{ fontSize: 10, lineHeight: 12, color: p.tint }}>{p.mark}</Text>
            </View>
          </If>
        </>}>
          <Image src={avatarOf(props.from) ?? ""} style={{ width: box, height: box, borderRadius: box / 2 }} />
        </If>
      }>
        <View style={{ width: props.small ? 8 : 12, height: props.small ? 8 : 12, borderRadius: 6, backgroundColor: colors.muted }} />
      </If>
    </View>
  );
}

/** The label of an option button: the option's own text when the hub gives one ("B: 升级"). */
function optionText(e: HubEvent, c: string): string {
  if (c === "all" || c === "none") return choiceLabel(c);
  const full = (e.options ?? []).find((o) => new RegExp(`^\\s*${c}\\s*([:：.、)]|\\s)`).test(o));
  // a button can't hold a link: a GitHub PR / issue URL reads as "nsh#747"
  return full ? shortGitHubRefs(full.trim()) : choiceLabel(c);
}

/** Plain text that can't hold a link (buttons, notifications): a GitHub PR / issue URL reads as "nsh#747". */
function shortGitHubRefs(text: string): string {
  return text.replace(/https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/(?:pull|issues)\/(\d+)\/?/g, "$1#$2");
}

type Proposal = { n: string; title: string; agent: string; note: string };
/** The items of an approval batch, from either message format ("1. [agent] title (source)" or "1. 标题（agent）"). */
function proposalsOf(text: string): Proposal[] {
  const out: Proposal[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\\\s*$/, "").replace(/\*\*/g, "").trim();
    const m = line.match(/^(\d+)[.、]\s*(.+)$/);
    if (!m) continue;
    let rest = m[2], agent = "", note = "";
    const a = rest.match(/^\[([\w-]+)\]\s*/);
    if (a) { agent = a[1]; rest = rest.slice(a[0].length); }
    const src = rest.match(/\s*[(（]((?:routine|followup|approved)[^)）]*)[)）]\s*$/);
    if (src) {
      rest = rest.slice(0, src.index);
      const [kind, ref] = src[1].split(":");
      note = kind === "routine" ? L("Routines", "例行任务") : kind === "followup" && ref ? L(`Follow-up to ${ref}`, `接着 ${ref}`) : "";
    }
    const who = rest.match(/\s*[(（]([\w-]+)[)）]\s*$/);
    if (!agent && who) { agent = who[1]; rest = rest.slice(0, who.index); }
    rest = rest.replace(/\s*·\s*\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}\s*$/, "").trim();
    out.push({ n: m[1], title: rest, agent, note });
  }
  return out;
}

/** The checklist items of a card: an approval batch from its text, a next-steps menu from its options. */
function menuItems(e: HubEvent): Proposal[] {
  return proposalsOf(e.kind === "menu" ? (e.options ?? []).join("\n") : e.text);
}

/** An approval batch as a checklist: tick what may start, then approve. */
function ProposalList(props: { event: HubEvent; selection: Map<string, Signal<Set<string>>>; done: boolean; onAnswer: (ref: string, choice: string) => void; onReply: (ref: string) => void }) {
  const e = props.event;
  // a next-steps menu is the same checklist: several items may start at once (D-0215 was answered by typing "1,2")
  const menu = e.kind === "menu";
  const items = menuItems(e);
  let picked = props.selection.get(e.id);
  if (!picked) { picked = signal<Set<string>>(new Set()); props.selection.set(e.id, picked); }
  const selection = picked;
  const toggle = (n: string) => selection.update((s) => { const x = new Set(s); x.has(n) ? x.delete(n) : x.add(n); return x; });
  const answer = (c: string) => props.onAnswer(e.ref!, c);
  return (
    <>
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 }}>
        <Text style={{ fontSize: size.small, color: colors.muted }}>{menu ? L(`Next steps: check the ones to do (${items.length} options)`, `下一步做哪些？勾选要做的（共 ${items.length} 项）`) : L(`The team wants to do ${items.length} things. Check the ones to start:`, `团队想做这 ${items.length} 件事，勾选同意开始的：`)}</Text>
      </View>
      <View style={{ paddingHorizontal: 8, paddingBottom: 8 }}>
        <Each of={items}>
          {(it) => {
            const on = () => selection().has(it().n);
            return (
              <View
                role="checkbox"
                accessibilityState={{ checked: on() }}
                accessibilityLabel={it().title}
                testID={`proposal-${e.ref}-${it().n}`}
                onPress={props.done ? undefined : () => toggle(it().n)}
                hoverStyle={props.done ? undefined : { backgroundColor: alpha(colors.text, 0.04) }}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 8, paddingVertical: 8, borderRadius: 8, cursor: props.done ? "default" : "pointer", opacity: props.done ? 0.5 : 1 }}
              >
                <View style={{ marginTop: 1, width: 16, height: 16, borderRadius: 4, borderWidth: on() ? 0 : 1.5, borderColor: colors.fieldBorder, backgroundColor: on() ? colors.accentFill : "transparent", alignItems: "center", justifyContent: "center" }}>
                  <If when={on()}><Icon name="check" size={12} tint={colors.onAccent} /></If>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ numberOfLines: 2, fontSize: font.sm, lineHeight: leading.sm, color: colors.text, cursor: props.done ? "default" : "pointer" }}>{it().title}</Text>
                  <Text style={{ fontSize: size.tiny, color: colors.faint, cursor: props.done ? "default" : "pointer" }}>{[it().agent && displayName(it().agent), it().note].filter(Boolean).join(" · ")}</Text>
                </View>
              </View>
            );
          }}
        </Each>
      </View>
      <If when={!props.done}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 2, paddingBottom: 16 }}>
          <Button testID={`approve-${e.ref}`} label={selection().size ? L(`Approve selected (${selection().size})`, `批准所选（${selection().size}）`) : L("Approve selected", "批准所选")} variant="primary" disabled={!selection().size}
            onPress={() => answer([...selection()].sort((a, b) => +a - +b).join(","))} />
          <Button testID={`opt-${e.ref}-all`} label={L("Approve all", "全部批准")} variant="secondary" onPress={() => answer(menu ? "全部" : "all")} />
          <Button testID={`opt-${e.ref}-none`} label={L("None", "都不要")} variant="ghost" onPress={() => answer(menu ? "都不要" : "none")} />
          <View style={{ flex: 1 }} />
          <Button testID={`other-${e.ref}`} label={L("Other instructions…", "其他指示…")} variant="ghost" onPress={() => props.onReply(e.ref!)} />
        </View>
      </If>
    </>
  );
}

/** An answer to a card, as plain words: "P-0002 6,7,8" → "批准 6、7、8". */
/** The answer that sets a question aside (the hub's decisions.IGNORE). */
const IGNORE = "忽略";

function answerText(t: string): string {
  const [, ref, rest] = t.match(/^([DLP]-[A-Z]?\d{4}) (.+)$/) ?? [, "", t];
  const a = rest.trim();
  if (ref.startsWith("P-") || /^\d+(\s*[,，]\s*\d+)+$/.test(a)) {
    if (/^(all|全部)$/i.test(a)) return L("Approve all", "全部批准");
    if (/^(none|都不要)$/i.test(a)) return L("None", "都不要");
    if (/^\d+(\s*[,，]\s*\d+)*$/.test(a)) { const items = a.split(/\s*[,，]\s*/); return L(`Approve ${items.join(", ")}`, `批准 ${items.join("、")}`); }
  }
  return a === IGNORE ? L("Ignored", "忽略") : L(`Chose ${a}`, `选 ${a}`);
}

/** The first line of a card's text, as plain words: what an answer replies to. */
function askLine(text: string): string {
  return (text.split("\n").find((l) => l.trim()) ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*`_]/g, "").replace(/\\$/, "").trim();
}

/** A message's quick actions under it (like ChatGPT's): copy its text, reply to what it is about. Shown on hover
 * on a desktop, always on a phone (no hover there). */
function MsgActions(props: { text: string; show: () => boolean; onReply?: () => void; align?: "flex-start" | "flex-end"; id: string; unread?: () => boolean; onToggleRead?: () => void }) {
  const copied = signal(false);
  let t: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(t));
  const copy = () => {
    void Clipboard.writeText(props.text.trim()).then(() => {
      copied.set(true);
      clearTimeout(t);
      t = setTimeout(() => copied.set(false), 1500);
    }, () => {});
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", alignSelf: props.align ?? "flex-start", gap: 6, height: touch ? 36 : 24, marginLeft: props.align === "flex-end" ? 0 : -4, opacity: props.show() || copied() ? 1 : 0, transitionProperty: "opacity", transitionDuration: 120 }}>
      <If when={props.onToggleRead}>
        <Button
          testID={`toggle-read-${props.id}`}
          size="sm"
          variant="ghost"
          accessibilityLabel={props.unread?.() ? L("Mark as read", "标为已读") : L("Mark as unread", "标为未读")}
          label={props.unread?.() ? L("Mark read", "标为已读") : L("Mark unread", "标为未读")}
          onPress={() => props.onToggleRead?.()}
        />
      </If>
      <IconButton testID={`copy-${props.id}`} icon={copied() ? "check" : "copy"} label={copied() ? L("Copied", "已复制") : L("Copy", "复制")} size="sm" tooltip={false} onPress={copy} />
      <If when={props.onReply}>
        <IconButton testID={`reply-${props.id}`} icon="reply" label={L("Reply", "回复")} size="sm" tooltip={false} onPress={() => props.onReply?.()} />
      </If>
    </View>
  );
}

function OwnerBubble(props: { hub: Hub; event: HubEvent; out?: Outgoing; onRetry?: () => void; onRecall?: () => void; onRef?: (ref: string) => void }) {
  const e = props.event;
  // an answer sent from the sidebar or a card ("D-0015 忽略") names its card in the text, not in `ref`
  const ref = e.ref ?? e.text.match(/^([DLP]-[A-Z]?\d{4}) \S/)?.[1];
  const over = signal(false);
  // a reply to an agent's message about a task quotes that message (the last one about it before this)
  const said = () => [...props.hub.events()].reverse().find((x) => x.ref === ref && x.ts <= e.ts && x.kind !== "owner" && !isHub(x.from));
  // the message the preview shows: the card it answers, else the agent's message about the task
  const original = () => (ref ? props.hub.events().find((x) => x.ref === ref && isAsk(x)) ?? said() : undefined);
  const peek = signal(false);
  const asked = () => (ref ? askLine(props.hub.events().find((x) => x.ref === ref && isAsk(x))?.text ?? "") || (props.hub.status()?.decisions.find((d) => d.id === ref)?.question ?? "")
    || (/^T-/.test(ref) && said() ? `${displayName(said()!.from)}${L(": ", "：")}${firstLine(said()!.text)}` : "") : "");
  // "选 A" alone says little: the option's own words go under it, without the "A:" it already shows
  const chosen = () => {
    const card = ref && props.hub.events().find((x) => x.ref === ref && isAsk(x));
    const a = e.text.match(/^[DLP]-[A-Z]?\d{4} (\S+)$/)?.[1];
    if (!card || !a || !(card.options ?? []).length) return "";
    const t = optionText(card, a);
    return t === choiceLabel(a) ? "" : t.replace(new RegExp(`^\\s*${a}\\s*[:：.、)]?\\s*`, "i"), "");
  };
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingVertical: 8 }} onMouseEnter={() => over.set(true)} onMouseLeave={() => over.set(false)}>
      <View style={{ maxWidth: "82%", minWidth: 0, flexShrink: 1, alignItems: "flex-end", gap: 4 }}>
        <If
          when={props.out?.state === "failed"}
          else={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: touch ? 28 : 24 }}>
              <If when={e.text.trim()}>
                <MsgActions id={e.id} text={/^[DLP]-[A-Z]?\d{4} \S/.test(e.text) && !e.text.includes("\n") ? answerText(e.text) : e.text} show={() => touch || over()} align="flex-end" />
              </If>
              {/* only while it can still be taken back; the row keeps its height when this goes */}
              <If when={props.out?.state === "held"}>
                <View role="button" testID="recall-send" accessibilityLabel={L("Undo", "撤回")} onPress={() => props.onRecall?.()} hoverStyle={hovered()} style={{ height: touch ? 28 : 24, paddingHorizontal: 6, borderRadius: 6, justifyContent: "center", cursor: "pointer" }}>
                  <Text style={{ fontSize: size.tiny, fontWeight: "600", color: colors.muted }}>{L("Undo", "撤回")}</Text>
                </View>
              </If>
              {/* The delivery mark floats left of the time, so it takes no room and never moves the header row. */}
              <View style={{ position: "relative", justifyContent: "center" }}>
                <If when={justSent().has(e.id)}><View style={{ position: "absolute", left: -18, top: 0, bottom: 0, justifyContent: "center" }}><SentCheck /></View></If>
                <Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{timeOf(e.ts)}</Text>
              </View>
            </View>
          }
        >
          <View role="button" onPress={props.onRetry} accessibilityLabel={L("Retry sending", "重试发送")} style={{ flexDirection: "row", gap: 6 }}>
            <Text style={{ fontSize: size.tiny, color: colors.danger }}>{L("Couldn’t send", "发送失败")}</Text>
            <Text style={{ fontSize: size.tiny, fontWeight: "600", color: colors.danger }}>{L("Retry", "重试")}</Text>
          </View>
        </If>
        {/* what this answers, quoted above the bubble; press previews the original in place, "Go to message" scrolls there */}
        <If when={ref}>
          <Popover
            open={peek()}
            onOpenChange={(o) => peek.set(o.open)}
            placement="bottom"
            align="end"
            offset={6}
            margin={8}
            trigger={
              <View
                role="button"
                testID={`reply-to-${ref}`}
                accessibilityLabel={L(`Preview ${ref}`, `预览 ${ref}`)}
                hoverStyle={{ opacity: 1 }}
                style={{ cursor: "pointer", opacity: peek() ? 1 : 0.85, flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 360, minWidth: 0, overflow: "hidden", paddingHorizontal: 4 }}
              >
                <Icon name="reply" size={13} tint={colors.faint} />
                <Text style={{ ...chipText, flexShrink: 0, fontFamily: MONO, fontSize: 12, color: colors.muted }}>{ref}</Text>
                <If when={asked()}>
                  <Text style={{ ...chipText, flexShrink: 1, minWidth: 0, numberOfLines: 1, fontSize: 13, color: colors.faint }}>{asked()}</Text>
                </If>
              </View>
            }
          >
            {/* No padding on the card: the body scrolls edge to edge, so its scroll bar sits on the card's edge. */}
            <PopIn style={{ ...popupSurface(), width: 400, maxWidth: "100%", padding: 0, overflow: "hidden" }}>
              <View testID={`reply-preview-${ref}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, minHeight: 44, borderBottomWidth: 0.5, borderBottomColor: surfaceEdge() }}>
                <If when={original()}>
                  <Avatar from={original()!.from} small />
                  <Text style={{ flexShrink: 1, fontSize: size.small, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{displayName(original()!.from)}</Text>
                </If>
                <Text style={{ fontFamily: MONO, fontSize: 12, color: colors.muted }}>{ref}</Text>
                <If when={original()}>
                  <Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{timeOf(original()!.ts)}</Text>
                </If>
                <View style={{ flex: 1 }} />
                <Button testID={`reply-goto-${ref}`} label={L("Go to message", "跳到原消息")} variant="ghost" size="sm" onPress={() => { peek.set(false); props.onRef?.(ref!); }} />
              </View>
              <Scroll style={{ maxHeight: 320 }}>
                <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12 }}>
                  <If when={original()} else={<Text style={{ fontSize: size.small, color: colors.muted, userSelect: "text" }}>{asked() || L("The original message is no longer loaded.", "原消息已不在当前记录里。")}</Text>}>
                    <Rich text={original()!.text} scale={0.9} />
                  </If>
                </View>
              </Scroll>
            </PopIn>
          </Popover>
        </If>
        <If when={e.attachments?.length}>
          <View testID="owner-images" style={{ alignSelf: "stretch", opacity: props.out ? 0.65 : 1 }}>
            <MediaRow hub={props.hub} paths={e.attachments ?? []} gap={6} align="flex-end" />
          </View>
        </If>
        <If when={e.text.trim() || e.ref}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 7,
            borderRadius: 18,
            borderBottomRightRadius: 6,
            backgroundColor: tints.accent,
            gap: 4,
            // long code lines wrap or scroll inside the bubble, never widen it past the column
            maxWidth: "100%",
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          {/^[DLP]-[A-Z]?\d{4} \S/.test(e.text) && !e.text.includes("\n")
            ? <>
                <Text style={{ fontSize: size.text, lineHeight: size.line, fontWeight: "600", color: colors.text, userSelect: "text" }}>{answerText(e.text)}</Text>
                <If when={chosen()}>
                  <Text testID={`answer-option-${ref}`} style={{ fontSize: size.small, lineHeight: 20, color: colors.muted, userSelect: "text" }}>{chosen()}</Text>
                </If>
              </>
            : <Rich text={e.text} />}
        </View>
        </If>
      </View>
    </View>
  );
}

function Message(props: {
  hub: Hub;
  event: HubEvent;
  answered: () => Set<string>;
  /** Where a card's answer or withdrawal is looked up; the live feed by default (a task's page adds its older messages). */
  events?: () => HubEvent[];
  /** The pending ask the keyboard acts on. */
  target: () => string | null;
  onAnswer: (ref: string, choice: string) => void;
  onReply: (ref: string, note?: string) => void;
  selection?: Map<string, Signal<Set<string>>>;
  /** Unread on this device; the dot by the name and the action under the message. */
  unread?: () => boolean;
  onToggleRead?: () => void;
  /** In the main chat: a message about a task carries a light line naming the task and its state, pressed to open it. */
  taskRef?: boolean;
}) {
  const e = props.event;
  const selection = props.selection ?? new Map<string, Signal<Set<string>>>();
  const ask = isAsk(e);
  // an agent's message about a task can be replied to: the reply goes to that task
  const replyable = !ask && !isHub(e.from) && !!e.ref && /^T-\d{4,}$/.test(e.ref);
  const over = signal(false);
  const tag = TAGS()[e.kind];
  // what the message is about, for its bare "#746": the card's options, the task's title, the thread it belongs to
  const about = () => {
    if (!e.ref) return (e.options ?? []).join("\n");
    const s = props.hub.status();
    const task = [...(s?.active ?? []), ...(s?.recent ?? [])].find((t) => t.id === e.ref);
    return [...(e.options ?? []), task?.title ?? "", ...props.hub.events().filter((x) => x.ref === e.ref && x.id !== e.id).map((x) => x.text)].join("\n");
  };
  const body = (
    <View selectable style={{ gap: 10 }}>
      <Rich text={ask ? e.text.replace(/\n*^(?:建议：|Recommended: ).*$/m, "").trimEnd() : e.text} muted={e.kind === "system" && isHub(e.from)} context={about()} />
      <If when={e.attachments?.length}>
        <MediaRow hub={props.hub} paths={e.attachments ?? []} gap={10} />
      </If>
    </View>
  );
  const done = () => !!e.ref && props.answered().has(e.ref);
  const picked = () => (e.ref && done() ? answerOf(props.events?.() ?? props.hub.events(), e.ref) : null);
  const withdrawn = () => (ask && done() ? withdrawalOf(props.events?.() ?? props.hub.events(), e.ref!) : undefined);
  const targeted = () => ask && !done() && props.target() === e.ref;
  const rec = recommended(e);
  // a phone has no width to spare: the avatar sits in the name's row, and the message takes the whole column
  const wide = isWide;
  if (isHub(e.from) && !ask && e.kind === "system" && !e.attachments?.length)
    // top-aligned on one shared line height: baseline alignment drifts once the text carries an inline chip
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 4, paddingLeft: wide() ? 50 : 0 }}>
        <Text style={{ fontSize: 12, lineHeight: 19, paddingTop: 1, color: colors.faint, fontVariant: ["tabular-nums"] }}>{timeOf(e.ts)}</Text>
        <View selectable style={{ flex: 1, minWidth: 0 }}><Rich text={e.text} quiet /></View>
      </View>
    );
  return (
    <View testID={`msg-${e.id}`} style={{ flexDirection: "row", gap: 14, paddingVertical: 10, paddingHorizontal: 10, marginHorizontal: -10, backgroundColor: props.unread?.() ? alpha(colors.info, 0.035) : "transparent", borderRadius: radius.card, transitionProperty: "backgroundColor", transitionDuration: 240 }} onMouseEnter={() => over.set(true)} onMouseLeave={() => over.set(false)}>
      <If when={wide()}><View style={{ position: "relative", alignSelf: "flex-start" }}><Avatar testID={`avatar-column-${e.id}`} from={e.from} /></View></If>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 }}>
          <If when={!wide()}><View style={{ position: "relative" }}><Avatar testID={`avatar-inline-${e.id}`} from={e.from} small /></View></If>
          <Text style={{ fontSize: 14, fontWeight: "600", color: colors.text }}>{displayName(e.from)}</Text>
          <Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{timeOf(e.ts)}</Text>
          <If when={props.unread?.()}>
            <View testID={`unread-dot-${e.id}`} accessibilityLabel={L("Unread", "未读")} style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.info }} />
          </If>
          {tag && !ask ? <Badge label={tag} /> : null}
          <View style={{ flex: 1 }} />
          {/* with a pointer the actions sit in the header and show on hover; a phone keeps them under the message */}
          <If when={!touch && e.text.trim()}>
            <MsgActions id={e.id} text={e.text} show={() => touch || over()} unread={props.unread} onToggleRead={props.onToggleRead} onReply={e.ref && !(ask && !done()) ? () => props.onReply(e.ref!, replyable ? firstLine(e.text) : undefined) : undefined} align="flex-end" />
          </If>
        </View>
        {ask ? (
          <View
            style={{
              marginTop: 6,
              borderRadius: radius.card,
              backgroundColor: seeThrough(colors.surface),
              opacity: 1,
              overflow: "hidden",
              transitionProperty: "opacity",
              transitionDuration: 160,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12 }}>
              <Badge label={tag ?? L("Needs you", "需要你")} variant={done() ? "neutral" : "warn"} />
              <Text style={{ fontFamily: MONO, fontSize: 13, color: colors.muted }}>{e.ref}</Text>
              <View style={{ flex: 1 }} />
              <If when={withdrawn()}>
                <Text testID={`withdrawn-${e.ref}`} style={{ fontSize: 13, color: colors.muted }}>{L("Withdrawn", "已撤回")}</Text>
              </If>
              <If when={done() && !withdrawn()}>
                <View testID={`replied-${e.ref}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Icon name="check" size={14} tint={colors.up} />
                  <Text style={{ fontSize: 13, color: colors.up }}>{L("Replied", "已回复")}</Text>
                </View>
              </If>
            </View>
            {(e.kind === "proposals" || e.kind === "menu") && menuItems(e).length ? (
              <ProposalList event={e} selection={selection} done={done()} onAnswer={props.onAnswer} onReply={props.onReply} />
            ) : (
            <>
            <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 14 }}>{body}</View>
            {/* one option per line: options are sentences, side by side they read as a jumble */}
            <View style={{ alignItems: "flex-start", gap: 8, paddingHorizontal: 16, paddingTop: 2, paddingBottom: 16 }}>
              <Each of={choicesOf(e).slice(0, 12)}>
                {(c, i) => (
                  <Button
                    testID={`opt-${e.ref}-${c()}`}
                    label={optionText(e, c())}
                    variant="secondary"
                    note={rec === c() ? L("Recommended", "推荐") : undefined}
                    disabled={done()}
                    checked={done() && picked()?.toUpperCase() === c().toUpperCase()}
                    onPress={() => props.onAnswer(e.ref!, c())}
                  />
                )}
              </Each>
              {/* answered: the card is a record, not a second chance to send; a free-text answer shows as it was sent */}
              <If when={done() && picked() && !choicesOf(e).some((c) => c.toUpperCase() === picked()!.toUpperCase())}>
                <Text testID={`answer-${e.ref}`} style={{ fontSize: size.small, color: colors.muted }}>{L(`Your reply: ${answerText(`${e.ref} ${picked()}`)}`, `你的回复：${answerText(`${e.ref} ${picked()}`)}`)}</Text>
              </If>
              <If when={withdrawn()}>
                {(w) => <View testID={`withdrawn-reason-${e.ref}`} selectable><Rich text={w().withdrawn!} quiet /></View>}
              </If>
              <If when={!done()}>
                <Button testID={`other-${e.ref}`} label={L("Other instructions…", "其他指示…")} variant="ghost" onPress={() => props.onReply(e.ref!)} />
              </If>
              <If when={e.ref!.startsWith("D-") && !done()}>
                <Button testID={`ignore-${e.ref}`} label={L("Ignore", "忽略")} variant="ghost" onPress={() => props.onAnswer(e.ref!, IGNORE)} />
              </If>
            </View>
            </>
            )}
          </View>
        ) : (
          body
        )}
        <If when={props.taskRef && replyable ? taskOf(props.hub, e.ref!) : null}>
          {(t) => <TaskRefLine id={e.ref!} title={t().title} state={t().state} />}
        </If>
        <If when={touch && e.text.trim()}>
          <MsgActions id={e.id} text={e.text} show={() => touch || over()} unread={props.unread} onToggleRead={props.onToggleRead} onReply={e.ref && !(ask && !done()) ? () => props.onReply(e.ref!, replyable ? firstLine(e.text) : undefined) : undefined} />
        </If>
      </View>
    </View>
  );
}

/** A task the dashboard carries, by id. */
function taskOf(hub: Hub, id: string): { title: string; state?: string } | null {
  const s = hub.status();
  return [...(s?.active ?? []), ...(s?.recent ?? [])].find((t) => t.id === id) ?? null;
}

/** "chat icon  Task title · Needs your decision": which task a main-chat message is about, inline and light, not a card. */
function TaskRefLine(props: { id: string; title: string; state?: string }) {
  const st = () => STATE_OF()[props.state ?? ""];
  return (
    <View role="link" testID={`task-ref-${props.id}`} accessibilityLabel={L(`Open task ${props.id}: ${props.title}`, `打开任务 ${props.id}：${props.title}`)} onPress={() => taskLink(props.id)}
      hoverStyle={{ opacity: 0.75 }} style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%", marginTop: 6, cursor: "pointer" }}>
      <Icon name="chat" size={13} tint={colors.faint} />
      <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 12.5, color: colors.muted, cursor: "pointer" }}>{props.title}</Text>
      <If when={st()}>
        <Text style={{ flexShrink: 0, fontSize: 12.5, color: props.state === "blocked" ? colors.warn : props.state === "failed" ? colors.danger : colors.faint, cursor: "pointer" }}>{`· ${st()![0]}`}</Text>
      </If>
    </View>
  );
}

/** A task's state as a status dot: running blue, waiting yellow, done green, failed red, the rest grey. */
const TONE: Record<string, IndicatorStatus> = { active: "running", blocked: "waiting", failed: "error", done: "done", cancelled: "idle", inbox: "queued", waiting: "waiting", nohost: "waiting", parked: "waiting" };

/** A task's state: its label, color (its dot's, `TONE`) and mark. */
const STATE_OF = (): Record<string, [string, string, string]> => ({
  active: [L("In progress", "进行中"), statusColor("running"), "●"], inbox: [L("Queued", "排队中"), statusColor("queued"), "○"], waiting: [L("Waiting on subtasks", "等子任务"), statusColor("waiting"), "○"], nohost: [L("Waiting for a machine", "等机器"), statusColor("waiting"), "○"], parked: [L("Waiting on external result", "等外部结果"), statusColor("waiting"), "○"],
  blocked: [L("Needs your decision", "等你决定"), statusColor("waiting"), "!"], failed: [L("Failed", "失败"), statusColor("error"), "✕"], done: [L("Done", "完成"), statusColor("done"), "✓"], cancelled: [L("Cancelled", "已取消"), statusColor("idle"), "✕"],
});

/** A progress step's icon and color. */
const STEP_OF = (): Record<string, [IconName, string]> => ({
  chat: ["chat", colors.muted], start: ["play", colors.info], done: ["check", colors.up], fail: ["close", colors.danger],
  decision: ["pause", colors.warn], retry: ["replace", colors.muted], followup: ["plus", colors.muted],
  delegated: ["layers", colors.info], judge: ["sliders", colors.muted], edit: ["document", colors.muted],
});

/** "11-02 16:34", or "16:34" today. */
function clock(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  const today = new Date().toDateString() === d.toDateString();
  return `${today ? "" : `${p(d.getMonth() + 1)}-${p(d.getDate())} `}${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "3 分钟" since an ISO time (to now, or to `end`). */
function since(iso?: string, end?: string): string {
  if (!iso) return "";
  const m = Math.max(0, Math.round(((end ? Date.parse(end) : Date.now()) - Date.parse(iso)) / 60000));
  return m < 1 ? L("just now", "刚刚") : m < 60 ? L(`${m} min`, `${m} 分钟`) : m < 1440 ? L(`${Math.floor(m / 60)} h`, `${Math.floor(m / 60)} 小时`) : L(`${Math.floor(m / 1440)} d`, `${Math.floor(m / 1440)} 天`);
}

const HISTORY_PAGE = 50;

/** One event read record, shared by all views on this device. The old chat watermark migrates once. */
function createMessageReads(hub: Hub) {
  const state = signal<ReadState>({ through: "", ids: [], marked: [] });
  const loaded = signal(false);
  const key = `hub.read:${hub.cfg.url}`;
  let saving = Promise.resolve();
  Promise.all([Storage.getItem(key), Storage.getItem(KEYS.seen), Storage.getItem("hub.markedUnread")]).then(([raw, old, marked]) => {
    let next: ReadState = { through: old ?? "", ids: [], marked: [] };
    try { const marks = JSON.parse(marked ?? "[]"); if (Array.isArray(marks)) next.marked = marks.filter((v: unknown) => typeof v === "string"); } catch {}
    try { const j = JSON.parse(raw ?? "null"); if (j && typeof j.through === "string" && Array.isArray(j.ids)) next = { through: j.through, ids: j.ids.filter((id: unknown) => typeof id === "string"), marked: Array.isArray(j.marked) ? j.marked.filter((v: unknown) => typeof v === "string") : next.marked }; } catch {}
    state.set(next); loaded.set(true);
  });
  const persist = (next: ReadState) => { state.set(next); saving = saving.then(async () => { await Storage.setItem(key, JSON.stringify(next)); await Storage.setItem("hub.markedUnread", JSON.stringify(next.marked ?? [])); }).catch(() => {}); };
  const read = (events: HubEvent[], explicit = false) => {
    if (!untracked(loaded)) return;
    const old = untracked(state);
    const marks = explicit ? (old.marked ?? []).filter((id) => !events.some((e) => e.id === id)) : old.marked;
    const base = marks?.length !== old.marked?.length ? { ...old, marked: marks } : old;
    const next = markRead(base, events);
    if (next !== old) persist(next);
  };
  const unread = computed(() => loaded() ? unreadEvents(hub.events(), state()) : []);
  // the main chat's own: what was said inside a channel is counted on that channel only
  const main = computed(() => unread().filter((e) => !e.channel));
  return { loaded, state, read, unread, main,
    ref: (id: string) => read(untracked(hub.events).filter((e) => e.ref === id), true),
    toggle: (e: HubEvent) => persist(toggleMessageRead(untracked(state), e)),
    all: () => persist({ through: untracked(hub.events).reduce((ts, e) => e.ts > ts ? e.ts : ts, untracked(state).through), ids: [], marked: [] }),
  };
}
type MessageReads = ReturnType<typeof createMessageReads>;

/** Channel snapshots refresh from pushed task/channel revisions, never on a timer. */
/** How many channels the open Channels section lists before the rest fold under "More" (owner, T-10851: 5-10). */
const CHANNELS_SHOWN = 8;

function createChannels(hub: Hub, reads: MessageReads) {
  const list = signal<Channel[]>([]);
  let generation = 0;
  const load = async () => {
    const mine = ++generation;
    const r = await hub.api("GET", "/api/channels").catch(() => null);
    if (mine === generation && r?.ok && Array.isArray(r.data.channels)) list.set(sortChannels(r.data.channels as Channel[]));
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = "";
  effect(() => {
    const st = hub.status();
    const next = JSON.stringify([st?.channels_revision, st?.tasks, st?.decisions, st?.recent?.map((t) => [t.id, t.updated])]);
    if (next === revision) return;
    revision = next;
    clearTimeout(timer); timer = setTimeout(() => void load(), 150);
  });
  cleanup(() => { clearTimeout(timer); generation++; });
  return {
    list, load, reads,
    unread: (c: Channel) => {
      const refs = new Set(c.refs ?? c.items.filter((i) => i.kind !== "report").map((i) => i.id));
      // the same messages the channel shows, so opening it clears exactly what was counted
      return channelDigest(reads.unread(), [...refs], c.slug, Infinity).length;
    },
    async save(slug: string, patch: { name?: string; goal?: string; archived?: boolean }) {
      generation++;
      const r = await hub.api("POST", "/api/channels", { slug, ...patch });
      if (r.ok) list.set(sortChannels(untracked(list).map((c) => (c.slug === slug ? { ...c, ...(patch.name ? { name: patch.name } : {}), ...(patch.goal !== undefined ? { goal: patch.goal } : {}), ...(patch.archived !== undefined ? { status: patch.archived ? "archived" : "active" } : {}) } : c))));
      return r.ok;
    },
  };
}
type Channels = ReturnType<typeof createChannels>;

/** A page whose head has scrolled out of sight: what its title bar shows in the head's place, and how to bring the head back. */
type Folded = { title: string; detail: string; reveal: () => void };
/** A task's own actions, carried by the page's bar instead of a band of their own: ending it as done or cancelled, or a note while it ends. */
type TaskActs = { busy: boolean; finish: () => void; cancel: () => void };
/** How far a page scrolls before its head's title row is under the bar: past a channel's 44 pt mark and name, past a task's state row and title. */
const CHANNEL_HEAD = 52;
const TASK_HEAD = 72;
const AT_TASK_END = 24;
type TaskRow = Row | { key: string; head: true } | { key: string; section: true } | { key: string; activity: true };

/** One channel: its goal (editable), archive, and the tasks and cards that belong to it, newest first. */
/** A channel's head above its conversation: name and purpose together, actions out of the way. The conversation itself is the main chat's. */
function ChannelHeader(props: { channels: Channels; slug: string }) {
  const ch = () => props.channels.list().find((c) => c.slug === props.slug);
  const editing = signal(false);
  const goal = signal("");
  const name = signal("");
  const busy = signal(false);
  const saveGoal = async () => {
    busy.set(true);
    const n = untracked(name).trim(), g = untracked(goal).trim(), c = ch()!;
    const patch = { ...(n && n !== c.name ? { name: n } : {}), ...(g !== c.goal ? { goal: g } : {}) };
    if (!Object.keys(patch).length || (await props.channels.save(props.slug, patch))) editing.set(false);
    busy.set(false);
  };
  return (
    <View testID="channel-page" style={{ paddingTop: 8, paddingBottom: 12 }}>
        <If when={ch()} else={<Text style={{ fontSize: 14, color: colors.faint }}>{L("Loading…", "读取中…")}</Text>}>
          {/* header: a channel reads like a room, name and purpose together, actions out of the way */}
          <View testID="channel-header" style={{ flexDirection: "row", alignItems: "flex-start", gap: 14, paddingBottom: 8 }}>
            <View style={{ width: 44, height: 44, borderRadius: radius.card, alignItems: "center", justifyContent: "center", backgroundColor: alpha(colors.accent, 0.12) }}>
              <Text style={{ fontSize: 22, fontWeight: "700", color: colors.accent }}>#</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ flexShrink: 1, fontSize: 20, fontWeight: "700", color: colors.text, numberOfLines: 1 }}>{ch()!.name}</Text>
                <If when={ch()!.status === "archived"}><View testID="channel-archived"><Badge label={L("Archived", "已归档")} variant="warn" /></View></If>
                <If when={ch()!.status === "active" && ch()!.stale}><View testID="channel-stale"><Badge label={L("Quiet 7 days", "7 天无动静")} /></View></If>
              </View>
              <If when={editing()} else={
                <Text testID="channel-goal" style={{ fontSize: 14.5, lineHeight: 21, color: ch()!.goal ? colors.muted : colors.faint, userSelect: "text" }}>{ch()!.goal || L("No goal yet", "还没有目标")}</Text>
              }>
                <View style={{ gap: 8, paddingTop: 4 }}>
                  <TextField
                    testID="channel-name-input"
                    value={name()}
                    onChange={name.set}
                    onSubmit={() => void saveGoal()}
                    placeholder={L("Channel name", "Channel 名称")}
                  />
                  <TextField
                    testID="channel-goal-input"
                    autoCorrect
                    value={goal()}
                    onChange={goal.set}
                    onSubmit={() => void saveGoal()}
                    placeholder={L("What this channel is for: the team assigns work by it", "这个 channel 是做什么的，团队按它归类工作")}
                  />
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Button testID="channel-save-goal" variant="primary" label={L("Save", "保存")} disabled={busy()} onPress={() => void saveGoal()} />
                    <Button testID="channel-cancel-goal" variant="ghost" label={L("Cancel", "取消")} onPress={() => editing.set(false)} />
                  </View>
                </View>
              </If>
            </View>
            <View style={{ flexDirection: "row", gap: 4 }}>
              <If when={!editing()}>
                <Button testID="channel-edit-goal" variant="ghost" label={L("Edit", "编辑")} onPress={() => { name.set(ch()!.name); goal.set(ch()!.goal); editing.set(true); }} />
              </If>
              <Button testID="channel-archive" variant="ghost" label={ch()!.status === "archived" ? L("Unarchive", "取消归档") : L("Archive", "归档")}
                onPress={() => void props.channels.save(props.slug, { archived: ch()!.status !== "archived" })} />
            </View>
          </View>
        </If>
    </View>
  );
}

/** The history's status filter: id, label and the dot it shows (backend/cloud/src/tools.ts HISTORY_FILTERS holds the states). */
const HISTORY_FILTER = (): [string, string, IndicatorStatus][] => [
  ["", L("All tasks", "全部任务"), "idle"],
  ["active", L("In progress", "进行中"), "running"],
  ["blocked", L("Needs your decision", "等你决定"), "waiting"],
  ["waiting", L("Queued or waiting", "排队或等待"), "queued"],
  ["done", L("Done", "完成"), "done"],
  ["failed", L("Failed or cancelled", "失败或取消"), "error"],
];
/** The history's order: id and label (backend/cloud/src/tools.ts taskHistory sorts). */
const HISTORY_SORT = (): [string, string][] => [
  ["", L("Recently updated", "最近更新")],
  ["created", L("Recently created", "最近创建")],
];
const historyFilterLabel = (id: string) => HISTORY_FILTER().find((f) => f[0] === id)?.[1] ?? "";

/** The filter button beside the history's search: a menu of states, each marked with its dot; tinted while a filter is on. */
function StatusFilter(props: { value: string; onPick: (id: string) => void; sort: string; onSort: (id: string) => void }) {
  const on = () => !!props.value;
  return (
    <Menu
      align="end"
      offset={6}
      margin={8}
      popupStyle={menuBox()} popupStartingStyle={menuEnter()}
      trigger={
        <View
          role="button"
          testID="task-filter"
          accessibilityLabel={on() ? L(`Filter: ${historyFilterLabel(props.value)}`, `筛选：${historyFilterLabel(props.value)}`) : L("Filter by status", "按状态筛选")}
          hoverStyle={hovered()}
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: size.control, minWidth: size.control, paddingHorizontal: on() ? 10 : 0, borderRadius: radius.control, borderCurve: "continuous", borderWidth: 0.5,
            borderColor: on() ? alpha(colors.accent, 0.4) : alpha(colors.text, 0.14), backgroundColor: on() ? alpha(colors.accent, 0.1) : "transparent" }}
        >
          <Icon name="filter" size={15} tint={on() ? colors.accent : colors.muted} />
          <If when={on()}><Text style={{ fontSize: 13, fontWeight: "500", color: colors.accent }}>{historyFilterLabel(props.value)}</Text></If>
        </View>
      }
    >
      <MenuPanel style={{ minWidth: 200 }}>
        <MenuLabel label={L("Status", "状态")} />
        <Each of={HISTORY_FILTER()}>
          {(f) => (
            <MenuRow testID={`task-filter-${f()[0] || "all"}`} label={f()[1]} checked={f()[0] === props.value}
              lead={f()[0] ? <TaskMark state={f()[0]} /> : <Icon name="layers" size={menuRow.icon} tint={colors.muted} />}
              onSelect={() => f()[0] !== props.value && props.onPick(f()[0])} />
          )}
        </Each>
        <MenuSep />
        <MenuLabel label={L("Sort by", "排序")} />
        <Each of={HISTORY_SORT()}>
          {(o) => (
            <MenuRow testID={`task-sort-${o()[0] || "updated"}`} label={o()[1]} checked={o()[0] === props.sort}
              icon={o()[0] ? "plus" : "pencil"}
              onSelect={() => o()[0] !== props.sort && props.onSort(o()[0])} />
          )}
        </Each>
      </MenuPanel>
    </Menu>
  );
}

/** 全部任务: every task the team has, newest first, a page at a time. */
function TaskHistory(props: { hub: Hub; wide: boolean; onTask: (id: string) => void }) {
  const tasks = signal<TaskInfo[]>([]);
  const total = signal<number | null>(null);
  const error = signal("");
  const loading = signal(false);
  const query = signal("");
  const searched = signal(""); // the query the shown results are for
  const searching = signal(false); // a first page is on its way (the field's spinner), not a "Load more"
  const state = signal(""); // the status filter: "" for every task, else a HISTORY_FILTER id
  const sort = signal(""); // the order: "" newest change first, "created" newest task first
  let asked = 0; // the newest request; an older answer that lands late is dropped
  async function load(reset: boolean) {
    const mine = ++asked;
    loading.set(true);
    const offset = reset ? 0 : untracked(tasks).length;
    const q = reset ? untracked(query).trim() : untracked(searched);
    if (reset) { searched.set(q); searching.set(true); }
    const r = await props.hub.api("GET", `/api/tasks?limit=${HISTORY_PAGE}&offset=${offset}&q=${encodeURIComponent(q)}&state=${untracked(state)}&sort=${untracked(sort)}`);
    if (mine !== asked) return;
    loading.set(false);
    searching.set(false);
    if (!r.ok) { error.set(r.status ? L(`Couldn’t load (${r.status})`, `读取失败（${r.status}）`) : L("Can’t reach the server", "连不上服务器")); return; }
    error.set("");
    const page = (r.data.tasks as TaskInfo[] | undefined) ?? [];
    tasks.set(reset ? page : [...untracked(tasks), ...page]);
    total.set(Number(r.data.total ?? 0));
  }
  void load(true);
  return (
    <Scroll testID="task-history" fadingEdgeLength={LIST_FADE} style={{ flex: 1 }}>
      <View style={{ width: "100%", maxWidth: size.column, alignSelf: "center", gap: 12, paddingHorizontal: props.wide ? 32 : 16, paddingVertical: 20 }}>
        {/* searched on Return, not on every keystroke: each search reads every task on the server */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <SearchField
          style={{ flex: 1 }}
          testID="task-search"
          value={query()}
          onChange={query.set}
          onSubmit={() => void load(true)}
          onClear={() => { query.set(""); if (searched()) void load(true); }}
          placeholder={L("Search by ID, title or member", "搜索编号、标题或成员")}
          clearLabel={L("Clear search", "清除搜索")}
          loading={searching()}
          hint={query().trim() !== searched()}
        />
          <StatusFilter value={state()} onPick={(v) => { state.set(v); void load(true); }} sort={sort()} onSort={(v) => { sort.set(v); void load(true); }} />
        </View>
        <If when={error()}><Text style={{ fontSize: 14, color: colors.danger }}>{error()}</Text></If>
        <If when={state() && !searched() && total() !== null && !error()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text testID="task-filter-count" style={{ fontSize: 13, color: colors.faint }}>
              {total() === 0 ? L(`No ${historyFilterLabel(state()).toLowerCase()} tasks`, `没有${historyFilterLabel(state())}的任务`) : L(`${total()} ${historyFilterLabel(state()).toLowerCase()}`, `${total()} 个${historyFilterLabel(state())}`)}
            </Text>
            <Text role="button" testID="task-filter-clear" onPress={() => { state.set(""); void load(true); }} hoverStyle={{ color: colors.text }} style={{ fontSize: 13, color: colors.muted, cursor: "pointer" }}>{L("Show all", "显示全部")}</Text>
          </View>
        </If>
        <If when={searched() && total() !== null && !error()}>
          <Text style={{ fontSize: 13, color: colors.faint }}>
            {total() === 0
              ? L(`No tasks match “${searched()}”`, `没有与“${searched()}”匹配的任务`)
              : L(`${total()} ${total() === 1 ? "task matches" : "tasks match"} “${searched()}”`, `${total()} 个任务与“${searched()}”匹配`)}
          </Text>
        </If>
        <If when={!searched() && total() === 0 && !loading()}><Text style={{ fontSize: 14, color: colors.faint }}>{L("No tasks yet", "还没有任务")}</Text></If>
        <Each of={groupByDay(tasks(), (t) => t.updated ?? "")} key={(g) => g.key}>
          {(g) => (
        <View>
          <Text style={{ fontSize: 13, fontWeight: "500", color: colors.faint, marginTop: 8, marginBottom: 4 }}>{dayRangeLabel(g().newest, g().oldest)}</Text>
          <Each of={g().items} key={(t) => t.id}>
            {(t) => (
              <View
                role="button"
                testID="task-row"
                accessibilityLabel={`${t().id} ${t().title}`}
                onPress={() => props.onTask(t().id)}
                hoverStyle={hovered()}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 10, paddingVertical: 10, marginHorizontal: -10, borderRadius: 10 }}
              >
                {/* the dot sits on the title's line, the way a list marker does */}
                <View style={{ height: 21, justifyContent: "center" }}><TaskMark state={t().state} /></View>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
                    <Text style={{ flex: 1, minWidth: 0, fontSize: 15, lineHeight: 21, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>{t().title}</Text>
                    <Text style={{ flexShrink: 0, fontSize: 12.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{clock(t().updated ?? "")}</Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                    <Text style={{ flexShrink: 0, fontSize: 13, lineHeight: 18, color: STATE_OF()[t().state ?? ""]?.[1] ?? colors.muted }}>{STATE_OF()[t().state ?? ""]?.[0] ?? ""}</Text>
                    <Text style={{ flexShrink: 0, fontFamily: MONO, fontSize: 12, color: colors.faint }}>{t().id}</Text>
                    <If when={t().summary}><Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: colors.muted, numberOfLines: 1 }}>{t().summary}</Text></If>
                  </View>
                </View>
              </View>
            )}
          </Each>
        </View>
          )}
        </Each>
        <If when={total() !== null && tasks().length < total()!}>
          <View style={{ alignSelf: "flex-start" }}>
            <Button testID="task-more" label={loading() ? L("Loading…", "读取中…") : L(`Load more (${total()! - tasks().length} left)`, `加载更多（还有 ${total()! - tasks().length} 个）`)} variant="secondary" disabled={loading()} onPress={() => void load(false)} />
          </View>
        </If>
      </View>
    </Scroll>
  );
}

/** Images attached to a message being written (pasted, dropped, picked); one set per composer. */
function createAttachments() {
  const list = signal<Attachment[]>([]);
  const note = signal<string | null>(null);
  let seq = 0;
  function attach(file: Blob, name: string, fromPicker = false) {
    // a Markdown or text file goes with the message as a document, like a long paste
    const doc = fromPicker ? null : textDocName(file.type, name);
    if (doc && !imageType(file.type, name)) return attachDoc(file, doc);
    // the photo picker only returns images, but phones often give them no type or extension; the server reads the bytes
    const type = imageType(file.type, name) ?? (fromPicker ? "image/jpeg" : null);
    const problem = attachProblem(type, file.size, list().length);
    if (problem) return note.set(problem);
    note.set(null);
    const typed = file.type === type ? file : new Blob([file], { type: type! });
    const preview = URL.createObjectURL(typed);
    list.update((a) => [...a, { id: `a${++seq}`, name: name || `image-${seq}.png`, type: type!, size: file.size, file: typed, preview }]);
  }
  function unattach(id: string) {
    const a = list().find((x) => x.id === id);
    if (a) URL.revokeObjectURL(a.preview.replace(/#.*$/, ""));
    list.update((l) => l.filter((x) => x.id !== id));
    note.set(null);
  }
  /** Local files (`file:` URLs from a drop or a file manager's copy): read the images among them. */
  async function attachUris(uris: string[]) {
    for (const u of uris) {
      const path = filePath(u);
      const name = path.split(/[\\/]/).pop() ?? "image";
      if (!imageType(undefined, name) && !textDocName(undefined, name)) { note.set(L("Only images and text files can be sent", "只能发送图片和文本文件")); continue; }
      try {
        const bytes = await fs.readFile(path);
        attach(new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
      } catch {
        note.set(L(`Can’t read ${name}`, `读不到 ${name}`));
      }
    }
  }
  /** A long paste, kept as a Markdown file that goes with the message (read in the reader, not dumped into the box). */
  function attachText(text: string) {
    attachDoc(new Blob([text]), `pasted-${seq + 1}.md`);
  }
  /** A Markdown document that goes with the message: a long paste or a pasted/dropped text file. */
  function attachDoc(content: Blob, name: string) {
    if (list().length >= ATTACH_MAX_COUNT) return note.set(attachProblem("text/markdown", 0, list().length));
    const file = new Blob([content], { type: "text/markdown" });
    if (file.size > ATTACH_MAX_BYTES) return note.set(L("Text files must be 10 MB or less", "文本文件不能超过 10 MB"));
    note.set(null);
    ++seq;
    // the name rides on the preview URL so the sent message shows it as a document right away
    list.update((a) => [...a, { id: `a${seq}`, name, type: "text/markdown", size: file.size, file, preview: `${URL.createObjectURL(file)}#${name}` }]);
  }
  /** What a composer does with a paste (it takes pastes as reports): files attach, long text becomes a file, the rest goes in at the caret. */
  function paste(e: { text: string; files: File[]; uris: string[] }, value: string, sel: { start: number; end: number } | null, put: (value: string, at: number) => void) {
    for (const f of e.files) attach(f, f.name);
    if (e.uris.length) void attachUris(e.uris);
    if (!e.text || e.files.length || e.uris.length) return;
    if (pasteAsFile(e.text)) return attachText(e.text);
    const r = insertText(value, e.text, sel);
    put(r.value, r.at);
  }
  return { list, note, attach, unattach, attachUris, attachText, paste };
}

function TaskDetail(props: { hub: Hub; id: string; wide: boolean; onFold?: (folded: Folded | null) => void; onActions?: (acts: TaskActs | null) => void }) {
  // a task past the status snapshot's newest few is read on its own
  const older = signal<(TaskInfo & { decisions?: string[]; events?: HubEvent[] }) | null>(null);
  const missing = signal(false);
  const t = () => {
    const s = props.hub.status();
    return [...(s?.active ?? []), ...(s?.recent ?? [])].find((x) => x.id === props.id) ?? older() ?? undefined;
  };
  // always read: the page shows the task's whole conversation, and the app only holds the newest events
  void props.hub.api("GET", `/api/tasks/get?id=${encodeURIComponent(props.id)}`).then((r) => {
    if (r.ok) older.set(r.data as TaskInfo); else missing.set(true);
  });
  const cancellable = () => ["active", "inbox", "nohost", "waiting", "parked", "blocked", "proposed"].includes(t()?.state ?? "");
  const cancelling = signal(false);
  async function cancel() {
    if (!(await confirmEndTask(props.id, false, t()?.state === "active"))) return;
    cancelling.set(true);
    try { await props.hub.api("POST", "/api/tasks/cancel", { id: props.id }); }
    catch { cancelling.set(false); }
  }
  // the owner already finished it himself (merged by hand, …): end it as done, not cancelled
  async function finish() {
    if (!(await confirmEndTask(props.id, true, t()?.state === "active"))) return;
    cancelling.set(true);
    try { await props.hub.api("POST", "/api/tasks/cancel", { id: props.id, done: true }); }
    catch { cancelling.set(false); }
  }
  // the task is its own conversation: what the owner and the team said about it, and a box to keep talking
  const saying = signal<HubEvent[]>([]);
  const talk = computed(() => {
    const refs = new Set([props.id, ...(older()?.decisions ?? []), ...(t()?.decision ? [t()!.decision!] : [])]);
    return merge(merge(older()?.events ?? [], props.hub.events()), saying()).filter((e) => !!e.ref && refs.has(e.ref) && (e.thread || e.withdrawn || !(isHub(e.from) && e.kind === "system")));
  });
  /** The live feed with this task's older messages: where its cards' answers are looked up. */
  const heard = computed(() => merge(props.hub.events(), talk()));
  /** What the task produced: the reports and files the team attached to it, newest first, each name once: a rewritten report is uploaded anew and only its newest copy lists (images stay in
   *  the conversation). The head lists them so a finished task's result is one press away, not a scroll down. */
  const outputs = computed(() => {
    const seen = new Set<string>(), out: string[] = [];
    for (const e of [...talk()].reverse()) {
      if (e.from === "owner") continue;
      for (const p of [...(e.attachments ?? [])].reverse()) if (!isImage(p) && !isVideo(p) && !seen.has(attachmentName(p))) { seen.add(attachmentName(p)); out.push(p); }
    }
    return out;
  });
  /** The questions this task put to the owner, oldest first, each with its answer (or that it still waits), and the last run's
   *  result: the head sums up what was decided and where it ended, so the owner need not read the whole conversation. */
  const decisions = computed(() => {
    const seen = new Set<string>(), all = talk(), feed = heard(), out: { ref: string; ts: string; question: string; answer: string | null; ignored: boolean }[] = [];
    for (const e of all) {
      if (!isAsk(e) || seen.has(e.ref!)) continue;
      seen.add(e.ref!);
      const a = answerOf(feed, e.ref!);
      if (a === null && withdrawalOf(feed, e.ref!)) { out.push({ ref: e.ref!, ts: e.ts, question: askLine(e.text) || e.ref!, answer: L("Withdrawn", "已撤回"), ignored: true }); continue; }
      const opt = a && a !== IGNORE ? optionText(e, a.split(/[\s,，]/)[0]) : "";
      out.push({ ref: e.ref!, ts: e.ts, question: askLine(e.text) || e.ref!, answer: a === null ? null : a === IGNORE ? L("Ignored", "忽略") : opt && opt !== choiceLabel(a) ? opt : answerText(`${e.ref} ${a}`), ignored: a === IGNORE });
    }
    return out;
  });
  const lastRun = computed(() => { const r = older()?.runs ?? t()?.runs ?? []; const x = r[r.length - 1]; return x && t()?.state !== "active" && x.summary ? x : null; });
  const conversation = computed(() => taskConversation({ ...older(), ...t(), id: props.id, title: t()?.title ?? "", agent: t()?.agent ?? "", request: older()?.request ?? t()?.request, runs: older()?.runs ?? t()?.runs }, talk()));
  const timeline = computed(() => rows(conversation()));
  const settled = computed(() => answeredIds(heard()));
  const text = signal("");
  let taskComposer: InputRef | undefined;
  let taskCaret: { start: number; end: number } | null = null;
  const note = signal("");
  const hint = signal("");
  let said = 0;
  // images pasted or dropped on the box go with the message, as in the main chat
  const files = createAttachments();
  async function say() {
    const v = text().trim();
    const sent = files.list();
    if (!v && !sent.length) return;
    // reads as sent at once; only a failure brings the words back to the box, with the reason
    const id = `local:${++said}`;
    saying.update((l) => [...l, { id, ts: sentAt(untracked(conversation)), from: "owner", kind: "owner", ref: props.id, thread: true, text: v, ...(sent.length ? { attachments: sent.map((f) => f.preview) } : {}) }]);
    text.set("");
    note.set("");
    files.note.set(null);
    files.list.set([]);
    // what the owner just said is at the end of the page: go there, as the main chat does
    setTimeout(() => page?.scrollToEnd({ animated: !reduceMotion() }), 40);
    try {
      await props.hub.send(v, props.id, sent, true);
    } catch (e) {
      text.update((now) => (now.trim() ? `${v}\n${now}` : v));
      files.list.update((now) => [...sent, ...now]);
      note.set(String((e as Error)?.message ?? e));
    }
    saying.update((l) => l.filter((x) => x.id !== id));
  }
  const composerHeight = signal(0);
  const taskFocused = signal(false);
  const showActivity = signal(false);
  const stateLabel = () => (t()!.state === "nohost" ? L(`Waiting for ${needsLabel(t()!.needs)}`, `等 ${needsLabel(t()!.needs)}`) : STATE_OF()[t()!.state ?? ""]?.[0] ?? t()!.state ?? "");
  // Once the title has scrolled under the page's bar, the bar carries it; back at the top, the head shows it again.
  let page: ListRef | undefined;
  const headPassed = signal(false);
  // Following the end, as the main chat does: the whole conversation arrives after the page opens.
  const atEnd = signal(true);
  const foldTitle = computed(() => (headPassed() && t() ? t()!.title : null));
  const foldDetail = computed(() => (headPassed() && t() ? `${props.id} · ${stateLabel()}` : ""));
  effect(() => {
    const title = foldTitle(), detail = foldDetail();
    untracked(() => props.onFold?.(title === null ? null : { title, detail, reveal: () => page?.scrollToIndex({ index: 0, animated: !reduceMotion() }) }));
  });
  cleanup(() => props.onFold?.(null));
  // Done and Cancel sit in the page's bar, with its other buttons; the state reads in the head, under the title.
  const acts = computed(() => (cancelling() ? "busy" : cancellable() ? "open" : null));
  effect(() => {
    const a = acts();
    untracked(() => props.onActions?.(a === null ? null : { busy: a === "busy", finish: () => void finish(), cancel: () => void cancel() }));
  });
  cleanup(() => props.onActions?.(null));
  const stateTint = () => (t()!.state === "failed" ? colors.danger : t()!.state === "blocked" ? colors.warn : t()!.state === "done" ? colors.up : t()!.state === "active" ? colors.info : colors.muted);
  const stateBg = () => (t()!.state === "failed" ? tints.danger : t()!.state === "blocked" ? tints.warn : t()!.state === "done" ? tints.up : t()!.state === "active" ? tints.info : alpha(colors.text, 0.06));
  // Top-aligned so the Task Header always sits cleanly at the top of the page (never sinking into empty space);
  // long conversations (> 8 items) still open at the latest message so the owner sees recent progress immediately.
  const list = computed((): TaskRow[] => (t() ? [{ key: "head", head: true }, ...(timeline().length ? [{ key: "talk", section: true as const }] : []), ...timeline(), ...(t()!.steps?.length ? [{ key: "activity", activity: true as const }] : [])] : []));
  const rowCount = computed(() => list().length);
  effect(() => { const n = rowCount(); if (n > 8 && untracked(atEnd)) setTimeout(() => page?.scrollToEnd({ animated: false }), 40); });
  const taskRow = (row: TaskRow): JSX.Element => {
    if ("head" in row) return (
      <View style={{ paddingBottom: 14, borderBottomWidth: 0.5, borderBottomColor: colors.line, gap: 12 }}>
        <View testID="task-head" style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                height: 24,
                paddingHorizontal: 10,
                borderRadius: 999,
                borderCurve: "circular",
                backgroundColor: stateBg(),
              }}
            >
              <Indicator status={TONE[t()!.state ?? ""] ?? "idle"} />
              <Text testID="task-state" style={{ fontSize: 12, fontWeight: "600", color: stateTint() }}>{stateLabel()}</Text>
            </View>
            <Text style={{ fontFamily: MONO, fontSize: 12, color: colors.faint }}>{props.id}</Text>
            <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 12.5, color: colors.muted }}>
              {[displayName(t()!.agent), t()!.host, t()!.activity?.model ?? t()!.model ?? t()!.cli,
                t()!.started ? L(`Started ${clock(t()!.started!)}`, `${clock(t()!.started!)} 开始`) : "",
                t()!.state === "active" ? L(`Running ${since(t()!.started)}`, `已运行 ${since(t()!.started)}`) : t()!.finished ? L(`Took ${since(t()!.started, t()!.finished)}`, `用时 ${since(t()!.started, t()!.finished)}`) : "",
                Number(t()!.attempt ?? 1) > 1 ? L(`Attempt ${t()!.attempt}`, `第 ${t()!.attempt} 次`) : ""].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <Text testID="task-title" style={{ userSelect: "text", fontSize: 21, lineHeight: 28, fontWeight: "700", letterSpacing: -0.35, color: colors.text }}>{t()!.title}</Text>
        </View>
        <If when={t()!.state === "active" ? activityLine(t()!.activity) : null}>
          {(a) => (
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 10,
                borderCurve: "continuous",
                backgroundColor: a().quiet ? tints.warn : alpha(colors.text, isDark() ? 0.05 : 0.032),
              }}
            >
              <View style={{ marginTop: 2 }}>
                <Icon name="clock" size={14} tint={a().quiet ? colors.warn : colors.muted} />
              </View>
              <Text testID="task-activity" style={{ flex: 1, fontSize: 13, lineHeight: 19, color: a().quiet ? colors.warn : colors.muted }}>{a().text}</Text>
            </View>
          )}
        </If>
        <If when={t()!.state === "active" && t()!.activity?.plan?.length ? t()!.activity!.plan! : null}>
          {(plan) => <PlanList items={plan()} />}
        </If>
        <If when={decisions().length ? decisions() : null}>
          {(items) => <TaskDecisions items={items()} result={lastRun()} pending={(ref) => !settled().has(ref)} />}
        </If>
        <If when={outputs().length ? outputs() : null}>
          {(paths) => <TaskOutputs hub={props.hub} paths={paths()} />}
        </If>
        <If when={t()!.state === "nohost"}>
          <View testID="task-nohost" style={{ marginTop: 16, paddingHorizontal: 14, paddingVertical: 11, borderRadius: radius.inset, backgroundColor: tints.warn }}>
            <Text style={{ fontSize: 14, lineHeight: 21, color: colors.text }}>
              {L(`No ${needsLabel(t()!.needs)} is online, and other idle machines can’t take it. It starts automatically once one comes online; cancel it if you no longer need it.`, `现在没有在线的 ${needsLabel(t()!.needs)}，其他机器闲着也接不了它。有 ${needsLabel(t()!.needs)} 上线后会自动开始；用不上的话可以取消。`)}
            </Text>
          </View>
        </If>
      </View>
    );
    if ("activity" in row) return (
      <View style={{ marginTop: 28, gap: 8 }}>
        <SectionHead testID="task-activity-toggle" label={L("Activity", "运行记录")} count={t()!.steps?.length ?? 0} open={showActivity()} onPress={() => { const open = !showActivity(); showActivity.set(open); if (open) setTimeout(() => page?.scrollToEnd({ animated: !reduceMotion() }), 40); }} />
        <If when={showActivity()}>
          <View style={{ gap: 2, paddingLeft: 2 }}>
            <Each of={t()!.steps ?? []}>{(st) => (
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Text style={{ flexShrink: 0, width: 92, fontSize: 12.5, lineHeight: 20, color: colors.faint, fontVariant: ["tabular-nums"] }}>{`${st().day ?? ""} ${st().time ?? ""}`.trim()}</Text>
                <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: colors.muted }}>{st().text}</Text>
              </View>
            )}</Each>
          </View>
        </If>
      </View>
    );
    if ("section" in row) return <View style={{ marginTop: 18 }}><SectionHead testID="task-talk-head" label={L("Conversation", "对话")} /></View>;
    if ("day" in row) return <Text style={{ alignSelf: "center", fontSize: 13, color: colors.faint, marginTop: 22, marginBottom: 8 }}>{dayLabel(row.day)}</Text>;
    const e = row.event;
    if (e.from === "owner") return <OwnerBubble hub={props.hub} event={e} />;
    return <Message hub={props.hub} event={e} answered={settled} events={heard} target={() => null}
      onAnswer={(ref, choice) => void props.hub.send(`${ref} ${choice}`, ref, [], true).catch((err) => note.set(String((err as Error)?.message ?? err)))}
      onReply={() => hint.set(L("Write your instructions in the box below.", "在下面的输入框继续说。"))} />;
  };
  return (
    <View style={{ flex: 1 }}>
    <List
      testID="task-page"
      each={list()}
      keyExtractor={(row) => row.key}
      alignment="top"
      fadingEdgeLength={{ start: 16, end: 20 }}
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: AT_TASK_END }}
      estimatedItemSize={120}
      ref={(r) => { page = r; }}
      scrollEventThrottle={100}
      onScroll={(ev) => {
        const passed = ev.offset.y > TASK_HEAD;
        if (passed !== untracked(headPassed)) headPassed.set(passed);
        const end = ev.contentSize.height - ev.offset.y - ev.size.height <= AT_TASK_END;
        if (end !== untracked(atEnd)) atEnd.set(end);
      }}
      onTouchStartCapture={releaseKeyboard}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }}
      contentStyle={{ paddingTop: 24, paddingBottom: composerHeight() + 24 }}
      empty={() => (
        <View style={{ width: "100%", maxWidth: size.column, alignSelf: "center", paddingHorizontal: props.wide ? 32 : 16, paddingTop: 24 }}>
          <Text style={{ fontSize: 15, color: colors.muted }}>{missing() ? L(`Can’t find ${props.id}.`, `找不到 ${props.id}。`) : L("Loading…", "读取中…")}</Text>
        </View>
      )}
    >
      {(item) => (
        <View selectable style={{ width: "100%", maxWidth: size.column, alignSelf: "center", paddingHorizontal: props.wide ? 32 : 16, paddingTop: "event" in item()! ? 14 : 0 }}>
          <Each of={[item()!]} key={(r) => r.key}>{(r) => taskRow(r()!)}</Each>
        </View>
      )}
    </List>
    <If when={t()}>
      <View
        onLayout={({ bounds }) => composerHeight.set(bounds.size.height)}
        style={{ position: "absolute", bottom: 0, width: "100%", maxWidth: size.column, alignSelf: "center", gap: 6, paddingHorizontal: props.wide ? 32 : 10, paddingTop: 4, paddingBottom: 12, pointerEvents: "box-none" }}
      >
        <If when={note()}>
          <Text style={{ fontSize: 13, color: colors.danger }}>{note()}</Text>
        </If>
        <If when={hint() && !note()}>
          <Text style={{ fontSize: 13, color: colors.muted }}>{hint()}</Text>
        </If>
        <If when={files.note()}>
          <Text testID="task-attach-note" style={{ fontSize: 13, color: colors.danger }}>{files.note()}</Text>
        </If>
        <If when={files.list().length}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 4 }}>
            <Each of={files.list()} key={(a) => a.id}>
              {(a) => (
                <View testID="task-attachment" style={{ width: 56, height: 56 }}>
                  <If when={a().type === "text/markdown"} else={
                    <ImageMenu src={a().preview} name={a().name}>
                      <Image src={a().preview} accessibilityLabel={a().name} style={{ width: 56, height: 56, borderRadius: radius.inset, backgroundColor: colors.inset, objectFit: "cover" }} />
                    </ImageMenu>
                  }>
                    <PastedDoc name={a().name} size={56} />
                  </If>
                  <View
                    role="button"
                    accessibilityLabel={L(`Remove ${a().name}`, `移除 ${a().name}`)}
                    tooltip={touch ? undefined : <Tooltip label={L("Remove", "移除")} />}
                    onPress={() => files.unattach(a().id)}
                    hoverStyle={{ opacity: 0.85 }}
                    style={{ position: "absolute", top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: colors.text }}
                  >
                    <Icon name="close" size={10} tint={colors.background} />
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, paddingLeft: 16, paddingRight: 8, paddingVertical: 8, ...composerGlass(taskFocused()) }}>
          <Input
            autoComplete="off"
            testID="task-composer"
            ref={(r) => (taskComposer = r)}
            onFocus={() => taskFocused.set(true)}
            onBlur={() => taskFocused.set(false)}
            onSelectionChange={({ start, end }) => (taskCaret = { start, end })}
            multiline
            value={text()}
            onChange={({ value }) => text.set(value)}
            pasteBehavior="report"
            onPaste={(e) => files.paste(e, text(), taskCaret, (v, at) => {
              text.set(v);
              taskCaret = { start: at, end: at };
              taskComposer?.setSelection(at);
            })}
            submitBehavior={touch ? "newline" : "submit"}
            onSubmit={() => void say()}
            placeholder={L(`Continue in ${props.id}…`, `在 ${props.id} 里继续说…`)}
            class="placeholder:text-faint"
            style={{ flex: 1, minHeight: 36, maxHeight: 160, paddingVertical: 8, fontSize: 15, lineHeight: 21, color: colors.text, borderWidth: 0, backgroundColor: "transparent" }}
          />
          <IconButton variant="primary" icon="arrow-up" label={L("Send", "发送")} shortcut="Enter" testID="task-send" disabled={!text().trim() && !files.list().length} onPress={() => void say()} />
        </View>
      </View>
    </If>
    </View>
  );
}

/** A short horizontal meter: how full something is, 0..100. */
function Meter(props: { pct: number; tone?: "up" | "warn" | "danger" }) {
  const fill = () => ({ up: colors.up, warn: colors.warn, danger: colors.danger })[props.tone ?? "up"];
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.raised, overflow: "hidden" }}>
      <View style={{ width: `${Math.max(0, Math.min(100, props.pct))}%`, height: 6, borderRadius: 3, backgroundColor: fill() }} />
    </View>
  );
}

const ACCOUNT_STATE = (): Record<string, [string, "neutral" | "warn" | "danger"]> => ({ ok: [L("Available", "可用"), "neutral"], cooldown: [L("Cooling down", "冷却中"), "warn"], login: [L("Sign-in needed", "需要登录"), "danger"], off: [L("Paused", "已暂停"), "neutral"] });
/** An account's name as Settings → AI accounts shows it: the owner's label, else the built-in name. */
const accountTitle = (a: { cli: string; name: string; label?: string }) => a.label || (a.name !== "default" && a.name !== "api" ? a.name
  : a.cli === "claude" ? (a.name === "api" ? "claude-api" : "claude") : a.cli);

const ago = (iso?: string) => { const s = since(iso); return s === L("just now", "刚刚") || !s ? s : L(`${s} ago`, `${s}前`); };

function MachineDetail(props: { hub: Hub; host: string; wide: boolean; onTask: (id: string) => void }) {
  const h = () => props.hub.status()?.hosts.find((x) => x.host === props.host);
  const clisWithAccounts = () => [...new Set((h()?.accounts ?? []).map((a) => a.cli))];
  // The owner pins how this machine signs in; "auto" fails over between subscription and API key by itself.
  const wanted = signal<{ cli: string; mode: string } | null>(null);
  const pending = () => { const w = wanted(); return w && (h()?.accounts ?? []).some((a) => a.cli === w.cli && (a.mode ?? "auto") !== w.mode) ? w.cli : ""; };
  const switchAuth = async (cli: string, mode: string) => {
    wanted.set({ cli, mode });
    await props.hub.api("POST", "/api/fleet/auth", { host: props.host, cli, mode }).catch(() => {});
  };
  const section = (title: string) => (
    <Text role="header" style={{ fontSize: 13, fontWeight: "600", color: colors.muted, marginTop: 24, marginBottom: 8 }}>{title}</Text>
  );
  const stat = (label: string, value: string, pct: number, tone: "up" | "warn" | "danger") => (
    <View style={{ flex: 1, minWidth: 140, gap: 6, padding: 12, borderRadius: radius.control, borderWidth: 1, borderColor: colors.line }}>
      <Text style={{ fontSize: 13, color: colors.muted }}>{label}</Text>
      <Text style={{ fontSize: 17, fontWeight: "600", color: colors.text, fontVariant: ["tabular-nums"] }}>{value}</Text>
      <Meter pct={pct} tone={tone} />
    </View>
  );
  const load = () => loadOf(h()!);
  const memUsed = () => 100 - (h()!.stats?.memFreePct ?? 100);
  const diskUsed = () => 100 - (h()!.stats?.diskFreePct ?? 100);
  const toneOf = (pct: number): "up" | "warn" | "danger" => (pct >= 90 ? "danger" : pct >= 70 ? "warn" : "up");
  const row = (id: string, title: string, right: string, mark?: JSX.Element) => (
    <View
      role="button"
      accessibilityLabel={`${id} ${title}`}
      onPress={() => props.onTask(id)}
      hoverStyle={hovered()}
      style={{ minHeight: size.row, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, marginHorizontal: -10, borderRadius: 7 }}
    >
      {mark}
      <Text style={{ fontFamily: MONO, fontSize: 12.5, color: colors.faint }}>{id}</Text>
      <Text style={{ flex: 1, minWidth: 0, fontSize: 14.5, color: colors.text, numberOfLines: 1 }}>{title}</Text>
      <Text style={{ maxWidth: "50%", minWidth: 0, flexShrink: 1, numberOfLines: 1, fontSize: 12.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{right}</Text>
    </View>
  );
  return (
    <Scroll style={{ flex: 1 }}>
      <View style={{ width: "100%", maxWidth: size.column, alignSelf: "center", paddingHorizontal: props.wide ? 32 : 16, paddingVertical: 24 }}>
        <If when={h()} else={<Text style={{ fontSize: 15, color: colors.muted }}>{L(`${props.host} is offline.`, `${props.host} 现在不在线。`)}</Text>}>
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Indicator status="online" />
              <Text style={{ userSelect: "text", fontSize: 20, fontWeight: "600", color: colors.text }}>{h()!.host}</Text>
              <If when={h()!.primary}><PrimaryBadge host={h()!.host} /></If>
            </View>
            <Text style={{ fontSize: 14, color: colors.muted }}>
              {[L("Online", "在线"), [h()!.os ?? osOf(h()!), h()!.arch].filter(Boolean).join(" "), h()!.seen ? L(`Seen ${ago(h()!.seen)}`, `心跳 ${ago(h()!.seen)}`) : "", L(`${h()!.busy ?? 0} running`, `${h()!.busy ?? 0} 个运行中`)].filter(Boolean).join(" · ")}
            </Text>
            <If when={h()!.rev}>
              <RevLink host={h()!} />
            </If>
            <If when={h()!.lan}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ fontSize: 14, color: colors.muted }}>{L("LAN IP", "局域网 IP")}</Text>
                <Text testID={`lan-${h()!.host}`} style={{ userSelect: "text", fontFamily: MONO, fontSize: 13, color: colors.text }}>{priv(h()!.lan!)}</Text>
              </View>
            </If>
          </View>
          {section(L("Resources", "资源"))}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {stat(L("Load", "负载"), `${load()}%${h()!.stats?.cores ? L(` · ${h()!.stats!.cores} cores`, ` · ${h()!.stats!.cores} 核`) : ""}`, load(), toneOf(load()))}
            {stat(L("Memory", "内存"), h()!.stats?.memFreePct != null ? L(`${memUsed()}% used`, `已用 ${memUsed()}%`) : L("Unknown", "未知"), memUsed(), toneOf(memUsed()))}
            {stat(L("Disk", "磁盘"), L(`${h()!.stats?.diskFreeGB ?? "?"} GB free`, `剩余 ${h()!.stats?.diskFreeGB ?? "?"} GB`), diskUsed(), toneOf(diskUsed()))}
          </View>
          <If when={h()!.clis?.length || h()!.accounts?.length}>
            {section(L("Tools & accounts", "工具与账号"))}
            <View style={{ gap: 8 }}>
              <If when={h()!.clis?.length}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Each of={h()!.clis ?? []}>{(c) => <Badge label={c()} />}</Each>
                </View>
              </If>
              <Each of={clisWithAccounts()} key={(c) => c}>
                {(c) => {
                  const list = () => (h()!.accounts ?? []).filter((a) => a.cli === c());
                  // show the owner's click at once: until the machine reports it, the pin they asked for is the one shown
                  const mode = () => (pending() === c() ? wanted()!.mode : list()[0]?.mode) ?? "auto";
                  // the built-in pair is pinned by kind (subscription login / settings.json key), named accounts by name
                  const pinOf = (a: { name: string; auth?: string }) => a.name === "default" || a.name === "api" ? (a.auth ?? "oauth") : a.name;
                  // a switched-off account is skipped even when pinned (the machine falls back to the others), so it never shows as pinned
                  const pinned = (a: { name: string; auth?: string; state?: string }) => mode() !== "auto" && a.state !== "off" && pinOf(a) === mode();
                  // a pin on an account that cannot run leaves the machine without this CLI: say so instead of looking idle
                  const stuck = () => mode() !== "auto" && pending() !== c() && !list().some((a) => a.active);
                  return (
                    <View testID={`auth-${c()}`} style={{ gap: 6, marginTop: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <Text style={{ flex: 1, fontSize: 14.5, fontWeight: "600", color: colors.text }}>{c() === "claude" ? "Claude" : c() === "codex" ? "Codex" : c()}</Text>
                        <If when={list().length > 1}>
                          <Button size="sm" variant={mode() === "auto" ? "secondary" : "ghost"} disabled={mode() === "auto"}
                            label={mode() === "auto" ? L("Auto switching", "自动切换中") : L("Switch automatically", "改回自动切换")}
                            onPress={() => void switchAuth(c(), "auto")} testID={`auth-auto-${c()}`} />
                        </If>
                      </View>
                      <Each of={list()}>
                        {(a) => (
                          <View testID={`auth-row-${c()}-${a().name}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40 }}>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <Text style={{ fontSize: 14, color: a().state === "off" ? colors.muted : colors.text, numberOfLines: 1 }}>{accountTitle(a())}</Text>
                              <Text style={{ userSelect: "text", fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>
                                {[a().auth === "api" ? "API Key" : L("Subscription", "订阅"), a().identity ? (a().identity!.includes("@") ? priv(a().identity!) : a().identity) : "", a().model].filter(Boolean).join(" · ")}
                              </Text>
                            </View>
                            <If when={a().state !== "ok"}>
                              <Badge label={`${ACCOUNT_STATE()[a().state]?.[0] ?? a().state}${a().until ? L(` until ${dateTimeOf(a().until!)}`, ` 至 ${dateTimeOf(a().until!)}`) : ""}`} variant={ACCOUNT_STATE()[a().state]?.[1] ?? "neutral"} />
                            </If>
                            <If when={a().active || pinned(a())} else={<If when={list().length > 1 && a().state !== "off"}>
                              <Button size="sm" variant="secondary" label={L("Use", "使用")} disabled={pending() === c()} onPress={() => void switchAuth(c(), pinOf(a()))} testID={`auth-use-${c()}-${a().name}`} />
                            </If>}><View testID={`auth-badge-${c()}-${a().name}`}><Badge label={pinned(a()) ? L("Pinned", "已固定") : L("In use", "使用中")} variant="info" /></View></If>
                          </View>
                        )}
                      </Each>
                      <If when={pending() === c()}>
                        <Text style={{ fontSize: 12.5, color: colors.muted }}>{L("Switching… the machine picks it up with its next sync.", "切换中…机器下次同步时生效。")}</Text>
                      </If>
                      <If when={stuck()}>
                        <Text testID={`auth-stuck-${c()}`} style={{ fontSize: 12.5, color: colors.danger }}>{L("The pinned account can't run right now, so this machine runs no tasks on it. Switch automatically or use another account.", "已固定的账号现在用不了，这台机器不会用它跑任务。可以改回自动切换，或换一个账号。")}</Text>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
          {section(L("Running", "运行中"))}
          <If when={h()!.running?.length} else={<Text style={{ fontSize: 14, color: colors.faint }}>{L("Idle", "空闲")}</Text>}>
            <View>
              <Each of={h()!.running ?? []} key={(t) => t.id}>
                {(t) => row(t().id, t().title, [displayName(t().agent), t().activity?.model, since(t().started), activityLine(t().activity)?.text].filter(Boolean).join(" · "), <Indicator status="running" />)}
              </Each>
            </View>
          </If>
          {section(L("Recent", "最近"))}
          <If when={h()!.recent?.length} else={<Text style={{ fontSize: 14, color: colors.faint }}>{L("No finished tasks yet", "还没有完成的任务")}</Text>}>
            <View>
              <Each of={h()!.recent ?? []} key={(t) => t.id}>
                {(t) => row(t().id, t().title, t().finished ? ago(t().finished) : "",
                  <TaskMark state={t().state} />)}
              </Each>
            </View>
          </If>
        </If>
      </View>
    </Scroll>
  );
}

// ---------------------------------------------------------------- sidebar

/** A section heading; pass `open` to make the section collapsible by clicking the heading. */
function SideHeading(props: { title: string; count?: number | string; accent?: boolean; open?: Signal<boolean>; testID?: string }) {
  const o = props.open;
  return (
    <View testID={props.testID} onPress={o ? () => o.set(!o()) : undefined} role={o ? "button" : undefined} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6, cursor: o ? "pointer" : undefined }}>
      <Text style={{ flexShrink: 1, fontSize: 12, fontWeight: "600", color: colors.muted, letterSpacing: 0.4 }}>{props.title}</Text>
      <If when={o}><Icon name={o?.() ? "chevron-up" : "chevron-down"} size={12} tint={colors.faint} /></If>
      <View style={{ flex: 1 }} />
      <If when={props.count}>
        <If when={props.accent} else={<Text style={{ fontSize: 12.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{String(props.count)}</Text>}>
          <Count value={props.count!} />
        </If>
      </If>
    </View>
  );
}

function SideEmpty(props: { text: string }) {
  return <Text style={{ fontSize: 13.5, color: colors.faint, paddingHorizontal: 20, paddingVertical: 6 }}>{props.text}</Text>;
}

/** Ask before ending a task: cancel it, or mark it done when the owner finished it himself. */
async function confirmEndTask(id: string, done: boolean, running: boolean): Promise<boolean> {
  const r = done
    ? await showAlert({
      title: L(`Mark ${id} as done?`, `把 ${id} 标记为完成？`),
      description: running ? L("The running agent will be stopped and the task marked done.", "正在运行的 agent 会被停下，任务记为完成。") : L("The task will be marked done and won’t run again.", "任务记为完成，不再执行。"),
      actions: [
        { id: "keep", label: L("Back", "返回"), role: "cancel" },
        { id: "end", label: L("Mark as done", "标记完成") },
      ],
    })
    : await showAlert({
      title: L(`Cancel ${id}?`, `取消 ${id}？`),
      description: running ? L("The running agent will be stopped. Changes it already made stay in the repository.", "正在运行的 agent 会被停下，已经做了的改动保留在仓库里。") : L("This task won’t run again.", "这个任务不会再执行。"),
      actions: [
        { id: "keep", label: L("Keep", "不取消"), role: "cancel" },
        { id: "end", label: L("Cancel task", "取消任务"), role: "destructive" },
      ],
    });
  return r.action === "end";
}

/** How far the wide layout's floating sidebar sits from the window's edges. */
const sidebarInset = 8;
/**
 * A desktop window (macOS, Windows, Linux): the sidebar and a floating chat card on the window's base, with the compact
 * header row, the same layout on all three. macOS draws the base as its sidebar material and the card as Liquid Glass;
 * Windows and Linux draw both as solid fills.
 */
const desktopChrome = hasWindow && (platform.os === "macos" || platform.os === "windows" || platform.os === "linux");

function Sidebar(props: {
  hub: Hub;
  /** Cards the owner answered, including replies still in the outbox, so 待你决定 updates the moment one is sent. */
  answered?: () => Set<string>;
  target: () => string | null;
  onPick: (ref: string) => void;
  /** Set a question aside: it leaves 待你决定 and is not asked again. */
  onIgnore: (ref: string) => void;
  task: () => string | null;
  onTask: (id: string) => void;
  machine: () => string | null;
  onMachine: (host: string) => void;
  onSettings: () => void;
  onRules: () => void;
  prs: () => boolean;
  onPrs: () => void;
  tasks: () => boolean;
  onTasks: () => void;
  reports: () => boolean;
  onReports: () => void;
  channels: Channels;
  channel: () => string | null;
  onChannel: (slug: string) => void;
  onHelp: () => void;
  onClose?: () => void;
  chrome?: boolean;
  onCollapse?: () => void;
  home: () => boolean;
  onHome: () => void;
  /** Unread messages in the channel on this device, and reading them all. */
  unread: () => number;
  onReadAll: () => void;
  onRestart: () => void;
}) {
  /** Archived channels stay folded under one row; the open one stays in place so the selection doesn't vanish. */
  const s = () => props.hub.status();
  const prStats = computed(() => prCounts(props.hub.prs().items));
  // 排队 starts collapsed to keep the sidebar focused on PRs and Decisions; the heading toggles each.
  const queuedOpen = signal(false);
  const recentOpen = signal(false);
  const waits = computed(() => { const done = props.answered?.() ?? answeredIds(props.hub.events()); return waiting(s()).filter((d) => !done.has(d.id)); });
  // the sidebar's right-click menu: end a task that can't go on without opening it
  const endTask = async (id: string, done: boolean) => {
    const running = (s()?.active ?? []).some((a) => a.id === id);
    if (await confirmEndTask(id, done, running)) await props.hub.api("POST", "/api/tasks/cancel", done ? { id, done: true } : { id }).catch(() => {});
  };
  const taskItems = (id: string) => [
    <MenuRow testID={`side-done-${id}`} icon="check" label={L("Mark as done", "标记完成")} onSelect={() => void endTask(id, true)} />,
    <MenuRow testID={`side-cancel-${id}`} icon="close" danger label={L("Cancel task", "取消任务")} onSelect={() => void endTask(id, false)} />,
  ];
  const queue = () => {
    const q = s()?.tasks;
    return [
      [L("To approve", "待批准"), q?.proposed],
      [L("Queued", "排队"), q?.inbox],
      [L("Blocked", "阻塞"), q?.blocked],
      [L("Failed", "失败"), q?.failed],
      [L("Done", "完成"), q?.done],
    ] as const;
  };
  const rowText = () => ({ flex: 1, minWidth: 0, fontSize: 14.5, color: colors.text, numberOfLines: 1 }) as const;
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View
        desktop={{ windowDrag: true }}
        // the floating panel starts below the window's top: its row stays centered on the title bar, level with the window controls
        style={{ height: props.chrome ? size.bar - sidebarInset : size.bar, paddingBottom: props.chrome ? sidebarInset : 0, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: (props.chrome && hasWindow ? Math.max(0, titleBar().left - sidebarInset) : 0) + 18, paddingRight: 10 }}
      >
        {/* The app icon's shaded ribbon 8 without its dark tile: cream over a dark appearance, ink over a light one. It sits
            in the rows' icon column, and the name starts where their labels do. */}
        <Image src={isDark() ? logoDark : logoLight} accessibilityLabel="" style={{ width: 18, height: 18, marginLeft: 2, marginRight: -2 }} />
        <Text style={{ flex: 1, fontSize: props.chrome && desktopChrome ? 14 : 16, fontWeight: "600", color: colors.text }}>Noop</Text>
        <If when={props.onClose}>
          <IconButton icon="close" label={L("Close menu", "收起菜单")} onPress={() => props.onClose?.()} />
        </If>
        <If when={props.onCollapse}>
          <IconButton icon="sidebar" size={props.chrome && desktopChrome ? "sm" : undefined} label={L("Hide sidebar", "隐藏侧栏")} tooltip={false} onPress={() => props.onCollapse?.()} />
        </If>
      </View>
      {/* Native NSH fading edges keep the scroll indicator completely unmasked. */}
      <Scroll testID="sidebar-scroll" fadingEdgeLength={16} style={{ flex: 1, minWidth: 0 }}>
        {/* Keep intrinsic text widths from expanding the scrollable content. */}
        <View style={{ width: "100%", minWidth: 0, overflow: "hidden", paddingBottom: 16 }}>
          <View style={{ paddingTop: 4 }}>
            <SidebarRow onPress={props.onHome} selected={props.home()} title={L("Channel", "主会话")} menu={<>
              <MenuRow testID="read-all" disabled={!props.unread()} label={L("Mark all as read", "全部标为已读")} onSelect={props.onReadAll} />
            </>}>
              <Icon name="chat" size={15} weight={1.75} tint={props.home() ? colors.text : colors.muted} />
              <Text style={{ ...rowText(), fontWeight: "500" }}>{L("Channel", "主会话")}</Text>
              <If when={waits().length && !props.unread()}>
                <Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{L(`${waits().length} to decide`, `${waits().length} 待决定`)}</Text>
              </If>
              <If when={props.unread()}>
                <Count testID="channel-unread" accessibilityLabel={L(`${props.unread()} unread`, `${props.unread()} 条未读`)} value={props.unread()} />
              </If>
            </SidebarRow>
            <SidebarRow onPress={props.onPrs} selected={props.prs()} title="Pull Requests">
              <Icon name="git-pr" size={15} weight={1.75} tint={props.prs() ? colors.text : prStats().ready ? colors.up : colors.muted} />
              <Text testID="sidebar-prs" style={{ ...rowText(), fontWeight: "500" }}>Pull Requests</Text>
              <If when={prStats().ready > 0} else={
                <If when={prStats().conflicts > 0}>
                  <Count value={prStats().conflicts} variant="warn" />
                </If>
              }>
                <Count testID="sidebar-prs-ready" value={prStats().ready} variant="success" />
              </If>
            </SidebarRow>
          </View>
          <SideHeading title={L("Needs your decision", "待你决定")} count={waits().length || undefined} accent />
          <Each of={waits()} key={(d) => d.id}>
            {(d) => (
              <SidebarRow onPress={() => props.onPick(d().id)} title={d().id} menu={<>
                <MenuRow testID={`side-ignore-${d().id}`} label={L("Ignore, you decide", "忽略，你来定")} onSelect={() => props.onIgnore(d().id)} />
                {d().task ? taskItems(d().task!) : null}
              </>}>
                <Indicator status="waiting" />
                <Text style={rowText()}>{d().question || d().id}</Text>
                <Text style={{ fontFamily: MONO, fontSize: 12, color: colors.faint }}>{d().id}</Text>
              </SidebarRow>
            )}
          </Each>
          <If when={!waits().length}>
            <SideEmpty text={L("Nothing to do. The team is on it.", "没有待办，团队在自己推进")} />
          </If>

          <SideHeading title={L("In progress", "进行中")} count={s()?.active.length || undefined} />
          <Each of={s()?.active ?? []} key={(a) => a.id}>
            {(a) => (
                              <SidebarRow onPress={() => props.onTask(a().id)} selected={props.task() === a().id} title={`${a().id} · ${a().agent}${a().host ? ` @ ${a().host}` : ""}`} menu={taskItems(a().id)}>
                  <Indicator status="running" />
                  <Text style={rowText()}>{a().title}</Text>
                  <Text style={{ fontSize: 12.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{since(a().started)}</Text>
                </SidebarRow>
            )}
          </Each>
          <If when={!s()?.active.length}>
            <SideEmpty text={L("Idle", "空闲")} />
          </If>

          <If when={(s()?.recent ?? []).filter((t) => !(s()?.active ?? []).some((a) => a.id === t.id) && isQueued(t.state)).length}>
            <SideHeading testID="side-queued" open={queuedOpen} title={L("Queued", "排队")} count={(s()?.recent ?? []).filter((t) => !(s()?.active ?? []).some((a) => a.id === t.id) && isQueued(t.state)).length} />
            <Each of={queuedOpen() ? (s()?.recent ?? []).filter((t) => !(s()?.active ?? []).some((a) => a.id === t.id) && isQueued(t.state)) : []} key={(a) => a.id}>
              {(a) => (
                                <SidebarRow onPress={() => props.onTask(a().id)} selected={props.task() === a().id} title={`${a().id} · ${STATE_OF()[a().state ?? ""]?.[0] ?? ""}`} menu={taskItems(a().id)}>
                  <TaskMark state={a().state} />
                  <Text style={{ ...rowText(), color: colors.muted }}>{a().title}</Text>
                  <Text style={{ maxWidth: "50%", minWidth: 0, flexShrink: 1, numberOfLines: 1, fontSize: 12.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{a().state === "waiting" ? L("Waiting on subtasks", "等子任务") : a().state === "parked" ? L("Waiting", "等待") : a().state === "nohost" ? L(`Waiting for ${needsLabel((a() as { needs?: string }).needs)}`, `等 ${needsLabel((a() as { needs?: string }).needs)}`) : L("Queued", "排队中")}</Text>
                </SidebarRow>
              )}
            </Each>
          </If>
          <If when={(s()?.recent ?? []).filter((t) => !(s()?.active ?? []).some((a) => a.id === t.id) && !isQueued(t.state)).slice(0, 6).length}>
            <SideHeading testID="side-recent" open={recentOpen} title={L("Recent", "最近")} />
            <Each of={!recentOpen() ? [] : (s()?.recent ?? []).filter((t) => !(s()?.active ?? []).some((a) => a.id === t.id) && !isQueued(t.state)).slice(0, 6)} key={(a) => a.id}>
              {(a) => (
                <SidebarRow onPress={() => props.onTask(a().id)} selected={props.task() === a().id} title={`${a().id} · ${STATE_OF()[a().state ?? ""]?.[0] ?? ""}`}>
                  <TaskMark state={a().state} />
                  <Text style={{ ...rowText(), color: colors.muted }}>{a().title}</Text>
                  <Text style={{ fontSize: 12.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{since(a().updated)}</Text>
                </SidebarRow>
              )}
            </Each>
          </If>

          <SideHeading title={L("Machines", "机器")} count={s()?.hosts.length || undefined} />
          <Each of={s()?.hosts ?? []} key={(h) => h.host}>
            {(h) => (
              <SidebarRow onPress={() => props.onMachine(h().host)} selected={props.machine() === h().host} title={L(`Load ${loadOf(h())}% · Disk ${h().stats?.diskFreeGB ?? "?"} GB free · ${h().busy ?? 0} running`, `负载 ${loadOf(h())}% · 磁盘 ${h().stats?.diskFreeGB ?? "?"}GB · ${h().busy ?? 0} 个运行中`)}>
                <Indicator status="online" />
                <Text style={rowText()}>{h().host}</Text>
                <If when={(h().busy ?? 0) > 0}>
                  <Text style={{ fontSize: 13, color: colors.muted, fontVariant: ["tabular-nums"] }}>{L(`${h().busy} running`, `${h().busy} 运行中`)}</Text>
                </If>
              </SidebarRow>
            )}
          </Each>
          <If when={!s()?.hosts.length}>
            <SideEmpty text={L("No machines online", "没有在线机器")} />
          </If>

          <SideHeading title={L("More", "其他")} />
          <SidebarRow onPress={props.onTasks} selected={props.tasks()} title={L("All tasks", "全部任务")}>
            <Icon name="layers" size={15} tint={props.tasks() ? colors.text : colors.faint} />
            <Text style={{ ...rowText(), fontSize: 13.5, color: props.tasks() ? colors.text : colors.muted }}>{L("All tasks", "全部任务")}</Text>
          </SidebarRow>
          <SidebarRow onPress={props.onReports} selected={props.reports()} title={L("Reports", "报告")}>
            <Icon name="document" size={15} tint={props.reports() ? colors.text : colors.faint} />
            <Text testID="sidebar-reports" style={{ ...rowText(), fontSize: 13.5, color: props.reports() ? colors.text : colors.muted }}>{L("Reports", "报告")}</Text>
          </SidebarRow>

          <If when={queue().some((q) => q[1] && q[0] !== L("Done", "完成") && q[0] !== L("To approve", "待批准"))}>
            <Text style={{ fontSize: 13, color: colors.faint, paddingHorizontal: 20, paddingTop: 18, fontVariant: ["tabular-nums"] }}>
              {queue().filter((q) => q[1] && q[0] !== L("Done", "完成") && q[0] !== L("To approve", "待批准")).map((q) => `${q[0]} ${q[1]}`).join(" · ")}
            </Text>
          </If>
        </View>
      </Scroll>
      <UpdateRow onRestart={props.onRestart} />
      {/* The account row follows the list's fade with no gap above it: the list fades straight into it. */}
      <View
        style={{
          minHeight: touch ? 56 : undefined,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 10,
          paddingBottom: touch ? safeArea().bottom : 8,
        }}
      >
        <View style={{ flex: 1, minWidth: 0 }}>
          <UserMenu hub={props.hub} onSettings={props.onSettings} onRules={props.onRules} reads={props.channels.reads} />
        </View>
      </View>
    </View>
  );
}

/** The sidebar account, opening the user menu (memory, settings, appearance, language). */
function UserMenu(props: { hub: Hub; onSettings: () => void; onRules: () => void; reads: MessageReads }) {
  /** The signed-in account: its email, shown as the local part; the server address stays out of the UI. */
  const email = signal("");
  void Storage.getItem(KEYS.email).then((e) => email.set(isDemo(props.hub.cfg.url) ? DEMO_EMAIL : e ?? ""));
  const account = () => email().split("@")[0] ?? "";
  // A pointer gets a compact popup at the trigger; a finger gets the sheet at the bottom with rows it can hit.
  const touch = platform.os === "ios" || platform.os === "android";
  /** iOS shows the system's own pull-down menu (`MenuButton`'s UIMenu) instead of the drawn one below. */
  const ios = platform.os === "ios";
  const m = touch
    ? { row: 52, padX: 16, gap: 12, icon: 20, label: 16, value: 14, avatar: 44, name: 20, mail: 14, seg: 44, segH: 44, sepX: 12 }
    // desktops: the shared menu row's measures (`menuRow`)
    : { row: menuRow.height, padX: menuRow.padX, gap: menuRow.gap, icon: menuRow.icon, label: menuRow.label.fontSize, value: font.xs, avatar: 30, name: font.sm, mail: font.xs, seg: 26, segH: 22, sepX: menuRow.padX };
  const sheet = (): ViewStyle => ({ left: 12, right: 12, bottom: Math.max(12, safeArea().bottom), padding: 12 });
  const surface = (): ViewStyle => touch
    // Android: opaque, as the sheet sits over the sidebar's own rows.
    ? { backgroundColor: colors.raised, borderRadius: corner.sheet, borderCurve: "continuous", boxShadow: "0 10px 40px rgba(0,0,0,0.18)", ...sheet() }
    // No minWidth here: the language submenu takes this same style and should fit its rows; the menu gets its width from its header.
    // Windows: a popup's layer does not see the window under it, so its blur has nothing to blur; it stays all but opaque.
    : { ...glass(colors.surface, 12), ...(platform.os === "windows" ? { backgroundColor: alpha(colors.surface, 0.96) } : {}), padding: 5 };
  const row = (): ViewStyle => ({ flexDirection: "row", alignItems: "center", gap: m.gap, ...(touch ? { minHeight: m.row, paddingVertical: 12 } : { height: m.row }), paddingHorizontal: m.padX, borderRadius: touch ? 12 : 7, borderCurve: "continuous" });
  const label = (text: string) => <Text style={{ flex: 1, minWidth: 0, fontSize: m.label, color: colors.text, ...(touch ? {} : { numberOfLines: 1 }) }}>{text}</Text>;
  const lead = (name: IconName) => <Icon name={name} size={m.icon} tint={colors.muted} />;
  const sep = () => <MenuSep />;
  /** A group of rows on Android's sheet. */
  const group = () => colors.surface;
  /** The current appearance's segment: a raised field (iOS shows the system menu's checks instead). */
  const selectedSegment = (): ViewStyle => ({ backgroundColor: colors.field, boxShadow: "0 1px 2px rgba(0,0,0,0.14)" });
  /** One of the two appearances, as a segment whose raised thumb marks the current one. */
  /** One appearance of the account menu's segments: Auto (the system's, as it switches), Light or Dark. */
  const appearance = (pref: ThemePref, icon: IconName) => (
    <MenuItem testID={`theme-${pref}`} accessibilityLabel={themeTitle(pref)}
      role="menuitemradio" checked={themePref() === pref} closeOnSelect={false}
      onSelect={() => { if (themePref() !== pref) setTheme(pref); }}
      activeStyle={hovered()}
      style={{ ...(touch ? { flex: 1, minHeight: m.segH, flexDirection: "row", gap: 8, padding: 8 } : { width: m.seg, height: m.segH }), alignItems: "center", justifyContent: "center", borderRadius: touch ? 8 : 6, borderCurve: "continuous",
        ...(themePref() === pref ? selectedSegment() : {}) }}>
      <Icon name={icon} size={touch ? 20 : 14} tint={themePref() === pref ? colors.text : colors.muted} />
      <If when={touch}><Text style={{ fontSize: 16, color: themePref() === pref ? colors.text : colors.muted }}>{themeTitle(pref)}</Text></If>
    </MenuItem>
  );
  const radio = (text: string, on: () => boolean, pick: () => void, testID: string) => (
    <MenuItem testID={testID} role="menuitemradio" checked={on()} onSelect={() => !on() && pick()} hoverStyle={menuRowHover()} activeStyle={menuRowHover()} style={{ ...row(), ...(touch ? { backgroundColor: group(), marginTop: 4 } : { minWidth: 136 }) }}>
      {label(text)}
      <View style={{ width: m.icon }}>
        <If when={on()}>
          <Icon name="check" size={m.icon - 2} tint={colors.text} />
        </If>
      </View>
    </MenuItem>
  );
  const menuLabel = () => L("Account menu", "用户菜单");
  /** The menu is open: its trigger keeps its hover fill meanwhile, so the bar reads as the one the menu belongs to. */
  const menuShown = signal(false);
  /** Exact laid-out width of the sidebar trigger so the popup aligns cleanly with the sidebar's edges. */
  const triggerWidth = signal(220);
  const triggerStyle = (): ViewStyle => ({ ...(menuShown() ? hovered() : {}), width: "100%", flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch ? 44 : 36, paddingLeft: 10, paddingRight: 10, borderRadius: radius.control, borderCurve: "continuous" });
  const triggerContent = () => <>
    <Text testID="user-account" style={{ flex: 1, fontSize: 13, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>{account() || L("Account", "账户")}</Text>
    <Icon name="chevron-up" size={12} tint={colors.faint} />
  </>;
  if (ios) {
    /** iOS: the system sheet: the appearance as segments, then one card of rows. The languages are a page behind their row. */
    const open = signal(false);
    const page = signal<"menu" | "language">("menu");
    /** The page's height, which the sheet rests at and moves to as the page changes (an estimate until it is laid out). */
    const height = signal(320);
    /** There was something to mark as read when the sheet opened: read then, so the row does not go as the sheet closes. */
    const unread = signal(false);
    const show = () => { Keyboard.dismiss(); page.set("menu"); unread.set(props.reads.main().length > 0); open.set(true); };
    dialogLayer(open, () => open.set(false));
    /** Closes the sheet, then does what the row is for. */
    const then = (work: () => void) => () => { open.set(false); work(); };
    const icon = (name: IconName) => <Icon name={name} size={20} tint={colors.muted} />;
    // A component, so its color follows the appearance as it is switched on the sheet itself.
    const Heading = (p: { text: string }) => <Text style={{ fontSize: 20, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{p.text}</Text>;
    return (
      <>
        <View role="button" testID="user-menu" accessibilityLabel={menuLabel()} onPress={show} activeStyle={hovered()} style={triggerStyle()}>
          {triggerContent()}
        </View>
        {/* The system's own sheet (UIKit): as tall as its rows, with the grabber, and on iOS 26 its floating glass. */}
        <Dialog
          open={open()}
          onOpenChange={({ open: o }) => open.set(o)}
          presentation="pageSheet"
          detents={[{ height: height() }]}
          grabber
          accessibilityLabel={menuLabel()}
        >
          <View testID="user-sheet" onLayout={({ bounds }) => height.set(Math.ceil(bounds.size.height))} style={{ paddingTop: 28, paddingBottom: 4 }}>
            <If when={page() === "language"} else={
              <View style={{ gap: 16 }}>
                <View style={{ gap: 2, paddingHorizontal: 20, paddingTop: 4 }}>
                  <Heading text={account() || L("Account", "账户")} />
                  <If when={revealed() && email()}>
                    <Text style={{ fontSize: 14, color: colors.muted, numberOfLines: 1 }}>{email()}</Text>
                  </If>
                </View>
                <View style={{ paddingHorizontal: 16 }}><AppearanceSegments glass testID="theme" /></View>
                <Section glass>
                  <SetRow first label={L("Settings", "设置")} leading={icon("settings")} inset={48} chevron onPress={then(props.onSettings)} testID="settings" />
                  <SetRow label={L("Memory", "记忆")} leading={icon("scroll")} inset={48} chevron onPress={then(props.onRules)} testID="menu-memory" />
                  <SetRow glass label={L("Language", "语言")} leading={icon("globe")} inset={48} value={LANGS.find((l) => l.id === lang())?.label} chevron onPress={() => page.set("language")} testID="menu-language" />
                  <If when={unread()}>
                    <SetRow label={L("Mark all as read", "全部已读")} leading={icon("check")} inset={48} onPress={then(props.reads.all)} testID="mark-all-read" />
                  </If>
                </Section>
              </View>
            }>
              <PopIn side="right">
                <View style={{ gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 8, paddingRight: 20 }}>
                    <View role="button" testID="menu-language-back" accessibilityLabel={L("Back", "返回")} onPress={() => page.set("menu")} activeStyle={hovered()}
                      style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 22 }}>
                      <Icon name="back" size={20} tint={colors.text} />
                    </View>
                    <Heading text={L("Language", "语言")} />
                  </View>
                  <Section glass>
                    <Choices label={L("Language", "语言")}
                      choices={LANGS.map((l) => ({ id: l.id, label: l.label, testID: `menu-lang-${l.id}` }))}
                      selected={lang()}
                      onPick={(id) => { pickLang(id); page.set("menu"); }} />
                  </Section>
                </View>
              </PopIn>
            </If>
          </View>
        </Dialog>
      </>
    );
  }
  return (
    <Menu
      // The trigger sits at the foot of the sidebar: the menu always opens above it.
      placement="top"
      align="start"
      // Opening the account menu (settings, theme, language) on a phone hides the keyboard first.
      onOpenChange={(e) => { menuShown.set(e.open); if (e.open) Keyboard.dismiss(); }}
      offset={6}
      margin={8}
      // On a desktop the popup box carries the glass and its shadow, which a surface inside it would have clipped.
      popupStyle={touch ? surface() : menuBox(surface())}
      popupStartingStyle={touch ? undefined : menuEnter("top")}
      backdropClass="bg-scrim"
      trigger={
        <View
          role="button"
          testID="user-menu"
          accessibilityLabel={menuLabel()}
          hoverStyle={hovered()}
          onLayout={({ bounds }) => { if (bounds.size.width > 0) triggerWidth.set(Math.round(bounds.size.width)); }}
          style={triggerStyle()}
        >
          {triggerContent()}
        </View>
      }
    >
      <View style={touch ? undefined : { width: Math.max(180, triggerWidth() - 10) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: touch ? 12 : 10, paddingHorizontal: m.padX, paddingTop: touch ? 12 : 6, paddingBottom: touch ? 24 : 7 }}>
        <View style={{ flex: 1, minWidth: 0, gap: touch ? 4 : 1 }}>
          <Text style={{ fontSize: m.name, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{account() || L("Account", "账户")}</Text>
          <If when={revealed() && email()}>
            <Text style={{ fontSize: m.mail, color: colors.muted, numberOfLines: 1 }}>{email()}</Text>
          </If>
        </View>
      </View>
      <If when={!touch}>{sep()}</If>
      <View style={touch ? { backgroundColor: group(), borderRadius: 12, borderCurve: "continuous" } : {}}>
        <MenuItem testID="mark-all-read" disabled={!props.reads.main().length} onSelect={props.reads.all} hoverStyle={menuRowHover()} activeStyle={menuRowHover()} disabledStyle={{ opacity: 0.4 }} style={row()}>
          {lead("check")}{label(L("Mark all as read", "全部已读"))}
        </MenuItem>
        <MenuItem testID="menu-memory" onSelect={props.onRules} hoverStyle={menuRowHover()} activeStyle={menuRowHover()} style={row()}>
          {lead("scroll")}{label(L("Memory", "记忆"))}
        </MenuItem>
        <MenuItem testID="settings" onSelect={props.onSettings} hoverStyle={menuRowHover()} activeStyle={menuRowHover()} style={row()}>
          {lead("settings")}
          {label(L("Settings…", "设置…"))}
          <If when={touch} else={<Text style={{ fontSize: 12, color: colors.faint }}>{keymap.label("mod+,")}</Text>}><Icon name="chevron" size={14} tint={colors.faint} /></If>
        </MenuItem>
        <Submenu offset={4}
          trigger={<View testID="menu-language" hoverStyle={menuRowHover()} activeStyle={menuRowHover()} style={row()}>
            {lead("globe")}
            {label(L("Language", "语言"))}
            <Text style={{ fontSize: m.value, color: colors.muted }}>{LANGS.find((l) => l.id === lang())?.label ?? "English"}</Text>
            <Icon name="chevron" size={touch ? 14 : 12} tint={colors.faint} />
          </View>}
          back={<View testID="menu-language-back" activeStyle={hovered()} style={row()}><Icon name="back" size={m.icon} tint={colors.muted} />{label(L("Back", "返回"))}</View>}>
          <PopIn side="right">
            <Each of={LANGS}>{(l) => radio(l().label, () => lang() === l().id, () => pickLang(l().id), `menu-lang-${l().id}`)}</Each>
          </PopIn>
        </Submenu>
      </View>
      <View style={touch ? { gap: 8, paddingTop: 16, paddingHorizontal: 4 } : { ...row(), height: 34 }}>
        <If when={!touch}>{lead(isDark() ? "moon" : "sun")}</If>
        <Text style={{ ...(touch ? { paddingHorizontal: 12 } : { flex: 1 }), fontSize: touch ? 14 : m.label, color: touch ? colors.muted : colors.text }}>{L("Appearance", "外观")}</Text>
        <View style={{ flexDirection: "row", gap: touch ? 4 : 2, padding: touch ? 4 : 2, borderRadius: touch ? 12 : 8, borderCurve: "continuous", backgroundColor: alpha(colors.text, 0.07) }}>
          {appearance("system", "sun-moon")}
          {appearance("light", "sun")}
          {appearance("dark", "moon")}
        </View>
      </View>
      </View>
    </Menu>
  );
}

// ---------------------------------------------------------------- app updates

const appUpdate = signal<UpdateState>({ kind: "none" });
const shellUpdate = signal<ShellUpdateState | null>(null);
const updates = createUpdates(
  {
    check: checkForUpdate,
    download: (progress) => downloadUpdate((p) => progress?.(p.total && p.total > 0 ? Math.min(100, p.received / p.total * 100) : null)),
    install: installAndRestart, open: async (url) => { if (!(await openUrl(url)).opened) throw new Error(L("Could not open the update link", "无法打开更新链接")); },
    // OTA: a signed package of the app's code. Phones cannot restart an app, so there it runs from the next launch.
    packages: { check: checkForPackage, download: () => downloadPackage(), restart: platform.os === "ios" || platform.os === "android" ? null : restartToPackage },
  },
  (state) => appUpdate.set(state),
  // iOS takes code by OTA only: its App Store build may still be in review when a release ships, so no shell offer.
  { onShell: (state) => shellUpdate.set(state), offerShell: platform.os !== "ios" },
);
/**
 * NSH's built-in update window (Sparkle-style): the new app version, its release notes, Skip This Version, Remind Me
 * Later and Install Update, then the download and Install and Relaunch. It keeps the owner's skip and "install
 * automatically" choices itself. Desktop only: phones get new code by OTA and never a store prompt. Shells built before
 * NSH had it still run this code (OTA), so it is looked up rather than imported, and they keep the Settings button.
 */
const promptForUpdate = platform.os === "macos" || platform.os === "windows" || platform.os === "linux"
  ? (nshUpdater as { promptForUpdate?: (options?: { quiet?: boolean; locale?: string }) => Promise<void> }).promptForUpdate
  : undefined;
/** Remind Me Later waits a day, as Sparkle's default schedule does; the hourly OTA check stays silent. */
const PROMPT_EVERY_MS = 24 * 60 * 60 * 1000;
const askForUpdate = (quiet: boolean) => Promise.resolve(promptForUpdate?.({ quiet, locale: lang() === "zh" ? "zh-CN" : "en" })).catch(() => {});

/** The first check waits for the app to settle; nsh/updater answers null where apps do not update (the web, a dev run). */
function watchUpdates() {
  const first = setTimeout(() => void updates.check(), 5000);
  const timer = setInterval(() => void updates.check(), CHECK_EVERY_MS);
  // The window asks after the OTA check, so a release it covers is already downloaded behind it.
  const prompt = promptForUpdate ? setTimeout(() => void askForUpdate(true), 15000) : undefined;
  const daily = promptForUpdate ? setInterval(() => void askForUpdate(true), PROMPT_EVERY_MS) : undefined;
  cleanup(() => { clearTimeout(first); clearInterval(timer); clearTimeout(prompt); clearInterval(daily); });
}

/** Above the sidebar's footer, only when there is something to press. */
function UpdateRow(props: { onRestart: () => void }) {
  const state = () => appUpdate();
  const version = () => { const u = state(); return u.kind === "none" ? "" : u.version; };
  const label = () => {
    const u = state();
    if (u.kind === "link") return L(`Download ${u.version}`, `下载新版本 ${u.version}`);
    if (u.kind === "installing") return L("Updating…", "正在更新…");
    if (u.kind === "failed") return L("Update failed. Click to retry.", "更新失败，点此重试");
    return L(`Restart to update to ${version()}`, `重启以更新到 ${version()}`);
  };
  const press = () => {
    const u = state();
    if (u.kind === "link") void openUrl(u.url).catch(() => {});
    else if (u.kind !== "installing") props.onRestart();
  };
  return (
    <If when={state().kind !== "none" && state().kind !== "staged"}>
      <View
        role="button"
        testID="app-update"
        accessibilityLabel={label()}
        onPress={press}
        class="active:bg-raised"
        style={{ minHeight: touch ? 44 : 36, justifyContent: "center", gap: 2, paddingHorizontal: 18, paddingVertical: 6, borderTopWidth: 1, borderTopColor: alpha(colors.text, 0.08) }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <If when={state().kind === "installing"}>
            <Spinner size={12} tint={colors.muted} />
          </If>
          <Text style={{ flexShrink: 1, fontSize: 13.5, color: state().kind === "installing" ? colors.muted : colors.info, numberOfLines: 1 }}>{label()}</Text>
        </View>
        <If when={state().kind === "failed"}>
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.muted, numberOfLines: 2 }}>{(state() as { message?: string }).message}</Text>
        </If>
      </View>
    </If>
  );
}

// ---------------------------------------------------------------- team settings

function Chip(props: { label: string; on: boolean; onPress: () => void; testID?: string; accessibilityLabel?: string }) {
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ selected: props.on }}
      onPress={props.onPress}
      hoverStyle={props.on ? undefined : { backgroundColor: colors.glassHover }}
      focusStyle={focusRing()}
      style={{
        minHeight: touch ? 36 : 26,
        minWidth: 32,
        justifyContent: "center",
        alignItems: "center",
        paddingHorizontal: 11,
        borderRadius: 999,
        borderCurve: "circular",
        borderWidth: props.on ? 0 : 0.5,
        borderColor: colors.glassRim,
        backgroundColor: props.on ? colors.accentFill : "transparent",
        cursor: "default",
        transitionProperty: "background-color, border-color",
        transitionDuration: 120,
      }}
    >
      <Text style={{ textAlign: "center", fontSize: 12.5, fontWeight: props.on ? "600" : "500", color: props.on ? colors.onAccent : colors.text }}>{props.label}</Text>
    </View>
  );
}

/** A stepper for one machine's task priority: higher takes tasks first, 0 is the default, negative only when others can't. */
function PriorityInput(props: { host: string; value: number; onChange: (value: number) => void }) {
  return (
    <NumberField
      testID={`priority-${props.host}`}
      accessibilityLabel={L(`Task priority of ${props.host}`, `${props.host} 的任务优先级`)}
      value={props.value}
      min={-10}
      max={10}
      onChange={(value) => { if (value >= -10 && value <= 10 && value !== props.value) props.onChange(value); }}
    />
  );
}
/** Machine priority rows: changes stay a local draft until Save sends them in one write (clicks never write). */
/** Marks the fleet's primary wherever machines are listed. */
function PrimaryBadge(props: { host: string }) {
  return (
    <View testID={`primary-${props.host}`} accessibilityLabel={L(`${props.host} is the primary`, `${props.host} 是主控机`)}>
      <Badge label={L("Primary", "主控机")} variant="info" size="sm" />
    </View>
  );
}

function HostPriorityRows(props: { hosts: { host: string; priority: number; primary?: boolean }[]; save: (patch: Record<string, unknown>) => Promise<void>; row: (host: string, index: number, input: JSX.Element, primary: boolean) => JSX.Element }) {
  const draft = signal<Record<string, number>>({});
  const busy = signal(false);
  const value = (h: { host: string; priority: number }) => draft()[h.host] ?? h.priority;
  const changed = () => Object.entries(draft()).filter(([host, v]) => props.hosts.find((h) => h.host === host)?.priority !== v);
  const commit = async () => {
    const table = Object.fromEntries(changed());
    if (!Object.keys(table).length || busy()) return;
    busy.set(true);
    try { await props.save({ fleet: { host_priority: table } }); draft.set({}); } finally { busy.set(false); }
  };
  return (
    <>
      <Each of={props.hosts}>
        {(h, i) => props.row(h().host, i(), (
          <PriorityInput host={h().host} value={value(h())} onChange={(v) => draft.update((d) => ({ ...d, [h().host]: v }))} />
        ), !!h().primary)}
      </Each>
      <If when={changed().length > 0}>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}>
          <Button testID="priority-reset" label={L("Discard", "放弃")} variant="ghost" disabled={busy()} onPress={() => draft.set({})} />
          <Button testID="priority-save" label={L("Save", "保存")} variant="primary" disabled={busy()} onPress={commit} />
        </View>
      </If>
    </>
  );
}
type HostRow = { host: string; priority: number; primary?: boolean; tags?: string[]; caps?: string[] };
/** What a machine can do, as the scheduler sees it: its OS plus every tag it reported (detected or the owner's). */
const hostAbilities = (h: HostRow) => (h.caps ?? []).filter((c) => !/^(host|arch|cli):/.test(c)).map((c) => c.replace(/^os:/, ""));
const tagsText = (tags: string[] | undefined) => (tags ?? []).join(", ");
const tagsList = (text: string) => [...new Set(text.split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean))];
/** Machine tags: what each machine can do (Android emulator, iOS simulator, Windows guest, benchmarks…). Tasks name a tag in
 *  `requires`, so the scheduler only sends Android work to a machine tagged android. Edits stay a draft until Save. */
function HostTagRows(props: { hosts: HostRow[]; save: (patch: Record<string, unknown>) => Promise<void> }) {
  const draft = signal<Record<string, string>>({});
  const busy = signal(false);
  const changed = () => Object.entries(draft()).filter(([host, v]) => tagsText(tagsList(v)) !== tagsText(props.hosts.find((h) => h.host === host)?.tags));
  const commit = async () => {
    const table = Object.fromEntries(changed().map(([h, v]) => [h, tagsList(v)]));
    if (!Object.keys(table).length || busy()) return;
    busy.set(true);
    try { await props.save({ fleet: { host_tags: table } }); draft.set({}); } finally { busy.set(false); }
  };
  return (
    <>
      <Each of={props.hosts}>
        {(h, i) => (
          <SettingsItem testID={`tags-row-${h().host}`} first={i() === 0} style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
              <Text style={{ fontSize: 13, fontWeight: "500", color: colors.text, marginRight: 4 }}>{h().host}</Text>
              <Each of={hostAbilities(h())}>{(t) => <Badge label={t()} variant="neutral" size="sm" pill />}</Each>
            </View>
            <Input
              autoComplete="off"
              autoCorrect={false}
              testID={`tags-${h().host}`}
              accessibilityLabel={L(`Tags of ${h().host}`, `${h().host} 的标签`)}
              value={draft()[h().host] ?? tagsText(h().tags)}
              onChange={({ value }) => draft.update((d) => ({ ...d, [h().host]: value }))}
              placeholder={L("e.g. android, bench, windows-vm", "例如：android, bench, windows-vm")}
              class="placeholder:text-faint"
              hoverStyle={fieldHover()}
              focusStyle={fieldFocus()}
              style={{ ...fieldLook(), height: touch ? size.field : 28, fontSize: 12.5, borderRadius: 6 }}
            />
          </SettingsItem>
        )}
      </Each>
      <If when={changed().length > 0}>
        <SettingsItem style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button testID="tags-reset" size="sm" pill label={L("Discard", "放弃")} variant="ghost" disabled={busy()} onPress={() => draft.set({})} />
          <Button testID="tags-save" size="sm" pill label={L("Save", "保存")} variant="primary" disabled={busy()} onPress={commit} />
        </SettingsItem>
      </If>
    </>
  );
}
const TAGS_HINT = () => L(
  "Badges show what each machine reported (detected: android, ios, xcode, docker). Add tags it can't detect, comma-separated; tasks that require a tag only run on machines that have it. \"-tag\" hides a wrong detected one.",
  "标签是机器实际上报的能力（自动探测 android、ios、xcode、docker）。探测不到的能力在输入框里补，逗号分隔；要求某个标签的任务只派给有这个标签的机器。写 \"-标签\" 可去掉误判的探测结果。",
);
const PRIORITY_HINT = () => L(
  "Higher takes tasks first. While a higher machine is online, can run the task and isn't overloaded, others wait up to 10 minutes. 0 by default; a task's required or named machine still wins.",
  "数字大的机器先接任务：它在线、能跑这个任务且不忙时，其他机器最多等 10 分钟。默认 0；任务指定的机器或硬性要求仍然优先。",
);

/** A shared stepper for the per-machine parallel limit. */
function ParallelInput(props: { value: number; onChange: (value: number) => void }) {
  return (
    <NumberField
      testID="parallel"
      accessibilityLabel={L("Tasks each machine runs at once", "每台机器同时运行的任务数")}
      value={props.value}
      min={1}
      max={32}
      onChange={(value) => { if (value >= 1 && value <= 32 && value !== props.value) props.onChange(value); }}
    />
  );
}

/** A settings section: the gallery's Card (a title above one flat surface). */
const AUTONOMY_DETAIL = (): Record<string, string> => ({
  onboarding: L("Asks you about most things and learns from your answers", "大多数事先问你，从你的回答里学习"),
  assisted: L("Handles routine work, asks you about important things", "常规的事自己做，重要的先问你"),
  autonomous: L("Decides on its own, asks only about high-risk things", "自己拿主意，只有高风险的事才问你"),
});
const cliDetail = (c: string[]) => {
  const name = (x: string) => cliLabel([x]).replace(/^仅\s*|\s*only$/i, "");
  return c.length === 1
    ? L(`Only ${name(c[0]!)}`, `只用 ${name(c[0]!)}`)
    : L(`${name(c[0]!)} first, then ${name(c[1]!)} on failure or when out of quota`, `先用 ${name(c[0]!)}，失败或额度用尽时换 ${name(c[1]!)}`);
};

type DropdownOption = { id: string; label: string; detail?: string; testID?: string };

/** A labelled value that opens a menu of its choices (each with a line saying what it means). */
/** Nex-style borderless pop-up select: clean value and a subtle 20pt round chevron badge, with compact right-sized glass menu. */
function Dropdown(props: { label: string; value: string; options: DropdownOption[]; selected: string; onPick: (id: string) => void; testID?: string }) {
  const open = signal(false);
  dialogLayer(open, () => open.set(false));
  const hasDetail = () => props.options.some((o) => !!o.detail);
  const longest = () => Math.max(0, ...props.options.map((o) => o.label.length));
  const width = () => hasDetail() ? { minWidth: 230, maxWidth: 310 } : { minWidth: Math.min(240, Math.max(148, Math.ceil(longest() * 10) + 46)), maxWidth: 260 };
  return (
    <Menu
      open={open()}
      onOpenChange={({ open: v }) => open.set(v)}
      align="end"
      offset={6}
      margin={8}
      popupStyle={menuBox()} popupStartingStyle={menuEnter()}
      trigger={
        <View
          role="button"
          testID={props.testID}
          accessibilityLabel={`${props.label}${L(": ", "：")}${props.value}`}
          hoverStyle={{ backgroundColor: colors.glassHover }}
          activeStyle={{ backgroundColor: colors.glassPressed }}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, height: touch ? 36 : 28, paddingLeft: 8, paddingRight: 4, borderRadius: 14, borderCurve: "circular", cursor: "default", transitionProperty: "background-color", transitionDuration: 120 }}
        >
          <Text style={{ fontSize: 13, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>{props.value}</Text>
          <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: alpha(colors.text, isDark() ? 0.11 : 0.07), alignItems: "center", justifyContent: "center" }}>
            <Icon name="chevron-down" size={11} tint={colors.muted} />
          </View>
        </View>
      }
    >
      <MenuPanel style={width()}>
      <Each of={props.options}>
        {(o) => (
          <MenuRow testID={o().testID} label={o().label} detail={o().detail} checked={o().id === props.selected}
            onSelect={() => o().id !== props.selected && props.onPick(o().id)} />
        )}
      </Each>
      </MenuPanel>
    </Menu>
  );
}

const Group = SettingsGroup;

// ---------------------------------------------------------------- notifications (Web Push through host.js; the system's in an installed app)

/** In an installed app (no page host) NSH shows the system's notifications; they appear while the app runs. */
const systemNotifications = () => !host.available();
/** The notifications this run showed, by id, to take them back. Ones without an event to open start with `noop:`. */
const showing = new Set<string>();
const closeNotification = (id: string) => {
  if (!showing.delete(id)) return;
  Notifications.close(id).catch(() => {});
};
function clearNotification(ref: string) {
  if (systemNotifications()) closeNotification(ref);
  else hostCall("clearNotifications", { ref });
}
function setBadge(count: number) {
  if (systemNotifications()) Notifications.setBadge(count).catch(() => {}); // iOS refuses it before the permission
  else hostCall("setBadge", { count });
}
const DEVICES: Record<string, string> = { macos: "Mac", ios: "iPhone", android: "Android", windows: "Windows", linux: "Linux" };

type PushInfo = { supported: boolean; ios: boolean; standalone: boolean; permission: string; subscribed: boolean; endpoint: string | null; device: string };

async function systemInfo(): Promise<PushInfo | null> {
  try {
    const permission = await Notifications.permission();
    if (permission === "unavailable") return null;
    const off = !!(await Storage.getItem(KEYS.notifyOff));
    return { supported: true, ios: false, standalone: true, permission, subscribed: permission === "granted" && !off, endpoint: null, device: DEVICES[platform.os] ?? L("This device", "本设备") };
  } catch {
    return null;
  }
}

/** This device's push state and the steps that change it (the permission prompt needs the press that calls `enable`). */
function createPush(hub: Hub, success: (message: string) => void) {
  const info = signal<PushInfo | null>(null);
  const busy = signal(false);
  const note = signal<string | null>(null);
  const refresh = async () => info.set(systemNotifications() ? await systemInfo() : await hostCall<PushInfo>("pushState"));
  refresh();

  async function run(work: () => Promise<string>) {
    busy.set(true);
    note.set(null);
    try {
      success(await work());
    } catch (e) {
      note.set(e instanceof Error ? e.message : String(e));
    } finally {
      busy.set(false);
      await refresh();
    }
  }
  const enable = () =>
    run(async () => {
      if (systemNotifications()) {
        const permission = await Notifications.requestPermission();
        if (permission === "denied") throw new Error(L("Notifications are blocked. Allow Noop in System Settings, then come back and turn them on.", "通知被拦截了：请在系统设置里允许 Noop 发通知，再回来开启"));
        if (permission !== "granted") throw new Error(L("Notifications aren’t on", "没有开启通知"));
        await Storage.removeItem(KEYS.notifyOff);
        return L("On. Decisions that need you appear as system notifications.", "已开启：需要你决定的事会发到系统通知");
      }
      // Ask the browser first, while the press still counts as the user's gesture.
      const v = hub.api("GET", "/api/push/vapid");
      const key = (await v).data.publicKey;
      if (typeof key !== "string" || !key) throw new Error(L("The server hasn’t set up push yet, so it can’t be turned on", "服务器还没有配置推送，暂时无法开启"));
      const r = await hostCall<{ permission: string; subscription: unknown; device?: string }>("pushEnable", { publicKey: key });
      if (!r) throw new Error(L("Web push isn’t supported here", "这个环境不支持网页推送"));
      if (r.permission === "denied") throw new Error(L("Notifications are blocked. Allow Noop in your browser or system settings, then come back and turn them on.", "通知被拦截了：请在浏览器或系统设置里允许 Noop 发通知，再回来开启"));
      if (r.permission !== "granted" || !r.subscription) throw new Error(L("Notifications aren’t on", "没有开启通知"));
      const s = await hub.api("POST", "/api/push/subscribe", { subscription: r.subscription, device_label: r.device ?? untracked(info)?.device ?? L("Device", "设备") });
      if (!s.ok) throw new Error(L(`Subscription failed (${s.status || "can’t reach the server"})`, `订阅失败（${s.status || "连不上服务器"}）`));
      return L("On. Decisions that need you are pushed to this device.", "已开启：需要你决定的事会推送到这台设备");
    });
  const disable = () =>
    run(async () => {
      if (systemNotifications()) {
        await Storage.setItem(KEYS.notifyOff, "1");
        for (const id of [...showing]) closeNotification(id);
        return L("Notifications are off on this device", "已关闭这台设备的通知");
      }
      const r = await hostCall<{ endpoint: string | null }>("pushDisable");
      if (r?.endpoint) await hub.api("POST", "/api/push/unsubscribe", { endpoint: r.endpoint });
      return L("Notifications are off on this device", "已关闭这台设备的通知");
    });
  const test = () =>
    run(async () => {
      if (systemNotifications()) {
        showing.add("noop:test");
        if (!(await Notifications.show({ id: "noop:test", title: "Noop", body: L("Test notification: system notifications are working.", "测试通知：系统通知已开通。"), silent: true }))) throw new Error(L("The system didn’t accept the notification", "系统没有接收这条通知"));
        return L("Test notification sent", "测试通知已发出");
      }
      const r = await hub.api("POST", "/api/push/test");
      if (!r.ok) throw new Error(L(`Couldn’t send the test notification (${r.status || "can’t reach the server"})`, `测试通知发送失败（${r.status || "连不上服务器"}）`));
      return L("Test notification sent. It should arrive in a few seconds.", "测试通知已发出，几秒内会到");
    });
  /** iOS shows web push only to an app added to the home screen. */
  const needsHomeScreen = () => !!info()?.ios && !info()?.standalone;
  const canAsk = () => !!info()?.supported && !needsHomeScreen();
  return { info, busy, note, refresh, enable, disable, test, needsHomeScreen, canAsk };
}
type Push = ReturnType<typeof createPush>;

function Steps(props: { steps: string[] }) {
  return (
    <View style={{ gap: 8 }}>
      <Each of={props.steps}>
        {(s, i) => (
          <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: tints.accent }}>
              <Text style={{ fontSize: 12.5, fontWeight: "700", color: colors.accent }}>{String(i() + 1)}</Text>
            </View>
            <Text style={{ flex: 1, fontSize: 15, lineHeight: 22, color: colors.text }}>{s()}</Text>
          </View>
        )}
      </Each>
    </View>
  );
}

function NotifySettings(props: { push: Push; view: SettingsView | null; save: (patch: Record<string, unknown>) => void; wide: boolean }) {
  const push = props.push;
  const { prefs, setPrefs, state } = notifyModel(push, () => props.view, props.save);
  return (
    <View style={{ gap: 22 }}>
      <Group
        title={L("This device", "本设备通知")}
        hint={systemNotifications() ? L("While Noop is running, decisions that need you appear as system notifications. Click one to jump to it.", "Noop 运行时，需要你拍板的事会发系统通知，点开直接到这一条。") : L("Decisions that need you are pushed to your phone. You can pick an option right from the notification.", "需要你拍板的事推送到手机；通知上可以直接选择选项。")}
      >
        <SettingsItem first style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Indicator status={push.info()?.subscribed ? "online" : push.info()?.permission === "denied" ? "error" : "idle"} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ fontSize: 13, fontWeight: "500", color: colors.text }}>{push.info()?.device ?? L("This device", "本设备")}</Text>
              <Text testID="push-state" style={{ fontSize: 11.5, lineHeight: 16, color: colors.muted }}>{state()}</Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <If
                when={push.info()?.subscribed}
                else={<Button testID="push-enable" size="sm" pill label={L("Turn on notifications", "开启通知")} variant="primary" loading={push.busy()} disabled={!push.canAsk()} onPress={push.enable} />}
              >
                <Button testID="push-test" size="sm" pill label={L("Send test", "发测试通知")} variant="secondary" loading={push.busy()} onPress={push.test} />
                <Button testID="push-disable" size="sm" pill label={L("Turn off", "关闭")} variant="ghost" onPress={push.disable} />
              </If>
            </View>
          </View>
          <If when={push.needsHomeScreen()}>
            <View style={{ gap: 8, padding: 12, borderRadius: 8, backgroundColor: colors.inset }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>{L("Turn on notifications on iPhone", "在 iPhone 上开启通知")}</Text>
              <Steps steps={[L("In Safari, tap the Share button at the bottom", "在 Safari 里点底部的「分享」按钮"), L("Choose “Add to Home Screen”, then tap “Add”", "选「添加到主屏幕」，再点「添加」"), L("Open Noop from the Home Screen, sign in, and tap “Turn on notifications” here", "从主屏幕打开 Noop，登录后回到这里点「开启通知」")]} />
            </View>
          </If>
          <If when={push.info()?.permission === "denied" && !push.needsHomeScreen()}>
            <Text style={{ fontSize: 12, lineHeight: 17, color: colors.muted }}>{systemNotifications() ? L("Allow Noop in System Settings → Notifications, then come back and turn them on.", "在系统设置 → 通知里允许 Noop，再回来开启。") : L("Allow Noop in the browser’s site settings (or System Settings → Notifications), then reload and turn them on.", "在浏览器的网站设置（或系统设置 → 通知）里允许 Noop，然后刷新页面再开启。")}</Text>
          </If>
          <If when={push.note()}>
            <Text testID="push-note" style={{ fontSize: 12, lineHeight: 17, color: colors.danger }}>{push.note()}</Text>
          </If>
        </SettingsItem>
      </Group>

      <If when={props.view}>
        <Group title={L("What to push", "推送类型")}>
          <Each of={NOTIFY_KINDS()}>
            {(k, i) => (
              <SettingsRow
                first={i() === 0}
                label={k()[1]}
                control={
                  <Switch
                    testID={`notify-${k()[0]}`}
                    label={k()[1]}
                    checked={prefs().kinds[k()[0]]}
                    onChange={(on) => setPrefs({ kinds: { ...prefs().kinds, [k()[0]]: on } })}
                  />
                }
              />
            )}
          </Each>
        </Group>

        <Group
          title={L("Quiet hours", "免打扰时段")}
          hint={L(`Recorded but not pushed during these hours (time zone ${prefs().tz}).`, `这段时间只记录，不推送通知（时区 ${prefs().tz}）。`)}
        >
          <SettingsRow
            first
            label={L("Schedule", "免打扰窗口")}
            control={
              <Segmented<string>
                accessibilityLabel={L("Quiet hours", "免打扰时段")}
                value={quietKey(prefs().quiet_hours)}
                onChange={(k) => {
                  const found = QUIET_PRESETS().find((q) => quietKey(q.value) === k);
                  if (found) setPrefs({ quiet_hours: found.value });
                }}
                options={QUIET_PRESETS().map((q) => ({
                  value: quietKey(q.value),
                  label: q.label,
                  testID: `quiet-${quietKey(q.value)}`,
                }))}
              />
            }
          />
        </Group>
      </If>
    </View>
  );
}

/** The team's settings, shared by the settings page and the pages it pushes on phones. */
function createSettings(hub: Hub) {
  const view = signal<SettingsView | null>(null);
  const error = signal("");
  const toast = createSettingsToast();
  const saving = signal(0);
  let writes = Promise.resolve();
  let revision = 0;
  let confirmed: SettingsView | null = null;
  const pending: { patch: Record<string, unknown> }[] = [];
  function merge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    const result = { ...base };
    for (const [key, value] of Object.entries(patch)) {
      const previous = result[key];
      result[key] = value && typeof value === "object" && !Array.isArray(value)
        ? merge(previous && typeof previous === "object" && !Array.isArray(previous) ? previous as Record<string, unknown> : {}, value as Record<string, unknown>)
        : value;
    }
    return result;
  }
  function refresh() {
    if (!confirmed) return;
    const current = pending.reduce((state, item) => merge(state, item.patch), confirmed.current);
    view.set(settingsShown({ ...confirmed, current }));
  }
  let loading = false;
  const load = () => {
    if (loading) return;
    loading = true;
    error.set("");
    const started = revision;
    hub.settings()
      .then((v) => {
        if (started === revision && !saving()) {
          const prev = confirmed;
          confirmed = v;
          try {
            refresh();
          } catch (e) {
            confirmed = prev;
            throw e;
          }
        }
      })
      .catch((e) => {
        if (started === revision && !saving()) error.set(String((e as { message?: unknown })?.message ?? e));
      })
      .finally(() => {
        loading = false;
      });
  };
  async function save(patch: Record<string, unknown>) {
    revision++;
    error.set("");
    toast.dismiss();
    saving.update((n) => n + 1);
    const item = { patch };
    pending.push(item);
    refresh();
    try {
      const request = writes.then(() => hub.settings(patch));
      writes = request.then(() => {}, () => {});
      confirmed = await request;
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally {
      pending.splice(pending.indexOf(item), 1);
      refresh();
      saving.update((n) => n - 1);
      if (!saving() && !error()) {
        toast.show(L("Saved", "已保存"));
      }
    }
  }
  // the command being added in 常用指令 (kept here: the settings page may be laid out again while typing)
  /** The command editor: `editing` is undefined when closed, "" for a new command, else the name being edited. */
  const commandDraft = { name: signal(""), text: signal(""), editing: signal<string | undefined>(undefined), note: signal("") };
  /** The section the wide settings page shows (its sidebar picks it). */
  const tab = signal<SettingsTab>("notify");
  /** The MCP server editor: `editing` as for commands. */
  const mcpDraft = { editing: signal<string | undefined>(undefined), name: signal(""), type: signal<"stdio" | "http">("stdio"), command: signal(""), env: signal(""), url: signal(""), headers: signal(""), note: signal("") };
  /** The team's shared keys (names only: values never come back to the app) and the key editor. */
  const secrets = signal<{ name: string; updated: string }[] | null>(null);
  const loadSecrets = async () => {
    const r = await hub.api("GET", "/api/secrets");
    if (r.ok && Array.isArray(r.data.secrets)) secrets.set(r.data.secrets as { name: string; updated: string }[]);
  };
  const putSecret = async (name: string, value: string | null) => {
    saving.update((n) => n + 1);
    const r = await hub.api("PUT", "/api/secrets", { name, value });
    saving.update((n) => n - 1);
    if (r.ok && Array.isArray(r.data.secrets)) { secrets.set(r.data.secrets as { name: string; updated: string }[]); toast.show(L("Saved", "已保存")); return true; }
    error.set(String(r.data.error ?? L(`Couldn’t save the key (${r.status})`, `密钥保存失败（${r.status}）`)));
    return false;
  };
  /** The stored values of AI-account credentials (keys, tokens, hosts), for the account editor; other secrets never come back. */
  const revealSecrets = async (names: string[]): Promise<Record<string, string>> => {
    if (!names.length) return {};
    const r = await hub.api("POST", "/api/secrets/reveal", { names }).catch(() => null);
    return r?.ok && r.data.values && typeof r.data.values === "object" ? (r.data.values as Record<string, string>) : {};
  };
  /** Every online machine's AI accounts as it last reported them (state, cooldown, which one is in use). */
  const hostAccounts = () => (hub.status()?.hosts ?? []).flatMap((h) => (h.accounts ?? []).map((a) => ({ ...a, host: h.host })));
  const secretDraft = { editing: signal<string | undefined>(undefined), name: signal(""), value: signal(""), note: signal("") };
  /** Remote MCP servers signed in once for every machine (the Worker keeps and renews the tokens; none come here). */
  const oauth = signal<{ name: string; signed_in: boolean; expires_at?: number; renewable: boolean }[] | null>(null);
  const oauthBusy = signal("");
  const loadOAuth = async () => {
    const r = await hub.api("GET", "/api/mcp-oauth");
    if (r.ok && Array.isArray(r.data.servers)) oauth.set(r.data.servers as never);
  };
  const signIn = async (name: string) => {
    oauthBusy.set(name);
    const r = await hub.api("POST", "/api/mcp-oauth/start", { name });
    oauthBusy.set("");
    if (!r.ok || typeof r.data.url !== "string") return error.set(String(r.data.error ?? L(`Couldn’t start signing in (${r.status})`, `无法开始登录（${r.status}）`)));
    if (!(await openUrl(r.data.url).catch(() => ({ opened: false }))).opened) return error.set(L("Could not open the sign-in page", "无法打开登录页面"));
    toast.show(L("Finish signing in in the browser, then come back", "在浏览器里完成登录后回到这里"));
    // the browser finishes it with the Worker: look until it shows up (up to the sign-in link's 10 minutes)
    for (let i = 0; i < 200; i++) {
      await new Promise((ok) => setTimeout(ok, 3000));
      await loadOAuth();
      if ((oauth() ?? []).some((o) => o.name === name && o.signed_in)) return;
    }
  };
  const signOut = async (name: string) => {
    const r = await hub.api("DELETE", `/api/mcp-oauth?name=${encodeURIComponent(name)}`);
    if (r.ok && Array.isArray(r.data.servers)) { oauth.set(r.data.servers as never); toast.show(L("Signed out", "已退出登录")); }
  };
  return { view, error, toast, saving, load, save, commandDraft, mcpDraft, tab, secrets, loadSecrets, putSecret, revealSecrets, hostAccounts, secretDraft, oauth, oauthBusy, loadOAuth, signIn, signOut };
}
type Settings = ReturnType<typeof createSettings>;

/** The sections of the wide settings page, in its sidebar's order. */
const SETTINGS_TABS = () => [
  ["notify", L("Notifications", "通知"), "bell"],
  ["members", L("Members", "成员"), "chat"],
  ["routines", L("Routines", "例行任务"), "play"],
  ["parallel", L("Parallelism", "并行"), "layers"],
  ["commands", L("Commands", "常用指令"), "terminal"],
  ["mcp", "MCP", "components"],
  ["claude", L("AI accounts", "AI 账号"), "lock"],
  ["slack", "Slack", "reply"],
  ["discord", "Discord", "chat"],
  ["github", "GitHub", "github"],
  ["storage", L("Storage", "存储"), "photos"],
  ["version", L("Version", "版本"), "github"],
  ["rules", L("Rules & memory", "规则与记忆"), "scroll"],
  ["account", L("Account", "账号与连接"), "lock"],
] as const;
type SettingsTab = ReturnType<typeof SETTINGS_TABS>[number][0];

/** Each section's icon tile color, as the system's Settings colors its sections. */
const TAB_TILE: Record<SettingsTab | "general", TileColor> = {
  notify: "red", members: "purple", routines: "orange", parallel: "teal", commands: "gray", mcp: "indigo",
  claude: "clay", slack: "blue", discord: "indigo", github: "gray", storage: "pink", version: "green", rules: "brown", account: "blue", general: "blue",
};

/** The sidebar's groups of sections (the account sits above them, as the connection card). */
const SETTINGS_GROUPS: SettingsTab[][] = [["notify"], ["members", "routines", "parallel"], ["commands", "mcp", "claude", "slack", "discord", "github"], ["storage", "version", "rules"]];

/** Words that find a section in the settings search besides its name (what is on its page), in both languages. */
const TAB_WORDS: Record<SettingsTab, string> = {
  notify: "push quiet hours alerts 推送 免打扰 提醒",
  members: "agents model autonomy roles cli 角色 模型 自主",
  routines: "schedule cron timer 定时 计划",
  parallel: "machines priority tags concurrency hosts android ios 机器 优先级 标签 并发",
  commands: "slash prompts 指令 斜杠",
  mcp: "servers tools keys secrets oauth 服务 工具 密钥",
  claude: "token api key subscription account 令牌 订阅 账号",
  slack: "messages reply mentions dm token workspace 消息 回复 提及 私信 令牌 工作区",
  discord: "community server bot channels forum digest questions 社区 服务器 机器人 频道 论坛 汇总 问题",
  github: "pull requests pr repos repositories merge squash 仓库 合并 评审 项目",
  storage: "images media retention 图片 保留 媒体",
  version: "update upgrade machines code 更新 升级 代码",
  rules: "memory preferences decisions 记忆 偏好 决策",
  account: "sign out logout server connection language ip allow privacy hide show email 退出 登录 服务器 连接 语言 白名单 隐私 隐藏 显示 邮箱",
};

/** The settings sections whose name or contents match the sidebar's search. */
const matchTabs = (q: string): Set<SettingsTab> => {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return new Set(SETTINGS_TABS().filter(([k, label]) => {
    const hay = `${label} ${k} ${TAB_WORDS[k]}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).map((t) => t[0]));
};

/**
 * The server address, the sign-in email, account emails and IP addresses show as `****` while private info is hidden, so a
 * screenshot or someone looking over the shoulder does not leak them. One switch on the Account page shows or hides all of
 * them; hidden is the default and the choice is kept on this device.
 */
const PRIVATE_KEY = "hub.showPrivate";
const revealed = signal(false);
const MASK = "****";
const setRevealed = (on: boolean) => { revealed.set(on); void Storage.setItem(PRIVATE_KEY, on ? "1" : "0"); };
/** `value` as it is while private info is shown, else `****`. */
const priv = (value: string) => revealed() ? value : MASK;
/** The server as a title: its host without the scheme, `****` while hidden (the public demo hub stays readable). */
const hostText = (url: string) => revealed() || isDemo(url) ? url.replace(/^https?:\/\//, "") : MASK;
/** The one switch that shows or hides every private value in the app. */
function PrivateSwitch() {
  return <Switch testID="show-private" label={L("Show addresses and emails", "显示地址和邮箱")} checked={revealed()} onChange={setRevealed} />;
}

/** What the connection to the server is doing, for the settings' account card. */
const connLabel = (c: string) => c === "live" ? L("Connected", "已连接") : c === "unauthorized" ? L("Signed out", "登录已过期") : c === "blocked" ? L("Blocked", "已拦截") : L("Reconnecting…", "重连中…");
const connStatus = (c: string): IndicatorStatus => c === "live" ? "online" : c === "unauthorized" || c === "blocked" ? "error" : "waiting";

/** The wide (desktop, tablet, wide browser) settings page. */
function TeamSettings(props: { hub: Hub; push: Push; settings: Settings; wide: boolean; inWindow?: boolean; windowFocused?: () => boolean; onClose?: () => void; onRules: () => void; onConnection: () => void; onDisconnect: () => void; onMachine: (host: string) => void }) {
  const { view, error, save } = props.settings;
  props.settings.load();
  const eff = () => view()?.effective;
  const tab = props.settings.tab;
  const on = (k: SettingsTab) => tab() === k;
  const query = signal("");
  const hist = signal<SettingsTab[]>([]);
  const fwd = signal<SettingsTab[]>([]);
  const found = () => query().trim() ? matchTabs(query()) : new Set(SETTINGS_TABS().map((t) => t[0]));
  const cmdEditing = () => on("commands") && props.settings.commandDraft.editing() !== undefined;
  const goTab = (next: SettingsTab) => {
    props.settings.commandDraft.editing.set(undefined);
    const cur = untracked(tab);
    if (next === cur) return;
    hist.update((h) => [...h, cur]);
    fwd.set([]);
    tab.set(next);
  };
  const goBack = () => {
    if (untracked(cmdEditing)) {
      props.settings.commandDraft.editing.set(undefined);
      return;
    }
    const h = untracked(hist);
    if (h.length > 0) {
      fwd.update((f) => [untracked(tab), ...f]);
      tab.set(h[h.length - 1]);
      hist.set(h.slice(0, -1));
    } else {
      props.onClose?.();
    }
  };
  const goFwd = () => {
    const f = untracked(fwd);
    if (!f.length) return;
    props.settings.commandDraft.editing.set(undefined);
    hist.update((h) => [...h, untracked(tab)]);
    tab.set(f[0]);
    fwd.set(f.slice(1));
  };
  let detailScroll: ScrollRef | undefined;
  effect(() => {
    tab();
    cmdEditing();
    untracked(() => detailScroll?.scrollTo({ y: 0, animated: false }));
  });
  const activeTitle = () => {
    if (cmdEditing()) {
      const ed = props.settings.commandDraft.editing();
      return ed === "" ? L("New command", "新建指令") : `/${ed}`;
    }
    return SETTINGS_TABS().find((t) => t[0] === tab())?.[1] ?? L("Settings", "设置");
  };
  const bevel = () => sidebarBevel();
  const winGlass = () => !!props.inWindow && platform.os === "macos" && Number.parseInt(platform.version, 10) >= 26 && (props.windowFocused?.() ?? true);

  return (
    <View testID="settings-window" style={{ flex: 1, flexDirection: "row", backgroundColor: winGlass() ? "transparent" : colors.background }}>
      {/* Nex-style 214pt Settings sidebar: zero outer horizontal padding so the Scroll's scrollbar sits flush at the trailing edge */}
      <View
        testID="settings-nav"
        role="tablist"
        style={{
          width: 214,
          paddingTop: props.inWindow && platform.os === "macos" ? 0 : 14,
          borderRightWidth: 1,
          borderRightColor: bevel().inner,
          ...(winGlass()
            ? {
                glassEffect: "regular" as const,
                glassTintColor: isDark() ? "rgba(13, 16, 21, 0.58)" : "rgba(246, 247, 249, 0.28)",
                backgroundColor: isDark() ? "rgba(13, 16, 21, 0.62)" : "rgba(246, 247, 249, 0.68)",
              }
            : { backgroundColor: colors.sidebar }),
        }}
      >
        <If when={props.inWindow && platform.os === "macos"}>
          <View desktop={{ windowDrag: true }} style={{ height: 52, flexShrink: 0 }} />
        </If>
        <If when={!props.inWindow}>
          <Text style={{ paddingHorizontal: 18, paddingBottom: 8, fontSize: 12, fontWeight: "600", color: colors.muted }}>{L("Team settings", "团队设置")}</Text>
        </If>
        <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <SearchField
            pill
            testID="settings-search"
            value={query()}
            onChange={query.set}
            onSubmit={() => { const first = SETTINGS_TABS().find((t) => found().has(t[0])); if (first) goTab(first[0]); }}
            onClear={() => query.set("")}
            placeholder={L("Search settings", "搜索设置")}
            clearLabel={L("Clear search", "清除搜索")}
          />
        </View>
        <Scroll fadingEdgeLength={LIST_FADE} style={{ flex: 1 }}>
          <View style={{ gap: 12, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 8 }}>
            <If when={found().has("account")}>
              <View
                role="tab"
                testID="settings-tab-account"
                accessibilityLabel={`${SETTINGS_TABS().find((t) => t[0] === "account")![1]}，${connLabel(props.hub.conn())}`}
                accessibilityState={{ selected: on("account") }}
                onPress={() => goTab("account")}
                hoverStyle={on("account") ? undefined : { backgroundColor: colors.glassHover }}
                style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 6, paddingVertical: 7, borderRadius: 10, borderCurve: "continuous", cursor: "default", ...(on("account") ? selectedGlass() : {}) }}
              >
                <Mark size={30} />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text testID="settings-host" style={{ fontSize: 13, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{hostText(props.hub.cfg.url)}</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <Indicator status={connStatus(props.hub.conn())} />
                    <Text testID="settings-conn" style={{ fontSize: 11.5, color: colors.muted, numberOfLines: 1 }}>{connLabel(props.hub.conn())}</Text>
                  </View>
                </View>
              </View>
            </If>
            <Each of={SETTINGS_GROUPS.map((g) => g.filter((k) => found().has(k))).filter((g) => g.length > 0)}>
              {(group) => (
                <View style={{ gap: 1 }}>
                  <Each of={group()}>
                    {(k) => (
                      <View
                        role="tab"
                        testID={`settings-tab-${k()}`}
                        accessibilityLabel={SETTINGS_TABS().find((t) => t[0] === k())![1]}
                        accessibilityState={{ selected: on(k()) }}
                        onPress={() => goTab(k())}
                        hoverStyle={on(k()) ? undefined : { backgroundColor: colors.glassHover }}
                        style={{ flexDirection: "row", alignItems: "center", gap: 9, height: 32, paddingHorizontal: 6, borderRadius: 8, borderCurve: "continuous", cursor: "default", ...(on(k()) ? selectedGlass() : {}) }}
                      >
                        <SettingsTile icon={SETTINGS_TABS().find((t) => t[0] === k())![2]} color={TAB_TILE[k()]} />
                        <Text style={{ fontSize: 13, fontWeight: on(k()) ? "500" : "400", color: colors.text, numberOfLines: 1 }}>{SETTINGS_TABS().find((t) => t[0] === k())![1]}</Text>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
            <If when={found().size === 0}>
              <Text testID="settings-search-empty" style={{ paddingHorizontal: 8, fontSize: 12.5, color: colors.faint }}>{L("No settings match", "没有匹配的设置")}</Text>
            </If>
          </View>
        </Scroll>
      </View>

      {/* Right detail canvas: Nex two-line bevel + 52pt title bar with NavPill + 600pt centered grouped cards */}
      <View style={{ flex: 1, minWidth: 0, backgroundColor: colors.background, borderLeftWidth: 1, borderLeftColor: bevel().outer }}>
        <View
          desktop={props.inWindow ? { windowDrag: true } : undefined}
          style={{
            height: 52,
            justifyContent: "center",
            borderBottomWidth: 0.5,
            borderBottomColor: colors.line,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 620,
              alignSelf: "center",
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingLeft: props.wide ? 28 : 16,
              paddingRight: props.inWindow && platform.os === "windows" ? 136 : (props.wide ? 28 : 16),
            }}
          >
            <SettingsNavPill
              canBack={hist().length > 0 || cmdEditing()}
              canForward={fwd().length > 0}
              backLabel={L("Back", "后退")}
              forwardLabel={L("Forward", "前进")}
              onBack={goBack}
              onForward={goFwd}
            />
            <Text role="header" testID="settings-page-title" style={{ flex: 1, fontSize: 15, fontWeight: "700", color: colors.text, numberOfLines: 1 }}>
              {activeTitle()}
            </Text>
            <If when={!props.inWindow && props.onClose}>
              <IconButton
                testID="settings-done"
                icon="close"
                size="sm"
                label={L("Back to Channel", "返回主会话")}
                shortcut="Esc"
                onPress={() => props.onClose?.()}
              />
            </If>
          </View>
        </View>

        <Scroll ref={(r) => { detailScroll = r; }} fadingEdgeLength={LIST_FADE} style={{ flex: 1 }}>
          <View style={{ width: "100%", maxWidth: 620, alignSelf: "center", gap: 22, paddingHorizontal: props.wide ? 28 : 16, paddingTop: 20, paddingBottom: 48 }}>
            <If when={error()}>
              <Text testID="settings-note" style={{ alignSelf: "flex-end", fontSize: 12.5, color: error() ? colors.danger : colors.up }}>{error()}</Text>
            </If>
            <If when={on("notify")}>
              <NotifySettings push={props.push} view={view()} save={save} wide={props.wide} />
            </If>
            <If when={on("members") || on("routines") || on("parallel")}>
            <If when={eff()} else={<Text style={{ fontSize: 13, color: colors.faint }}>{error() ? "" : L("Loading…", "读取中…")}</Text>}>
              {(e) => (
                <View style={{ gap: 22 }}>
                  <If when={on("members")}>
                  <Group title={L("Members", "团队成员")} hint={L("Each role on the team. The model decides who does the work; autonomy decides how big a decision needs your input first.", "团队里的每个角色。模型决定由谁来干活，自主程度决定多大的事要先问你。")}>
                    <Each of={e().agents} key={(a) => a.id}>
                      {(a, i) => (
                        <SettingsItem testID={`member-${a().id}`} first={i() === 0} style={{ flexDirection: props.wide ? "row" : "column", alignItems: props.wide ? "center" : "stretch", minHeight: 52 }}>
                          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10 }}>
                            <Avatar from={a().id} small />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                                <Text style={{ fontSize: 13, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{displayName(a().id)}</Text>
                                <If when={displayName(a().id) !== a().id}>
                                  <Text style={{ fontFamily: MONO, fontSize: 11.5, color: colors.faint, numberOfLines: 1 }}>{a().id}</Text>
                                </If>
                              </View>
                              <If when={a().about}>
                                <Text testID={`member-about-${a().id}`} style={{ fontSize: 11.5, lineHeight: 16, color: colors.muted, numberOfLines: 2 }}>{a().about}</Text>
                              </If>
                            </View>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: props.wide ? 0 : 42 }}>
                            <Dropdown
                              testID={`cli-${a().id}`}
                              label={L("Model", "模型")}
                              value={cliLabel(a().clis)}
                              options={view()!.options.clis.map((c) => ({ id: cliKey(c), label: cliLabel(c), detail: cliDetail(c), testID: `cli-${a().id}-${cliKey(c)}` }))}
                              selected={cliKey(a().clis)}
                              onPick={(k) => { const c = view()!.options.clis.find((x) => cliKey(x) === k); if (c) save(patches.clis(a().id, c)); }}
                            />
                            <Dropdown
                              testID={`autonomy-${a().id}`}
                              label={L("Autonomy", "自主程度")}
                              value={autonomyLabel(a().autonomy)}
                              options={view()!.options.autonomy.map((l) => ({ id: l, label: autonomyLabel(l), detail: AUTONOMY_DETAIL()[l], testID: `autonomy-${a().id}-${l}` }))}
                              selected={a().autonomy}
                              onPick={(l) => save(patches.autonomy(a().id, l))}
                            />
                          </View>
                        </SettingsItem>
                      )}
                    </Each>
                  </Group>
                  </If>

                  <If when={on("routines")}>
                  <Group title={L("Routines", "例行任务")} hint={L("Rules that create tasks on a schedule: on/off and when they run.", "定时生成任务的规则：开关和运行频率。")}>
                    <Each of={e().routines} key={(r) => r.name}>
                      {(r, i) => (
                        <SettingsItem first={i() === 0} style={{ flexDirection: "row", alignItems: "center", minHeight: 48 }}>
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                              <Text style={{ fontSize: 13, fontWeight: "500", color: r().enabled ? colors.text : colors.faint, numberOfLines: 1 }}>{r().name}</Text>
                              <If when={r().agent}>
                                <Text style={{ fontSize: 11.5, color: colors.faint, numberOfLines: 1 }}>{e().agents.find((a) => a.id === r().agent)?.title ?? r().agent}</Text>
                              </If>
                            </View>
                            <If when={r().desc}>
                              <Text testID={`routine-desc-${r().name}`} style={{ fontSize: 11.5, lineHeight: 16, color: colors.muted, numberOfLines: 2 }}>{r().desc}</Text>
                            </If>
                          </View>
                          <Dropdown
                            testID={`every-${r().name}`}
                            label={L("Runs", "运行")}
                            value={everyLabel(r().every)}
                            options={intervalsWith(r().every).map((iv) => ({ id: iv, label: everyLabel(iv), testID: `every-${r().name}-${iv}` }))}
                            selected={r().every}
                            onPick={(iv) => save(patches.routine(r().name, { every: iv }))}
                          />
                          <Switch
                            testID={`routine-${r().name}`}
                            label={r().name}
                            checked={r().enabled}
                            onChange={(on) => save(patches.routine(r().name, { enabled: on }))}
                          />
                        </SettingsItem>
                      )}
                    </Each>
                  </Group>
                  </If>

                  <If when={on("parallel")}>
                  <Group title={L("Concurrency", "任务并发")}>
                    <SettingsRow
                      first
                      label={L("Tasks each machine runs at once", "每台机器同时运行的任务数")}
                      control={<ParallelInput value={e().max_parallel ?? 2} onChange={(value) => save(patches.maxParallel(value))} />}
                    />
                  </Group>
                  <If when={(e().hosts ?? []).length > 0}>
                  <Group title={L("Machine tags", "机器标签")} hint={TAGS_HINT()}>
                    <HostTagRows hosts={e().hosts ?? []} save={save} />
                  </Group>
                  <Group title={L("Machine priority", "机器优先级")} hint={PRIORITY_HINT()}>
                    <HostPriorityRows hosts={e().hosts ?? []} save={save} row={(host, i, input, primary) => (
                      <SettingsItem first={i === 0} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Text style={{ flexShrink: 1, fontSize: 13, color: colors.text, numberOfLines: 1 }}>{host}</Text>
                          <If when={primary}><PrimaryBadge host={host} /></If>
                        </View>
                        {input}
                      </SettingsItem>
                    )} />
                  </Group>
                  </If>
                  </If>
                </View>
              )}
            </If>
            </If>
            <If when={on("commands")}>
              <If
                when={cmdEditing()}
                else={
                  <Group title={L("Commands", "常用指令")} hint={L("Type / in the message box to use one. Built-in commands perform an action; ones you add send a message to the team.", "在输入框里输入 / 选用。内置指令执行操作，你添加的指令把一段话发给团队。")}>
                    <CommandRows settings={props.settings} inlineEditor />
                  </Group>
                }
              >
                <CommandEditorPage settings={props.settings} />
              </If>
            </If>
            <If when={on("mcp")}>
            <Group title={L("MCP servers", "MCP 服务")} hint={MCP_HINT()}>
              <McpRows settings={props.settings} />
            </Group>
            </If>
            <If when={on("claude")}>
            <Group title={L("AI accounts", "AI 账号")} hint={ACCOUNTS_HINT()}>
              <AccountRows settings={props.settings} />
            </Group>
            </If>
            <If when={on("slack")}>
              <SlackSettings hub={props.hub} settings={props.settings} Wrap={Group} />
            </If>
            <If when={on("discord")}>
              <DiscordSettings settings={props.settings} Wrap={Group} />
            </If>
            <If when={on("github")}>
              <GithubSettings hub={props.hub} settings={props.settings} Wrap={Group} />
            </If>
            <If when={on("mcp")}>
            <Group title={L("Keys", "密钥")} hint={SECRETS_HINT()}>
              <SecretRows settings={props.settings} />
            </Group>
            </If>
            <If when={on("storage")}>
            <Group title={L("Image retention", "图片保留")} hint={MEDIA_HINT()}>
              <SettingsRow
                first
                label={L("Keep uploaded images for", "保留聊天截图与图片")}
                control={
                  <Segmented<string>
                    accessibilityLabel={L("Image retention", "图片保留")}
                    value={view() ? String(mediaDaysOf(view())) : "30"}
                    onChange={(id) => save(patches.mediaDays(Number(id)))}
                    options={MEDIA_DAYS.map((d) => ({ value: String(d), label: L(`${d} days`, `${d} 天`), testID: `media-days-${d}` }))}
                  />
                }
              />
            </Group>
            </If>
            <If when={on("version")}>
            <Group title={L("Version", "版本")} hint={L("The code each machine runs. Updating makes every machine pull the latest code, and the primary also redeploys the server.", "每台机器运行的代码。更新会让所有机器拉取最新代码，主控机同时重新发布线上。")}>
              <VersionRows hub={props.hub} onMachine={props.onMachine} />
            </Group>
            </If>
            <If when={on("rules")}>
            <Group title={L("Memory", "规则与记忆")} hint={L("The rules the team works by, your preferences, member profiles and past decisions. Read-only.", "团队做事依据的规则、你的偏好、成员档案和决策先例。只读。")}>
              <SettingsRow
                first
                label={L("View rules & memory", "查看规则与记忆")}
                onPress={props.onRules}
                testID="settings-rules"
                control={<Icon name="chevron" size={14} tint={colors.faint} />}
              />
            </Group>
            </If>
            <If when={on("account")}>
            <Group title={L("Language", "界面语言")}>
              <SettingsRow
                first
                label={L("Language", "显示语言")}
                control={
                  <Segmented<string>
                    accessibilityLabel={L("Language", "语言")}
                    value={lang()}
                    onChange={pickLang}
                    options={LANGS.map((l) => ({ value: l.id, label: l.label, testID: `lang-${l.id}` }))}
                  />
                }
              />
            </Group>
            <Group title={L("Account", "账号与连接")} hint={L("You stay signed in on this device and reconnect automatically next time.", "登录状态保存在这台设备上，下次打开自动连接。")}>
              <SettingsItem first style={{ flexDirection: props.wide ? "row" : "column", alignItems: props.wide ? "center" : "stretch", gap: 10 }}>
                <View style={{ flex: props.wide ? 1 : undefined, flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Indicator status={props.hub.conn() === "live" ? "online" : props.hub.conn() === "unauthorized" || props.hub.conn() === "blocked" ? "error" : "waiting"} />
                  <Text testID="account-url" style={{ flex: 1, fontSize: 13, color: colors.text, numberOfLines: 1 }}>{hostText(props.hub.cfg.url)}</Text>
                </View>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <Button size="sm" pill label={demoLabel(props.hub.cfg)} variant="secondary" onPress={() => void toggleDemo(props.hub.cfg, { keepSettingsTab: "account", onNeedLogin: props.onDisconnect })} testID="switch-demo" />
                  <Button size="sm" pill label={L("Sign out", "退出登录")} variant="danger" onPress={props.onDisconnect} testID="logout" />
                </View>
              </SettingsItem>
            </Group>
            <Group title={L("IP allow-list", "IP 白名单")} hint={ALLOW_HINT()}>
              <AllowIpRows hub={props.hub} />
            </Group>
            <Group title={L("Privacy", "隐私保护")} hint={L("Server addresses, emails and IPs show as **** while this is off, so screenshots and screen sharing stay safe.", "关闭时，服务器地址、邮箱和 IP 都显示为 ****，截图或共享屏幕时不会泄露。")}>
              <SettingsRow
                first
                label={L("Show addresses and emails", "显示地址和邮箱")}
                control={<PrivateSwitch />}
              />
            </Group>
            </If>
          </View>
        </Scroll>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- settings on phones (iOS / Android Settings)

/** What the notification settings show and change, for both layouts. */
function notifyModel(push: Push, view: () => SettingsView | null, save: (patch: Record<string, unknown>) => void) {
  const tz = "Asia/Singapore";
  const prefs = () => notifyPrefsOf(view(), tz);
  const setPrefs = (change: Partial<NotifyPrefs>) => save(notifyPatch({ ...prefs(), ...change }));
  const state = () => {
    const i = push.info();
    if (!i) return systemNotifications() ? L("System notifications aren’t available here (open the hub’s web page in a phone browser to get push)", "这个环境还不能发系统通知（可以在手机浏览器打开 hub 的网页接收推送）") : L("Web push isn’t supported here (open the hub’s web page in a phone browser)", "这个环境不支持网页推送（请用手机浏览器打开 hub 的网页）");
    if (push.needsHomeScreen()) return L("On iPhone, add Noop to the Home Screen first", "iPhone 需要先把 Noop 添加到主屏幕");
    if (!i.supported) return L("This browser doesn’t support web push", "这个浏览器不支持网页推送");
    if (i.permission === "denied") return systemNotifications() ? L("Blocked by the system", "通知被系统拦截了") : L("Blocked by the browser", "通知被浏览器拦截了");
    return i.subscribed ? L("On", "已开启") : L("Off", "未开启");
  };
  /** The short form for a row's value. */
  const short = () => {
    const i = push.info();
    if (!i || !i.supported || push.needsHomeScreen()) return L("Unavailable", "不可用");
    if (i.permission === "denied") return L("Blocked", "已拦截");
    return i.subscribed ? L("On", "已开启") : L("Off", "未开启");
  };
  return { prefs, setPrefs, state, short };
}

/**
 * A grouped, inset section: a muted title above, rows on one rounded surface, a hint below. `glass`: on a glass sheet, the
 * card is a thin wash of the material rather than a slab over it.
 */
function Section(props: { title?: string; hint?: string; testID?: string; glass?: boolean; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ gap: 7 }}>
      <If when={props.title}>
        <Text style={{ paddingHorizontal: 32, fontSize: 13, fontWeight: "500", color: colors.muted }}>{props.title}</Text>
      </If>
      {/* iOS draws a grouped card with no edge, as the system's Settings; elsewhere a hairline, as the composer's. */}
      <View style={{ marginHorizontal: 16, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden",
        ...(props.glass ? { backgroundColor: alpha(colors.text, fill.rest) }
          : platform.os === "ios" ? { backgroundColor: colors.surface }
          : { borderWidth: 0.5, borderColor: alpha(colors.text, 0.12), backgroundColor: colors.surface }) }}>{props.children}</View>
      <If when={props.hint}>
        <Text style={{ paddingHorizontal: 32, fontSize: 13, lineHeight: 18, color: colors.faint }}>{props.hint}</Text>
      </If>
    </View>
  );
}

/** A row of a section, at least 48 pt tall: a label (and a line under it), then a value, a control or a chevron. */
/** The code a machine runs: the short commit, a link to it on GitHub. */
function RevLink(props: { host: HostInfo }) {
  const short = () => (props.host.rev ?? "").slice(0, 7);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Text style={{ fontSize: 14, color: colors.muted }}>{L("Version", "版本")}</Text>
      <Text
        role={props.host.rev_url ? "link" : undefined}
        testID={`rev-${props.host.host}`}
        accessibilityLabel={L(`Version ${short()}`, `版本 ${short()}`)}
        onPress={props.host.rev_url ? () => void openUrl(props.host.rev_url!).catch(() => {}) : undefined}
        style={{ fontFamily: MONO, fontSize: 13, color: props.host.rev_url ? linkColor() : colors.muted }}
      >
        {short()}
      </Text>
    </View>
  );
}

/** The owner's last update request, shared by Settings and the / command so a second click can't send another one. */
const fleetRequest = signal<FleetRequest | null>(null);
/** The 更新所有机器 line: our own request until the hub reports it, then the machines' progress. */
const fleetLine = (hub: Hub, now = Date.now()): { text: string; busy: boolean; tone?: UpdateLine["tone"] } | null => requestLine(fleetRequest(), hub.status(), now) ?? updateSummary(hub.status(), now);

/** Ask every machine to update to the latest code; the primary also redeploys the web app and the Worker. */
async function updateAllMachines(hub: Hub) {
  if (fleetLine(hub)?.busy) return;
  const r = await showAlert({
    title: L("Update all machines?", "更新所有机器？"),
    description: L("Each machine pulls the latest code and restarts. Idle machines update now; busy ones restart when their tasks finish. The primary also redeploys the server.", "每台机器拉取最新代码后重启：空闲的马上更新，有任务在跑的等跑完再重启。主控机同时重新发布线上。"),
    actions: [
      { id: "cancel", label: L("Cancel", "取消"), role: "cancel" },
      { id: "update", label: L("Update", "更新") },
    ],
  });
  if (r.action !== "update" || fleetLine(hub)?.busy) return;
  fleetRequest.set({ since: Date.now(), prev: hub.status()?.update?.at });
  const res = await hub.api("POST", "/api/fleet/update");
  if (!res.ok) fleetRequest.set({ since: Date.now(), error: res.status ? L(`the server answered ${res.status}`, `服务器返回 ${res.status}`) : L("couldn't reach the server", "连不上服务器") });
}

/** One row per online machine with the commit it runs, then the button that updates them all. */
/** The commands typed after "/" in the composer: the built-ins, the saved ones (deletable), and a form to add one. */
function CommandRows(props: { settings: Settings; inlineEditor?: boolean }) {
  const { view } = props.settings;
  const saved = () => savedCommands(view());
  const { name, text, editing, note } = props.settings.commandDraft;
  const open = (c?: Command) => {
    name.set(c?.name ?? ""); text.set(c?.text ?? ""); note.set("");
    editing.set(c?.name ?? "");
  };
  return (
    <>
      <SettingsRow
        first
        label={L("/Update all machines", "/更新所有机器")}
        description={L("Make every machine pull the latest code and restart", "让所有机器拉取最新代码并重启")}
        testID="command-row-builtin"
        control={<Badge label={L("Built-in", "内置")} size="sm" pill />}
      />
      <Each of={saved()} key={(c) => c.name}>
        {(c) => (
          <SettingsRow
            testID={`command-row-${c().name}`}
            label={`/${c().name}`}
            description={c().text}
            onPress={() => open(c())}
            control={<Icon name="chevron" size={14} tint={colors.faint} />}
          />
        )}
      </Each>
      <SettingsRow
        label={L("New command", "新建指令")}
        leading={<Icon name="plus" size={15} tint={colors.info} />}
        onPress={() => open()}
        testID="command-new"
        control={<Icon name="chevron" size={14} tint={colors.faint} />}
      />
      <If when={!props.inlineEditor}>
        <CommandEditor settings={props.settings} />
      </If>
    </>
  );
}

/** Shared command editor logic for both desktop sub-page (`CommandEditorPage`) and mobile dialog (`CommandEditor`). */
function useCommandEditor(settings: Settings) {
  const { view, save } = settings;
  const { name, text, editing, note } = settings.commandDraft;
  const isNew = () => editing() === "";
  const close = () => editing.set(undefined);
  const others = () => savedCommands(view()).filter((c) => c.name !== editing());
  const clean = () => name().trim().replace(/^\//, "").replace(/\s+/g, "-");
  const ok = () => !!clean() && !!text().trim();
  const submit = async () => {
    const n = clean(), t = text().trim();
    if (!n) return note.set(L("Give the command a name", "给指令起个名字"));
    if (!t) return note.set(L("Write what this command sends to the team", "写下这条指令要发给团队的话"));
    if (BUILTIN_COMMANDS().some((b) => b.name === n)) return note.set(L(`“${n}” is a built-in command`, `「${n}」是内置指令的名字`));
    if (others().some((c) => c.name === n)) return note.set(L(`“/${n}” already exists`, `已经有一条「/${n}」`));
    const list = savedCommands(view());
    const i = list.findIndex((c) => c.name === editing());
    const next = i < 0 ? [...list, { name: n, text: t }] : list.map((c, j) => (j === i ? { name: n, text: t } : c));
    close();
    await save({ commands: next });
  };
  const remove = async () => {
    const n = editing();
    close();
    await save({ commands: savedCommands(view()).filter((c) => c.name !== n) });
  };
  return { name, text, editing, note, isNew, close, clean, ok, submit, remove };
}

/** Desktop Nex-style Settings sub-page for creating or editing a slash command (navigated via top NavPill). */
function CommandEditorPage(props: { settings: Settings }) {
  const ed = useCommandEditor(props.settings);
  dialogLayer(() => ed.editing() !== undefined, ed.close, true);
  return (
    <View testID="command-editor" style={{ gap: 20 }}>
      <Group
        title={L("Command name", "指令名称")}
        hint={ed.clean() ? L(`Type /${ed.clean()} in the message box to run it.`, `在输入框里输入 /${ed.clean()} 即可选用。`) : L("Type / and the name in the message box to run it.", "在输入框里输入 / 加名称即可选用。")}
      >
        <SettingsItem first style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontSize: 13, fontFamily: MONO, color: colors.faint }}>/</Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Input
              autoComplete="off"
              autoCorrect={false}
              testID="command-name"
              autoFocus={ed.isNew()}
              value={ed.name()}
              onChange={({ value }) => { ed.name.set(value); ed.note.set(""); }}
              placeholder={L("e.g. daily-report", "例如：日报")}
              class="placeholder:text-faint"
              style={{ height: 28, fontSize: 13, color: colors.text, backgroundColor: "transparent", borderWidth: 0, paddingHorizontal: 0 }}
            />
          </View>
        </SettingsItem>
      </Group>

      <Group
        title={L("Message to the team", "发给团队的话")}
        hint={L("Supports multiple lines. Sent directly when you pick this command from /.", "支持多行文本；在输入框用 / 触发时会直接发出这段指令。")}
      >
        {/* Zero vertical padding on multiline Input so scrolled text reaches right to the container edge cleanly */}
        <View style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
          <Input
            autoComplete="off"
            testID="command-text"
            multiline
            value={ed.text()}
            onChange={({ value }) => { ed.text.set(value); ed.note.set(""); }}
            placeholder={L("e.g. Summarize today’s progress on each project as a daily report,\none section per project, conclusion first.", "例如：把今天各项目的进展整理成日报发给我，\n按项目分段，每段先说结论。")}
            class="placeholder:text-faint"
            style={{ width: "100%", height: 220, paddingHorizontal: 0, paddingVertical: 0, borderWidth: 0, backgroundColor: "transparent", fontSize: 13, lineHeight: 20, color: colors.text }}
          />
        </View>
      </Group>

      <If when={ed.note()}>
        <Text testID="command-note" style={{ fontSize: 12.5, color: colors.danger, paddingHorizontal: 4 }}>{ed.note()}</Text>
      </If>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <If when={!ed.isNew()}>
          <Button size="sm" pill label={L("Delete", "删除")} variant="danger" onPress={() => void ed.remove()} testID="command-delete" />
        </If>
        <View style={{ flex: 1 }} />
        <Button size="sm" pill label={L("Cancel", "取消")} variant="ghost" onPress={ed.close} testID="command-cancel" />
        <Button size="sm" pill label={ed.isNew() ? L("Add", "添加") : L("Save", "保存")} variant="primary" disabled={!ed.ok()} onPress={() => void ed.submit()} testID="command-save" />
      </View>
    </View>
  );
}

/** New / edit / delete one saved command, in a dialog on mobile. */
function CommandEditor(props: { settings: Settings }) {
  const ed = useCommandEditor(props.settings);
  return (
    <FormDialog
      testID="command-editor"
      open={ed.editing() !== undefined}
      onClose={ed.close}
      width={540}
      title={ed.isNew() ? L("New command", "新建指令") : L("Edit command", "编辑指令")}
      subtitle={ed.isNew() ? L("A message you send often, one / away in the message box.", "常发的一段话，在输入框里输入 / 即可选用。") : `/${ed.editing()}`}
      footer={
        <>
          <If when={!ed.isNew()}>
            <Button size="sm" pill label={L("Delete", "删除")} variant="ghost" tone="danger" onPress={() => void ed.remove()} testID="command-delete" />
          </If>
          <View style={{ flex: 1 }} />
          <Button size="sm" pill label={L("Cancel", "取消")} variant="ghost" onPress={ed.close} testID="command-cancel" />
          <Button size="sm" pill label={ed.isNew() ? L("Add", "添加") : L("Save", "保存")} variant="primary" disabled={!ed.ok()} onPress={() => void ed.submit()} testID="command-save" />
        </>
      }
    >
      <Field label={L("Name", "名称")} value={ed.name()} onChange={(v) => { ed.name.set(v); ed.note.set(""); }} placeholder={L("e.g. daily-report", "例如：日报")} testID="command-name" autoFocus={ed.isNew()} hint={ed.clean() ? L(`Type /${ed.clean()} in the message box to use it`, `在输入框里输入 /${ed.clean()} 选用`) : L("Type / and the name in the message box to use it", "在输入框里输入 / 加名称选用")} />
      <View style={{ gap: 6 }}>
        <FieldLabel label={L("Message to the team", "发给团队的话")} />
        <View style={{ ...fieldLook(), paddingHorizontal: 10, paddingVertical: 4, overflow: "hidden" }}>
          <Input
            autoComplete="off"
            testID="command-text"
            multiline
            value={ed.text()}
            onChange={({ value }) => { ed.text.set(value); ed.note.set(""); }}
            placeholder={L("e.g. Summarize today’s progress on each project as a daily report,\none section per project, conclusion first.", "例如：把今天各项目的进展整理成日报发给我，\n按项目分段，每段先说结论。")}
            class="placeholder:text-faint"
            style={{ width: "100%", height: 150, paddingHorizontal: 0, paddingVertical: 0, borderWidth: 0, backgroundColor: "transparent", fontSize: controlFont, lineHeight: 21, color: colors.text }}
          />
        </View>
      </View>
      <If when={ed.note()}>
        <Text testID="command-note" style={{ fontSize: 13, color: colors.danger }}>{ed.note()}</Text>
      </If>
    </FormDialog>
  );
}

const MCP_HINT = () => L(
  "Tools every agent on every machine can use. A remote server that uses OAuth: Sign in once here. Never paste a key into a server: add it under Keys below and write ${NAME} where it goes.",
  "所有机器上的每个成员都能用的工具。用 OAuth 的远程服务，在这里登录一次即可。不要把密钥直接填进服务：在下方「密钥」里添加，再在需要的位置写 ${NAME}。",
);
/** Shared keys the task runner reads itself (backend/src/accounts.ts), shown as their own section rather than as MCP keys. */
const CLAUDE_KEYS = [
  { name: "CLAUDE_CODE_OAUTH_TOKEN", label: () => L("Claude login", "Claude 登录"), hint: () => L("Token from `claude setup-token` (valid one year)", "`claude setup-token` 输出的令牌（一年有效）") },
  { name: "ANTHROPIC_API_KEY", label: () => "API Key", hint: () => L("Used when the subscription runs out", "订阅额度用尽时使用") },
  { name: "ANTHROPIC_BASE_URL", label: () => "Base URL", hint: () => L("Optional, for a gateway or proxy", "可选，用于网关或代理") },
];
const ACCOUNTS_HINT = () => L(
  "Every AI account the machines can use: Claude and Codex alike. Higher priority is used first; when one runs out of quota the next takes over, and it is used again as soon as it resets. Turn off “Use this account” in its editor to pause it on every machine. Claude accounts are entered once here and shared by every machine (get a subscription token with `claude setup-token`); Codex uses each machine's own `codex login`. A task that does not ask for a CLI uses Claude accounts before Codex.",
  "这里管理各机器能用的所有 AI 账号，Claude 与 Codex 同级。优先级数字大的先用，额度用完换下一个，恢复后立即切回。在账号的编辑框里关闭「使用这个账号」可暂停它，所有机器都不再用它。Claude 账号在这里填一次，所有机器共用（订阅令牌用 `claude setup-token` 获取）；Codex 使用各机器自己的 `codex login`。任务未指定 CLI 时，先用 Claude 账号，再用 Codex。",
);

/** One row of the Accounts list. `pref` is its key in settings.json (claude_accounts): "default" / "api" for the
 *  shared CLAUDE_CODE_OAUTH_TOKEN / ANTHROPIC_API_KEY, a named account's lowercase name, "codex.default" for Codex. */
type AccountRow = { pref: string; cli: "claude" | "codex"; kind: "oauth" | "api" | "login"; fallback: string; keys: string[]; prefix?: string; host?: boolean };

/** Named Claude accounts, each stored as shared keys CLAUDE_ACCOUNT_<NAME>_TOKEN, or _API_KEY with an optional
 *  _BASE_URL (backend/src/accounts.ts namedAccounts). Every machine can use them; the machine page picks one or Auto. */
const ACCOUNT_KEY = /^CLAUDE_ACCOUNT_([A-Z0-9]+(?:_[A-Z0-9]+)*?)_(TOKEN|API_KEY|BASE_URL)(?:_([2-9]|[1-9]\d))?$/;
/** The team API account's key and host, plus numbered extras Noop 1.2.11 could store (ANTHROPIC_API_KEY_2 …). */
const TEAM_API_KEY = /^ANTHROPIC_(API_KEY|BASE_URL)(?:_([2-9]|[1-9]\d))?$/;
/** A secret and its numbered siblings (NAME, NAME_2 …), in use order. An account holds one API key and one host;
 *  Noop 1.2.11 could store extra ones as numbered siblings, which the first one stands for until the account is saved. */
const numberedNames = (all: { name: string }[], base: string) =>
  all.flatMap((k) => { const m = k.name.match(new RegExp(`^${base}(?:_([2-9]|[1-9]\\d))?$`)); return m ? [{ name: k.name, n: m[1] ? +m[1] : 1 }] : []; })
    .sort((a, b) => a.n - b.n);
/** The plain name of a possibly numbered secret: ANTHROPIC_API_KEY_2 → ANTHROPIC_API_KEY. */
const unnumbered = (name: string) => name.replace(/_(?:[2-9]|[1-9]\d)$/, "");
/** Settings → Accounts: every AI account in one list, each with its own name, priority and credentials. */
function AccountRows(props: { settings: Settings }) {
  const st = props.settings;
  void st.loadSecrets();
  const prefs = () => ((st.view()?.current as { claude_accounts?: Record<string, { label?: string; priority?: number; enabled?: boolean }> } | undefined)?.claude_accounts ?? {});
  const pref = (k: string) => prefs()[k] ?? {};
  const prioOf = (r: AccountRow) => Number(pref(r.pref).priority) || 0;
  const on = (r: AccountRow) => pref(r.pref).enabled !== false;
  const list = (): AccountRow[] => {
    const secrets = st.secrets() ?? [];
    const has = (n: string) => secrets.some((k) => k.name === n);
    const rows: AccountRow[] = [];
    if (has("CLAUDE_CODE_OAUTH_TOKEN")) rows.push({ pref: "default", cli: "claude", kind: "oauth", fallback: "claude", keys: ["CLAUDE_CODE_OAUTH_TOKEN"] });
    const team = secrets.filter((k) => TEAM_API_KEY.test(k.name));
    if (team.some((k) => k.name.startsWith("ANTHROPIC_API_KEY"))) rows.push({ pref: "api", cli: "claude", kind: "api", fallback: "claude-api", keys: team.map((k) => k.name), host: team.some((k) => k.name.startsWith("ANTHROPIC_BASE_URL")) });
    const named = new Map<string, AccountRow>();
    for (const k of secrets) {
      const x = k.name.match(ACCOUNT_KEY);
      if (!x) continue;
      const r = named.get(x[1]) ?? { pref: x[1].toLowerCase(), cli: "claude" as const, kind: "api" as const, fallback: x[1].toLowerCase(), keys: [], prefix: `CLAUDE_ACCOUNT_${x[1]}_` };
      if (x[2] === "TOKEN" && !x[3]) r.kind = "oauth";
      if (x[2] === "BASE_URL") r.host = true;
      r.keys.push(k.name);
      named.set(x[1], r);
    }
    rows.push(...[...named.values()].sort((a, b) => a.pref.localeCompare(b.pref)));
    rows.push({ pref: "codex.default", cli: "codex", kind: "login", fallback: "codex", keys: [] });
    // the order machines use them in: Claude, then Codex (the CLI preference), then within each CLI
    // backend/src/accounts.ts byPriority: priority, then subscriptions before API keys
    const codex = (r: AccountRow) => ({ claude: 0, codex: 1 })[r.cli], api = (r: AccountRow) => (r.kind === "api" ? 1 : 0);
    return rows.map((r, i) => ({ r, i })).sort((x, y) => codex(x.r) - codex(y.r) || prioOf(y.r) - prioOf(x.r) || api(x.r) - api(y.r) || x.i - y.i).map((x) => x.r);
  };
  const shown = (r: AccountRow) => pref(r.pref).label || r.fallback;
  /** The credential (token or API key, not the host) an account uses: the plain name, else the lowest numbered one. */
  const keyOf = (r: AccountRow) => r.keys.filter((k) => !/BASE_URL/.test(k)).sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  /** Every Claude account's key, read once per change of the stored list, so each row can show its first and last
   *  characters and two accounts can be told apart without opening them. */
  const peek = signal<Record<string, string>>({});
  let peeked = "";
  effect(() => {
    const names = list().map(keyOf).filter((k): k is string => !!k);
    const stamp = names.map((n) => `${n}@${(st.secrets() ?? []).find((k) => k.name === n)?.updated ?? ""}`).join(",");
    if (stamp === peeked) return;
    peeked = stamp;
    // an empty answer (offline, a failed read) is tried again on the next change instead of being kept
    void st.revealSecrets(names).then((v) => { if (peeked !== stamp) return; peek.set(v); if (names.length && !Object.keys(v).length) peeked = ""; });
  });
  const peekOf = (r: AccountRow) => { const k = keyOf(r), v = k ? peek()[k] : undefined; return v ? maskSecret(v) : ""; };
  const kindText = (r: AccountRow) => r.cli === "codex" ? L("Codex · each machine's own login", "Codex · 各机器自己的登录")
    : r.kind === "oauth" ? L("Claude · subscription token", "Claude · 订阅令牌") : apiKindText(r);
  /** "Claude · API Key · Host" for an API account with its own host. */
  const apiKindText = (r: AccountRow) => ["Claude", "API Key", ...(r.host ? ["Host"] : [])].join(" · ");

  /** What the machines report about an account: in use where, cooling down until when, or needing a sign-in. */
  const statusOf = (r: AccountRow): { label: string; variant: "neutral" | "info" | "warn" | "danger"; testID: string }[] => {
    if (!on(r)) return [{ label: L("Paused", "已暂停"), variant: "neutral", testID: "paused" }];
    const xs = st.hostAccounts().filter((a) => a.cli === r.cli && (a.cli === "claude" ? a.name : `${a.cli}.${a.name}`) === r.pref);
    const where = (hs: string[]) => (hs.length === 1 ? hs[0] : L(`${hs.length} machines`, `${hs.length} 台`));
    const hostsOf = (f: (a: (typeof xs)[number]) => boolean) => [...new Set(xs.filter(f).map((a) => a.host))];
    const out: { label: string; variant: "neutral" | "info" | "warn" | "danger"; testID: string }[] = [];
    const login = hostsOf((a) => a.state === "login");
    if (login.length) out.push({ label: L(`Sign-in needed · ${where(login)}`, `需要登录 · ${where(login)}`), variant: "danger", testID: "login" });
    // Each machine keeps its own cooldown and reports it in a heartbeat that can lag: drop ones already over, and
    // name the machines when only some are cooling, so "In use · 2 machines" beside it is not a contradiction (T-14132).
    const cool = xs.filter((a) => a.state === "cooldown" && !(a.until && Date.parse(a.until) <= Date.now()));
    if (cool.length) {
      const until = cool.map((a) => a.until ?? "").filter(Boolean).sort()[0];
      const coolHosts = [...new Set(cool.map((a) => a.host))];
      const which = coolHosts.length < new Set(xs.map((a) => a.host)).size ? ` · ${where(coolHosts)}` : "";
      out.push({ label: until ? L(`Cooling down${which} until ${dateTimeOf(until)}`, `冷却中${which} 至 ${dateTimeOf(until)}`) : L(`Cooling down${which}`, `冷却中${which}`), variant: "warn", testID: "cooldown" });
    }
    const using = hostsOf((a) => !!a.active);
    if (using.length) out.unshift({ label: L(`In use · ${where(using)}`, `使用中 · ${where(using)}`), variant: "info", testID: "active" });
    if (!out.length && xs.length) out.push({ label: L("Available", "可用"), variant: "neutral", testID: "ok" });
    return out;
  };

  const open = signal(false);
  /** The row being edited (its pref key), "" while adding a new account. */
  const editing = signal("");
  const name = signal(""), kind = signal<"oauth" | "api">("oauth"), token = signal(""), key = signal(""), base = signal(""), note = signal("");
  const label = signal(""), prio = signal(""), enabledDraft = signal(true);
  /** The edited account's stored credentials (secret name → value), read when the editor opens; null while loading. */
  const values = signal<Record<string, string> | null>(null);
  /** Credentials switched to a text field (secret name → new text); the others show as labels. */
  const drafts = signal<Record<string, string>>({});
  /** Set while a host is being added to an API account that has none. */
  const addingHost = signal(false);
  const cur = () => list().find((r) => r.pref === editing());
  const prioOk = () => !prio().trim() || /^-?\d{1,2}$/.test(prio().trim());
  const clean = () => name().trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const ok = () => prioOk() && (editing() ? true : !!clean() && (kind() === "oauth" ? !!token().trim() : !!key().trim()));
  const reset = () => {
    editing.set(""); name.set(""); kind.set("oauth"); token.set(""); key.set(""); base.set(""); note.set(""); label.set(""); prio.set("");
    enabledDraft.set(true); values.set(null); drafts.set({}); addingHost.set(false);
  };
  const edit = (r: AccountRow) => {
    reset();
    editing.set(r.pref);
    // show what is in effect now, not just placeholders
    label.set(pref(r.pref).label || r.fallback);
    prio.set(String(Number(pref(r.pref).priority) || 0));
    enabledDraft.set(on(r));
    if (r.keys.length) void st.revealSecrets(r.keys).then((v) => { if (editing() === r.pref) values.set(v); });
    else values.set({});
    open.set(true);
  };
  const savePref = (k: string, enabled?: boolean) => {
    const p = prio().trim();
    const l = label().trim(), fb = cur()?.fallback;
    return st.save({ claude_accounts: { [k]: { label: l === fb ? "" : l, priority: p ? Number(p) : null, ...(enabled === undefined ? {} : { enabled }) } } });
  };
  /** Secret names of a Claude row's credentials. */
  const names = (r: AccountRow) => r.prefix ? { token: r.prefix + "TOKEN", key: r.prefix + "API_KEY", base: r.prefix + "BASE_URL" }
    : { token: "CLAUDE_CODE_OAUTH_TOKEN", key: "ANTHROPIC_API_KEY", base: "ANTHROPIC_BASE_URL" };
  const savedAt = (n: string) => (st.secrets() ?? []).find((k) => k.name === n)?.updated?.slice(0, 10);
  const submit = async () => {
    const r = cur();
    if (r) {
      // only credentials opened for editing and actually changed are written; an emptied field keeps the stored value
      const n = names(r);
      let done = true;
      // a value shown from an old numbered name (NAME_2) is saved under the plain name
      for (const [secret, v] of Object.entries(drafts())) {
        const t = v.trim(), to = unnumbered(secret);
        if (done && t && (t !== values()?.[secret] || to !== secret)) { done = await st.putSecret(to, t); if (done) values.update((v) => ({ ...v, [to]: t })); }
      }
      if (r.kind === "api" && done && base().trim()) { done = await st.putSecret(n.base, base().trim()); if (done) values.update((v) => ({ ...v, [n.base]: base().trim() })); }
      if (r.kind === "api" && done) done = (await tidy(n.key)) && (await tidy(n.base));
      if (done) { open.set(false); await savePref(r.pref, enabledDraft() === on(r) ? undefined : enabledDraft()); }
      return;
    }
    const n = clean();
    if (!/^[A-Z]/.test(n)) return note.set(L("Start the name with a letter", "名称需以字母开头"));
    if (list().some((a) => a.prefix === `CLAUDE_ACCOUNT_${n}_`)) return note.set(L(`“${n.toLowerCase()}” already exists`, `已经有「${n.toLowerCase()}」了`));
    const p = `CLAUDE_ACCOUNT_${n}_`;
    const done = kind() === "oauth" ? await st.putSecret(p + "TOKEN", token().trim())
      : (await st.putSecret(p + "API_KEY", key().trim())) && (!base().trim() || (await st.putSecret(p + "BASE_URL", base().trim())));
    // a new account starts switched on, even when a deleted one of the same name had been switched off
    if (done) { await st.save({ claude_accounts: { [n.toLowerCase()]: { enabled: true } } }); if (label().trim() || prio().trim()) await savePref(n.toLowerCase()); open.set(false); reset(); }
  };
  /** Leave one stored value under the plain name and delete the numbered extras Noop 1.2.11 could add: the one in use
   *  (the plain name, else the lowest number) stays, the others go. Without the revealed value nothing is moved. */
  const tidy = async (plain: string) => {
    const stored = numberedNames(st.secrets() ?? [], plain), extra = stored.filter((x) => x.name !== plain);
    if (!extra.length) return true;
    if (!stored.some((x) => x.name === plain) && !values()?.[plain]) {
      const v = values()?.[extra[0].name];
      if (!v || !(await st.putSecret(plain, v))) return !v;
      values.update((m) => ({ ...m, [plain]: v }));
    }
    for (const x of extra) if (!(await st.putSecret(x.name, null))) return false;
    return true;
  };
  /** The stored secret name of the edited account's key (or host): the plain name, else an old numbered one. */
  const storedOf = (which: "key" | "base") => { const r = cur(); return r ? numberedNames(st.secrets() ?? [], names(r)[which])[0]?.name : undefined; };
  const removeHost = async () => {
    const r = cur();
    if (!r) return;
    const res = await showAlert({
      title: L("Delete Host?", "删除 Host？"),
      description: L("Machines call the official Anthropic API with this key within a minute.", "各机器一分钟内改用这个 Key 直连 Anthropic 官方 API。"),
      actions: [{ id: "cancel", label: L("Cancel", "取消"), role: "cancel" }, { id: "delete", label: L("Delete", "删除"), role: "destructive" }],
    });
    if (res.action !== "delete") return;
    const hosts = numberedNames(st.secrets() ?? [], names(r).base);
    drafts.update((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !hosts.some((h) => h.name === k))));
    for (const h of hosts) if (!(await st.putSecret(h.name, null))) return;
  };
  const remove = async (r: AccountRow) => {
    const res = await showAlert({
      title: L(`Delete account ${shown(r)}?`, `删除账号 ${shown(r)}？`),
      description: L("Machines stop using it at their next key refresh (within a minute).", "各机器在下次刷新密钥时（一分钟内）停止使用它。"),
      actions: [{ id: "cancel", label: L("Cancel", "取消"), role: "cancel" }, { id: "delete", label: L("Delete", "删除"), role: "destructive" }],
    });
    if (res.action === "delete") { open.set(false); for (const k of r.keys) await st.putSecret(k, null); }
  };
  /** One stored credential in the editor: a label (keys masked) until Edit turns it into a field holding the old value. */
  const credential = (secret: string, title: string, masked: boolean, del?: () => void) => (
    <CredentialRow title={title} masked={masked} value={values() ? values()![secret] ?? null : undefined} at={savedAt(secret)}
      draft={drafts()[secret]} onDraft={(v) => drafts.update((d) => ({ ...d, [secret]: v }))} onDelete={del} testID={`account-cred-${secret.toLowerCase()}`} />
  );
  const heading = (t: string) => <Text style={{ fontSize: 13, fontWeight: "600", color: colors.text }}>{t}</Text>;
  return (
    <>
      <Each of={list()} key={(r) => r.pref}>
        {(r, i) => (
          <SettingsItem first={i() === 0} testID={`account-${r().pref}`} onPress={() => edit(r())} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, minWidth: 0 }}>
                <Text style={{ fontSize: touch ? 14.5 : 13, fontWeight: "500", color: on(r()) ? colors.text : colors.muted, flexShrink: 1, numberOfLines: 1 }}>{shown(r())}</Text>
                <If when={peekOf(r())}>
                  <Text testID={`account-peek-${r().pref}`} style={{ fontFamily: MONO, fontSize: 11.5, color: colors.faint, flexShrink: 1, numberOfLines: 1, userSelect: "none" }}>{peekOf(r())}</Text>
                </If>
              </View>
              <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.muted, numberOfLines: 1 }}>{[kindText(r()), L(`priority ${prioOf(r())}`, `优先级 ${prioOf(r())}`)].join(" · ")}</Text>
              <If when={statusOf(r()).length > 0}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 2 }}>
                  <Each of={statusOf(r())} key={(b) => b.testID}>
                    {(b) => <View testID={`account-status-${r().pref}-${b().testID}`}><Badge label={b().label} variant={b().variant} /></View>}
                  </Each>
                </View>
              </If>
            </View>
            <Icon name="chevron" size={14} tint={colors.faint} />
          </SettingsItem>
        )}
      </Each>
      <SetRow first={!list().length} label={L("Add account", "添加账号")} tone="accent" leading={<Icon name="plus" size={14} tint={colors.info} />} onPress={() => { reset(); open.set(true); }} testID="account-new" />
      <FormDialog
        testID="account-editor"
        scroll
        open={open()}
        onClose={() => open.set(false)}
        title={editing() ? L("Edit account", "编辑账号") : L("Add account", "添加账号")}
        subtitle={cur() ? kindText(cur()!) : L("Every machine can use it; pick it on a machine's page.", "所有机器都能使用，在机器详情页选择。")}
        footer={
          <>
            <If when={cur()?.keys.length}>
              <Button label={L("Delete", "删除")} variant="ghost" tone="danger" onPress={() => { const r = cur(); if (r) void remove(r); }} testID="account-delete" />
            </If>
            <View style={{ flex: 1 }} />
            <Button label={L("Cancel", "取消")} variant="ghost" onPress={() => open.set(false)} testID="account-cancel" />
            <Button label={editing() ? L("Save", "保存") : L("Add", "添加")} variant="primary" disabled={!ok()} onPress={() => void submit()} testID="account-save" />
          </>
        }
      >
        <If when={editing()} else={
        <>
        <Field label={L("Name", "名称")} value={name()} onChange={(v) => { name.set(v); note.set(""); }} placeholder="work" testID="account-name" autoFocus />
        <Segmented value={kind()} onChange={(v) => kind.set(v)} fill
          options={[{ value: "oauth", label: L("Claude subscription", "Claude 订阅") }, { value: "api", label: "Claude API Key" }] as const} />
        <If when={kind() === "oauth"}>
          <Field label={L("Token", "令牌")} value={token()} onChange={token.set} testID="account-token"
            hint={L("Run `claude setup-token` and paste what it prints", "运行 `claude setup-token`，粘贴输出的令牌")} />
        </If>
        <If when={kind() === "api"}>
          <Field label="API Key" value={key()} onChange={key.set} testID="account-key"
            hint={L("For another key, add another account.", "另一个 Key 请另建一个账号。")} />
          <Field label="Host" value={base()} onChange={base.set} placeholder="https://api.anthropic.com" testID="account-base"
            hint={L("Optional, for a gateway or proxy", "可选，用于网关或代理")} />
        </If>
        </>
        }>
          <Field label={L("Display name", "显示名称")} value={label()} onChange={label.set} placeholder={cur()?.fallback ?? ""} testID="account-label" maxLength={40} />
          <If when={cur()?.kind === "oauth" && cur()?.cli === "claude"}>
            <View style={{ gap: 6 }}>
              {heading(L("Token", "令牌"))}
              {credential(names(cur()!).token, L("Token", "令牌"), true)}
            </View>
          </If>
          <If when={cur()?.kind === "api"}>
            <View testID="account-keys" style={{ gap: 6 }}>
              {heading("API Key")}
              {credential(storedOf("key") ?? names(cur()!).key, "API Key", true)}
            </View>
            <View testID="account-hosts" style={{ gap: 6 }}>
              {heading("Host")}
              <If when={storedOf("base")}>
                {credential(storedOf("base")!, "Host", false, () => void removeHost())}
              </If>
              <If when={!storedOf("base") && !addingHost()}>
                <Text style={{ fontSize: 13, color: colors.faint }}>{L("None: the official Anthropic API", "未设置：使用 Anthropic 官方 API")}</Text>
                <Button size="sm" variant="ghost" label={L("Set Host", "设置 Host")} onPress={() => addingHost.set(true)} testID="account-add-base" />
              </If>
              <If when={!storedOf("base") && addingHost()}>
                <Field label="Host" value={base()} onChange={base.set} placeholder="https://api.anthropic.com" testID="account-base" autoFocus
                  hint={L("For a gateway or proxy", "用于网关或代理")} />
              </If>
            </View>
          </If>
          <If when={cur()?.cli === "codex"}>
            <Text style={{ fontSize: 13, color: colors.faint }}>{L("Codex signs in on each machine with `codex login`; nothing to paste here.", "Codex 在各机器上用 `codex login` 登录，这里不需要填写令牌。")}</Text>
          </If>
        </If>
        <Field label={L("Priority", "优先级")} value={prio()} onChange={(v) => { prio.set(v); note.set(""); }} placeholder="0" keyboardType="number-pad" maxLength={3} testID="account-priority"
          hint={prioOk() ? L("Higher is used first while it has quota (-99 to 99). Equal: subscriptions before API keys.", "数字大的先用，额度用完才换下一个，恢复后立即切回（-99 到 99）。相同时订阅先于 API Key。") : L("Enter a whole number from -99 to 99", "请输入 -99 到 99 的整数")} />
        <If when={editing()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ fontSize: 13.5, color: colors.text }}>{L("Use this account", "使用这个账号")}</Text>
              <Text style={{ fontSize: 12.5, color: colors.faint }}>{L("Off pauses it on every machine until switched back on.", "关闭后所有机器暂停使用，直到重新打开。")}</Text>
            </View>
            <Switch testID="account-enabled" label={L("Use this account", "使用这个账号")} checked={enabledDraft()} onChange={enabledDraft.set} />
          </View>
        </If>
        <If when={note()}><Text style={{ fontSize: 13, color: colors.danger }}>{note()}</Text></If>
      </FormDialog>
    </>
  );
}

/** A stored key with only its middle hidden, "sk-ant-api03-AbCd••••wxyz": the shared prefix (sk-ant-oat01-, sk-) plus
 *  four characters, then the last four, so keys that all start alike can still be told apart. At least half stays hidden. */
const maskSecret = (v: string) => {
  const pre = v.match(/^sk-ant-[a-z]+\d*-|^sk-/i)?.[0].length ?? 0;
  const head = pre + 4, tail = 4;
  return head + tail > v.length / 2 ? "•".repeat(8) : `${v.slice(0, head)}••••${v.slice(-tail)}`;
};

/** One stored credential in the account editor. As a label it shows the value (a key masked, with a toggle to show it);
 *  Edit turns it into a field that starts with the old value. `value` is undefined while loading, null when unreadable. */
function CredentialRow(props: { title: string; masked: boolean; value: string | null | undefined; at?: string; draft: string | undefined;
  onDraft: (v: string) => void; onDelete?: () => void; testID: string }) {
  const show = signal(false);
  const text = () => props.value === undefined ? L("Loading…", "读取中…")
    : props.value === null ? (props.at ? L(`saved ${props.at}`, `${props.at} 保存`) : L("saved", "已保存"))
    : props.masked && !show() ? maskSecret(props.value) : props.value;
  return (
    <If when={props.draft === undefined} else={
      <Field label={props.title} value={props.draft ?? ""} onChange={props.onDraft} autoFocus testID={`${props.testID}-input`}
        hint={L("Saved when you press Save; left empty, the stored value stays.", "点保存后生效；清空则保持原值。")} />
    }>
      <View testID={props.testID} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30 }}>
        <Text style={{ fontSize: 13.5, color: colors.text }}>{props.title}</Text>
        <Text testID={`${props.testID}-value`} style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 12.5, color: colors.muted, numberOfLines: 1, userSelect: show() || !props.masked ? "text" : "none" }}>{text()}</Text>
        <If when={props.masked && typeof props.value === "string"}>
          <IconButton icon={show() ? "eye-off" : "eye"} size="sm" label={show() ? L(`Hide ${props.title}`, `隐藏 ${props.title}`) : L(`Show ${props.title}`, `显示 ${props.title}`)}
            onPress={() => show.update((x) => !x)} testID={`${props.testID}-show`} />
        </If>
        <Button size="sm" variant="ghost" label={L("Edit", "编辑")} disabled={props.value === undefined} onPress={() => props.onDraft(props.value ?? "")} testID={`${props.testID}-edit`} />
        <If when={props.onDelete}>
          <IconButton icon="close" size="sm" label={L(`Delete ${props.title}`, `删除 ${props.title}`)} onPress={() => props.onDelete?.()} testID={`${props.testID}-delete`} />
        </If>
      </View>
    </If>
  );
}

/** The end of a stored key's row: masked dots and a chevron, the whole row opening its editor. */
function SetSecretMark() {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={{ fontFamily: MONO, fontSize: 13, color: colors.faint }}>••••••</Text>
      <Icon name="chevron" size={14} tint={colors.faint} />
    </View>
  );
}

const SECRETS_HINT = () => L(
  "Entered once here, used by every machine. Stored encrypted in your own cloud, never in the team's data; this app can replace or delete a key but never show it again. A machine's own environment variable is used when no key here has that name.",
  "在这里填一次，所有机器都能用。加密保存在你自己的云端，不进团队数据；客户端只能替换或删除，无法再查看。这里没有的名字，才使用机器自己的同名环境变量。",
);

const ALLOW_HINT = () => L(
  "Only these networks can open Noop (the app, the web page and the machines). Edit, then Save: the primary updates the server within a minute. A range such as 1.2.3.0/24 covers a whole network; phones on mobile data often change IPv6 addresses, so add their /64.",
  "只有这些网络能打开 Noop（客户端、网页和各台机器）。编辑后点保存，主控机会在一分钟内更新线上。可以写网段，如 1.2.3.0/24；手机流量的 IPv6 地址常变，写它的 /64 网段。",
);

type AllowView = { entries: { value: string; mine: boolean }[]; on: boolean; ip: string; machines: string[]; pending: { value: string; at: number; error?: string } | null };
/** Loose shape check before an entry goes into the draft; the Worker parses it for real on Save. */
const ALLOW_ENTRY = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]*:[0-9a-f:.]*)(\/\d{1,3})?$/i;

/** The Worker's IP allow-list (HUB_ALLOW_IPS): edit the rows, then Save once. */
function AllowIpRows(props: { hub: Hub }) {
  const view = signal<AllowView | null>(null);
  const draft = signal<string[] | null>(null); // null: no edits
  const busy = signal(false), note = signal("");
  const adding = signal(false), entry = signal(""), entryNote = signal("");
  let alive = true, polling = false;
  cleanup(() => { alive = false; });
  const load = async () => {
    const r = await props.hub.api("GET", "/api/allow-ips").catch(() => null);
    if (r?.ok && Array.isArray(r.data.entries)) view.set(r.data as unknown as AllowView);
  };
  // after a save, look until the primary has set the secret (the Worker then reports the new list) or reports an error
  const watch = async () => {
    if (polling) return;
    polling = true;
    for (let i = 0; alive && i < 45 && view()?.pending && !view()!.pending!.error; i++) {
      await new Promise((ok) => setTimeout(ok, 4000));
      await load();
    }
    polling = false;
  };
  void load().then(() => { if (view()?.pending) void watch(); });
  const live = () => (view()?.entries ?? []).map((e) => e.value);
  const list = () => draft() ?? live();
  const mine = (v: string) => (view()?.entries ?? []).some((e) => e.value === v && e.mine);
  const dirty = () => draft() !== null && draft()!.join(",") !== live().join(",");
  const remove = (v: string) => { draft.set(list().filter((x) => x !== v)); note.set(""); };
  const openAdd = () => { entry.set(view()?.ip && !list().length ? view()!.ip : ""); entryNote.set(""); adding.set(true); };
  const add = () => {
    const v = entry().trim().toLowerCase();
    if (!ALLOW_ENTRY.test(v)) return entryNote.set(L("Enter an IPv4 or IPv6 address, optionally with /prefix", "请输入 IPv4 或 IPv6 地址，可带 /网段长度"));
    if (list().includes(v)) return entryNote.set(L(`${v} is already on the list`, `${v} 已经在名单里`));
    draft.set([...list(), v]); note.set(""); adding.set(false);
  };
  const save = async (force = false): Promise<void> => {
    busy.set(true); note.set("");
    const r = await props.hub.api("PUT", "/api/allow-ips", { entries: list(), force }).catch(() => null);
    busy.set(false);
    if (r?.ok) { view.set(r.data as unknown as AllowView); draft.set(null); void watch(); return; }
    const msg = String(r?.data.error ?? L(`Couldn’t save (${r?.status ?? "offline"})`, `保存失败（${r?.status ?? "离线"}）`));
    if (r?.data.code === "machines") {
      const a = await showAlert({
        title: L("Shut out a machine?", "要挡住机器吗？"), description: msg,
        actions: [{ id: "cancel", label: L("Cancel", "取消"), role: "cancel" }, { id: "save", label: L("Save anyway", "仍然保存"), role: "destructive" }],
      });
      if (a.action === "save") return save(true);
      return;
    }
    note.set(msg);
  };
  const pending = () => view()?.pending;
  return (
    <>
      <If when={view() && !list().length}>
        <SetRow first label={L("Off", "未开启")} detail={L("Any network can open the login page. Add an entry to turn it on.", "任何网络都能打开登录页。添加一项即开启。")} testID="allow-off" />
      </If>
      <Each of={list()} key={(v) => v}>
        {(v, i) => (
          <SettingsItem first={i() === 0} testID={`allow-row-${v()}`} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: touch ? 14 : 12.5, color: colors.text, numberOfLines: 1 }}>{priv(v())}</Text>
            <If when={mine(v())}>
              <Badge label={L("This device", "本设备")} variant="info" />
            </If>
            <IconButton testID={`allow-remove-${v()}`} icon="close" label={L(`Remove ${priv(v())}`, `移除 ${priv(v())}`)} size="sm" disabled={busy()} onPress={() => remove(v())} />
          </SettingsItem>
        )}
      </Each>
      <SetRow first={!view()} label={L("Add IP or range", "添加 IP 或网段")} tone="accent" leading={<Icon name="plus" size={16} tint={colors.info} />} disabled={busy()} onPress={openAdd} testID="allow-add" />
      <If when={pending()}>
        <SetRow
          label={pending()?.error ? L("Not applied", "没有生效") : L("Applying…", "正在生效…")}
          detail={pending()?.error ?? L("Waiting for the primary to update the server", "等主控机更新线上")}
          tone={pending()?.error ? "danger" : undefined}
          leading={pending()?.error ? undefined : <Spinner size={14} tint={colors.muted} />}
          testID="allow-pending"
        />
      </If>
      <If when={dirty() || note()}>
        <View style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}>
          <Separator top />
          <If when={note()}>
            <Text testID="allow-note" style={{ fontSize: 13, color: colors.danger, userSelect: "text" }}>{note()}</Text>
          </If>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Button label={L("Discard", "放弃修改")} variant="ghost" disabled={busy() || !dirty()} onPress={() => { draft.set(null); note.set(""); }} testID="allow-discard" />
            <Button label={busy() ? L("Saving…", "正在保存…") : L("Save", "保存")} variant="primary" disabled={busy() || !dirty()} onPress={() => void save()} testID="allow-save" />
          </View>
        </View>
      </If>
      <FormDialog
        testID="allow-editor"
        open={adding()}
        onClose={() => adding.set(false)}
        title={L("Add IP or range", "添加 IP 或网段")}
        subtitle={view()?.ip ? L(`This device's IP: ${priv(view()!.ip)}`, `这台设备的 IP：${priv(view()!.ip)}`) : undefined}
        footer={
          <>
            <If when={view()?.ip && !list().includes(view()!.ip)}>
              <Button label={L("Use this device's IP", "填入本机 IP")} variant="ghost" onPress={() => { entry.set(view()!.ip); entryNote.set(""); }} testID="allow-use-mine" />
            </If>
            <View style={{ flex: 1 }} />
            <Button label={L("Cancel", "取消")} variant="ghost" onPress={() => adding.set(false)} testID="allow-cancel" />
            <Button label={L("Add", "添加")} variant="primary" disabled={!entry().trim()} onPress={add} testID="allow-confirm" />
          </>
        }
      >
        <Field
          label={L("IP or range", "IP 或网段")}
          value={entry()}
          onChange={(v) => { entry.set(v); entryNote.set(""); }}
          placeholder="203.0.113.7 · 203.0.113.0/24 · 2001:db8::/64"
          testID="allow-entry"
          autoFocus
          hint={L("Added to the list below; nothing changes until you Save.", "加到下方名单里，点保存后才生效。")}
          onSubmit={add}
        />
        <If when={entryNote()}>
          <Text testID="allow-entry-note" style={{ fontSize: 13, color: colors.danger }}>{entryNote()}</Text>
        </If>
      </FormDialog>
    </>
  );
}

/** The shared MCP servers: one row each (its command or address, an on/off switch), then "Add". */
function McpRows(props: { settings: Settings }) {
  const { view, save } = props.settings;
  const list = () => mcpServers(view()?.current?.mcp_servers);
  const d = props.settings.mcpDraft;
  const open = (s?: McpServer) => {
    d.name.set(s?.name ?? ""); d.type.set(s?.type ?? "stdio");
    d.command.set(s?.command ? joinCommand([s.command, ...(s.args ?? [])]) : "");
    d.env.set(formatPairs(s?.env)); d.url.set(s?.url ?? ""); d.headers.set(formatPairs(s?.headers, ": ")); d.note.set("");
    d.editing.set(s?.name ?? "");
  };
  const toggle = (name: string, on: boolean) => save({ mcp_servers: list().map((s) => (s.name === name ? { ...s, enabled: on } : s)) });
  const missingKeys = (s: McpServer) => { const have = new Set((props.settings.secrets() ?? []).map((k) => k.name)); return mcpVars(s).filter((v) => !have.has(v)); };
  const st = props.settings;
  void st.loadOAuth();
  // a remote server with its own Authorization header does not sign in
  const canSignIn = (s: McpServer) => s.type === "http" && !Object.keys(s.headers ?? {}).some((k) => k.toLowerCase() === "authorization");
  const signedIn = (name: string) => (st.oauth() ?? []).find((o) => o.name === name && o.signed_in);
  return (
    <>
      <Each of={list()} key={(s) => s.name}>
        {(s, i) => (
          <SettingsItem first={i() === 0} testID={`mcp-row-${s().name}`} style={{ flexDirection: "row", alignItems: "center" }}>
            <View
              role="button"
              accessibilityLabel={L(`Edit MCP server ${s().name}`, `编辑 MCP 服务 ${s().name}`)}
              onPress={() => open(s())}
              style={{ flex: 1, minWidth: 0, gap: 3 }}
            >
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                <Text style={{ fontSize: touch ? 15 : 13, fontWeight: "500", color: s().enabled === false ? colors.faint : colors.text, numberOfLines: 1 }}>{s().name}</Text>
                <Text style={{ fontSize: 12.5, color: colors.faint }}>{s().type === "http" ? "HTTP" : "stdio"}</Text>
              </View>
              <Text style={{ fontFamily: MONO, fontSize: 12.5, lineHeight: 18, color: colors.muted, numberOfLines: 1 }}>{s().type === "http" ? s().url : joinCommand([s().command ?? "", ...(s().args ?? [])])}</Text>
              <If when={missingKeys(s()).length}>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{L(`Not in Keys (each machine needs it set): ${missingKeys(s()).join(", ")}`, `「密钥」里没有，需各机器自行设置：${missingKeys(s()).join("、")}`)}</Text>
              </If>
              <If when={canSignIn(s()) && signedIn(s().name)}>
                <Text testID={`mcp-oauth-state-${s().name}`} style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{L("Signed in for every machine", "已登录，所有机器共用")}</Text>
              </If>
            </View>
            <If when={canSignIn(s())}>
              <If
                when={signedIn(s().name)}
                else={<Button label={L("Sign in", "登录")} size="sm" variant="secondary" loading={st.oauthBusy() === s().name} onPress={() => void st.signIn(s().name)} testID={`mcp-signin-${s().name}`} />}
              >
                <Button label={L("Sign out", "退出")} size="sm" variant="ghost" onPress={() => void st.signOut(s().name)} testID={`mcp-signout-${s().name}`} />
              </If>
            </If>
            <Switch testID={`mcp-enabled-${s().name}`} label={s().name} checked={s().enabled !== false} onChange={(on) => toggle(s().name, on)} />
          </SettingsItem>
        )}
      </Each>
      <SetRow first={!list().length} label={L("Add MCP server", "添加 MCP 服务")} tone="accent" leading={<Icon name="plus" size={16} tint={colors.info} />} onPress={() => open()} testID="mcp-new" />
      <McpEditor settings={props.settings} />
    </>
  );
}

/** A multi-line monospace field, for "KEY=value" lines. */
function PairsField(props: { label: string; value: string; onChange: (v: string) => void; placeholder: string; hint: string; testID: string }) {
  return (
    <View style={{ gap: 6 }}>
      <FieldLabel label={props.label} />
      <View style={{ ...fieldLook(), paddingHorizontal: 10, paddingVertical: 4, overflow: "hidden" }}>
        <Input
          autoComplete="off"
          autoCorrect={false}
          testID={props.testID}
          multiline
          value={props.value}
          onChange={({ value }) => props.onChange(value)}
          placeholder={props.placeholder}
          class="placeholder:text-faint"
          style={{ width: "100%", height: 92, paddingHorizontal: 0, paddingVertical: 0, borderWidth: 0, backgroundColor: "transparent", fontFamily: MONO, fontSize: 12.5, lineHeight: 20, color: colors.text }}
        />
      </View>
      <FieldHint text={props.hint} />
    </View>
  );
}

/** New / edit / delete one MCP server, in a dialog. */
function McpEditor(props: { settings: Settings }) {
  const { view, save } = props.settings;
  const d = props.settings.mcpDraft;
  const isNew = () => d.editing() === "";
  const close = () => d.editing.set(undefined);
  const list = () => mcpServers(view()?.current?.mcp_servers);
  const draft = (): McpServer => {
    const prev = list().find((s) => s.name === d.editing());
    const base = { name: d.name().trim(), enabled: prev?.enabled ?? true };
    if (d.type() === "http") return { ...base, type: "http", url: d.url().trim(), headers: parsePairs(d.headers(), ":") };
    const [command = "", ...args] = splitCommand(d.command());
    return { ...base, type: "stdio", command, args, env: parsePairs(d.env()) };
  };
  const problem = (s: McpServer) => {
    const p = mcpProblem(s, list().filter((o) => o.name !== d.editing()));
    if (!p) return "";
    if (p.code === "name") return L("Name: letters, digits, - and _, up to 40", "名称只能用字母、数字、- 和 _，最多 40 个字符");
    if (p.code === "duplicate") return L(`“${s.name}” already exists`, `已经有「${s.name}」了`);
    if (p.code === "command") return L("Write the command that starts the server", "填写启动服务的命令");
    if (p.code === "url") return L("The address starts with https://", "地址以 https:// 开头");
    return L(`${p.field} looks like a key. Add it under Keys and write \${NAME} here`, `${p.field} 看起来是密钥。请在「密钥」里添加，这里写 \${NAME}`);
  };
  const ok = () => !!d.name().trim() && (d.type() === "http" ? !!d.url().trim() : !!d.command().trim());
  const submit = async () => {
    const s = draft();
    const bad = problem(s);
    if (bad) return d.note.set(bad);
    const cur = list();
    const i = cur.findIndex((o) => o.name === d.editing());
    close();
    await save({ mcp_servers: i < 0 ? [...cur, s] : cur.map((o, j) => (j === i ? s : o)) });
  };
  const remove = async () => {
    const n = d.editing();
    close();
    await save({ mcp_servers: list().filter((s) => s.name !== n) });
  };
  const edit = (f: (v: string) => void) => (v: string) => { f(v); d.note.set(""); };
  return (
    <FormDialog
      testID="mcp-editor"
      open={d.editing() !== undefined}
      onClose={close}
      width={540}
      scroll
      title={isNew() ? L("Add MCP server", "添加 MCP 服务") : L("Edit MCP server", "编辑 MCP 服务")}
      subtitle={isNew() ? L("Every agent on every machine can use its tools.", "所有机器上的成员都能使用它的工具。") : d.editing()}
      footer={
        <>
          <If when={!isNew()}>
            <Button label={L("Delete", "删除")} variant="ghost" tone="danger" onPress={() => void remove()} testID="mcp-delete" />
          </If>
          <View style={{ flex: 1 }} />
          <Button label={L("Cancel", "取消")} variant="ghost" onPress={close} testID="mcp-cancel" />
          <Button label={isNew() ? L("Add", "添加") : L("Save", "保存")} variant="primary" disabled={!ok()} onPress={() => void submit()} testID="mcp-save" />
        </>
      }
    >
      <Field label={L("Name", "名称")} value={d.name()} onChange={edit(d.name.set)} placeholder={L("e.g. github", "例如：github")} testID="mcp-name" autoFocus={isNew()} />
      <Segmented
        options={[{ value: "stdio", label: L("Command (stdio)", "本地命令（stdio）") }, { value: "http", label: L("Remote (HTTP)", "远程（HTTP）") }] as const}
        value={d.type()}
        onChange={(v) => { d.type.set(v); d.note.set(""); }}
        fill
      />
      <If
        when={d.type() === "http"}
        else={
          <>
            <Field label={L("Command", "命令")} value={d.command()} onChange={edit(d.command.set)} placeholder="npx -y @modelcontextprotocol/server-github" testID="mcp-command" hint={L("Each machine runs it, so it must be installed there.", "每台机器各自运行，需要在机器上可用。")} />
            <PairsField label={L("Environment", "环境变量")} value={d.env()} onChange={edit(d.env.set)} placeholder={"GITHUB_PERSONAL_ACCESS_TOKEN=${GITHUB_TOKEN}"} hint={L("One KEY=value per line.", "每行一个 KEY=value。")} testID="mcp-env" />
          </>
        }
      >
        <Field label={L("Address", "地址")} value={d.url()} onChange={edit(d.url.set)} placeholder="https://mcp.example.com/mcp" testID="mcp-url" keyboardType="url" autoComplete="url" />
        <PairsField label={L("Headers", "请求头")} value={d.headers()} onChange={edit(d.headers.set)} placeholder={"Authorization: Bearer ${EXAMPLE_TOKEN}"} hint={L("One Name: value per line.", "每行一个 Name: value。")} testID="mcp-headers" />
      </If>
      <If when={d.note()}>
        <Text testID="mcp-note" style={{ fontSize: 13, color: colors.danger }}>{d.note()}</Text>
      </If>
    </FormDialog>
  );
}

/** The team's shared keys: one row each (name, when it was set), then "Add". Values are write-only. */
function SecretRows(props: { settings: Settings }) {
  const st = props.settings;
  const d = st.secretDraft;
  void st.loadSecrets();
  const open = (name?: string) => { d.name.set(name ?? ""); d.value.set(""); d.note.set(""); d.editing.set(name ?? ""); };
  const list = () => (st.secrets() ?? []).filter((k) => !CLAUDE_KEYS.some((c) => c.name === k.name) && !ACCOUNT_KEY.test(k.name) && !TEAM_API_KEY.test(k.name));
  return (
    <>
      <Each of={list()} key={(k) => k.name}>
        {(k, i) => (
          <SettingsItem first={i() === 0} testID={`secret-row-${k().name}`} onPress={() => open(k().name)} style={{ flexDirection: "row", alignItems: "center" }}>
            <View accessibilityLabel={L(`Replace key ${k().name}`, `替换密钥 ${k().name}`)} style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={{ fontFamily: MONO, fontSize: touch ? 14 : 12.5, color: colors.text, numberOfLines: 1 }}>{k().name}</Text>
              <Text style={{ fontSize: 12.5, color: colors.faint }}>{L(`Set ${new Date(k().updated).toLocaleDateString()}`, `设置于 ${new Date(k().updated).toLocaleDateString()}`)}</Text>
            </View>
            <SetSecretMark />
          </SettingsItem>
        )}
      </Each>
      <SetRow first={!list().length} label={L("Add key", "添加密钥")} tone="accent" leading={<Icon name="plus" size={16} tint={colors.info} />} onPress={() => open()} testID="secret-new" />
      <SecretEditor settings={st} />
    </>
  );
}

/** Add / replace / delete one shared key, in a dialog. The current value is never shown. */
function SecretEditor(props: { settings: Settings }) {
  const st = props.settings;
  const d = st.secretDraft;
  const isNew = () => d.editing() === "";
  const close = () => d.editing.set(undefined);
  const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
  const ok = () => NAME.test(d.name().trim()) && !!d.value();
  const submit = async () => {
    const name = d.name().trim();
    if (!NAME.test(name)) return d.note.set(L("Name: letters, digits and _, not starting with a digit", "名称只能用字母、数字和 _，不能以数字开头"));
    if (isNew() && (st.secrets() ?? []).some((k) => k.name === name)) return d.note.set(L(`“${name}” already exists`, `已经有「${name}」了`));
    const want = SLACK_KEYS.find((k) => k.name === name)?.prefix;
    if (want && !d.value().trim().startsWith(want)) return d.note.set(L(`This token starts with ${want}`, `这个令牌以 ${want} 开头`));
    if (await st.putSecret(name, want ? d.value().trim() : d.value())) { d.value.set(""); close(); }
  };
  const remove = async () => { const n = d.editing()!; close(); await st.putSecret(n, null); };
  const edit = (f: (v: string) => void) => (v: string) => { f(v); d.note.set(""); };
  // a Claude credential is edited under its friendly name, with the variable it sets underneath
  const known = () => [...CLAUDE_KEYS, ...SLACK_KEYS, ...DISCORD_KEYS].find((k) => k.name === d.editing());
  // a Claude credential row opens this editor before anything is stored under its name
  const stored = () => (st.secrets() ?? []).some((k) => k.name === d.editing());
  return (
    <FormDialog
      testID="secret-editor"
      open={d.editing() !== undefined}
      onClose={close}
      title={isNew() ? L("Add key", "添加密钥") : known() ? (stored() ? L(`Replace ${known()!.label()}`, `替换 ${known()!.label()}`) : L(`Set ${known()!.label()}`, `设置 ${known()!.label()}`)) : L("Replace key", "替换密钥")}
      subtitle={isNew() ? L("Every machine can use it; it is never shown again after saving.", "所有机器都能使用，保存后不再显示。") : d.editing()}
      mono={!isNew()}
      footer={
        <>
          <If when={!isNew() && stored()}>
            <Button label={L("Delete", "删除")} variant="ghost" tone="danger" onPress={() => void remove()} testID="secret-delete" />
          </If>
          <View style={{ flex: 1 }} />
          <Button label={L("Cancel", "取消")} variant="ghost" onPress={close} testID="secret-cancel" />
          <Button label={isNew() ? L("Add", "添加") : stored() ? L("Replace", "替换") : L("Save", "保存")} variant="primary" disabled={!ok()} onPress={() => void submit()} testID="secret-save" />
        </>
      }
    >
      <If when={isNew()}>
        <Field label={L("Name", "名称")} value={d.name()} onChange={edit(d.name.set)} placeholder="GITHUB_TOKEN" testID="secret-name" autoFocus hint={L("Write it as ${NAME} in an MCP server.", "在 MCP 服务里写成 ${NAME}。")} />
      </If>
      <Field
        label={isNew() || !stored() ? L("Value", "值") : L("New value", "新的值")}
        value={d.value()}
        onChange={edit(d.value.set)}
        masked
        placeholder={L("Paste it here", "粘贴到这里")}
        testID="secret-value"
        autoFocus={!isNew()}
        hint={isNew() || !stored() ? undefined : L("The current value stays until you replace it.", "替换之前，仍使用当前的值。")}
        onSubmit={() => ok() && void submit()}
      />
      <If when={d.note()}>
        <Text testID="secret-note" style={{ fontSize: 13, color: colors.danger }}>{d.note()}</Text>
      </If>
    </FormDialog>
  );
}

function VersionRows(props: { hub: Hub; onMachine?: (host: string) => void }) {
  const hosts = () => props.hub.status()?.hosts ?? [];
  // the lines age (waiting → not responding, finished → hidden): re-read the clock every few seconds
  const clock = signal(Date.now());
  const timer = setInterval(() => clock.set(Date.now()), 5000);
  cleanup(() => clearInterval(timer));
  const request = () => props.hub.status()?.update?.at;
  const summary = () => fleetLine(props.hub, clock());
  const toneColor = (t: UpdateLine["tone"]) => (t === "ok" ? colors.up : t === "bad" ? colors.danger : colors.muted);
  // This app's own code: the release it was built for, or the OTA package it runs (nsh/updater).
  const ota = runningPackage();
  const client = ota ? L(`${ota.version} · OTA build ${ota.build}`, `${ota.version} · OTA 构建 ${ota.build}`) : CLIENT_VERSION;
  // The installed app around that code (on iOS its CFBundleShortVersionString / CFBundleVersion) and its NSH runtime.
  const info = (nshUpdater as { shellInfo?: () => ShellInfo }).shellInfo?.();
  const shell = shellLine(info, platform.os);
  // Settings' manual check: the same OTA flow as the hourly one, with an answer either way.
  const checking = signal(false);
  const checked = signal<"" | "ready" | "shell" | "latest" | "failed">("");
  const checkNow = async () => {
    if (checking()) return;
    checking.set(true);
    checked.set("");
    checked.set(await updates.checkNow());
    checking.set(false);
  };
  const phone = platform.os === "ios" || platform.os === "android";
  const checkedText = () => {
    const u = appUpdate();
    const v = checked() === "shell" ? (u.kind === "link" ? u.version : shellUpdate()?.version ?? "") : u.kind === "none" ? "" : u.version;
    switch (checked()) {
      case "ready": return phone ? L(`${v} is downloaded. Reopen Noop to use it.`, `${v} 已下载，重新打开 Noop 即可使用。`) : L(`${v} is downloaded. Restart from the sidebar to use it.`, `${v} 已下载，在侧边栏点重启即可更新。`);
      case "shell": return L(`The code is up to date. A new app shell ${v} is available below.`, `代码已是最新；有新外壳 ${v}，可在下方更新。`);
      case "latest": return L("You’re up to date.", "已是最新版本。");
      case "failed": return L("Couldn’t check for updates. Check your network and try again.", "检查更新失败，请检查网络后重试。");
      default: return "";
    }
  };
  const shellText = shell?.text === "no-packages" ? L(`${info!.version ?? "?"} (${info!.build ?? "?"}) takes no over-the-air updates: install the app again`, `${info!.version ?? "?"}（${info!.build ?? "?"}）收不到自动更新：请重新安装 App`)
    : shell?.text;
  return (
    <>
      <SetRow first label={L("This app", "本机客户端")} value={client} testID="version-client"
        trailing={<Button label={checking() ? L("Checking…", "检查中…") : L("Check for updates", "检查更新")} size="sm" variant="secondary" loading={checking()} disabled={checking()} onPress={() => void checkNow()} testID="check-update" />}
        below={<If when={checked()}><Text testID="check-update-result" style={{ fontSize: 13, lineHeight: 18, color: checked() === "failed" ? colors.danger : colors.muted }}>{checkedText()}</Text></If>} />
      <If when={shell}>
        <SetRow label={L("App shell", "外壳")} value={shell?.tone === "ok" ? shellText : undefined} detail={shell?.tone === "bad" ? shellText : undefined} tone={shell?.tone === "bad" ? "danger" : undefined} testID="version-shell" below={<ShellUpdate state={shellUpdate()} onUpdate={() => void (promptForUpdate ? askForUpdate(false) : updates.installShell())} />} />
      </If>
      <Each of={hosts()} key={(h) => h.host}>
        {(h) => {
          const line = () => updateLine(h(), request(), clock());
          return (
            <SetRow
              label={h().host}
              badge={h().primary ? <PrimaryBadge host={h().host} /> : undefined}
              value={h().rev?.slice(0, 7) ?? L("Unknown", "未知")}
              chevron={!!props.onMachine}
              onPress={props.onMachine ? () => props.onMachine!(h().host) : undefined}
              testID={`version-${h().host}`}
              below={
                <If when={line()}>
                  <View testID={`update-${h().host}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <If when={line()!.busy}>
                      <Spinner size={12} tint={colors.muted} />
                    </If>
                    <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: toneColor(line()!.tone) }}>{line()!.text}</Text>
                  </View>
                </If>
              }
            />
          );
        }}
      </Each>
      <SetRow
        first={!hosts().length}
        label={summary()?.busy ? L("Updating…", "正在更新…") : L("Update all machines", "更新所有机器")}
        detail={summary()?.tone === "bad" ? undefined : summary()?.text}
        below={<If when={summary()?.tone === "bad"}><Text testID="update-fleet-error" style={{ fontSize: 13, lineHeight: 18, color: colors.danger }}>{summary()!.text}</Text></If>}
        tone="accent"
        disabled={!!summary()?.busy}
        onPress={() => void updateAllMachines(props.hub)}
        testID="update-fleet"
      />
    </>
  );
}

function SetRow(props: {
  label: string;
  /** A tag right after the label (the primary machine). */
  badge?: JSX.Element;
  detail?: string;
  value?: string;
  first?: boolean;
  chevron?: boolean;
  tone?: "danger" | "accent";
  leading?: JSX.Element;
  trailing?: JSX.Element;
  /** Under the label and detail (a progress line). */
  below?: JSX.Element;
  inset?: number;
  /** On a glass sheet, whose dark material is too light for the faint tone: the value is a wash of the text. */
  glass?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  testID?: string;
}) {
  const press = () => (props.disabled ? undefined : props.onPress);
  return (
    <View
      role={props.onPress ? "button" : undefined}
      testID={props.testID}
      accessibilityLabel={props.onPress ? [props.label, props.value].filter(Boolean).join("，") : undefined}
      accessibilityState={props.onPress ? { disabled: !!props.disabled } : undefined}
      onPress={press()}
      activeStyle={props.onPress && !props.disabled ? hovered() : undefined}
      style={{ minHeight: touch ? 46 : 40, flexDirection: "row", alignItems: "center", gap: touch ? 12 : 8, paddingHorizontal: touch ? 16 : 14, paddingVertical: touch ? 9 : 8 }}
    >
      <If when={!props.first}>
        <Separator top inset={props.inset} />
      </If>
      {props.leading}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
        <Text
          style={{
            flexShrink: 1,
            flexGrow: props.badge ? 0 : 1,
            fontSize: touch ? 15.5 : 13,
            fontWeight: props.tone === "accent" ? "500" : "400",
            textAlign: props.tone === "danger" && !props.trailing && !props.chevron ? "center" : "left",
            color: props.disabled ? colors.faint : props.tone === "danger" ? colors.danger : props.tone === "accent" ? colors.info : colors.text,
            numberOfLines: 1,
          }}
        >
          {props.label}
        </Text>
        {props.badge}
        </View>
        <If when={props.detail}>
          <Text style={{ fontSize: 13, lineHeight: 18, color: colors.muted }}>{props.detail}</Text>
        </If>
        {props.below}
      </View>
      <If when={props.value}>
        <Text style={{ flexShrink: 1, fontSize: 15, color: props.glass ? alpha(colors.text, 0.85) : colors.faint, numberOfLines: 1 }}>{props.value}</Text>
      </If>
      {props.trailing}
      <If when={props.chevron}>
        <Icon name="chevron" size={12} tint={colors.faint} />
      </If>
    </View>
  );
}

/** Settings → Slack / Discord: which AI handles its messages, first choice first, apart from the lead's own order in
 *  Members. Hidden while the primary is too old to report it. */
function WatchAgentRow(props: { id: "slack" | "discord"; settings: Settings; order?: string[]; hint: string; save: (cli: string[]) => void }) {
  const lead = () => props.settings.view()?.effective.agents.find((a) => a.id === "lead")?.clis;
  const follow = () => L(`Same as ${displayName("lead")}`, `跟随${displayName("lead")}`);
  const options = (): DropdownOption[] => [
    { id: "", label: follow(), detail: lead() ? L(`Now ${cliLabel(lead()!)}, set in Members`, `当前：${cliLabel(lead()!)}，在「成员」里设置`) : undefined, testID: `${props.id}-agent-default` },
    ...(props.settings.view()?.options.clis ?? []).map((c) => ({ id: cliKey(c), label: cliLabel(c), detail: cliDetail(c), testID: `${props.id}-agent-${cliKey(c)}` })),
  ];
  return (
    <If when={props.order}>
      <SettingsItem testID={`${props.id}-agent`} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("Agent priority", "Agent 优先级")}</Text>
          <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{props.hint}</Text>
        </View>
        <Dropdown
          testID={`${props.id}-agent-menu`}
          label={L("Use", "使用")}
          value={props.order!.length ? cliLabel(props.order!) : follow()}
          options={options()}
          selected={cliKey(props.order!)}
          onPick={(id) => props.save(id ? id.split(",") : [])}
        />
      </SettingsItem>
    </If>
  );
}

/** The two tokens Slack gives, stored as the team's shared keys (backend/src/slack.ts reads them on the primary). */
const SLACK_KEYS = [
  { name: "SLACK_APP_TOKEN", prefix: "xapp-", label: () => L("App token", "App 令牌"), hint: () => L("Basic Information → App-Level Tokens, scope connections:write", "Basic Information → App-Level Tokens，权限选 connections:write") },
  { name: "SLACK_USER_TOKEN", prefix: "xoxp-", label: () => L("User token", "用户令牌"), hint: () => L("Install App → User OAuth Token", "Install App → User OAuth Token") },
];
/** `saved`: both tokens are already in Settings, so "setup" only means the primary has not read them yet. */
const SLACK_STATE = (v: SlackView | undefined, saved = false): { status: IndicatorStatus; label: string } => {
  switch (v?.state === "setup" && saved ? "connecting" : v?.state) {
    case "connected": return { status: "online", label: L("Connected", "已连接") };
    case "connecting": return { status: "waiting", label: L("Connecting…", "连接中…") };
    case "setup": return { status: "waiting", label: L("Waiting for the two tokens", "等待填写两个令牌") };
    case "error": return { status: "error", label: L("Can’t connect", "连接失败") };
    default: return { status: "idle", label: L("Off", "未开启") };
  }
};
/** What a failed connection means, in words the owner can act on. */
const slackError = (code?: string) =>
  code === "token_rejected" ? L("Slack rejected a token. Paste a new one below.", "Slack 拒绝了令牌，请在下方重新粘贴。")
  : code === "token_type" ? L("A token is in the wrong place: the App token starts with xapp-, the User token with xoxp-.", "令牌填反了：App 令牌以 xapp- 开头，用户令牌以 xoxp- 开头。")
  : code === "missing_scope" ? L("The app is missing a permission. Create it again from step 1.", "App 缺少权限，请按第 1 步重新创建。")
  : code ?? "";
const slackShort = (v: SlackView | undefined) => v ? SLACK_STATE(v).label : undefined;
const SLACK_LIMITS = [0, 5, 10, 20];
const slackLimitLabel = (n: number) => n === 0 ? L("Never, ask me", "不代答，全部问我") : L(`${n} replies`, `${n} 条`);

/** The channels Noop may answer in: DMs first (always), one row per channel with Remove, then Add. Each change saves. */
function SlackChannelRows(props: { channels: string[]; names?: Record<string, string>; save: (list: string[]) => Promise<void> | void }) {
  const adding = signal(false), entry = signal(""), note = signal("");
  const parsed = () => slackChannels(entry());
  const openAdd = () => { entry.set(""); note.set(""); adding.set(true); };
  const add = () => {
    const ids = parsed();
    if (!ids.length) return note.set(L("Paste a channel link or ID (it starts with C, e.g. C0123ABCD)", "请粘贴频道链接或 ID（以 C 开头，如 C0123ABCD）"));
    const fresh = ids.filter((c) => !props.channels.includes(c));
    if (!fresh.length) return note.set(L("Already on the list", "已经在列表里"));
    adding.set(false);
    void props.save([...props.channels, ...fresh]);
  };
  return (
    <>
      <SettingsItem first testID="slack-channel-dm" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("Direct messages", "私信")}</Text>
          <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{L("Always allowed", "始终允许")}</Text>
        </View>
      </SettingsItem>
      <Each of={props.channels} key={(c) => c}>
        {(c) => (
          <SettingsItem testID={`slack-channel-${c()}`} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <If when={props.names?.[c()]} else={
              <Text testID={`slack-channel-name-${c()}`} style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: touch ? 14 : 12.5, color: colors.text, numberOfLines: 1 }}>{`#${c()}`}</Text>
            }>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text testID={`slack-channel-name-${c()}`} style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{`#${props.names![c()]}`}</Text>
                <Text style={{ fontFamily: MONO, fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{c()}</Text>
              </View>
            </If>
            <IconButton testID={`slack-channel-remove-${c()}`} icon="close" label={L(`Remove #${props.names?.[c()] ?? c()}`, `移除 #${props.names?.[c()] ?? c()}`)} size="sm" onPress={() => void props.save(props.channels.filter((x) => x !== c()))} />
          </SettingsItem>
        )}
      </Each>
      <SetRow label={L("Add channel", "添加频道")} tone="accent" leading={<Icon name="plus" size={16} tint={colors.info} />} onPress={openAdd} testID="slack-channel-add" />
      <FormDialog
        testID="slack-channel-editor"
        open={adding()}
        onClose={() => adding.set(false)}
        title={L("Add channel", "添加频道")}
        subtitle={L("In Slack: channel name → Copy link, or the ID at the bottom of the channel details", "在 Slack 里：点频道名 → 复制链接，或频道详情底部的 ID")}
        footer={
          <>
            <View style={{ flex: 1 }} />
            <Button label={L("Cancel", "取消")} variant="ghost" onPress={() => adding.set(false)} testID="slack-channel-cancel" />
            <Button label={L("Add", "添加")} variant="primary" disabled={!entry().trim()} onPress={add} testID="slack-channel-confirm" />
          </>
        }
      >
        <Field
          label={L("Channel link or ID", "频道链接或 ID")}
          value={entry()}
          onChange={(v) => { entry.set(v); note.set(""); }}
          placeholder="https://acme.slack.com/archives/C0123ABCD"
          testID="slack-channel-entry"
          autoFocus
          hint={parsed().length > 1 ? L(`Adds ${parsed().length} channels`, `将添加 ${parsed().length} 个频道`) : L("Several at once: separate with commas", "一次添加多个：用逗号分隔")}
          onSubmit={add}
        />
        <If when={note()}>
          <Text testID="slack-channel-note" style={{ fontSize: 13, color: colors.danger }}>{note()}</Text>
        </If>
      </FormDialog>
    </>
  );
}

/** A Check line's title and what it found, in the owner's words. */
function slackCheckLine(it: SlackCheckItem, names?: Record<string, string>): { title: string; mono: boolean; text: string } {
  const [kind, arg = ""] = it.id.split(/:(.*)/s);
  if (kind === "scope") return { title: arg, mono: true, text: it.status === "ok" ? L("Granted", "已授予")
    : L("Missing: add it under OAuth & Permissions → User Token Scopes, then Reinstall to Workspace", "缺少：在 OAuth & Permissions → User Token Scopes 添加，再点 Reinstall to Workspace") };
  if (kind === "channel") return { title: `#${it.detail ?? names?.[arg] ?? arg}`, mono: !(it.detail ?? names?.[arg]), text:
    it.status === "ok" ? L("Readable, and you are in it", "可读取，你在频道里")
    : it.code === "not_in_channel" ? L("You are not in this channel: Noop only sees conversations you are in", "你不在这个频道里：Noop 只能看到你所在的对话")
    : it.code === "channel_not_found" ? L("Not found, or a private channel you are not in", "找不到频道，或是你不在其中的私有频道")
    : it.code === "missing_scope" ? L("Needs channels:read and groups:read to be read", "需要 channels:read 和 groups:read 才能读取")
    : slackError(it.code) };
  const app = kind === "app_token";
  return { title: app ? L("App token", "App 令牌") : L("User token", "用户令牌"), mono: false, text:
    it.status === "ok" ? (it.detail ?? L("Works", "可用"))
    : it.code === "missing" ? L(`Not set: paste it in step ${app ? 2 : 3} below`, `未设置：在下方第 ${app ? 2 : 3} 步粘贴`)
    : slackError(it.code) };
}

/** Settings → Slack → Check: the primary asks Slack whether both tokens work, every permission the app needs is
 *  granted, and each allowed channel can be read. The result folds to one line; it opens by itself on a problem. */
function SlackCheckRows(props: { hub: Hub; view: () => SlackView; reload: () => void }) {
  const checking = signal(false), note = signal(""), local = signal<SlackCheck | undefined>(undefined);
  const open = signal<boolean | undefined>(undefined);
  const result = () => { const a = local(), b = props.view().check; return a && (!b || a.at >= b.at) ? a : b; };
  const bad = () => (result()?.items ?? []).filter((i) => i.status !== "ok");
  const expanded = () => open() ?? bad().length > 0;
  const run = async () => {
    checking.set(true); note.set(""); open.set(undefined);
    const before = props.view().check?.at ?? "";
    const r = await props.hub.api("POST", "/api/slack/check");
    if (!r.ok) {
      checking.set(false);
      note.set(r.status === 404 ? L("The server runs an older Noop: update all machines to check", "服务端的 Noop 版本较旧：更新所有机器后才能检查")
        : L(`Could not start the check (${r.status || "offline"})`, `无法开始检查（${r.status || "离线"}）`));
      return;
    }
    if (r.data.check) { local.set(r.data.check as SlackCheck); checking.set(false); return; }
    // through the cloud: the primary checks and pushes the result with the settings; read them again until it is there
    for (let i = 0; i < 20 && (props.view().check?.at ?? "") <= before; i++) { await new Promise((ok) => setTimeout(ok, 1500)); props.reload(); }
    checking.set(false);
    if ((props.view().check?.at ?? "") <= before) note.set(L("The primary machine did not answer. Is it online?", "主控机没有回应，它在线吗？"));
  };
  const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <SettingsItem testID="slack-check" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("Check permissions", "检查权限")}</Text>
          <Text testID="slack-check-note" style={{ fontSize: 12.5, color: note() ? colors.danger : colors.faint, numberOfLines: 2 }}>
            {note() || L("Asks Slack whether the tokens, permissions and channels work", "向 Slack 确认令牌、权限和频道是否正常")}
          </Text>
        </View>
        <Button label={checking() ? L("Checking…", "检查中…") : L("Check", "检查")} size="sm" variant="secondary" disabled={checking()} onPress={() => void run()} testID="slack-check-run" />
      </SettingsItem>
      <If when={result()}>
        {(c) => (
          <>
            <SettingsItem testID="slack-check-summary" onPress={() => open.set(!expanded())} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Indicator status={bad().some((i) => i.status === "fail") ? "error" : bad().length ? "waiting" : "online"} />
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text testID="slack-check-result" style={{ fontSize: touch ? 14.5 : 13, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>
                  {bad().length ? L(`${bad().length} of ${c().items.length} checks need attention`, `${c().items.length} 项检查中 ${bad().length} 项有问题`) : L(`All ${c().items.length} checks passed`, `${c().items.length} 项检查全部通过`)}
                </Text>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{L(`Checked at ${time(c().at)}`, `检查于 ${time(c().at)}`)}</Text>
              </View>
              <Icon name={expanded() ? "chevron-up" : "chevron-down"} size={14} tint={colors.faint} />
            </SettingsItem>
            <If when={expanded()}>
              <Each of={c().items} key={(i) => i.id}>
                {(i) => (
                  <SettingsItem testID={`slack-check-item-${i().id}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingLeft: 34 }}>
                    <Icon name={i().status === "ok" ? "check" : "close"} size={14} tint={i().status === "ok" ? colors.up : i().status === "warn" ? colors.warn : colors.danger} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 13.5, color: colors.text, fontFamily: slackCheckLine(i(), props.view().names).mono ? MONO : undefined, numberOfLines: 1 }}>{slackCheckLine(i(), props.view().names).title}</Text>
                      <Text style={{ fontSize: 12.5, color: i().status === "ok" ? colors.faint : i().status === "warn" ? colors.warn : colors.danger, numberOfLines: 3 }}>{slackCheckLine(i(), props.view().names).text}</Text>
                    </View>
                  </SettingsItem>
                )}
              </Each>
            </If>
          </>
        )}
      </If>
    </>
  );
}

/** The Discord bot token, stored as the team's shared key (backend/src/discord.ts reads it on the primary). */
const DISCORD_KEYS = [
  { name: "DISCORD_BOT_TOKEN", prefix: "", label: () => L("Bot token", "Bot 令牌"), hint: () => L("Bot → Reset Token, then copy it", "Bot 页 → Reset Token，然后复制") },
];
const DISCORD_STATE = (v: DiscordView | undefined, saved = false): { status: IndicatorStatus; label: string } => {
  switch (v?.state === "setup" && saved ? "connecting" : v?.state) {
    case "connected": return { status: "online", label: L("Connected", "已连接") };
    case "connecting": return { status: "waiting", label: L("Connecting…", "连接中…") };
    case "setup": return { status: "waiting", label: L("Waiting for the bot token", "等待填写 Bot 令牌") };
    case "error": return { status: "error", label: L("Can’t connect", "连接失败") };
    default: return { status: "idle", label: L("Off", "未开启") };
  }
};
/** Discord's state for the phone's settings index. */
const discordShort = (v: DiscordView | undefined) => v ? DISCORD_STATE(v).label : undefined;
const discordError = (code?: string) =>
  code === "token_rejected" ? L("Discord rejected the token. Reset it on the Bot page and paste it again.", "Discord 拒绝了令牌，请在 Bot 页重置后重新粘贴。")
  : code === "intents" ? L("Turn on Message Content Intent on the Bot page (step 2).", "请在 Bot 页开启 Message Content Intent（第 2 步）。")
  : code ?? "";
const DISCORD_LIMITS = [0, 10, 20, 50];
const DISCORD_PORTAL = "https://discord.com/developers/applications";

/** Settings → Discord: connect a bot of your own in four steps, pick the channels Noop watches, and the reply rules.
 *  Like Settings → Slack, but Noop speaks as its own bot to a community, not as the owner. */
function GithubSettings(props: { hub: Hub; settings: Settings; Wrap: (p: { title: string; hint?: string; children: JSX.Element }) => JSX.Element }) {
  const { view, save } = props.settings;
  const draft = signal("");
  const currentRepos = () => {
    const cur = (view()?.current as Record<string, unknown> | undefined)?.github as { repos?: string[] } | undefined;
    const eff = view()?.effective?.github;
    const list = Array.isArray(cur?.repos) ? cur!.repos : Array.isArray(eff?.repos) ? eff!.repos : [];
    return [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  };
  const mergeMethod = (): "squash" | "merge" | "rebase" => {
    const cur = (view()?.current as Record<string, unknown> | undefined)?.github as { default_merge_method?: string } | undefined;
    const eff = view()?.effective?.github?.default_merge_method;
    const m = cur?.default_merge_method ?? eff ?? "squash";
    return m === "merge" || m === "rebase" ? m : "squash";
  };
  const addRepo = () => {
    const raw = untracked(draft).trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/.exec(raw);
    if (!m) return;
    const slug = m[1].toLowerCase();
    draft.set("");
    const next = currentRepos().includes(slug) ? currentRepos() : [...currentRepos(), slug];
    props.hub.setPrRepos(next);
    save({ github: { repos: next } });
    void props.hub.refreshPrs(true, slug);
  };
  const removeRepo = (slug: string) => {
    const next = currentRepos().filter((x) => x !== slug.toLowerCase());
    props.hub.setPrRepos(next);
    save({ github: { repos: next } });
  };
  const Wrap = props.Wrap;
  return (
    <View style={{ gap: 22 }}>
      <Wrap
        title={L("Repositories", "关联仓库")}
        hint={L("Only open PRs from these repositories are tracked and shown in the Pull Requests switcher (in this order).", "仅跟踪以下仓库的 Open PR，并按此顺序显示在 Pull Requests 的项目切换菜单中。")}
      >
        <SettingsItem first style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <TextField
              testID="github-repo-input"
              value={draft()}
              onChange={draft.set}
              onSubmit={addRepo}
              placeholder="owner/repo"
            />
          </View>
          <Button testID="github-repo-add" size="sm" variant="secondary" label={L("Add", "添加")} disabled={!draft().trim()} onPress={addRepo} />
        </SettingsItem>
        <Each of={currentRepos()} key={(r) => r}>
          {(r) => (
            <SettingsItem style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 13, fontFamily: MONO, color: colors.text }}>{r()}</Text>
              <IconButton icon="close" size="sm" label={L(`Remove ${r()}`, `移除 ${r()}`)} onPress={() => removeRepo(r())} />
            </SettingsItem>
          )}
        </Each>
      </Wrap>

      <Wrap title={L("Pull Requests", "合并偏好")} hint={L("Default merge method used when merging approved PRs from Noop.", "在 Noop 中直接合并已通过 PR 时的默认合并方式。")}>
        <SettingsItem first style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontSize: 13.5, color: colors.text }}>{L("Default merge method", "默认合并方式")}</Text>
          <Segmented<"squash" | "merge" | "rebase">
            accessibilityLabel={L("Default merge method", "默认合并方式")}
            value={mergeMethod()}
            onChange={(m) => save({ github: { default_merge_method: m } })}
            options={[
              { value: "squash", label: "Squash" },
              { value: "merge", label: "Merge" },
              { value: "rebase", label: "Rebase" },
            ]}
          />
        </SettingsItem>
      </Wrap>
    </View>
  );
}

function DiscordSettings(props: { settings: Settings; Wrap: (p: { title: string; hint?: string; children: JSX.Element }) => JSX.Element }) {
  const st = props.settings;
  const { view, save } = st;
  void st.loadSecrets();
  const W = props.Wrap;
  const dv = () => view()?.effective.discord;
  const has = (name: string) => (st.secrets() ?? []).find((k) => k.name === name);
  const saved = () => !!has("DISCORD_BOT_TOKEN");
  const d = st.secretDraft;
  const openKey = (name: string) => { d.name.set(name); d.value.set(""); d.note.set(""); d.editing.set(name); };
  const signature = signal<string | undefined>(undefined);
  const saveSignature = () => { if (signature() === undefined) return; void save(patches.discord({ signature: signature()! })); signature.set(undefined); };
  const keywords = signal<string | undefined>(undefined);
  const saveKeywords = () => { if (keywords() === undefined) return; void save(patches.discord({ keywords: keywords()!.split(/[,，\n]/).map((k) => k.trim()).filter(Boolean) })); keywords.set(undefined); };
  const open = (url: string) => void openUrl(url).catch(() => st.error.set(L("Could not open the browser", "无法打开浏览器")));
  const invite = () => { const v = dv(); if (v?.app) open(discordInviteUrl(v.app, v.permissions)); };
  const watchedIn = (g: string) => dv()?.rules.guilds.find((x) => x.id === g)?.channels ?? [];
  const setChannel = (g: { id: string; name?: string }, c: string, on: boolean) => void save(patches.discord({ guilds: toggleDiscordChannel(dv()?.rules.guilds ?? [], g, c, on) }));
  // the servers to show: the ones the bot is in (live), plus any saved one it no longer reports
  const servers = () => {
    const v = dv(); if (!v) return [];
    const live = v.guilds ?? [];
    return [...live, ...v.rules.guilds.filter((g) => !live.some((l) => l.id === g.id)).map((g) => ({ id: g.id, name: g.name ?? g.id, channels: [] as { id: string; name: string; forum?: boolean }[] }))];
  };
  const chName = (g: { channels: { id: string; name: string }[] }, id: string) => g.channels.find((c) => c.id === id)?.name ?? id;
  const steps = () => [
    { id: "create", title: L("1. Create an application and its bot", "1. 创建应用和 Bot"), hint: L("Developer Portal → New Application, then the Bot page", "Developer Portal → New Application，然后进入 Bot 页"), action: L("Open Portal", "打开 Portal"), run: () => open(DISCORD_PORTAL) },
    { id: "intent", title: L("2. Turn on Message Content Intent", "2. 开启 Message Content Intent"), hint: L("Bot page → Privileged Gateway Intents. Without it Noop cannot read questions", "Bot 页 → Privileged Gateway Intents，不开就读不到消息内容"), action: L("Open Portal", "打开 Portal"), run: () => open(DISCORD_PORTAL) },
  ];
  return (
    <If when={dv()} else={<W title="Discord"><Text style={{ padding: 14, fontSize: 14, color: colors.faint }}>{view() ? L("The primary machine runs an older Noop: update it to use Discord.", "主控机的 Noop 版本较旧，更新后才能使用 Discord。") : L("Loading…", "读取中…")}</Text></W>}>
      {(v) => (
        <>
          <W title="Discord" hint={L(
            "Noop joins your community servers as a bot. It reads the channels you pick, answers technical questions with a cited source, and sends you a daily digest of topics, feedback, open questions and likely bugs. No AI runs while the channels are quiet.",
            "Noop 以 Bot 身份加入你的社区服务器，只读取你选定的频道：技术问题附上出处直接解答，每天给你一份汇总，包括讨论话题、反馈、未回答的问题和可能的 Bug。频道没有新消息时不运行 AI。",
          )}>
            <SettingsItem first testID="discord-status" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <Indicator status={DISCORD_STATE(v(), saved()).status} />
                  <Text testID="discord-state" style={{ fontSize: touch ? 14.5 : 13, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{DISCORD_STATE(v(), saved()).label}</Text>
                </View>
                <If when={v().state === "connected" && v().bot}>
                  <Text testID="discord-account" style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{`@${v().bot} · ${L(`${(v().guilds ?? []).length} ${(v().guilds ?? []).length === 1 ? "server" : "servers"}`, `${(v().guilds ?? []).length} 个服务器`)}`}</Text>
                </If>
                <Text style={{ fontSize: 12.5, color: v().state === "error" ? colors.danger : colors.faint, numberOfLines: 2 }}>
                  {v().state === "connected" ? L(`Today: ${v().received} messages, ${v().replied} answered`, `今天 ${v().received} 条消息，解答 ${v().replied} 条`)
                    : v().state === "error" ? discordError(v().error)
                    : v().state === "setup" && saved() ? L("Token saved. The primary machine connects within a minute or two", "令牌已保存，主控机一两分钟内连上")
                    : v().state === "setup" ? L("Finish steps 1–4 below", "完成下方第 1–4 步")
                    : L("Turn it on, then connect your bot below", "开启后，在下方连接你的 Bot")}
                </Text>
              </View>
              <Switch testID="discord-enabled" label={L("Watch Discord", "关注 Discord")} checked={v().rules.enabled} onChange={(on) => void save(patches.discord({ enabled: on }))} />
            </SettingsItem>
            <WatchAgentRow id="discord" settings={st} order={v().rules.cli} save={(cli) => void save(patches.discord({ cli }))}
              hint={L("For answers and the daily digest", "用于解答和每日汇总")} />
          </W>
          <W title={L("Connect your bot", "连接 Bot")} hint={L(
            "A bot of your own, in the servers you invite it to. It only asks for View Channels, Read Message History, Send Messages and Send Messages in Threads. The token is sealed and stays with your machines; Noop never shows it again.",
            "在你自己的开发者账号下建一个 Bot，只加入你邀请它的服务器。权限只要查看频道、读取消息历史、发送消息和在子区发送消息。令牌加密保存，只给你的机器使用，保存后不再显示。",
          )}>
            <Each of={steps()} key={(s) => s.id}>
              {(s, i) => (
                <SettingsItem first={i() === 0} testID={`discord-step-${s().id}`} onPress={s().run} style={{ flexDirection: "row", alignItems: "center" }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{s().title}</Text>
                    <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{s().hint}</Text>
                  </View>
                  <Button label={s().action} size="sm" variant="secondary" onPress={s().run} testID={`discord-step-${s().id}-open`} />
                </SettingsItem>
              )}
            </Each>
            <SettingsItem testID="discord-key-DISCORD_BOT_TOKEN" onPress={() => openKey("DISCORD_BOT_TOKEN")} style={{ flexDirection: "row", alignItems: "center" }}>
              <View accessibilityLabel={L("Bot token", "Bot 令牌")} style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("3. Bot token", "3. Bot 令牌")}</Text>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{has("DISCORD_BOT_TOKEN") ? L(`Set ${new Date(has("DISCORD_BOT_TOKEN")!.updated).toLocaleDateString()}`, `设置于 ${new Date(has("DISCORD_BOT_TOKEN")!.updated).toLocaleDateString()}`) : DISCORD_KEYS[0]!.hint()}</Text>
              </View>
              <If when={has("DISCORD_BOT_TOKEN")} else={<Button label={L("Paste", "粘贴")} size="sm" variant="secondary" onPress={() => openKey("DISCORD_BOT_TOKEN")} testID="discord-key-set" />}>
                <SetSecretMark />
              </If>
            </SettingsItem>
            <SettingsItem testID="discord-step-invite" onPress={invite} style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("4. Invite the bot to your servers", "4. 邀请 Bot 加入服务器")}</Text>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{v().app ? L("Opens Discord with the minimum permissions filled in: pick a server, then Authorize", "打开 Discord，最小权限已填好：选择服务器，点 Authorize") : L("Available once the bot is connected", "Bot 连上之后可用")}</Text>
              </View>
              <Button label={L("Invite", "邀请")} size="sm" variant="secondary" disabled={!v().app} onPress={invite} testID="discord-invite" />
            </SettingsItem>
            <SecretEditor settings={st} />
          </W>
          <W title={L("Channels Noop watches", "关注的频道")} hint={L(
            "Messages in these channels, their threads and forum posts reach Noop. Pick help, questions and feedback channels; leave out chatter.",
            "这些频道及其子区、论坛帖子里的消息会交给 Noop。建议选帮助、提问、反馈类频道，闲聊频道不要选。",
          )}>
            <If when={servers().length} else={<SettingsItem first testID="discord-no-servers"><Text style={{ fontSize: 13.5, color: colors.faint }}>{L("No servers yet. Connect the bot and invite it (step 4); its servers show up here.", "还没有服务器。连上 Bot 并邀请它（第 4 步）后，服务器会出现在这里。")}</Text></SettingsItem>}>
              <Each of={servers()} key={(g) => g.id}>
                {(g, gi) => (
                  <>
                    <SettingsItem first={gi() === 0} testID={`discord-guild-${g().id}`} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <Icon name="layers" size={16} tint={colors.muted} />
                      <Text style={{ flex: 1, minWidth: 0, fontSize: touch ? 14.5 : 13, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{g().name}</Text>
                      <Dropdown
                        testID={`discord-add-${g().id}`}
                        label={L("Watch", "关注")}
                        value={L("Add channel", "添加频道")}
                        options={g().channels.filter((c) => !watchedIn(g().id).includes(c.id)).map((c) => ({ id: c.id, label: `${c.forum ? "▤ " : "#"}${c.name}`, testID: `discord-add-${c.id}` }))}
                        selected=""
                        onPick={(id) => setChannel(g(), id, true)}
                      />
                    </SettingsItem>
                    <Each of={watchedIn(g().id)} key={(c) => c}>
                      {(c) => (
                        <SettingsItem testID={`discord-channel-${c()}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 40 }}>
                          <Text style={{ flex: 1, minWidth: 0, fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{`#${chName(g(), c())}`}</Text>
                          <IconButton testID={`discord-channel-remove-${c()}`} icon="close" label={L(`Stop watching #${chName(g(), c())}`, `不再关注 #${chName(g(), c())}`)} size="sm" onPress={() => setChannel(g(), c(), false)} />
                        </SettingsItem>
                      )}
                    </Each>
                  </>
                )}
              </Each>
            </If>
          </W>
          <W title={L("Answers", "解答")} hint={L(
            "Noop answers only technical questions, with a link to the docs, issue or code it checked, once per message, never to bots. It never talks about the roadmap, release dates, promises, business or people; those go to your daily digest. These rules are enforced in code.",
            "Noop 只解答技术问题，并附上它查过的文档、issue 或代码链接；每条消息最多答一次，不回复 Bot。路线图、发布时间、承诺、商务和人事一律不答，留在每日汇总里给你。这些规则由程序强制执行。",
          )}>
            <SettingsItem first testID="discord-limit" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("Answers per day", "每天解答上限")}</Text>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{L("Past the limit, questions wait for the digest", "超过上限后，问题留到每日汇总")}</Text>
              </View>
              <Dropdown
                testID="discord-limit-menu"
                label={L("Up to", "上限")}
                value={v().rules.daily_limit === 0 ? L("Never, digest only", "不解答，只汇总") : L(`${v().rules.daily_limit} answers`, `${v().rules.daily_limit} 条`)}
                options={DISCORD_LIMITS.map((n) => ({ id: String(n), label: n === 0 ? L("Never, digest only", "不解答，只汇总") : L(`${n} answers`, `${n} 条`), testID: `discord-limit-${n}` }))}
                selected={String(v().rules.daily_limit)}
                onPick={(id) => void save(patches.discord({ daily_limit: Number(id) }))}
              />
            </SettingsItem>
            <View style={{ gap: 12, paddingHorizontal: 14, paddingVertical: 12 }}>
              <Field
                label={L("Signature under each answer", "每条解答下的署名")}
                value={signature() ?? v().rules.signature}
                onChange={signature.set}
                onSubmit={saveSignature}
                placeholder={discordSignature()}
                hint={L("Always shown, so people know the answer comes from an AI. Empty: Noop's own signature.", "始终附上，让社区知道回答来自 AI。留空则用 Noop 的默认署名。")}
                testID="discord-signature"
              />
              <If when={signature() !== undefined}>
                <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                  <Button label={L("Save", "保存")} size="sm" variant="primary" onPress={saveSignature} testID="discord-save" />
                </View>
              </If>
            </View>
            <View style={{ gap: 12, paddingHorizontal: 14, paddingVertical: 12 }}>
              <Field
                label={L("Follow only messages containing", "只跟进包含这些关键词的消息")}
                value={keywords() ?? (v().rules.keywords ?? ["@NSH", "@huacnlee"]).join(", ")}
                onChange={keywords.set}
                onSubmit={saveKeywords}
                placeholder={L("Empty: every message", "留空：所有消息")}
                hint={L("Comma-separated, case-insensitive; mentions count as @name. Other messages are dropped before any AI reads them.", "用逗号分隔，不分大小写；@ 提及按 @名字 匹配。其余消息直接丢弃，不交给 AI 读取。")}
                testID="discord-keywords"
              />
              <If when={keywords() !== undefined}>
                <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                  <Button label={L("Save", "保存")} size="sm" variant="primary" onPress={saveKeywords} testID="discord-keywords-save" />
                </View>
              </If>
            </View>
          </W>
        </>
      )}
    </If>
  );
}

/** Settings → Slack: turn it on, connect the workspace in three steps, and set what Noop may answer by itself.
 *  `Wrap` is the page's section (Group on wide pages, Section on phones). */
function SlackSettings(props: { hub: Hub; settings: Settings; Wrap: (p: { title: string; hint?: string; children: JSX.Element }) => JSX.Element }) {
  const st = props.settings;
  const { view, save } = st;
  void st.loadSecrets();
  const W = props.Wrap;
  const sv = () => view()?.effective.slack;
  const rules = () => sv()?.rules;
  const has = (name: string) => (st.secrets() ?? []).find((k) => k.name === name);
  const saved = () => SLACK_KEYS.every((k) => has(k.name));
  const d = st.secretDraft;
  const openKey = (name: string) => { d.name.set(name); d.value.set(""); d.note.set(""); d.editing.set(name); };
  const signature = signal<string | undefined>(undefined);
  const saveSignature = () => { if (signature() === undefined) return; void save(patches.slack({ signature: signature()! })); signature.set(undefined); };
  const create = () => { const m = sv()?.manifest; if (m) void openUrl(slackCreateUrl(m)).catch(() => st.error.set(L("Could not open the browser", "无法打开浏览器"))); };
  return (
    <If when={sv()} else={<W title="Slack"><Text style={{ padding: 14, fontSize: 14, color: colors.faint }}>{view() ? L("The primary machine runs an older Noop: update it to use Slack.", "主控机的 Noop 版本较旧，更新后才能使用 Slack。") : L("Loading…", "读取中…")}</Text></W>}>
      {(v) => (
        <>
          <W title="Slack" hint={L(
            "Noop watches your DMs, @mentions and threads you replied in. It answers facts it can check by itself and brings everything else to you as a decision with a drafted reply. No AI runs while Slack is quiet.",
            "Noop 关注你的私信、@你的消息和你回复过的讨论串。能查证的事实它直接代答，其余的整理成决策卡，附上建议回复交给你选。Slack 没有新消息时不运行 AI。",
          )}>
            <SettingsItem first testID="slack-status" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <Indicator status={SLACK_STATE(v(), saved()).status} />
                  <Text testID="slack-state" style={{ fontSize: touch ? 14.5 : 13, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{SLACK_STATE(v(), saved()).label}</Text>
                </View>
                {/* Connected: who on one line (the handle first, a long workspace name truncates), today's count on the next, so neither wraps mid-phrase. */}
                <If when={v().state === "connected"}>
                  <Text testID="slack-account" style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 1 }}>{`@${v().user} · ${v().team}`}</Text>
                </If>
                <Text style={{ fontSize: 12.5, color: v().state === "error" ? colors.danger : colors.faint, numberOfLines: 2 }}>
                  {v().state === "connected" ? L(`Today: ${v().received} messages, ${v().replied} answered`, `今天 ${v().received} 条消息，代答 ${v().replied} 条`)
                    : v().state === "error" ? slackError(v().error)
                    : v().state === "setup" && saved() ? L("Tokens saved. The primary machine connects within a minute or two", "令牌已保存，主控机一两分钟内连上")
                    : v().state === "setup" ? L("Finish steps 1–3 below", "完成下方第 1–3 步")
                    : L("Turn it on, then connect your workspace below", "开启后，在下方连接你的工作区")}
                </Text>
              </View>
              <Switch testID="slack-enabled" label={L("Watch Slack", "关注 Slack")} checked={v().rules.enabled} onChange={(on) => void save(patches.slack({ enabled: on }))} />
            </SettingsItem>
            <WatchAgentRow id="slack" settings={st} order={v().rules.cli} save={(cli) => void save(patches.slack({ cli }))}
              hint={L("Handles your Slack messages", "处理 Slack 消息和代答")} />
            <If when={v().rules.enabled}>
              <SlackCheckRows hub={props.hub} view={v} reload={st.load} />
            </If>
          </W>
          <W title={L("Connect your workspace", "连接工作区")} hint={L(
            "A Slack app of your own, created from Noop's template. It reads and replies as you and only sees conversations you are in. The tokens are sealed and stay with your machines; Noop never shows them again.",
            "用 Noop 的模板在你的工作区创建一个专属 Slack App，以你的身份读消息和回复，只能看到你所在的对话。令牌加密保存，只给你的机器使用，保存后不再显示。",
          )}>
            <SettingsItem first testID="slack-step-create" onPress={create} style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("1. Create the Slack app", "1. 创建 Slack App")}</Text>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{L("Opens Slack with everything filled in: pick your workspace, then Create", "打开 Slack，配置已填好：选择工作区，点 Create")}</Text>
              </View>
              <Button label={L("Open Slack", "打开 Slack")} size="sm" variant="secondary" onPress={create} testID="slack-create" />
            </SettingsItem>
            <Each of={SLACK_KEYS} key={(k) => k.name}>
              {(k, i) => (
                <SettingsItem testID={`slack-key-${k().name}`} onPress={() => openKey(k().name)} style={{ flexDirection: "row", alignItems: "center" }}>
                  <View accessibilityLabel={k().label()} style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{`${i() + 2}. ${k().label()}`}</Text>
                    <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{has(k().name) ? L(`Set ${new Date(has(k().name)!.updated).toLocaleDateString()}`, `设置于 ${new Date(has(k().name)!.updated).toLocaleDateString()}`) : k().hint()}</Text>
                  </View>
                  <If when={has(k().name)} else={<Button label={L("Paste", "粘贴")} size="sm" variant="secondary" onPress={() => openKey(k().name)} testID={`slack-key-set-${k().name}`} />}>
                    <SetSecretMark />
                  </If>
                </SettingsItem>
              )}
            </Each>
            <SecretEditor settings={st} />
          </W>
          <W title={L("Automatic replies", "自动代答")} hint={L(
            "Noop answers by itself only with facts it checked or decisions you already made, never agreeing, promising, naming dates or money for you, once per thread, and not after you replied. These rules are enforced in code. Everything else waits for you.",
            "只有查证过的事实或你已有的决策先例才会代答；不替你同意、承诺，不提日期和金额；每个讨论串最多一次，你回复过就不再代答。这些规则由程序强制执行，其余一律等你决定。",
          )}>
            <SettingsItem first testID="slack-limit" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: touch ? 14.5 : 13, color: colors.text, numberOfLines: 1 }}>{L("Replies per day", "每天代答上限")}</Text>
                <Text style={{ fontSize: 12.5, color: colors.faint, numberOfLines: 2 }}>{L("Past the limit, every message waits for you", "超过上限后，消息都等你处理")}</Text>
              </View>
              <Dropdown
                testID="slack-limit-menu"
                label={L("Up to", "上限")}
                value={slackLimitLabel(v().rules.daily_limit)}
                options={SLACK_LIMITS.map((n) => ({ id: String(n), label: slackLimitLabel(n), testID: `slack-limit-${n}` }))}
                selected={String(v().rules.daily_limit)}
                onPick={(id) => void save(patches.slack({ daily_limit: Number(id) }))}
              />
            </SettingsItem>
          </W>
          <W title={L("Where it may answer", "允许代答的地方")} hint={L(
            "DMs are always allowed. Add the channels where Noop may also answer for you; anywhere else it only brings you a decision.",
            "私信始终允许。再添加允许 Noop 代答的频道；其他地方只整理成决策卡交给你。",
          )}>
            <SlackChannelRows channels={v().rules.channels} names={v().names} save={(list) => save(patches.slack({ channels: list }))} />
          </W>
          <W title={L("Signature", "署名")}>
            <View style={{ gap: 12, paddingHorizontal: 14, paddingVertical: 12 }}>
              <Field
                label={L("Shown under each reply", "附在每条回复下")}
                value={signature() ?? v().rules.signature}
                onChange={signature.set}
                onSubmit={saveSignature}
                placeholder={slackSignature(v().user)}
                hint={L("Shown in grey under every reply Noop sends for you. Empty: Noop's own signature, as on its GitHub comments.", "以灰色小字附在 Noop 代你发出的每条回复下面。留空则用 Noop 的默认署名，和 GitHub 回复的署名一致。")}
                testID="slack-signature"
              />
              <View testID="slack-signature-preview" style={{ gap: 4, paddingLeft: 10, borderLeftWidth: 3, borderColor: colors.border }}>
                <Text style={{ fontSize: 13.5, color: colors.text }}>{L("Thanks, the fix is in #477.", "谢谢，已在 #477 修复。")}</Text>
                <Text style={{ fontSize: 11.5, color: colors.faint }}>{(signature() ?? v().rules.signature).trim() || slackSignature(v().user)}</Text>
              </View>
              <If when={signature() !== undefined}>
                <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                  <Button label={L("Save", "保存")} size="sm" variant="primary" onPress={saveSignature} testID="slack-save" />
                </View>
              </If>
            </View>
          </W>
        </>
      )}
    </If>
  );
}

const MEDIA_HINT = () => L("How long screenshots and images in the chat are kept. They’re deleted when they expire.", "聊天里的截图和图片保存多久，过期后自动删除。");

/** How long images are kept: 7, 14, 30 or 90 days. */
function MediaDaysChoices(props: { settings: Settings }) {
  const { view, save } = props.settings;
  return (
    <Choices
      label={L("Image retention", "图片保留")}
      choices={MEDIA_DAYS.map((d) => ({ id: String(d), label: L(`${d} days`, `${d} 天`), testID: `media-days-${d}` }))}
      selected={view() ? String(mediaDaysOf(view())) : null}
      onPick={(id) => save(patches.mediaDays(Number(id)))}
    />
  );
}

type Choice = { id: string; label: string; detail?: string; testID: string };

/** Pick one of a few: a radio set of rows, the chosen one checked. */
const Choices = SettingsChoices;

/** A page of sections on the grouped background. */
function Grouped(props: { testID?: string; settings?: Settings; children: JSX.Element }) {
  return (
    <View style={{ flex: 1, backgroundColor: platform.os === "ios" ? (isDark() ? "#1c1c1e" : "#f2f2f2") : colors.background }}>
      <If when={props.settings}><SaveNote settings={props.settings!} /></If>
      <Scroll testID={props.testID} fadingEdgeLength={LIST_FADE} style={{ flex: 1 }}>
        <View style={{ width: "100%", maxWidth: 640, alignSelf: "center", gap: 24, paddingTop: 16, paddingBottom: Math.max(32, safeArea().bottom + 16) }}>{props.children}</View>
      </Scroll>
    </View>
  );
}

function SaveNote(props: { settings: Settings }) {
  return (
    <If when={props.settings.error()}>
      <Text testID="settings-note" style={{ paddingHorizontal: 32, paddingVertical: 8, fontSize: 13, color: props.settings.error() ? colors.danger : colors.up }}>
        {props.settings.error()}
      </Text>
    </If>
  );
}

const routineValue = (r: { enabled: boolean; every: string }) => (r.enabled ? everyLabel(r.every) : L("Off", "已关闭"));

/** The pages the phone's settings index pushes: the wide page's tabs, plus 通用 (appearance and language). */
type PhoneSection = SettingsTab | "general";
const phoneSectionTitle = (s: PhoneSection) => s === "general" ? (platform.os === "ios" ? L("Appearance & language", "外观与语言") : L("Language", "语言")) : SETTINGS_TABS().find((t) => t[0] === s)?.[1] ?? s;
const phoneSectionIcon = (s: PhoneSection): IconName => s === "general" ? "globe" : SETTINGS_TABS().find((t) => t[0] === s)?.[2] ?? "settings";

/**
 * 设置 on a phone: an index in the style of the system's Settings, one row per section. Each row pushes the section's
 * page on the navigation stack (notifications and memory push their own pages directly).
 */
function PhoneSettings(props: { hub: Hub; push: Push; settings: Settings; onOpen: (r: Route) => void; onDisconnect: () => void }) {
  const { view } = props.settings;
  props.settings.load();
  const notify = notifyModel(props.push, view, props.settings.save);
  const eff = () => view()?.effective;
  const row = (s: PhoneSection, first: boolean, value?: () => string | undefined) => (
    <SetRow
      first={first}
      leading={<SettingsTile icon={phoneSectionIcon(s)} color={TAB_TILE[s]} size={29} />}
      inset={57}
      label={phoneSectionTitle(s)}
      value={value?.()}
      chevron
      onPress={() => props.onOpen(s === "notify" ? { name: "notify" } : s === "rules" ? { name: "rules" } : { name: "settings", section: s })}
      testID={s === "notify" ? "settings-notify" : s === "rules" ? "settings-rules" : `settings-section-${s}`}
    />
  );
  const on = () => (eff()?.routines ?? []).filter((r) => r.enabled).length;
  return (
    <Grouped testID="phone-settings" settings={props.settings}>
      <Section>
        {/* The connection, as the system's Settings opens with the account: the server, how it is connected. */}
        <View
          role="button"
          testID="settings-section-account"
          accessibilityLabel={`${phoneSectionTitle("account")}，${hostText(props.hub.cfg.url)}，${connLabel(props.hub.conn())}`}
          onPress={() => props.onOpen({ name: "settings", section: "account" })}
          class="active:bg-raised"
          style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingLeft: 16, paddingRight: 14, paddingVertical: 12 }}
        >
          <Mark size={52} />
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ fontSize: 19, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{hostText(props.hub.cfg.url)}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Indicator status={connStatus(props.hub.conn())} />
              <Text testID="settings-conn" style={{ fontSize: 14, color: colors.muted, numberOfLines: 1 }}>{connLabel(props.hub.conn())}{L(" · Account & connection", " · 账号与连接")}</Text>
            </View>
          </View>
          <Icon name="chevron" size={16} tint={colors.faint} />
        </View>
      </Section>
      <Section>
        {row("notify", true, notify.short)}
        {row("general", false, () => LANGS.find((l) => l.id === lang())?.label)}
      </Section>
      <Section title={L("Team", "团队")}>
        {row("members", true, () => eff() ? String(eff()!.agents.length) : undefined)}
        {row("routines", false, () => eff() ? L(`${on()} on`, `${on()} 个开启`) : undefined)}
        {row("parallel", false, () => eff() ? String(eff()!.max_parallel ?? 2) : undefined)}
      </Section>
      <Section title={L("Tools", "工具")}>
        {row("commands", true)}
        {row("mcp", false)}
        {row("claude", false)}
        {row("slack", false, () => slackShort(eff()?.slack))}
        {row("discord", false, () => discordShort(eff()?.discord))}
        {row("github", false, () => {
          const n = eff()?.github?.repos?.length ?? props.hub.prs().repos?.length ?? 0;
          return n ? String(n) : undefined;
        })}
      </Section>
      <Section title={L("System", "系统")}>
        {row("storage", true, () => view() ? L(`${mediaDaysOf(view())} days`, `${mediaDaysOf(view())} 天`) : undefined)}
        {row("version", false)}
        {row("rules", false)}
      </Section>
    </Grouped>
  );
}

/** One section of 设置 on a phone, pushed from the index. */
function PhoneSettingsSection(props: { section: PhoneSection; hub: Hub; push: Push; settings: Settings; onOpen: (r: Route) => void; onDisconnect: () => void }) {
  const { view, error, save } = props.settings;
  props.settings.load();
  const eff = () => view()?.effective;
  const is = (s: PhoneSection) => props.section === s;
  async function logout() {
    const r = await showAlert({
      title: L("Sign out?", "退出登录？"),
      description: L("Notifications will be turned off on this device, and you’ll need to sign in again next time.", "这台设备会关闭通知，下次打开需要重新登录。"),
      actions: [
        { id: "cancel", label: L("Cancel", "取消"), role: "cancel" },
        { id: "logout", label: L("Sign out", "退出登录"), role: "destructive" },
      ],
    });
    if (r.action === "logout") props.onDisconnect();
  }
  const loading = () => <Text style={{ paddingHorizontal: 32, fontSize: 14, color: colors.faint }}>{error() ? L("Couldn’t load settings", "设置读取失败") : L("Loading…", "读取中…")}</Text>;
  return (
    <Grouped testID={`phone-settings-${props.section}`} settings={props.settings}>
      <If when={is("general")}>
        <If when={platform.os === "ios"}>
          <Section title={L("Appearance", "外观")}>
            <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}><AppearanceSegments testID="settings-appearance" /></View>
          </Section>
        </If>
        <Section title={L("Language", "语言")}>
          <LangChoices />
        </Section>
      </If>
      <If when={is("members") || is("routines") || is("parallel")}>
        <If when={eff()} else={loading()}>
          {(e) => (
            <View style={{ gap: 28 }}>
              <If when={is("members")}>
                <Section hint={L("Model: which to use first, and which to switch to on failure or when out of quota. Autonomy: how big a decision needs your input first.", "模型：先用哪个、失败或额度用尽时换哪个；自主程度：多大的事需要先问你。")}>
                  <Each of={e().agents} key={(a) => a.id}>
                    {(a, i) => (
                      <SetRow
                        first={i() === 0}
                        inset={58}
                        leading={<Avatar from={a().id} />}
                        label={displayName(a().id)}
                        detail={`${cliLabel(a().clis)} · ${autonomyLabel(a().autonomy)}`}
                        chevron
                        onPress={() => props.onOpen({ name: "member", id: a().id })}
                        testID={`member-${a().id}`}
                      />
                    )}
                  </Each>
                </Section>
              </If>
              <If when={is("routines")}>
                <Section hint={L("Things the team does on a schedule.", "团队定时自己做的事。")}>
                  <Each of={e().routines} key={(r) => r.name}>
                    {(r, i) => (
                      <SetRow
                        first={i() === 0}
                        label={r().name}
                        detail={r().agent}
                        value={routineValue(r())}
                        chevron
                        onPress={() => props.onOpen({ name: "routine", routine: r().name })}
                        testID={`routine-row-${r().name}`}
                      />
                    )}
                  </Each>
                </Section>
              </If>
              <If when={is("parallel")}>
                <Section hint={L("Tasks each machine runs at once, 1 to 32.", "每台机器同时运行的任务数，1 到 32。")}>
                  <SetRow
                    first
                    label={L("At once", "同时运行")}
                    trailing={<ParallelInput value={e().max_parallel ?? 2} onChange={(value) => save(patches.maxParallel(value))} />}
                  />
                </Section>
                <If when={(e().hosts ?? []).length > 0}>
                  <Section title={L("Machine tags", "机器标签")} hint={TAGS_HINT()}>
                    <HostTagRows hosts={e().hosts ?? []} save={save} />
                  </Section>
                  <Section title={L("Machine priority", "机器优先级")} hint={PRIORITY_HINT()}>
                    <HostPriorityRows hosts={e().hosts ?? []} save={save} row={(host, i, input, primary) => <SetRow first={i === 0} label={host} badge={primary ? <PrimaryBadge host={host} /> : undefined} trailing={input} />} />
                  </Section>
                </If>
              </If>
            </View>
          )}
        </If>
      </If>
      <If when={is("commands")}>
        <Section hint={L("Type / in the message box to use one. Built-in commands perform an action; ones you add send a message to the team.", "在输入框里输入 / 选用。内置指令执行操作，你添加的指令把一段话发给团队。")}>
          <CommandRows settings={props.settings} />
        </Section>
      </If>
      <If when={is("mcp")}>
        <Section title={L("MCP servers", "MCP 服务")} hint={MCP_HINT()}>
          <McpRows settings={props.settings} />
        </Section>
        <Section title={L("Keys", "密钥")} hint={SECRETS_HINT()}>
          <SecretRows settings={props.settings} />
        </Section>
      </If>
      <If when={is("claude")}>
        <Section hint={ACCOUNTS_HINT()}>
          <AccountRows settings={props.settings} />
        </Section>
      </If>
      <If when={is("slack")}>
        <SlackSettings hub={props.hub} settings={props.settings} Wrap={Section} />
      </If>
      <If when={is("discord")}>
        <DiscordSettings settings={props.settings} Wrap={Section} />
      </If>
      <If when={is("github")}>
        <GithubSettings hub={props.hub} settings={props.settings} Wrap={Section} />
      </If>
      <If when={is("storage")}>
        <Section title={L("Image retention", "图片保留")} hint={MEDIA_HINT()}>
          <MediaDaysChoices settings={props.settings} />
        </Section>
      </If>
      <If when={is("version")}>
        <Section hint={L("The code each machine runs. Updating makes every machine pull the latest code, and the primary also redeploys the server.", "每台机器运行的代码。更新会让所有机器拉取最新代码，主控机同时重新发布线上。")}>
          <VersionRows hub={props.hub} onMachine={(host) => props.onOpen({ name: "host", host })} />
        </Section>
      </If>
      <If when={is("account")}>
        <Section hint={L("You stay signed in on this device and reconnect automatically next time.", "登录状态保存在这台设备上，下次打开自动连接。")}>
          <SetRow
            first
            leading={<Indicator status={props.hub.conn() === "live" ? "online" : props.hub.conn() === "unauthorized" || props.hub.conn() === "blocked" ? "error" : "waiting"} />}
            label={hostText(props.hub.cfg.url)}
          />
          <SetRow label={demoLabel(props.hub.cfg)} onPress={() => void toggleDemo(props.hub.cfg, { keepSettingsTab: "account", onNeedLogin: props.onDisconnect })} testID="switch-demo" inset={0} />
        </Section>
        <Section title={L("IP allow-list", "IP 白名单")} hint={ALLOW_HINT()}>
          <AllowIpRows hub={props.hub} />
        </Section>
        <Section title={L("Privacy", "隐私")} hint={L("Server addresses, emails and IPs show as **** while this is off, so screenshots and screen sharing stay safe.", "关闭时，服务器地址、邮箱和 IP 都显示为 ****，截图或共享屏幕时不会泄露。")}>
          <SetRow first label={L("Show addresses and emails", "显示地址和邮箱")} trailing={<PrivateSwitch />} />
        </Section>
        <Section>
          <SetRow first label={L("Sign out", "退出登录")} tone="danger" onPress={() => void logout()} testID="logout" />
        </Section>
      </If>
    </Grouped>
  );
}

/** 通知 on a phone: this device, what is pushed, and the quiet hours. */
function PhoneNotify(props: { push: Push; settings: Settings }) {
  const push = props.push;
  const { view, save } = props.settings;
  const notify = notifyModel(push, view, save);
  return (
    <Grouped testID="phone-notify" settings={props.settings}>
      <Section title={L("This device", "本设备")} hint={L("When on, important messages are pushed to this device.", "开启后，重要消息会推送到这台设备。")}>
        <SetRow first label={push.info()?.device ?? L("This device", "本设备")} trailing={<Text testID="push-state" style={{ fontSize: 16, color: colors.muted }}>{notify.short()}</Text>} />
        <If
          when={push.info()?.subscribed}
          else={<SetRow label={L("Turn on notifications", "开启通知")} tone="accent" disabled={!push.canAsk() || push.busy()} onPress={push.enable} testID="push-enable" />}
        >
          <SetRow label={L("Send test notification", "发送测试通知")} tone="accent" disabled={push.busy()} onPress={push.test} testID="push-test" />
          <SetRow label={L("Turn off on this device", "关闭本设备通知")} tone="danger" onPress={push.disable} testID="push-disable" />
        </If>
      </Section>
      <If when={push.note()}>
        <Text testID="push-note" style={{ marginTop: -20, paddingHorizontal: 32, fontSize: 13, color: colors.danger }}>{push.note()}</Text>
      </If>
      <If when={push.needsHomeScreen()}>
        <Section title={L("Turn on notifications on iPhone", "在 iPhone 上开启通知")}>
          <View style={{ padding: 16 }}>
            <Steps steps={[L("In Safari, tap the Share button at the bottom", "在 Safari 里点底部的「分享」按钮"), L("Choose “Add to Home Screen”, then tap “Add”", "选「添加到主屏幕」，再点「添加」"), L("Open Noop from the Home Screen, sign in, and tap “Turn on notifications” here", "从主屏幕打开 Noop，登录后回到这里点「开启通知」")]} />
          </View>
        </Section>
      </If>
      <If when={push.info()?.permission === "denied" && !push.needsHomeScreen()}>
        <Text style={{ paddingHorizontal: 32, fontSize: 13, lineHeight: 18, color: colors.muted }}>{L(`${notify.state()}: allow Noop in the browser’s site settings (or System Settings → Notifications), then reload and turn it on.`, `${notify.state()}：在浏览器的网站设置（或系统设置 → 通知）里允许 Noop，然后刷新页面再开启。`)}</Text>
      </If>
      <If when={view()}>
        <Section title={L("What to push", "推送哪些")}>
          <Each of={NOTIFY_KINDS()}>
            {(k, i) => (
              <SetRow
                first={i() === 0}
                label={k()[1]}
                trailing={
                  <Switch
                    testID={`notify-${k()[0]}`}
                    label={k()[1]}
                    checked={notify.prefs().kinds[k()[0]]}
                    onChange={(on) => notify.setPrefs({ kinds: { ...notify.prefs().kinds, [k()[0]]: on } })}
                  />
                }
              />
            )}
          </Each>
        </Section>
        <Section title={L("Quiet hours", "免打扰时段")} hint={L(`Recorded but not pushed during these hours (time zone ${notify.prefs().tz}).`, `这段时间只记下，不推送（时区 ${notify.prefs().tz}）。`)}>
          <Choices
            label={L("Quiet hours", "免打扰时段")}
            choices={QUIET_PRESETS().map((q) => ({ id: quietKey(q.value), label: q.label, testID: `quiet-${quietKey(q.value)}` }))}
            selected={quietKey(notify.prefs().quiet_hours)}
            onPick={(id) => notify.setPrefs({ quiet_hours: QUIET_PRESETS().find((q) => quietKey(q.value) === id)!.value })}
          />
        </Section>
      </If>
    </Grouped>
  );
}

/** A member on a phone: its models and its autonomy. */
function PhoneMember(props: { id: string; settings: Settings }) {
  const { view, save } = props.settings;
  const agent = () => view()?.effective.agents.find((a) => a.id === props.id);
  return (
    <Grouped testID="phone-member" settings={props.settings}>
      <If when={agent()} else={<Text style={{ paddingHorizontal: 32, fontSize: 14, color: colors.faint }}>{L("No such member", "没有这个成员")}</Text>}>
        {(a) => (
          <>
            <Section title={L("Model", "模型")} hint={L("Which to use first; switches to the next on failure or when out of quota.", "先用哪个；失败或额度用尽时换下一个。")}>
              <Choices
                label={L("Model", "模型")}
                choices={view()!.options.clis.map((c) => ({ id: cliKey(c), label: cliLabel(c), testID: `cli-${props.id}-${cliKey(c)}` }))}
                selected={cliKey(a().clis)}
                onPick={(id) => save(patches.clis(props.id, view()!.options.clis.find((c) => cliKey(c) === id)!))}
              />
            </Section>
            <Section title={L("Autonomy", "自主程度")} hint={L("How big a decision needs your input first.", "多大的事需要先问你。")}>
              <Choices
                label={L("Autonomy", "自主程度")}
                choices={view()!.options.autonomy.map((l) => ({ id: l, label: autonomyLabel(l), testID: `autonomy-${props.id}-${l}` }))}
                selected={a().autonomy}
                onPick={(l) => save(patches.autonomy(props.id, l))}
              />
            </Section>
          </>
        )}
      </If>
    </Grouped>
  );
}

/** A routine on a phone: on or off, and how often. */
function PhoneRoutine(props: { name: string; settings: Settings }) {
  const { view, save } = props.settings;
  const routine = () => view()?.effective.routines.find((r) => r.name === props.name);
  return (
    <Grouped testID="phone-routine" settings={props.settings}>
      <If when={routine()} else={<Text style={{ paddingHorizontal: 32, fontSize: 14, color: colors.faint }}>{L("No such routine", "没有这个例行任务")}</Text>}>
        {(r) => (
          <>
            <Section hint={[r().desc, r().agent && L(`Run by ${r().agent}.`, `由 ${r().agent} 执行。`)].filter(Boolean).join("\n")}>
              <SetRow
                first
                label={L("Enabled", "启用")}
                trailing={<Switch testID={`routine-${props.name}`} label={L("Enabled", "启用")} checked={r().enabled} onChange={(on) => save(patches.routine(props.name, { enabled: on }))} />}
              />
            </Section>
            <Section title={L("Interval", "运行间隔")}>
              <Choices
                label={L("Interval", "运行间隔")}
                choices={intervalsWith(r().every).map((iv) => ({ id: iv, label: everyLabel(iv), testID: `every-${props.name}-${iv}` }))}
                selected={r().every}
                onPick={(iv) => save(patches.routine(props.name, { every: iv }))}
              />
            </Section>
          </>
        )}
      </If>
    </Grouped>
  );
}

// ---------------------------------------------------------------- the team's rules and memory (read-only)

/** 记忆: policies, the owner's memory, each agent's profile and memory, closed decisions. */
function RulesList(props: { hub: Hub; onOpen: (path: string) => void }) {
  const groups = signal<RuleGroup[] | null>(null);
  const error = signal("");
  /** Groups whose history is open; folded by default so the files in force are what the page shows. */
  const unfolded = signal<Set<string>>(new Set());
  const toggle = (key: string) => { const s = new Set(unfolded()); if (!s.delete(key)) s.add(key); unfolded.set(s); };
  void (async () => {
    const lists: Record<string, DataFile[]> = {};
    for (const pre of RULE_PREFIXES) {
      const r = await props.hub.api("GET", `/api/files/list?prefix=${encodeURIComponent(pre)}`);
      if (!r.ok) { error.set(r.status ? L(`Couldn’t load (${r.status})`, `读取失败（${r.status}）`) : L("Can’t reach the server", "连不上服务器")); return; }
      lists[pre] = (r.data.files as DataFile[] | undefined) ?? [];
    }
    groups.set(groupRules(lists));
  })();
  return (
    <Grouped testID="rules">
      <Text style={{ paddingHorizontal: 32, fontSize: 13, lineHeight: 18, color: colors.muted }}>{L("The rules and memory the team works by. Read-only; the team maintains them as it works.", "团队做事依据的规则和记忆。这里只读，内容由团队在工作中维护。")}</Text>
      <If when={groups()} else={<Text style={{ paddingHorizontal: 32, fontSize: 14, color: error() ? colors.danger : colors.faint }}>{error() || L("Loading…", "读取中…")}</Text>}>
        {(gs) => (
          <Each of={gs()} key={(g) => g.key}>
            {(g) => (
              <Section title={g().title} hint={g().hint} testID={`rules-${g().key}`}>
                <If when={g().items.length || g().older.length} else={<SetRow first label={L("Nothing yet", "暂无内容")} disabled />}>
                  <Each of={g().items} key={(it) => it.path}>
                    {(it, i) => (
                      <SetRow first={i() === 0} label={it().title} value={it().detail} chevron onPress={() => props.onOpen(it().path)} testID={`rule-${it().path}`} />
                    )}
                  </Each>
                  <If when={g().older.length}>
                    <SetRow
                      first={!g().items.length}
                      label={unfolded().has(g().key)
                        ? L("Hide history", "收起历史")
                        : g().key === "memory" ? L(`Archived (${g().older.length})`, `历史归档（${g().older.length}）`) : L(`${g().older.length} older`, `更早的 ${g().older.length} 项`)}
                      tone="accent"
                      onPress={() => toggle(g().key)}
                      testID={`rules-more-${g().key}`}
                    />
                    <If when={unfolded().has(g().key)}>
                      <Each of={g().older} key={(it) => it.path}>
                        {(it) => (
                          <SetRow label={it().title} value={it().detail} chevron onPress={() => props.onOpen(it().path)} testID={`rule-${it().path}`} />
                        )}
                      </Each>
                    </If>
                  </If>
                </If>
              </Section>
            )}
          </Each>
        )}
      </If>
    </Grouped>
  );
}

/** One rules or memory file, rendered as markdown. Read-only. */
function RuleDoc(props: { hub: Hub; path: string; wide: boolean }) {
  const text = signal<string | null>(null);
  const error = signal("");
  void props.hub.api("GET", `/api/files/read?path=${encodeURIComponent(props.path)}`).then((r) => {
    if (r.ok && typeof r.data.content === "string") text.set(stripFrontMatter(r.data.content));
    else error.set(r.status === 404 ? L("This file no longer exists.", "这个文件已经不在了。") : r.status ? L(`Couldn’t load (${r.status})`, `读取失败（${r.status}）`) : L("Can’t reach the server", "连不上服务器"));
  });
  return (
    <Scroll testID="rule-doc" style={{ flex: 1, backgroundColor: colors.background }} contentStyle={pageContent}>
      <View style={{ width: "100%", maxWidth: size.column, alignSelf: "center", gap: 12, paddingHorizontal: props.wide ? 32 : 16, paddingTop: 20, paddingBottom: Math.max(32, safeArea().bottom + 16) }}>
        <PageHeader style={{ marginBottom: 8 }}>
          <Text style={{ fontSize: 20, fontWeight: "600", color: colors.text }}>{props.path.split("/").pop()!.replace(/\.md$/, "")}</Text>
          <Text style={{ fontFamily: MONO, fontSize: 12.5, color: colors.faint }}>{props.path}</Text>
        </PageHeader>
        <If when={text() !== null} else={<Text style={{ fontSize: 14, color: error() ? colors.danger : colors.faint }}>{error() || L("Loading…", "读取中…")}</Text>}>
          <If when={(text() ?? "").trim()} else={<Text style={{ fontSize: 14, color: colors.faint }}>{L("(Empty file)", "（空文件）")}</Text>}>
            <Rich text={text() ?? ""} />
          </If>
        </If>
      </View>
    </Scroll>
  );
}

// ---------------------------------------------------------------- commands ("/" in the composer)

/** The commands a "/" draft matches, above the composer. While it shows, Up / Down (and Ctrl+P / Ctrl+N) move the
 * pick, Tab or Return runs it, Escape closes the list (clearing the "/"). */
/** Nex CommandPalette-style Liquid Glass slash command menu above the composer. */
function CommandList(props: {
  items: CommandItem[];
  selected: number;
  touch: boolean;
  onHover: (i: number) => void;
  onMove: (delta: number) => void;
  onRun: (c: CommandItem) => void;
  onClose: () => void;
  onManage: () => void;
}) {
  const run = () => { const c = props.items[props.selected]; if (c) props.onRun(c); };
  keymap.bind(
    { up: () => props.onMove(-1), down: () => props.onMove(1), "ctrl+p": () => props.onMove(-1), "ctrl+n": () => props.onMove(1), tab: run, escape: props.onClose },
    { when: "always", repeat: true },
  );
  return (
    <View
      testID="commands"
      role="menu"
      accessibilityLabel={L("Commands", "指令")}
      style={{
        width: "100%",
        maxWidth: 440,
        padding: 6,
        overflow: "hidden",
        ...toastGlassSurface(12),
      }}
    >
      <Each of={props.items} key={(c) => c.id}>
        {(c, i) => {
          const sel = () => i() === props.selected;
          return (
            <View
              testID={`command-${c().id}`}
              role="menuitem"
              accessibilityLabel={c().name}
              accessibilityState={{ selected: sel() }}
              onPress={() => props.onRun(c())}
              onMouseEnter={() => props.onHover(i())}
              hoverStyle={sel() ? undefined : { backgroundColor: colors.glassHover }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 9,
                height: props.touch ? 40 : 32,
                paddingHorizontal: 10,
                borderRadius: 8,
                borderCurve: "continuous",
                backgroundColor: sel() ? colors.info : "transparent",
                cursor: "default",
                transitionProperty: "background-color",
                transitionDuration: 100,
              }}
            >
              <Icon name={c().id.startsWith("builtin:") ? "refresh" : "terminal"} size={14} tint={sel() ? "#ffffff" : colors.muted} />
              <Text style={{ flexShrink: 0, maxWidth: 180, fontSize: 13, fontWeight: "600", color: sel() ? "#ffffff" : colors.text, numberOfLines: 1 }}>{`/${c().name}`}</Text>
              <Text style={{ flex: 1, minWidth: 0, fontSize: 12, color: sel() ? "rgba(255,255,255,0.82)" : colors.muted, numberOfLines: 1 }}>{c().detail}</Text>
              <If when={sel() && !props.touch}>
                <Text style={{ fontSize: 11.5, fontWeight: "600", color: "rgba(255,255,255,0.85)" }}>↵</Text>
              </If>
            </View>
          );
        }}
      </Each>
      <If when={!props.items.length}>
        <Text style={{ paddingHorizontal: 10, paddingVertical: 10, fontSize: 13, color: colors.muted }}>{L("No matching commands", "没有匹配的指令")}</Text>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, height: 30, paddingHorizontal: 10, marginTop: 4, borderTopWidth: 0.5, borderTopColor: cardEdge() }}>
        <If when={!props.touch}>
          <Text style={{ flex: 1, fontSize: 11.5, color: colors.faint }}>{L("↑↓ Select · ↵ Run · Esc Close", "↑↓ 选择 · ↵ 执行 · Esc 关闭")}</Text>
        </If>
        <View
          testID="manage-commands"
          role="button"
          onPress={props.onManage}
          hoverStyle={{ opacity: 0.8 }}
          style={{ marginLeft: props.touch ? 0 : undefined, flexDirection: "row", alignItems: "center", gap: 4, cursor: "default" }}
        >
          <Icon name="sliders" size={12} tint={colors.info} />
          <Text style={{ fontSize: 12, fontWeight: "500", color: colors.info }}>{L("Manage…", "管理指令…")}</Text>
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- keyboard help

const SHORTCUTS = (): [string, string][] => [
  ["Enter", L("Send", "发送")],
  ["Shift+Enter", L("New line", "换行")],
  [`${keymap.label("mod+enter")}`, L("Send (anytime)", "发送（任何时候）")],
  [`/  ·  ${keymap.label("mod+k")}`, L("Focus the message box", "聚焦输入框")],
  [`1 – 9  ·  ${keymap.label("alt+1")}…`, L("Pick an option on the current decision", "选择当前决策的选项")],
  [`J / K  ·  ${keymap.label("alt+j")} / ${keymap.label("alt+k")}`, L("Next / previous pending decision", "下一个 / 上一个待决策")],
  [`R  ·  ${keymap.label("alt+r")}`, L("Reply to the current decision (other instructions)", "回复当前决策（其他指示）")],
  [`G  ·  ${keymap.label("alt+g")}`, L("Back to bottom", "回到底部")],
  ["Esc", L("Cancel reply / leave the message box / close", "取消回复 / 离开输入框 / 关闭")],
  [keymap.label("shift+escape"), L("Maximize / restore report reader", "放大 / 还原阅读栏")],
  [keymap.label("mod+,"), L("Team settings", "团队设置")],
  [keymap.label("mod+shift+p"), "Pull Requests"],
  [keymap.label("mod+b"), L("Show / hide sidebar", "显示 / 隐藏侧栏")],
  [keymap.label("mod+shift+l"), L("Toggle light / dark", "切换浅色 / 深色")],
  ["?", L("All keyboard shortcuts", "快捷键一览")],
];

/** The keyboard shortcuts, in a `Dialog`: Escape, the backdrop and the close button close it. */
function HelpSheet(props: { open: boolean; onClose: () => void }) {
  dialogLayer(() => props.open, () => props.onClose());
  return (
    <Dialog
      testID="help"
      open={props.open}
      animation="fade"
      onOpenChange={({ open }) => !open && props.onClose()}
      backdropClass="bg-scrim"
      backdropTestID="help-backdrop"
      style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
    >
      <View
        accessibilityLabel={L("Keyboard shortcuts", "键盘快捷键")}
        style={{
          width: "100%",
          maxWidth: 520,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          overflow: "hidden",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 10, height: 56, borderBottomWidth: 0.5, borderBottomColor: surfaceEdge() }}>
          <Text style={{ flex: 1, fontSize: 17, fontWeight: "600", color: colors.text }}>{L("Keyboard shortcuts", "键盘快捷键")}</Text>
          <IconButton icon="close" label={L("Close", "关闭")} shortcut="Esc" onPress={props.onClose} />
        </View>
        <View style={{ paddingVertical: 8 }}>
          <Each of={SHORTCUTS()}>
            {(s) => (
              <View style={{ flexDirection: "row", alignItems: "center", minHeight: 38, paddingHorizontal: 20, gap: 12 }}>
                <Text style={{ flex: 1, fontSize: 15, color: colors.text }}>{s()[1]}</Text>
                <View style={{ flexDirection: "row", gap: 4 }}>
                  <Each of={s()[0].split("  ·  ")}>{(k) => <Kbd keys={k()} />}</Each>
                </View>
              </View>
            )}
          </Each>
        </View>
        <Text style={{ fontSize: 13, color: colors.faint, paddingHorizontal: 20, paddingBottom: 16 }}>{L("Single-key shortcuts work outside the message box; while typing, use the Alt (⌥) combinations.", "单键快捷键在输入框外生效；打字时用带 Alt（⌥）的组合键。")}</Text>
      </View>
    </Dialog>
  );
}

// ---------------------------------------------------------------- chat

/** The pages of the stack: the channel, what the sidebar opens, and settings with the pages it pushes on phones. */
type Route =
  | { name: "channel" }
  | { name: "team" }
  | { name: "task"; id: string }
  | { name: "host"; host: string }
  | { name: "notify" }
  | { name: "settings"; section: PhoneSection }
  | { name: "member"; id: string }
  | { name: "routine"; routine: string }
  | { name: "rules" }
  | { name: "tasks" }
  | { name: "prs" }
  | { name: "reports" }
  | { name: "doc"; path: string };
const CHANNEL: Route = { name: "channel" };

/**
 * The phone sidebar's sheet: Liquid Glass, as the macOS sidebar. iOS 26 takes the bare material (`menuGlass`); Android 12+
 * and earlier iOS a tinted blur; where nothing is drawn behind (Android before 12) it stays the opaque sidebar color.
 * Only the edge away from the screen's side is rounded.
 */
const drawerGlass = (): ViewStyle => ({
  ...(platform.os === "ios" ? menuGlass(colors.sidebar, corner.sheet) : glass(colors.sidebar, corner.sheet)),
  borderTopLeftRadius: 0,
  borderBottomLeftRadius: 0,
  borderWidth: 0,
  boxShadow: iosGlass ? "none" : "0 0 32px rgba(0,0,0,0.12)",
});

function Chat(props: { hub: Hub; openRef?: string | null; onConnection: () => void; onDisconnect: () => void; onTray?: (chat: TrayChat | null) => void; onMenu?: (chat: MenuChat | null) => void }) {
  const hub = props.hub;
  const settings = createSettings(hub);
  const push = createPush(hub, settings.toast.show);
  const reads = createMessageReads(hub);
  const channels = createChannels(hub, reads);
  const wide = isWide;
  const drawer = signal(false);
  const drawerDragging = signal(false);
  const drawerVisible = signal(false);
  let drawerHideTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(drawerHideTimer));
  const drawerX = createAnimatedValue(0);
  const drawerWidth = () => Math.min(size.sidebar + 16, windowSize().width * 0.86);
  const drawerTranslate = () => drawerX.interpolate({ inputRange: [0, drawerWidth()], outputRange: [0, drawerWidth()] });
  const animateDrawer = (open: boolean) => {
    if (reduceMotion()) drawerX.set(open ? drawerWidth() : 0);
    else drawerX.timing(open ? drawerWidth() : 0, { duration: 200, easing: "easeOut" });
  };
  effect(() => {
    if (wide()) return;
    const open = drawer();
    // Opening the sidebar is leaving the composer: hide the keyboard, as native apps do.
    if (open) Keyboard.dismiss();
    // A touch screen shows the sidebar as a sheet, which slides itself; the swipe that opened it starts over.
    if (touch) { if (!open) drawerX.set(0); return; }
    clearTimeout(drawerHideTimer);
    if (open) drawerVisible.set(true);
    else drawerHideTimer = setTimeout(() => drawerVisible.set(false), reduceMotion() ? 0 : 200);
    animateDrawer(open);
  });
  /** A swipe toward the edge on the phone sidebar's sheet closes it. */
  const sheetPanX = createAnimatedValue(0);
  const finishDrawerPan = (e: { cancelled: boolean; translation: { x: number } }) => {
    const wasOpen = untracked(drawer);
    const next = e.cancelled ? wasOpen : wasOpen ? e.translation.x > -45 : e.translation.x > 45;
    drawerDragging.set(false);
    if (next === wasOpen) animateDrawer(next);
    else drawer.set(next);
  };
  const sidebarOpen = signal(true);
  const setSidebarOpen = (open: boolean) => {
    if (open === untracked(sidebarOpen)) return;
    if (!reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(200, "easeInEaseOut"));
    sidebarOpen.set(open);
  };
  const help = signal(false);
  const resumeTab = reopenSettingsTab;
  reopenSettingsTab = null;
  if (resumeTab) settings.tab.set(resumeTab);
  const settingsOpen = signal(false);
  if (resumeTab && wide()) {
    // Let the previous hub's secondary NSWindow finish closing before reopening under the same window id.
    const t = setTimeout(() => settingsOpen.set(true), hasWindow ? 80 : 0);
    cleanup(() => clearTimeout(t));
  }
  const settingsWinRef = signal<WindowRef | null>(null);
  const settingsWinFocused = computed(() => settingsWinRef()?.state()?.focused ?? true);
  // Clamp secondary Settings window inside the display's visible bounds when opened
  effect(() => {
    if (!hasWindow || !settingsOpen()) return;
    const t = setTimeout(() => {
      const w = untracked(settingsWinRef);
      const st = w?.state();
      const area = st?.display?.visibleBounds;
      if (!w || !st || !area) return;
      const m = 12;
      const b = st.bounds;
      const width = Math.min(b.size.width, area.size.width - m * 2);
      const height = Math.min(b.size.height, area.size.height - m * 2);
      const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
      const x = clamp(b.origin.x, area.origin.x + m, area.origin.x + area.size.width - width - m);
      const y = clamp(b.origin.y, area.origin.y + m, area.origin.y + area.size.height - height - m);
      if (x !== b.origin.x || y !== b.origin.y || width !== b.size.width || height !== b.size.height) {
        w.setBounds({ origin: { x, y }, size: { width, height } });
      }
    }, 50);
    cleanup(() => clearTimeout(t));
  });
  dialogLayer(() => !hasWindow && settingsOpen() && wide(), () => settingsOpen.set(false));
  // The pages: the channel at the bottom, what the sidebar, a link or settings opened above it.
  const nav = createNavStack<Route>(resumeTab && !wide() ? [CHANNEL, { name: "team" }] : [CHANNEL]);
  const top = () => { const r = nav.routes(); return r[r.length - 1]; };
  // Any page change (settings, a task, back) takes the keyboard down with the input it served.
  let lastTop: Route | undefined;
  effect(() => { const t = top(); if (lastTop !== undefined && t !== lastTop) Keyboard.dismiss(); lastTop = t; });
  const onChannel = () => nav.routes().length === 1;
  /** The channel the conversation is narrowed to (a Slack-like topic), or null for the main chat. Same view, same composer. */
  const scope = signal<string | null>(null);
  effect(() => { const r = top(); readerAt.set(r.name === "task" ? `task:${r.id}` : r.name === "channel" ? `channel:${scope() ?? ""}` : r.name); });
  const scoped = () => { const slug = scope(); return slug ? channels.list().find((c) => c.slug === slug) : undefined; };
  // Analytics: the page's kind only; a channel's slug, a task id or a doc path never leaves the device.
  effect(() => {
    if (settingsOpen() && wide()) { chatScreen.set("/settings"); return; }
    const r = top();
    chatScreen.set(r.name === "channel" ? (scope() ? "/channel" : "/chat") : r.name === "team" ? "/settings" : r.name === "settings" ? `/settings/${r.section}` : `/${r.name}`);
  });
  cleanup(() => chatScreen.set(null));
  const openScope = (slug: string | null) => { drawer.set(false); nav.popToRoot(); scope.set(slug); };
  // a channel's history beyond what this device holds; what is said there arrives live like the main chat's
  const channelFeed = signal<HubEvent[]>([]);
  effect(() => {
    const slug = scope();
    scoped()?.last_activity;
    if (!slug) { channelFeed.set([]); return; }
    void hub.api("GET", `/api/channels/feed?slug=${encodeURIComponent(slug)}`).then((r) => {
      if (untracked(scope) === slug && r?.ok && Array.isArray(r.data.events)) channelFeed.set(r.data.events as HubEvent[]);
    }).catch(() => {});
  });
  /** Shows a page over the channel, in place of the one shown (the sidebar's pages are siblings). */
  const show = (...routes: Route[]) => { drawer.set(false); nav.setRoutes([CHANNEL, ...routes]); };
  const openHost = (h: string) => show({ name: "host", host: h });
  /** A task: from a machine's page it goes on top (back returns to the machine), else in place. */
  const openTask = (id: string) => {
    const t = untracked(top);
    if (t.name === "host" || t.name === "tasks" || t.name === "prs" || t.name === "reports" || (t.name === "channel" && untracked(scope))) { drawer.set(false); nav.push({ name: "task", id }); }
    else show({ name: "task", id });
  };
  taskLink = openTask;
  const repos = computed(() => { const m = new Map<string, string>(); for (const e of props.hub.events()) reposIn(`${e.text}\n${(e.options ?? []).join("\n")}`, m); return m; });
  knownRepos = repos;
  taskState = (id) => { const s = props.hub.status(); return [...(s?.active ?? []), ...(s?.recent ?? [])].find((t) => t.id === id)?.state ?? (s?.active?.some((t) => t.id === id) ? "active" : undefined); };
  /** A card being scrolled to (picked from the sidebar, a notification): entering the channel leaves the scroll to it. */
  let jumping: string | null = null;
  // Entering the channel (first load, back from a task or settings) shows the latest messages.
  effect(() => { if (onChannel() && !jumping) { atEnd.set(true); unseen.set(0); toEnd(); } });
  const draft = signal("");
  const replyTo = signal<string | null>(null);
  /** What the reply answers, for the chip ("Kai：nsh #812 主要修的是…"); none for a decision (its id says it). */
  const replyNote = signal<string | null>(null);
  const focused = signal(false);
  const inputHeight = signal(28);
  const outbox = signal<Outgoing[]>([]);
  const delivered = signal<Outgoing[]>([]);
  const atEnd = signal(true);
  /** The channel's head (name, goal, actions) has scrolled under the bar. */
  const headPassed = signal(false);
  const unseen = signal(0);
  const chosen = signal<string | null>(null);

  // The server can accept a message even when the POST response is lost (e.g. iOS
  // suspends the app). A streamed/replayed event is also a delivery receipt.
  effect(() => {
    const receipts = new Set(hub.events().filter((e) => e.kind === "owner").map((e) => e.client_id));
    const pending = untracked(outbox);
    const remaining = pending.filter((o) => !receipts.has(o.id));
    if (remaining.length !== pending.length) outbox.set(remaining);
  });

  /** The timeline: the hub's events and the messages on their way. */
  const shown = computed(() => {
    const slug = scope();
    const outgoing = outbox().filter((o) => (o.channel ?? null) === slug).map((o) => ({
      id: o.id, ts: o.ts, from: "owner", kind: "owner" as const, text: o.text, ref: o.ref ?? undefined, channel: o.channel,
      attachments: o.files.length ? o.files.map((f) => f.preview) : undefined,
    }));
    if (slug) {
      const ch = untracked(scoped);
      const refs = scoped()?.refs ?? ch?.items.filter((i) => i.kind !== "report").map((i) => i.id) ?? [];
      return merge(channelDigest(merge(channelFeed(), hub.events()), refs, slug, Infinity), outgoing);
    }
    return merge(hub.events().filter((e) => !e.thread && !e.channel && !(e.kind === "system" && e.text.startsWith("⚙️ 设置已更新"))), outgoing);
  });
  // one answer state for every view: the owner may answer a card in the main chat that a channel also shows
  const answered = computed(() => answeredIds(merge(hub.events(), shown())));
  // every view's pending replies, not just this one's: the sidebar lists cards from all channels
  const answeredAll = computed(() => answeredIds([...hub.events(), ...[...outbox(), ...delivered()].map((o) => ({ id: o.id, ts: o.ts, from: "owner", kind: "owner" as const, text: o.text, ref: o.ref ?? undefined }))]));
  /** The newest Markdown report in this conversation, and when its message was sent. */
  const latestDoc = computed((): (DocRef & { ts: string }) | null => {
    const list = shown();
    for (let i = list.length - 1; i >= 0; i--) {
      const path = [...(list[i].attachments ?? [])].reverse().find(isDoc);
      if (path) return { src: mediaUrl(hub.cfg.url, hub.cfg.token, path), name: attachmentName(path), ts: list[i].ts };
    }
    return null;
  });
  // a different hub or a sign-out starts with no reports kept from the last one
  cleanup(clearDocCache);
  const readerWide = signal(false);
  /** The width beside the navigation sidebar: the page's room. */
  const chatRoom = () => windowSize().width - (wide() && sidebarOpen() ? size.sidebar : 0);
  /**
   * macOS, wide: the chat floats as a pane of clear Liquid Glass inset from the window's edges, on the window's glass (the
   * sidebar material), with no fill of its own, a faint hairline rim drawing its edge, and no shadow (a shadow under a
   * see-through pane is a mask the window server redraws on every frame of a resize).
   */
  // The same card with the sidebar folded away, inset on its left too, so its bar and title do not move.
  const floating = () => desktopChrome && wide();
  /** A desktop window's header: the page bar shares one row with the window controls and the sidebar's header. */
  const macHead = () => desktopChrome && wide();
  // Windows draws its caption buttons a full title bar tall in the window's corner: on the floating card they move into
  // its header (a pane inset and its 1 pt rim in from the top and right), so their hover fill stays inside the card.
  if (platform.os === "windows" && hasWindow) {
    effect(() => {
      const inset = floating() ? sidebarInset + 1 : 0;
      currentWindow().set({ titleBar: { style: "hidden", height: size.bar, ...(inset ? { controlsOffset: { x: inset, y: inset } } : {}) } });
    });
  }
  const shownDoc = () => { const d = reading(); return d && d.at === readerAt() ? d : null; };
  dialogLayer(() => !!shownDoc(), () => reading.set(null));
  /** Every report the team attached to a message (main chat, channels and tasks), newest first, for the Reports page. */
  const allReports = computed(() => recentDocs(hub.events(), Date.now(), Infinity).map((d) => ({ src: mediaUrl(hub.cfg.url, hub.cfg.token, d.path), name: d.name, ts: d.ts })));
  const toggleReaderWide = () => { if (!reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(180, "easeInEaseOut")); readerWide.set(!untracked(readerWide)); };
  // Shift+Esc maximizes or restores the open reader dialog
  keymap.bind("shift+escape", () => { if (!touch && untracked(shownDoc)) toggleReaderWide(); }, { when: "always" });
  const readerPane = () => {
    const d = shownDoc();
    if (!d) return null;
    return <DocPane mode="dialog" doc={d} wide={!touch} expanded={readerWide()} onExpand={toggleReaderWide} onClose={() => reading.set(null)} />;
  };
  /** The messages on screen, as the list last reported them, and the view they were in. */
  const visibleMessages = signal<{ scope: string | null; events: HubEvent[] }>({ scope: null, events: [] });
  let readTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(readTimer));
  effect(() => {
    clearTimeout(readTimer);
    if (!reads.loaded() || lifecycle() !== "active") return;
    const route = top();
    if (onChannel()) {
      const slug = scope();
      // At the end the newest row is on screen: the whole view is read once it stayed there a moment (after the
      // entry's "new messages" divider is placed). The list reports its viewable rows by index only, so a channel
      // with as many rows as the view before reports nothing new; this doesn't wait for that report.
      if (atEnd()) {
        shown();
        readTimer = setTimeout(() => {
          if (untracked(atEnd) && untracked(onChannel) && untracked(scope) === slug && untracked(lifecycle) === "active") reads.read(untracked(shown) as HubEvent[]);
        }, 300);
        return;
      }
      // Reading is top-down: everything at or above the newest row on screen counts as read, so rows the
      // reader scrolled past don't pop back as unread later. Rows reported in another view say nothing about this one.
      const v = visibleMessages();
      const seen = v.scope === slug ? v.events : [];
      const newest = seen.reduce((ts, e) => (e.ts > ts ? e.ts : ts), "");
      reads.read(newest ? untracked(shown).filter((e) => e.ts <= newest) as HubEvent[] : seen);
    }
    else if (route.name === "task") { hub.events(); reads.ref(route.id); }
  });
  // "以下为新消息": above the first unread message when entering a view, from the one read record the
  // main chat and every channel share; fixed for the visit so reading on doesn't move it.
  const divider = signal<string | null | undefined>(undefined);
  let dividerScope: string | null | undefined;
  effect(() => {
    const slug = scope();
    if (!hub.loaded() || !reads.loaded()) return;
    if (slug && !scoped()) return;
    if (dividerScope === slug && untracked(divider) !== undefined) return;
    dividerScope = slug;
    divider.set(untracked(shown).find((e) => e.kind !== "owner" && !isRead(e, untracked(reads.state)))?.id ?? null);
  });
  // List diffs its items by identity: rebuilt rows would read as all replaced on every new message,
  // losing their measurements and the reader's place. Reuse each row while its event is the same.
  type TimelineRow = Row | { key: string; unread: true } | { key: string; more: number } | { key: string; head: string };
  /** The newest messages shown; older ones wait behind 「加载更早的消息」 so the list stays short. */
  const PAGE = 200;
  const limit = signal(PAGE);
  let built = new Map<string, TimelineRow>();
  let timelineWindow = createTimelineWindow(PAGE);
  const UNREAD: TimelineRow = { key: "unread", unread: true };
  const timeline = computed((): TimelineRow[] => {
    const d = divider();
    const next = new Map<string, TimelineRow>();
    const out: TimelineRow[] = [];
    const all = shown();
    const hidden = timelineWindow.update(all, hub.loaded(), limit(), untracked(atEnd) && untracked(onChannel));
    // a channel's head stays the first row, above any older history still to load, so its name, goal and actions are always at the top
    const slug = scope();
    if (slug) {
      const key = `head:${slug}`;
      const head = built.get(key) ?? { key, head: slug };
      next.set(key, head);
      out.push(head);
    }
    if (hidden) {
      const old = built.get("more");
      const more = old && "more" in old && old.more === hidden ? old : { key: "more", more: hidden };
      next.set("more", more);
      out.push(more);
    }
    for (const row of rows(hidden ? all.slice(hidden) : all)) {
      if ("event" in row && row.event.id === d) out.push(UNREAD);
      const old = built.get(row.key);
      const keep = old && ("event" in row ? "event" in old && old.event === row.event : "day" in old);
      const r = keep ? old : row;
      next.set(r.key, r);
      out.push(r);
    }
    built = next;
    return out;
  });
  const pending = computed(() => hub.events().filter((e) => isAsk(e) && !answered().has(e.ref!)));
  /** The badge and the tray count the hub's open cards, as the sidebar does (see badge.ts). */
  const waitingCount = computed(() => badgeCount(hub.status(), answered(), pending().length));
  /** The pending ask the keys act on: the one picked (J / K, the sidebar), else the newest. */
  const target = computed(() => {
    const p = pending();
    const c = chosen();
    return p.find((e) => e.ref === c)?.ref ?? p[p.length - 1]?.ref ?? null;
  });
  const proposalSelection = new Map<string, Signal<Set<string>>>();
  let scroller: ListRef | undefined;
  let composer: InputRef | undefined;

  let count = 0;
  const toEnd = (animated = false) => setTimeout(() => scroller?.scrollToEnd({ animated }), 40);
  // Switching between the main chat and a channel (or channel to channel) is entering too: start at the latest message.
  effect(() => { scope(); if (untracked(onChannel) && !jumping) { atEnd.set(true); unseen.set(0); toEnd(); } });
  // A channel's history arrives after the switch; land on its end unless the reader has scrolled up meanwhile.
  effect(() => { channelFeed(); if (untracked(atEnd) && !jumping) toEnd(); });
  // The list follows its end by itself (alignment="bottom"); scrolled further up than AT_END, it stays put and this counts what came below.
  const AT_END = 24;
  // Only others' messages count: the owner's own send is followed by the status above the composer, and its
  // local copy and the hub's echo would otherwise count twice.
  const incoming = () => shown().reduce((n, e) => n + (e.kind === "owner" ? 0 : 1), 0);
  effect(() => {
    const n = incoming();
    const grew = n > count;
    count = n;
    if (grew && !untracked(atEnd)) unseen.update((u) => u + 1);
  });
  /** What the floating composer covers at the bottom of the timeline. */
  const composerHeight = signal(0);
  const beamDuration = 1500;
  /** Messages sent from the composer; while one can still be recalled or is on its way, the light keeps circling. */
  const composerSent = new Set<string>();
  const sweeps = signal<number[]>([]);
  /** The shader's clock time the light has faded out by: far away while busy. */
  const sweepUntil = signal(1e6);
  let sweepId = 0;
  let sweepStart = 0;
  let sweepTimer: ReturnType<typeof setTimeout>;
  cleanup(() => clearTimeout(sweepTimer));
  // Keep every explicit timeline jump short, including off-screen decision cards.
  // Stage the target one viewport away, let recycled rows lay out, then use the
  // platform's smooth scroll for the final screen instead of traversing the history.
  let firstVisibleRow = -1;
  let lastVisibleRow = -1;
  let timelineHeight = 600;
  let jumpVersion = 0;
  const cancelJump = () => { jumpVersion++; };
  cleanup(cancelJump);
  function scrollTimeline(index: number, end = false) {
    const list = scroller;
    if (!list || index < 0) return;
    const version = ++jumpVersion;
    const animated = !reduceMotion();
    const finish = () => {
      if (version !== jumpVersion || scroller !== list) return;
      if (end) list.scrollToEnd({ animated });
      else list.scrollToIndex({ index, viewOffset: 24, animated });
    };
    // Out of sight (or unknown), never animate across the history: the glide is decoration with a fixed
    // duration, so stage the target one viewport away without animation, re-stage while row measuring
    // moves it, and only then glide the last screen.
    const far = firstVisibleRow < 0 || index < firstVisibleRow - 1 || index > lastVisibleRow + 1;
    if (!animated || !far) { finish(); return; }
    const direction = end || index > lastVisibleRow ? 1 : -1;
    const stage = () => list.scrollToIndex({
      index, viewPosition: end ? 1 : 0,
      viewOffset: (end ? 0 : 24) + direction * timelineHeight,
      animated: false,
    });
    let tries = 0;
    const settle = () => {
      if (version !== jumpVersion || scroller !== list) return;
      // Staged, the target sits about one viewport past the visible rows.
      const span = lastVisibleRow - firstVisibleRow + 1;
      const near = direction > 0 ? index - lastVisibleRow <= span + 2 : firstVisibleRow - index <= span + 2;
      if (near || ++tries >= 4) { finish(); return; }
      stage();
      requestAnimationFrame(() => requestAnimationFrame(settle));
    };
    stage();
    requestAnimationFrame(() => requestAnimationFrame(settle));
  }
  const jumpToEnd = () => {
    unseen.set(0);
    scrollTimeline(untracked(timeline).length - 1, true);
  };
  // another channel is another conversation: its own window, its own page of history, opened at its latest
  let windowScope: string | null = null;
  effect(() => {
    const slug = scope();
    if (slug === windowScope) return;
    windowScope = slug;
    timelineWindow = createTimelineWindow(PAGE);
    built = new Map();
    limit.set(PAGE);
    headPassed.set(false);
    atEnd.set(true); unseen.set(0); count = untracked(incoming); toEnd();
  });
  // Pages whose head has scrolled under the bar, which then carries a compact title instead; back at the head it unfolds.
  const taskFolds = signal<Record<string, Folded | null>>({});
  const taskActs = signal<Record<string, TaskActs | null>>({});
  const actsOf = (r: Route): TaskActs | null => (r.name === "task" ? taskActs()[r.id] ?? null : null);
  /** A task's Done and Cancel, as the bar's other small buttons. */
  const TaskActButtons = (p: { acts: TaskActs }) => (
    <If when={!p.acts.busy} else={<Text style={{ fontSize: 13, color: colors.muted, paddingHorizontal: 6 }}>{L("Working…", "处理中…")}</Text>}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: macHead() ? 4 : 6 }}>
        <IconButton testID="finish-task" size={macHead() ? "sm" : undefined} label={L("Done", "完成")} icon="check" onPress={() => p.acts.finish()} />
        <IconButton testID="cancel-task" size={macHead() ? "sm" : undefined} label={L("Cancel task", "取消任务")} icon="close" onPress={() => p.acts.cancel()} />
      </View>
    </If>
  );
  const folded = (r: Route): Folded | null => {
    if (r.name === "task") return taskFolds()[r.id] ?? null;
    if (r !== CHANNEL || !headPassed() || !scope()) return null;
    const c = scoped();
    return { title: `# ${c?.name ?? scope()}`, detail: c?.goal ?? "", reveal: () => scrollTimeline(0) };
  };

  const reply = (ref: string, note?: string) => {
    replyNote.set(note ?? null);
    replyTo.set(ref);
    if (!untracked(onChannel)) nav.popToRoot();
    composer?.focus();
  };

  // A message reads as sent at once but leaves a few seconds later, so 撤回 (or Mod+Z) can still take it back.
  const UNDO_MS = 5000;
  const holds = new Map<string, ReturnType<typeof setTimeout>>();
  /** The message the floating send status is about, sent while the reader was up in the history. Like its bubble, it reads
   *  as sent at once: the hold before delivery is ours (it keeps Undo open), so waiting for the hub would look like lag. */
  const statusId = signal<string | null>(null);
  let statusTimer: ReturnType<typeof setTimeout>;
  cleanup(() => clearTimeout(statusTimer));
  const sendStatus = computed((): SendState | null => {
    const id = statusId();
    if (!id) return null;
    return outbox().some((x) => x.id === id && x.state === "failed") ? "failed" : "sent";
  });
  effect(() => {
    const id = statusId();
    if (sendStatus()) {
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { if (untracked(statusId) === id) statusId.set(null); }, SEND_STATUS_MS);
    }
  });
  // Back at the end, the message itself is in sight.
  effect(() => { if (atEnd()) untracked(() => statusId.set(null)); });
  function send(text: string, ref: string | null, id = `local:${crypto.randomUUID()}`, files: Attachment[] = [], silent = false) {
    const ts = sentAt(untracked(shown));
    const channel = untracked(scope) ?? undefined;
    outbox.update((o) => [...o.filter((x) => x.id !== id), { id, ts, text, ref, files, state: "held", channel }]);
    // answering a card is a quiet act: the reader stays where the card is. Reading further up, the
    // reader stays too, and a status above the composer says at once that the message is in the timeline.
    if (!silent) {
      // The list follows its end in the same frame; no glide on top, which would hold the message back.
      if (untracked(atEnd)) { cancelJump(); unseen.set(0); toEnd(); }
      else { clearTimeout(statusTimer); statusId.set(id); }
    }
    holds.set(id, setTimeout(() => { holds.delete(id); void deliver(id); }, UNDO_MS));
  }
  function deliverHeld() {
    return [...holds].map(([id, hold]) => {
      clearTimeout(hold);
      holds.delete(id);
      return deliver(id);
    });
  }
  // Leaving the app must not strand a message that already looks sent.
  effect(() => {
    if (lifecycle() !== "active") deliverHeld();
  });
  // An update restarts the app: what looks sent leaves first, and what is being typed comes back.
  async function restartToUpdate() {
    await Promise.allSettled(deliverHeld());
    if (draft()) await Storage.setItem(KEYS.draft, draft());
    await updates.install();
    await Storage.removeItem(KEYS.draft); // the install failed: this run still holds the draft
  }
  Storage.getItem(KEYS.draft).then((v) => {
    if (!v) return;
    if (!untracked(draft)) draft.set(v);
    void Storage.removeItem(KEYS.draft);
  });
  function undo(id?: string) {
    const o = id ? outbox().find((x) => x.id === id) : [...outbox()].reverse().find((x) => x.state === "held");
    if (!o || !holds.has(o.id)) return false;
    if (untracked(statusId) === o.id) statusId.set(null);
    clearTimeout(holds.get(o.id));
    holds.delete(o.id);
    outbox.update((list) => list.filter((x) => x.id !== o.id));
    if (!/^[DLP]-[A-Z]?\d{4} \S+$/.test(o.text) || o.ref || o.files.length) {
      draft.set(o.text);
      replyNote.set(null);
      replyTo.set(o.ref);
      attachments.update((a) => [...o.files, ...a]);
      composer?.focus();
    }
    return true;
  }
  async function deliver(id: string) {
    const o = outbox().find((x) => x.id === id);
    if (!o || o.state === "sending") return;
    const { text, ref, files, channel } = o;
    if (o.state === "failed" && untracked(statusId) === id) statusId.set(null); // retried: nothing to say until it is known
    outbox.update((l) => l.map((x) => (x.id === id ? { ...x, state: "sending" } : x)));
    try {
      markSent(await hub.send(text, ref, files, false, id, channel));
      delivered.update((d) => [...d.slice(-50), o]); // until the hub's own event arrives
      outbox.update((o) => o.filter((x) => x.id !== id));
    } catch {
      outbox.update((o) => o.map((x) => (x.id === id ? { ...x, state: "failed" } : x)));
      // its bubble says so too, but the reader up in the history cannot see it
      if (!untracked(atEnd) && untracked(outbox).some((x) => x.id === id) && (channel ?? null) === untracked(scope)) statusId.set(id);
    }
  }
  // Commands: a draft of "/<query>" lists the built-in and saved commands; Return runs the first one.
  const slash = () => slashQuery(draft());
  const commands = () => { const q = slash(); return q == null ? [] : commandItems(settings.view(), q).slice(0, 8); };
  /** The command Return runs: Up and Down move it, a new query starts it over at the first. */
  const cmdSel = signal(0);
  effect(() => { slash(); cmdSel.set(0); });
  const pickedCommand = () => commands()[Math.min(cmdSel(), commands().length - 1)];
  effect(() => { if (slash() != null && !untracked(settings.view)) settings.load(); });
  function runCommand(c: CommandItem) {
    draft.set("");
    inputHeight.set(28);
    if (c.action === "update-fleet") void updateAllMachines(hub);
    else if (c.text) void send(c.text, null);
  }

  function submit() {
    if (speech() !== "off") stopDictation(true);
    if (slash() != null && commands().length && !attachments().length) return runCommand(pickedCommand()!);
    const v = draft().trim();
    const files = attachments();
    if (!v && !files.length) return;
    // A bare choice ("1", "B", "1,3", "全部") answers the decision the keyboard is on, never becomes a new task.
    const r = replyTo() ?? (!files.length && /^([1-9](\s*[,，]\s*[1-9])*|[A-Za-z]|全部|都不要)$/.test(v) ? target() : null);
    draft.set("");
    replyTo.set(null);
    attachments.set([]);
    viewing.set(null);
    attachNote.set(null);
    inputHeight.set(28);
    const id = `local:${crypto.randomUUID()}`;
    composerSent.add(id);
    send(v, r, id, files);
  }

  // Images the owner attaches: pasted, dropped on the window, or picked.
  const { list: attachments, note: attachNote, attach, unattach: dropAttachment, attachUris, paste } = createAttachments();
  /** The attached images (pasted text files are not paged through as images). */
  const imageAttachments = () => attachments().filter((a) => a.type !== "text/markdown");
  /** The thumbnail whose full-size view is open; it pages through every attached image. */
  const viewing = signal<string | null>(null);
  const viewingIndex = () => Math.max(0, imageAttachments().findIndex((a) => a.id === viewing()));
  // A file drag over the window: null when none, else the offered files (empty until the shell reports them).
  const dropping = signal<string[] | null>(null);
  function unattach(id: string) {
    if (viewing() === id) viewing.set(null);
    dropAttachment(id);
  }
  async function pickImages() {
    try {
      const picked = await Picker.pickImages({ multiple: true, limit: 10 });
      for (const p of picked) attach(p.file, p.file.name, true);
    } catch {
      attachNote.set(L("Can’t pick images on this device", "这台设备上不能选择图片"));
    }
    composer?.focus();
  }
  // Dictation (语音输入): nsh-extra's Speech, which uses the system recognizer in the native apps and
  // the browser's speech recognition on the web. Its words land in the composer where the caret was
  // (or at the end), live as they are heard; nothing is sent. Where it is unavailable, there is no button.
  const canDictate = signal(false);
  const speech = signal<"off" | "on" | "stopping">("off");
  /** The light circles the composer as long as something is under way: dictation, or a sent message not yet delivered. */
  const busy = computed(() => {
    if (speech() === "on") return true;
    const here = scope() ?? null;
    return outbox().some((o) => composerSent.has(o.id) && (o.state === "held" || o.state === "sending") && (o.channel ?? null) === here);
  });
  effect(() => {
    const on = busy() && !reduceMotion();
    untracked(() => {
      const lit = sweeps().length > 0;
      if (on) {
        clearTimeout(sweepTimer);
        sweepUntil.set(1e6);
        if (!lit) { sweepStart = Date.now(); sweeps.set([++sweepId]); }
        return;
      }
      if (!lit || sweepUntil() < 1e6) return;
      for (const id of composerSent) if (!outbox().some((o) => o.id === id && (o.state === "held" || o.state === "sending"))) composerSent.delete(id);
      // Finish fading from where the light is now, and never cut short its first lap.
      const now = (Date.now() - sweepStart) / 1000;
      const until = Math.max(now + 0.18 * beamDuration / 1000, beamDuration / 1000);
      sweepUntil.set(until);
      sweepTimer = setTimeout(() => sweeps.set([]), (until - now) * 1000);
    });
  });
  let session: SpeechSession | null = null;
  void Speech.available()
    .catch(() => false)
    .then((ok) => canDictate.set(ok));
  let caret: { start: number; end: number } | null = null;
  let before = "";
  let after = "";
  let dictated = ""; // the draft as dictation last left it: anything else is the owner typing
  /** The recognizer's language: the device's Chinese, else Mandarin (the team is written to in Chinese). */
  const speechLang = () => {
    const l = String(locale() ?? "");
    return /^zh\b/i.test(l) ? l : "zh-CN";
  };
  const speechError = (e: string) =>
    e === "not-allowed" || e === "service-not-allowed" ? (platform.os === "web" ? L("No microphone permission. Allow the microphone in your browser settings.", "没有麦克风权限，请在浏览器设置里允许使用麦克风") : L("No microphone or speech recognition permission. Allow it in System Settings.", "没有麦克风或语音识别权限，请在系统设置里允许"))
      : e === "no-speech" ? L("Didn’t hear anything", "没有听到声音")
      : e === "audio-capture" ? L("No microphone found", "找不到麦克风")
      : e === "network" ? L("Speech recognition needs a network connection", "语音识别需要联网")
      : e === "language-not-supported" ? L("This device doesn’t support Chinese speech recognition", "这台设备不支持中文语音识别")
      : e === "unavailable" ? L("Voice input isn’t available on this device", "这台设备不能语音输入")
      : L("Voice input failed", "语音输入出错了");
  /** The whole transcript so far (final and still-being-heard words). */
  const heard = (text: string) => {
    if (untracked(speech) === "off") return;
    const words = text.trim();
    // a space between Latin words, none in Chinese
    const gap = /[A-Za-z0-9.,!?;:]$/.test(before) && /^[A-Za-z0-9]/.test(words) ? " " : "";
    const head = before + gap + words;
    dictated = head + after;
    draft.set(dictated);
    composer?.setSelection(head.length, head.length);
  };
  const ended = (error?: string | null) => {
    if (untracked(speech) === "off") return;
    speech.set("off");
    if (error) attachNote.set(speechError(error));
  };
  function startDictation() {
    const v = draft();
    const start = Math.min(caret?.start ?? v.length, v.length);
    const end = Math.min(Math.max(caret?.end ?? v.length, start), v.length);
    before = v.slice(0, start);
    after = v.slice(end);
    dictated = v;
    attachNote.set(null);
    speech.set("on");
    try {
      const s = Speech.start({ lang: speechLang() });
      session = s;
      s.on("result", (r) => session === s && heard(r.text));
      s.on("end", (e) => {
        if (session !== s) return;
        session = null;
        ended(e.error);
      });
    } catch {
      session = null;
      speech.set("off");
      attachNote.set(L("Couldn’t start voice input", "无法开始语音输入"));
    }
  }
  /** Stop listening: the words still being heard arrive first, unless `drop` (the draft was sent or edited). */
  function stopDictation(drop = false) {
    if (drop) {
      speech.set("off");
      if (session) { const s = session; session = null; s.abort(); }
    } else {
      speech.set("stopping");
      session?.stop();
    }
  }
  /** The mic / stop button: start, stop (keeping the words), and if the recognizer hangs while finishing, a second press ends it. */
  const toggleDictation = () => (speech() === "off" ? startDictation() : stopDictation(speech() === "stopping"));
  cleanup(() => {
    if (untracked(speech) !== "off") stopDictation(true);
  });

  const canSend = () => !!draft().trim() || attachments().length > 0;
  const compactComposer = () => !focused() && !draft() && !attachments().length && !replyTo() && speech() === "off";
  const answer = (ref: string, c: string) => {
    clearNotification(ref);
    return send(`${ref} ${c}`, null, undefined, [], true);
  };

  function pick(ref: string) {
    drawer.set(false);
    // set before the channel comes back: entering it would otherwise scroll to the latest messages, over this card
    jumping = ref;
    atEnd.set(false);
    const back = !untracked(onChannel);
    nav.popToRoot();
    if (untracked(scope) && !untracked(shown).some((e) => e.ref === ref)) scope.set(null);
    chosen.set(ref);
    clearNotification(ref);
    // back from another page the channel lays out first
    setTimeout(() => toCard(ref, 4), back ? 120 : 0);
  }
  /** Virtualized cards can be off screen; locate the row by identity instead of measuring a view. */
  function toCard(ref: string, tries: number) {
    const at = shown().findIndex((e) => e.ref === ref && isAsk(e));
    if (at >= 0 && shown().length - at > untracked(limit)) limit.set(shown().length - at); // older than the page: show it
    const index = timeline().findIndex((row) => "event" in row && row.event.ref === ref && isAsk(row.event));
    if (index >= 0 && scroller) {
      scrollTimeline(index);
      if (jumping === ref) jumping = null;
    } else if (tries > 0 && !scroller) {
      setTimeout(() => toCard(ref, tries - 1), 80);
    } else {
      if (jumping === ref) jumping = null;
      if (pending().some((e) => e.ref === ref)) reply(ref);
    }
  }

  // Opened from a notification (`?ref=`), or one clicked while the app is open: show that event.
  let openRef = props.openRef ?? null;
  effect(() => {
    const loaded = hub.loaded();
    if (!openRef || !loaded) return;
    const ref = openRef;
    openRef = null;
    setTimeout(() => pick(ref), 300);
  });
  if (host.available()) {
    host.on("open", (p) => {
      const ref = (p as { ref?: string | null } | null)?.ref;
      if (ref) setTimeout(() => pick(ref), 50);
    });
  }
  // The app's badge and the page's title count the decisions waiting. iOS needs the permission, so it follows that too.
  effect(() => {
    const n = waitingCount();
    push.info();
    if (hub.loaded()) setBadge(n);
  });
  if (systemNotifications()) {
    // A press can start the app; before the timeline loads the effect above opens it.
    cleanup(Notifications.on("press", ({ id }) => {
      if (id.startsWith("noop:")) return;
      if (untracked(hub.loaded)) setTimeout(() => pick(id), 50);
      else openRef = id;
    }));
    // Back in the app: the owner may have changed the permission in the system's settings.
    effect(() => {
      if (lifecycle() === "active") void push.refresh();
    });
    // While the app is not in front, what would reach a browser as Web Push shows as a system notification.
    let latest: string | null = null;
    effect(() => {
      const evs = hub.events();
      if (!hub.loaded()) return;
      const last = evs[evs.length - 1]?.ts ?? "";
      if (latest === null) {
        latest = last;
        return;
      }
      const since: string = latest;
      const fresh = evs.filter((e) => e.ts > since);
      if (!fresh.length) return;
      latest = last;
      if (untracked(lifecycle) === "active" || !untracked(push.info)?.subscribed) return;
      void hub.api("GET", "/api/settings").then((r) => {
        const prefs = (r.data.current as { notify_prefs?: NotifyRules } | undefined)?.notify_prefs ?? {};
        // Waking from sleep can bring many: the latest few say enough, the badge counts the rest.
        for (const e of fresh.slice(-5)) {
          const note = notificationFor(e, { ...prefs, lang: lang() });
          if (!note) continue;
          const id = e.ref ?? `noop:${e.kind}`;
          showing.add(id);
          void Notifications.show({ id, ...note, silent: true }); // Noop is quiet: the notification alone, no sound
        }
      });
    });
    // Answered, here or on another device: the notification has done its job.
    effect(() => {
      const done = answered();
      for (const id of [...showing]) if (done.has(id)) closeNotification(id);
    });
  }
  // A new decision while the app is open: a quiet toast and a short vibration.
  const toast = signal<{ ref: string; text: string } | null>(null);
  let known: Set<string> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(toastTimer));
  effect(() => {
    const asks = pending();
    if (!hub.loaded()) return;
    if (!known) {
      known = new Set(asks.map((e) => e.ref!));
      return;
    }
    const fresh = asks.filter((e) => !known!.has(e.ref!));
    for (const e of asks) known.add(e.ref!);
    if (!fresh.length) return;
    const e = fresh[fresh.length - 1];
    toast.set({ ref: e.ref!, text: e.text.split("\n")[0].replace(/[*`]/g, "").slice(0, 80) });
    hostCall("vibrate");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.set(null), 6000);
  });
  /** J / K: the next or the previous pending ask, scrolled into view. */
  function step(by: number) {
    const p = pending();
    if (!p.length) return;
    const at = p.findIndex((e) => e.ref === target());
    const next = p[Math.max(0, Math.min(p.length - 1, (at < 0 ? p.length - 1 : at) + by))];
    pick(next.ref!);
  }
  function choose(n: number) {
    const ref = target();
    const e = pending().find((x) => x.ref === ref);
    if (!e || !onChannel()) return;
    const c = choicesOf(e)[n];
    if (c) answer(e.ref!, c);
  }
  /** 记忆: from the account menu in place; from settings on top (back returns to settings). */
  const openRules = (fromSettings = false) => {
    if (fromSettings) { drawer.set(false); nav.push({ name: "rules" }); }
    else show({ name: "rules" });
  };
  const openTeam = () => {
    if (wide()) {
      drawer.set(false);
      if (hasWindow) {
        if (untracked(settingsOpen)) Window.get("settings")?.focus();
        else settingsOpen.set(true);
      } else {
        settingsOpen.set(!untracked(settingsOpen));
      }
    } else if (untracked(top).name === "team") {
      drawer.set(false);
      nav.popToRoot();
    } else {
      show({ name: "team" });
    }
  };
  // The tray menu counts the decisions waiting and opens the one the keys act on, or the team settings.
  effect(() => props.onTray?.({ pending: waitingCount(), review: () => { const ref = untracked(target); if (ref) pick(ref); }, settings: openTeam }));
  cleanup(() => props.onTray?.(null));
  // The application menu runs the same commands as the keys below (and names their keystrokes).
  effect(() => props.onMenu?.({
    sidebar: sidebarOpen(),
    pending: waitingCount(),
    settings: openTeam,
    toggleSidebar: () => setSidebarOpen(!untracked(sidebarOpen)),
    channel: () => openScope(null),
    tasks: () => show({ name: "tasks" }),
    memory: () => openRules(),
    next: () => step(1),
    previous: () => step(-1),
    reply: () => { const ref = untracked(target); if (ref) reply(ref); },
    bottom: jumpToEnd,
    compose: () => composer?.focus(),
    shortcuts: () => help.set(true),
  }));
  cleanup(() => props.onMenu?.(null));

  // Shortcuts. Single keys never fire while typing (`notEditing`).
  keymap.bind("mod+enter", submit, { when: "always" });
  keymap.bind("mod+k", () => composer?.focus(), { when: "always" });
  // Mod+Z recalls a held message only while the draft is empty and one is held; otherwise the key stays with the
  // composer, whose own undo / redo must keep working.
  effect(() => {
    if (draft() || !outbox().some((o) => o.state === "held")) return;
    const off = keymap.bind("mod+z", () => { undo(); }, { when: "always" });
    cleanup(off);
  });
  keymap.bind("mod+,", openTeam, { when: "always" });
  keymap.bind("mod+b", () => setSidebarOpen(!untracked(sidebarOpen)), { when: "always" });
  keymap.bind("mod+shift+p", () => show({ name: "prs" }), { when: "always" });
  keymap.bind("mod+shift+l", toggleTheme, { when: "always" });
  keymap.bind(
    {
      "/": () => composer?.focus(),
      "shift+/": () => help.set(!untracked(help)),
      j: () => step(1),
      k: () => step(-1),
      r: () => target() && reply(target()!),
      g: jumpToEnd,
      "shift+g": jumpToEnd,
      ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [String(i + 1), () => choose(i)])),
    },
    { when: "notEditing" },
  );
  // The same moves with Alt work while typing, so the cursor never has to leave the composer.
  keymap.bind(
    {
      "alt+j": () => step(1),
      "alt+k": () => step(-1),
      "alt+r": () => target() && reply(target()!),
      "alt+g": jumpToEnd,
      ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`alt+${i + 1}`, () => choose(i)])),
    },
    { when: "always" },
  );
  // Escape is NSH's: it closes the newest menu, alert or dialog, else leaves the focused field, else goes back a page. A
  // binding takes the key from all of them, so it exists only while there is something NSH does not do by itself. The command
  // list has its own. Touch devices with a hardware keyboard do not leave a field or a page by themselves.
  const cancel = (): (() => void) | undefined => {
    const top = layers().at(-1);
    if (top) return top.appCloses ? top.close : undefined;
    if (slash() != null) return undefined;
    if (drawer()) return () => drawer.set(false);
    if (replyTo()) return () => replyTo.set(null);
    if (touch && focused()) return () => composer?.blur();
    if (touch && nav.routes().length > 1) return () => nav.pop();
  };
  effect(() => {
    const run = cancel();
    if (run) cleanup(keymap.bind("escape", run, { when: "always" }));
  });

  const sidebar = (inDrawer: boolean) => (
    <Sidebar
      answered={answeredAll}
      onRestart={() => void restartToUpdate()}
      hub={hub}
      target={target}
      onPick={pick}
      onIgnore={(ref) => void answer(ref, IGNORE)}
      task={() => { const t = top(); return t.name === "task" ? t.id : null; }}
      onTask={openTask}
      machine={() => { const t = top(); return t.name === "host" ? t.host : null; }}
      onMachine={openHost}
      onSettings={openTeam}
      onRules={() => openRules()}
      prs={() => top().name === "prs"}
      onPrs={() => show({ name: "prs" })}
      tasks={() => top().name === "tasks"}
      onTasks={() => show({ name: "tasks" })}
      reports={() => top().name === "reports"}
      onReports={() => show({ name: "reports" })}
      channels={channels}
      channel={() => (onChannel() ? scope() : null)}
      onChannel={(slug) => openScope(slug)}
      onHelp={() => help.set(true)}
      onClose={inDrawer ? () => drawer.set(false) : undefined}
      chrome={!inDrawer}
      onCollapse={inDrawer ? undefined : () => setSidebarOpen(false)}
      home={() => onChannel() && !scope()}
      unread={() => reads.main().length}
      onReadAll={reads.all}
      onHome={() => openScope(null)}
    />
  );
  // Only a touchscreen swipes the sidebar in: a pan handler takes every mouse press on the web,
  // so dragging over a message would select nothing.
  const swipeDrawer = () => touch && !wide() && !drawer();
  /** The channel: the timeline and the composer. */
  const channelPage = () => (
    <View style={{ flex: 1, flexDirection: "row", minWidth: 0 }}>
      <View testID="channel-swipe" pan={swipeDrawer() ? { x: drawerX } : undefined}
        onPanStart={swipeDrawer() ? () => { Keyboard.dismiss(); drawerDragging.set(true); } : undefined}
        onPanEnd={swipeDrawer() ? finishDrawerPan : undefined}
        style={{ flex: 1, backgroundColor: floating() ? "transparent" : colors.background, paddingBottom: keyboardFrame().height }}>
          <View
            testID="composer-area"
            style={{ flex: 1 }}
          >
            <List
              testID="timeline"
              each={timeline()}
              fadingEdgeLength={{ start: 16, end: 20 }}
              viewabilityConfig={{ minimumViewTime: 300 }}
              onViewableItemsChange={({ viewableItems }) => {
                firstVisibleRow = viewableItems.reduce((m, t) => Math.min(m, t.index ?? Infinity), Infinity);
                lastVisibleRow = viewableItems.reduce((m, t) => Math.max(m, t.index ?? -1), -1);
                visibleMessages.set({ scope: untracked(scope), events: viewableItems.flatMap((t) => "event" in t.item ? [t.item.event] : []) });
              }}
              alignment="bottom"
              maintainVisibleContentPosition={{ autoscrollToBottomThreshold: AT_END }}
              estimatedItemSize={120}
              contentStyle={{ paddingTop: wide() ? 24 : 12, paddingBottom: composerHeight() + 16 }}
              keyExtractor={(row) => row.key}
              ref={(r) => { scroller = r; }}
              onLayout={({ bounds }) => { timelineHeight = Math.max(1, bounds.size.height); }}
              onTouchStartCapture={() => {
                cancelJump();
                if ((platform.os === "ios" || platform.os === "macos") && focused()) composer?.blur();
              }}
              style={{ flex: 1 }}
              scrollEventThrottle={100}
              keyboardShouldPersistTaps="handled"
              onScroll={(ev) => {
                const end = ev.contentSize.height - ev.offset.y - ev.size.height <= AT_END;
                if (end !== untracked(atEnd)) atEnd.set(end);
                if (end) unseen.set(0);
                const passed = ev.offset.y > (wide() ? 24 : 12) + CHANNEL_HEAD;
                if (passed !== untracked(headPassed)) headPassed.set(passed);
              }}
              empty={() => <View style={{ width: "100%", maxWidth: size.column + gutter() * 2, alignSelf: "center", paddingHorizontal: gutter(), paddingTop: wide() ? 24 : 12, paddingBottom: composerHeight() + 16 }}>
                <If when={!hub.loaded()}>
                  <View style={{ alignItems: "center", paddingTop: 120, gap: 14 }}>
                    <Spinner size={22} tint={colors.muted} />
                    <Text style={{ fontSize: 15, color: colors.muted }}>{L("Loading channel…", "正在载入频道…")}</Text>
                  </View>
                </If>
                <If when={hub.loaded() && shown().length === 0}>
                  <View style={{ alignItems: "center", paddingTop: wide() ? 120 : 64, paddingBottom: 32, gap: 12 }}>
                    <Mark size={44} />
                    <Text style={{ fontSize: 30, fontWeight: "600", color: colors.text, letterSpacing: -0.4 }}>{greeting()}</Text>
                    <Text style={{ fontSize: 16, lineHeight: 24, color: colors.muted, textAlign: "center" }}>{L("The team works in the background. Decisions that need you appear here.", "团队在后台运转。需要你拍板的事会出现在这里。")}</Text>
                    <If when={!touch}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 }}>
                        <Kbd keys="/" />
                        <Text style={{ fontSize: 14, color: colors.faint }}>{L("Start typing", "开始输入")}</Text>
                        <View style={{ width: 12 }} />
                        <Kbd keys="?" />
                        <Text style={{ fontSize: 14, color: colors.faint }}>{L("All shortcuts", "全部快捷键")}</Text>
                      </View>
                    </If>
                  </View>
                </If>
              </View>}
            >
              {(item) => (
                <View style={{ width: "100%", maxWidth: size.column + gutter() * 2, alignSelf: "center", paddingHorizontal: gutter() }}>
                <Each of={[item()]} key={(r) => r.key}>
                  {(r) => {
                    const row = r();
                    if ("head" in row) {
                      return (
                        <View>
                          <ChannelHeader channels={channels} slug={row.head} />
                          <If when={shown().length === 0}>
                            <View testID="channel-empty" style={{ gap: 6, paddingVertical: 16 }}>
                              <Text style={{ fontSize: 16, fontWeight: "600", color: colors.text }}>{L(`This is the start of #${scoped()?.name ?? row.head}`, `这里是 #${scoped()?.name ?? row.head} 的开始`)}</Text>
                              <Text style={{ fontSize: 14, lineHeight: 21, color: colors.muted }}>{L("Results and decisions for this topic land here. What you say here stays here, out of the main chat.", "这个话题的结果和决策会出现在这里。在这里说的话只留在这里，不进主会话。")}</Text>
                            </View>
                          </If>
                        </View>
                      );
                    }
                    if ("more" in row) {
                      return (
                        <View style={{ alignItems: "center", marginTop: 16, marginBottom: 4 }}>
                          <Button testID="timeline-more" label={L(`Load earlier messages (${row.more})`, `加载更早的消息（还有 ${row.more} 条）`)} variant="secondary" onPress={() => limit.set(untracked(limit) + PAGE)} />
                        </View>
                      );
                    }
                    if ("unread" in row) {
                      return (
                        <View testID="unread" style={{ flexDirection: "row", alignItems: "center", gap: 12, marginTop: 16, marginBottom: 4 }}>
                          <View style={{ flex: 1, height: 1, backgroundColor: alpha(colors.danger, 0.14) }} />
                          <Text style={{ fontSize: 12, fontWeight: "500", color: alpha(colors.danger, 0.8) }}>{L("New messages", "以下为新消息")}</Text>
                          <View style={{ flex: 1, height: 1, backgroundColor: alpha(colors.danger, 0.14) }} />
                        </View>
                      );
                    }
                    if ("day" in row) {
                      return (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginTop: 24, marginBottom: 8 }}>
                          <View style={{ flex: 1, height: 1, backgroundColor: colors.line }} />
                          <Text style={{ fontSize: 13, fontWeight: "500", color: colors.faint }}>{dayLabel(row.day)}</Text>
                          <View style={{ flex: 1, height: 1, backgroundColor: colors.line }} />
                        </View>
                      );
                    }
                    const arriving = timelineWindow.takeArrival(row.event.id) && !reduceMotion();
                    if (row.event.kind === "owner") {
                      const out = () => outbox().find((o) => o.id === row.event.id);
                      // Just sent: readable in its place from the first frame, with only a small settle. Fading in, or
                      // rising from behind the composer, leaves an empty gap where the message should be: it looks like lag.
                      const sent = arriving && untracked(out) !== undefined;
                      const entrance = arriving ? createMotion({
                        enter: sent
                          ? { keyframes: { translateY: [10, 0], scale: [0.97, 1] }, duration: 160, easing: "easeOut" }
                          : { keyframes: { opacity: [0, 1], translateY: [8, 0] }, duration: 180, easing: "easeOut" },
                      }) : undefined;
                      return <View testID={sent ? "sent-entrance" : undefined} style={[entrance?.style ?? null, { transformOrigin: "right bottom" }]}><OwnerBubble hub={hub} event={row.event} out={out()} onRetry={() => void deliver(row.event.id)} onRecall={() => undo(row.event.id)} onRef={pick} /></View>;
                    }
                    const entrance = arriving ? createMotion({
                      enter: { keyframes: { opacity: [0, 1], translateY: [8, 0] }, duration: 180, easing: "easeOut" },
                    }) : undefined;
                    return (
                      <View style={entrance?.style}>
                        <Message
                          hub={hub}
                          event={row.event}
                          answered={answered}
                          target={target}
                          onAnswer={answer}
                          onReply={reply}
                          selection={proposalSelection}
                          taskRef
                          unread={() => reads.loaded() && !isRead(row.event, reads.state())}
                          onToggleRead={() => reads.toggle(row.event)}
                        />
                      </View>
                    );
                  }}
                </Each>
                </View>
              )}
            </List>

            <If when={!atEnd() && shown().length > 0}>
              <View style={{ position: "absolute", left: 0, right: 0, bottom: composerHeight() + 4, paddingVertical: 4, alignItems: "center", pointerEvents: "box-none" }}>
                <View
                  role="button"
                  accessibilityLabel={L("Back to bottom", "回到底部")}
                  onPress={jumpToEnd}
                  hoverStyle={{ opacity: 0.92 }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    height: 38,
                    paddingHorizontal: 16,
                    ...clearGlassPill({ radius: 19, interactive: true, tone: unseen() ? "accent" : "neutral" }),
                  }}
                >
                  <Icon name="arrow-down" size={15} tint={unseen() ? "#ffffff" : colors.text} />
                  <Text style={{ fontSize: 14, fontWeight: "600", color: unseen() ? "#ffffff" : colors.text }}>
                    {unseen() ? L(`${unseen()} new messages`, `${unseen()} 条新消息`) : L("Back to bottom", "回到底部")}
                  </Text>
                  <If when={!touch}>
                    <Text style={{ fontSize: 12, color: unseen() ? "rgba(255,255,255,0.78)" : colors.faint }}>G</Text>
                  </If>
                </View>
              </View>
            </If>

            {/* keyed by the message: a second one sent while this shows gets its own */}
            <Each of={statusId() ? [statusId()!] : []} key={(id) => id}>{() => (
              <View style={{ position: "absolute", left: 0, right: 0, bottom: composerHeight() + (!atEnd() && shown().length > 0 ? 50 : 4), paddingVertical: 4, alignItems: "center", pointerEvents: "none" }}>
                <SendStatusPill state={sendStatus() ?? "sent"} />
              </View>
            )}</Each>

          {/* The composer floats over the timeline, which scrolls on under its glass. */}
          <View
            onLayout={({ bounds }) => composerHeight.set(bounds.size.height)}
            style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: wide() ? 32 : 10, paddingTop: 4, paddingBottom: keyboardFrame().height > 0 ? 8 : Math.max(12, safeArea().bottom + 8), pointerEvents: "box-none" }}
          >
            <View style={{ width: "100%", maxWidth: size.column, alignSelf: "center", gap: 8, pointerEvents: "box-none" }}>
              <If when={hub.conn() === "blocked"}>
                <View style={{ gap: 6, paddingHorizontal: 14, paddingVertical: 10, ...noticeGlass(radius.inset) }}>
                  <Text style={{ fontSize: 14, color: colors.danger }}>
                    {L(`This device's public IP ${hub.blockedIp()} isn't on the Worker's allow-list (HUB_ALLOW_IPS). Add it under Settings › IP allow-list on a device that can connect (or on the host); Noop reconnects by itself.`,
                      `这台设备的出口 IP ${hub.blockedIp()} 不在允许名单（HUB_ALLOW_IPS）里。在能连上的设备的 设置 › IP 白名单 里把它加进去（或在主机上加），Noop 会自动重连。`)}
                  </Text>
                  <View style={{ flexDirection: "row" }}>
                    <Button label={L("Copy IP", "复制 IP")} onPress={() => void Clipboard.writeText(hub.blockedIp())} />
                  </View>
                </View>
              </If>
              <If when={hub.conn() === "offline" || hub.conn() === "unauthorized"}>
                {/* A floating pill of glass, like 回到底部 and 已发送 above it, so the notices over the timeline read as one set. */}
                <View
                  testID="connection-notice"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    alignSelf: "center",
                    maxWidth: "100%",
                    gap: 8,
                    minHeight: 38,
                    paddingLeft: 16,
                    paddingRight: hub.conn() === "unauthorized" ? 4 : 16,
                    paddingVertical: 4,
                    ...noticeGlass(19),
                  }}
                >
                  <If when={hub.conn() === "offline"}><Spinner size={12} tint={colors.warn} /></If>
                  <Text style={{ flexShrink: 1, fontSize: 14, fontWeight: "500", color: hub.conn() === "unauthorized" ? colors.danger : colors.warn }}>
                    {hub.conn() === "unauthorized" ? L("Your session expired. Please sign in again.", "登录已过期，请重新登录。") : L("Lost connection to Noop. Reconnecting…", "与 Noop 的连接断开了，正在自动重连…")}
                  </Text>
                  <If when={hub.conn() === "unauthorized"}>
                    <Button size="sm" label={L("Sign in again", "重新登录")} variant="danger" onPress={props.onConnection} />
                  </If>
                </View>
              </If>
              <If when={slash() != null}>
                <CommandList
                  items={commands()}
                  selected={commands().length ? Math.min(cmdSel(), commands().length - 1) : -1}
                  touch={touch}
                  onHover={(i) => cmdSel.set(i)}
                  onMove={(d) => { const n = untracked(commands).length; if (n) cmdSel.set((untracked(cmdSel) + d + n) % n); }}
                  onRun={(c) => runCommand(c)}
                  onClose={() => draft.set("")}
                  onManage={() => {
                    draft.set("");
                    if (wide()) {
                      settings.tab.set("commands");
                      if (hasWindow && untracked(settingsOpen)) Window.get("settings")?.focus();
                      else settingsOpen.set(true);
                    } else {
                      nav.push({ name: "settings", section: "commands" });
                    }
                  }}
                />
              </If>
              <View
                style={{
                  flexDirection: "column",
                  alignItems: "stretch",
                  overflow: "hidden",
                  gap: 6,
                  paddingTop: compactComposer() ? 4 : 12,
                  paddingBottom: compactComposer() ? 4 : (touch ? 44 : 36) + 14,
                  paddingLeft: 18,
                  paddingRight: 8,
                  ...composerGlass(focused()),
                  // The compact outline and its round controls share a center: radius + 4pt inset.
                  ...(compactComposer() ? { borderRadius: corner.composerCompact } : {}),
                  ...(dropping() && onChannel() ? { borderColor: colors.accent, borderStyle: "dashed" as const } : {}),
                }}
              >
                <Each of={sweeps()}>
                  {() => (
                    <Shader
                      testID="composer-sweep"
                      source={composerBeam}
                      uniforms={{ radius: compactComposer() ? corner.composerCompact : corner.composer, tint: colors.info, duration: beamDuration / 1000, until: sweepUntil() }}
                      style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, pointerEvents: "none" }}
                    />
                  )}
                </Each>
                <If when={replyTo()}>
                  {(ref) => (
                    <View testID="reply-chip" style={{ flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", maxWidth: "100%", height: 30, paddingLeft: 10, paddingRight: 4, borderRadius: 8, backgroundColor: tints.accent }}>
                      <Text style={{ ...chipText, flexShrink: 1, numberOfLines: 1, fontSize: 14, fontWeight: "500", color: colors.accent }}>{firstLine(replyNote() ?? shown().findLast((e) => e.ref === ref())?.text ?? ref()).replace(/\s+/g, " ").trim()}</Text>
                      <View
                        onPress={() => replyTo.set(null)}
                        role="button"
                        accessibilityLabel={L("Cancel reply", "取消回复")}
                        tooltip={<Tooltip label={L("Cancel reply", "取消回复")} shortcut="Esc" />}
                        hoverStyle={hovered()}
                        style={{ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center" }}
                      >
                        <Icon name="close" size={13} tint={colors.accent} />
                      </View>
                    </View>
                  )}
                </If>
                <If when={attachments().length}>
                  <>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
                      <Each of={attachments()} key={(a) => a.id}>
                        {(a) => (
                          <View testID="attachment" style={{ width: 64, height: 64 }}>
                            <If when={a().type === "text/markdown"} else={
                              <ImageMenu src={a().preview} name={a().name} onZoom={() => viewing.set(a().id)}>
                                <View
                                  role="button"
                                  accessibilityLabel={L(`View ${a().name}`, `查看 ${a().name}`)}
                                  onPress={() => viewing.set(a().id)}
                                  style={{ width: 64, height: 64, cursor: "pointer" }}
                                >
                                  <Image
                                    src={a().preview}
                                    style={{ width: 64, height: 64, borderRadius: radius.inset, backgroundColor: colors.inset, objectFit: "cover" }}
                                  />
                                </View>
                              </ImageMenu>
                            }>
                              <PastedDoc name={a().name} size={64} />
                            </If>
                            <View
                              testID="remove-attachment"
                              role="button"
                              accessibilityLabel={L(`Remove ${a().name}`, `移除 ${a().name}`)}
                              tooltip={touch ? undefined : <Tooltip label={L("Remove", "移除")} />}
                              onPress={() => unattach(a().id)}
                              hoverStyle={{ opacity: 0.85 }}
                              style={{
                                position: "absolute", top: -6, right: -6, width: 22, height: 22, borderRadius: 11,
                                alignItems: "center", justifyContent: "center",
                                backgroundColor: colors.text,
                              }}
                            >
                              <Icon name="close" size={10} tint={colors.background} />
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                    <Dialog
                      open={viewing() != null}
                      animation="fade"
                      onOpenChange={({ open }) => !open && viewing.set(null)}
                      {...viewerDialog()}
                    >
                      <If when={viewing() != null}>
                        <ImagePager urls={imageAttachments().map((a) => a.preview)} names={imageAttachments().map((a) => a.name)} start={viewingIndex} onClose={() => viewing.set(null)} />
                      </If>
                    </Dialog>
                  </>
                </If>
                <If when={attachNote()}>
                  {(note) => <Text testID="attach-note" style={{ fontSize: 13, color: colors.danger }}>{note()}</Text>}
                </If>
                <Input
                  autoComplete="off"
                  testID="composer"
                  ref={(r) => (composer = r)}
                  multiline
                  submitBehavior={touch ? "newline" : "submit"}
                  onSubmit={submit}
                  value={draft()}
                  onChange={({ value }) => {
                    draft.set(value);
                    if (untracked(speech) !== "off" && value !== dictated) stopDictation(true);
                  }}
                  onSelectionChange={({ start, end }) => (caret = { start, end })}
                  pasteBehavior="report"
                  onPaste={(e) => paste(e, draft(), caret, (v, at) => {
                    draft.set(v);
                    caret = { start: at, end: at };
                    composer?.setSelection(at);
                  })}
                  onFocus={() => {
                    if (compactComposer() && !reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(180, "easeInEaseOut", "opacity"));
                    focused.set(true);
                  }}
                  onBlur={() => {
                    if (!draft() && !attachments().length && !replyTo() && !reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(180, "easeInEaseOut", "opacity"));
                    focused.set(false);
                  }}
                  // the text's height, plus the 2 + 2 of padding below, or the last line scrolls under the bottom edge
                  onContentSizeChange={({ size: s }) => inputHeight.set(Math.min(220, Math.max(28, s.height + 4)))}
                  placeholder={replyTo() ? L(`Reply to ${replyTo()}…`, `回复 ${replyTo()}…`) : scope() ? L(`Message #${scoped()?.name ?? scope()}`, `在 #${scoped()?.name ?? scope()} 里讨论…`) : L("Message your team…", "给团队发消息…")}
                  class={platform.os === "ios" ? "placeholder:text-muted-foreground" : "placeholder:text-faint"}
                  style={{
                    height: compactComposer() ? (touch ? 44 : 36) : inputHeight(),
                    marginLeft: compactComposer() ? (touch ? 44 : 36) - 2 : 0,
                    marginRight: compactComposer() && canDictate() ? (touch ? 44 : 36) + 8 : 0,
                    // desktops: a size under the messages', so the field reads as a field, not as another message
                    // (its line 22 pt, padded to the same 36 pt pill, so the text stays centred on the round buttons)
                    minWidth: 0, fontSize: touch ? size.text : 15, lineHeight: touch ? 24 : 22, color: colors.text,
                    // Windows, compact: the line sits 1.5 pt above the pill's middle, where its font's ink centres on the
                    // round buttons' (measured); other desktops keep an even inset
                    ...(compactComposer() && !touch
                      ? (platform.os === "windows" ? { paddingTop: 5.5, paddingBottom: 8.5 } : { paddingVertical: 7 })
                      : { paddingVertical: compactComposer() ? 10 : 2 }),
                  }}
                />
                {/* Keep the toolbar and its buttons in one place in the tree as the field expands. */}
                <View style={{ position: "absolute", left: compactComposer() ? 12 : 18, right: compactComposer() ? 4 : 8, bottom: compactComposer() ? 4 : 8, flexDirection: "row", alignItems: "center", gap: 8, pointerEvents: "box-none" }}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, pointerEvents: "box-none" }}>
                    <View
                      testID="attach"
                      role="button"
                      accessibilityLabel={L("Add image", "添加图片")}
                      tooltip={touch ? undefined : <Tooltip label={L("Add image (or paste or drop)", "添加图片（也可粘贴或拖入）")} />}
                      onPress={() => void pickImages()}
                      hoverStyle={hovered()}
                      style={{ width: touch ? 44 : 36, height: touch ? 44 : 36, marginLeft: -8, borderRadius: touch ? 22 : 18, alignItems: "center", justifyContent: "center" }}
                    >
                      <Icon name="plus" size={touch ? 22 : 18} tint={colors.text} />
                    </View>
                    <If when={speech() !== "off"}>
                      <Text testID="dictating" style={{ fontSize: 13, color: colors.accent, numberOfLines: 1 }}>
                        {speech() === "on" ? L("Listening…", "正在听…") : L("Recognizing…", "正在识别…")}
                      </Text>
                    </If>
                  </View>
                  <If when={canDictate()}>
                    {/* a large round target beside send, unfilled so it does not compete with send; while listening it becomes a red stop in the same place */}
                    <View
                      testID="dictate"
                      role="button"
                      accessibilityLabel={speech() === "off" ? L("Voice input", "语音输入") : L("Stop voice input", "停止语音输入")}
                      accessibilityState={{ selected: speech() !== "off" }}
                      tooltip={touch ? undefined : <Tooltip label={speech() === "off" ? L("Voice input", "语音输入") : L("Stop voice input", "停止语音输入")} />}
                      onPress={toggleDictation}
                      hoverStyle={speech() === "off" ? hovered() : { opacity: 0.9 }}
                      style={{
                        width: touch ? 44 : 36,
                        height: touch ? 44 : 36,
                        borderRadius: touch ? 22 : 18,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: speech() === "off" ? undefined : tints.danger,
                        transitionProperty: "background-color",
                        transitionDuration: 120,
                      }}
                    >
                      <Icon name={speech() === "off" ? "mic" : "stop"} size={speech() === "off" ? (touch ? 22 : 19) : (touch ? 18 : 16)} tint={speech() === "off" ? colors.text : colors.danger} />
                    </View>
                  </If>
                  <If when={!compactComposer()}>
                    <IconButton variant="primary" icon="arrow-up" label={L("Send", "发送")} shortcut="Enter" testID="send" disabled={!canSend()} onPress={submit} />
                  </If>
                </View>
              </View>
            </View>
          </View>
          </View>
      </View>
    </View>
  );
  const gutter = () => (wide() ? 32 : 16);
  const titleOf = (r: Route): string => {
    switch (r.name) {
      case "channel": return scope() ? `# ${scoped()?.name ?? scope()}` : L("Channel", "主会话");
      case "team": return wide() ? L("Team settings", "团队设置") : L("Settings", "设置");
      case "task": return L(`Task ${r.id}`, `任务 ${r.id}`);
      case "tasks": return L("All tasks", "全部任务");
      case "prs": return "Pull Requests";
      case "reports": return L("Reports", "报告");
      case "host": return L(`Machine ${r.host}`, `机器 ${r.host}`);
      case "notify": return L("Notifications", "通知");
      case "settings": return phoneSectionTitle(r.section);
      case "member": return displayName(r.id);
      case "routine": return r.routine;
      case "rules": return L("Memory", "记忆");
      case "doc": return r.path.split("/").pop()!.replace(/\.md$/i, "");
    }
  };
  /** The back button's label, the page below's short name. */
  const backTitle = (r: Route | undefined) => (!r ? "" : r.name === "channel" ? L("Channel", "主会话") : r.name === "team" ? L("Settings", "设置") : r.name === "host" ? L("Machines", "机器") : r.name === "rules" ? L("Memory", "记忆") : r.name === "tasks" ? L("All tasks", "全部任务") : r.name === "reports" ? L("Reports", "报告") : titleOf(r));
  const below = (r: Route) => { const rs = nav.routes(); const i = rs.indexOf(r); return i > 0 ? rs[i - 1] : undefined; };
  /** A folded page's compact title in its bar: pressing it scrolls back to the head. Centered in two lines in a phone's system header. */
  const FoldedTitle = (p: { folded: Folded; stacked?: boolean }) => (
    <View
      testID="page-title-folded"
      role="button"
      accessibilityLabel={L(`${p.folded.title}, back to the top`, `${p.folded.title}，回到顶部`)}
      onPress={() => p.folded.reveal()}
      style={p.stacked
        // Native header slots are measured at intrinsic width, so a percentage
        // alone cannot constrain them. Reserve 80pt per side for bar controls
        // and their margins, including when an iPad shows the sidebar.
        ? { width: Math.max(0, chatRoom() - 160), minWidth: 0, alignItems: platform.os === "ios" ? "center" : "flex-start", overflow: "hidden" }
        : { flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}
    >
      <Text style={{ flexShrink: 1, minWidth: 0, maxWidth: "100%", fontSize: macHead() ? 14 : 16, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{p.folded.title}</Text>
      <If when={p.folded.detail}>
        <Text testID="page-title-detail" style={{ flexShrink: 4, minWidth: 0, maxWidth: "100%", fontSize: p.stacked || macHead() ? 12.5 : 13.5, color: colors.muted, numberOfLines: 1 }}>{p.folded.detail}</Text>
      </If>
    </View>
  );
  /**
   * The pages the floating pane shows the window's material through: the channel, and on Windows the team settings
   * too (over Acrylic). Other pages keep their fill: one opened from a page slides in over the page below it.
   */
  const seeThrough = (route: Route) => floating() && (route === CHANNEL || (platform.os === "windows" && route.name === "team"));
  /** The page header on desktops and the web; phones use the system header. */
  const Bar = (p: { route: Route }) => (
    <View
      desktop={{ windowDrag: true }}
      onTouchStartCapture={() => { if (platform.os === "macos" && focused()) composer?.blur(); }}
      style={{
        // macOS: one row with the traffic lights and the sidebar header, centred a pane inset plus half a 36 pt row from
        // the window's top (the card starts a pane inset and its 1 pt rim below it), whether the sidebar is shown or not.
        height: floating() ? size.bar - 2 * sidebarInset - 1 : size.bar,
        flexDirection: "row",
        alignItems: "center",
        gap: macHead() ? 4 : 6,
        // folded, the card's bar starts after the traffic lights, which sit over its corner
        paddingLeft: floating()
          ? (sidebarOpen() ? 0 : Math.max(0, titleBar().left - sidebarInset - 1)) + 16
          : (wide() && sidebarOpen() ? 0 : hasWindow ? titleBar().left : 0) + (wide() ? 24 : 8),
        // Opening the reader leaves the header geometry intact. macOS: its small buttons sit as far from the pane's
        // edge as from its top and bottom, give or take.
        paddingRight: (hasWindow ? titleBar().right : 0) + (macHead() ? 8 : wide() ? 16 : 8),
        borderBottomWidth: 0.5,
        // In the floating pane a see-through hairline, as the pane's rim, so the glass shows through it too.
        borderBottomColor: floating() ? alpha(colors.text, isDark() ? 0.1 : 0.06) : surfaceEdge(),
        backgroundColor: seeThrough(p.route) ? "transparent" : colors.background,
      }}
    >
      {/* A phone has to reach the sidebar from every page, not just the chat: the drawer's edge swipe competes with the
          browser's back gesture, so without this the machines and settings are unreachable on Android. */}
      <If when={!wide()}>
        <IconButton icon="menu" label={L("Menu", "菜单")} onPress={() => drawer.set(true)} />
      </If>
      <If when={wide() && !sidebarOpen()}>
        <IconButton icon="sidebar" size={macHead() ? "sm" : undefined} label={L("Show sidebar", "显示侧栏")} shortcut={keymap.label("mod+b")} onPress={() => setSidebarOpen(true)} />
      </If>
      <If when={wide() && p.route.name === "prs" ? undefined : below(p.route)}>
        {(b) => (
          <View
            role="button"
            accessibilityLabel={L(`Back to ${backTitle(b())}`, `返回${backTitle(b())}`)}
            onPress={() => nav.pop()}
            hoverStyle={hovered()}
            // macOS's header: the small buttons' height and type, its fill inside the bar's row
            style={{ height: touch ? 44 : macHead() ? size.controlSm : 32, flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: macHead() ? 2 : 4, paddingRight: macHead() ? 8 : 10, marginLeft: macHead() ? -6 : 0, borderRadius: macHead() ? corner.icon : radius.control, borderCurve: "continuous" }}
          >
            <Icon name="back" size={macHead() ? 16 : 18} tint={colors.accent} />
            <Text style={{ fontSize: macHead() ? 14 : 15, fontWeight: "500", color: colors.accent }}>{backTitle(b())}</Text>
          </View>
        )}
      </If>
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
        <If when={folded(p.route)} else={<Text testID="page-title" style={{ fontSize: macHead() ? 14 : 16, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>{titleOf(p.route)}</Text>}>
          {(f) => <FoldedTitle folded={f()} />}
        </If>
      </View>
      <If when={actsOf(p.route)}>{(a) => <TaskActButtons acts={a()} />}</If>
      <If when={p.route === CHANNEL && !shownDoc() && latestDoc()}>
        <IconButton icon="document" size={macHead() ? "sm" : undefined} label={L("Reports", "报告")} onPress={() => show({ name: "reports" })} testID="doc-reopen" />
      </If>
      <If when={!wide() && p.route === CHANNEL}>
        <IconButton icon="sliders" label={L("Settings", "设置")} onPress={openTeam} testID="settings-top" />
      </If>
    </View>
  );
  const content = (r: Route) => {
    switch (r.name) {
      case "channel": return channelPage();
      case "task": return <TaskDetail hub={hub} id={r.id} wide={wide()} onFold={(f) => taskFolds.update((m) => ({ ...m, [r.id]: f }))} onActions={(a) => taskActs.update((m) => ({ ...m, [r.id]: a }))} />;
      case "tasks": return <TaskHistory hub={hub} wide={wide()} onTask={openTask} />;
      case "prs": return (
        <PrsPage
          wide={wide()}
          bridge={{
            prs: hub.prs,
            configuredRepos: () => {
              const cur = (settings.view()?.current as Record<string, unknown> | undefined)?.github as { repos?: string[] } | undefined;
              const eff = settings.view()?.effective?.github;
              const list = Array.isArray(cur?.repos) ? cur!.repos : Array.isArray(eff?.repos) ? eff!.repos : [];
              return [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
            },
            events: hub.events,
            api: hub.api,
            onRefresh: hub.refreshPrs,
            onLoadDetail: hub.loadPrDetail,
            onSendToTask: (taskId, text) => hub.send(text, taskId, [], true).then(() => {}),
            onRemovePrOptimistic: hub.removePrOptimistic,
            onPatchPrOptimistic: hub.patchPrOptimistic,
            onOpenTask: openTask,
            onOpenDocFile: (path) => nav.push({ name: "doc", path }),
            onOpenMediaDoc: (path, name) => reading.set({ src: mediaUrl(hub.cfg.url, hub.cfg.token, path), name, at: readerAt() }),
            onOpenDecision: (id) => { nav.popToRoot(); pick(id); },
            onOpenGithubSettings: () => {
              if (wide()) {
                settings.tab.set("github");
                if (hasWindow && untracked(settingsOpen)) Window.get("settings")?.focus();
                else settingsOpen.set(true);
              } else nav.push({ name: "settings", section: "github" });
            },
            onToast: settings.toast.show,
          }}
        />
      );
      case "reports": return <ReportsPage docs={allReports()} wide={wide()} width={chatRoom()} onOpen={(d) => reading.set({ src: d.src, name: d.name, at: readerAt() })} />;
      case "host": return <MachineDetail hub={hub} host={r.host} wide={wide()} onTask={openTask} />;
      case "team":
        return (
          <If
            when={wide()}
            else={<PhoneSettings hub={hub} push={push} settings={settings} onOpen={(x) => nav.push(x)} onDisconnect={props.onDisconnect} />}
          >
            <TeamSettings hub={hub} push={push} settings={settings} wide={wide()} onClose={() => nav.pop()} onRules={() => openRules(true)} onConnection={props.onConnection} onDisconnect={props.onDisconnect} onMachine={(host) => nav.push({ name: "host", host })} />
          </If>
        );
      case "settings": return <PhoneSettingsSection section={r.section} hub={hub} push={push} settings={settings} onOpen={(x) => nav.push(x)} onDisconnect={props.onDisconnect} />;
      case "notify": return <PhoneNotify push={push} settings={settings} />;
      case "member": return <PhoneMember id={r.id} settings={settings} />;
      case "routine": return <PhoneRoutine name={r.routine} settings={settings} />;
      case "rules": return <RulesList hub={hub} onOpen={(path) => nav.push({ name: "doc", path })} />;
      case "doc": return <RuleDoc hub={hub} path={r.path} wide={wide()} />;
    }
  };

  return (
    <View
      testID="drop-window"
      onFileDragEnter={(e?: { uris?: string[] }) => dropping.set(e?.uris ?? [])}
      onFileDragLeave={() => dropping.set(null)}
      onFileDrop={({ uris }) => {
        dropping.set(null);
        // files land in the chat composer: from a task or doc page, go back to the chat first
        if (!onChannel()) nav.popToRoot();
        void attachUris(uris);
      }}
      // macOS and Windows: a tint over the window's material (the sidebar material, Acrylic), which shows through
      // around the floating pane
      style={{ flex: 1, flexDirection: "row", backgroundColor: windowMaterial ? alpha(colors.sidebar, platform.os === "macos" ? 0.6 : 0.93) : colors.sidebar, overflow: "hidden" }}
    >
      <If when={platform.os === "macos" && hasWindow}>
        {/* Liquid Glass over the window's material, behind the sidebar and around the floating pane; tinted enough to read
            as the window's base, so the brighter pane and the selected row's raised capsule stand on it (as Rex's) */}
        <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, ...glass(colors.sidebar, 0), backgroundColor: alpha(colors.sidebar, 0.45), borderWidth: 0, boxShadow: "none", pointerEvents: "none" }} />
      </If>
      <If when={wide() && sidebarOpen()}>
        <View onTouchStartCapture={() => { if (platform.os === "macos" && focused()) composer?.blur(); }} style={{ width: size.sidebar, paddingTop: sidebarInset }}>{sidebar(false)}</View>
      </If>
      <If when={!wide() && !touch}>
        <View testID="drawer" pan={drawer() ? { x: drawerX } : undefined} onPanStart={() => { Keyboard.dismiss(); drawerDragging.set(true); }} onPanEnd={finishDrawerPan} style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: drawerWidth(), paddingTop: touch ? safeArea().top : 0, visibility: drawerVisible() || drawerDragging() ? "visible" : "hidden", pointerEvents: drawer() ? "auto" : "none" }}>{sidebar(true)}</View>
      </If>
      <View testID="chat-pane" style={{ flex: 1, minWidth: 0, backgroundColor: colors.background, borderTopLeftRadius: wide() && sidebarOpen() ? 20 : 0, borderBottomLeftRadius: wide() && sidebarOpen() ? 20 : 0, borderCurve: "continuous", borderLeftWidth: !wide() && !touch && (drawer() || drawerDragging()) ? 1 : 0, borderLeftColor: colors.line, overflow: "hidden", translate: [wide() || touch ? 0 : drawerTranslate(), 0], boxShadow: wide() && sidebarOpen() ? "-3px 0 18px rgba(0,0,0,0.08)" : undefined,
        ...(floating() ? { ...paneGlass(), marginLeft: sidebarOpen() ? 0 : sidebarInset } : {}) }}>
      <NavStack state={nav} testID="pages" style={{ flex: 1, minWidth: 0 }}>
        {(route, index) => (
          <NavPage
            testID={`page-${route.name}`}
            // with the sidebar beside it, a page picked there replaces the view at once; a page opened from a page follows the
            // platform: the system's transition on phones and tablets, at once on desktop
            animation={wide() && index() <= 1 ? "none" : "default"}
            title={titleOf(route)}
            header={systemHeader ? undefined : <Bar route={route} />}
            headerBackTitle={backTitle(route)}
            headerLeft={systemHeader && route === CHANNEL && !wide() ? <IconButton icon="menu" label={L("Menu", "菜单")} onPress={() => drawer.set(true)} /> : undefined}
            // iOS draws the bar's trailing buttons itself: the channel's gear, a task's Done and Cancel (a lone symbol would press only
            // the first view of headerRight, so a task page must not inherit the channel's gear)
            ios={route === CHANNEL ? { headerLeftSymbol: "sidebar.left", headerRightSymbol: "gearshape" }
              : actsOf(route) && !actsOf(route)!.busy ? { headerRightItems: [
                { key: "finish-task", symbol: "checkmark", label: L("Done", "完成"), onPress: () => actsOf(route)?.finish() },
                { key: "cancel-task", symbol: "xmark", label: L("Cancel task", "取消任务"), onPress: () => actsOf(route)?.cancel() },
              ] } : undefined}
            headerTitle={
              // phones: a folded page's compact title replaces the system title until its head is back in sight
              systemHeader && folded(route) ? <FoldedTitle folded={folded(route)!} stacked /> : undefined
            }
            headerRight={systemHeader && route === CHANNEL ? <View style={{ flexDirection: "row", alignItems: "center" }}><IconButton icon="sliders" label={L("Settings", "设置")} onPress={openTeam} testID="settings-top" /></View>
              : systemHeader && actsOf(route) ? <TaskActButtons acts={actsOf(route)!} /> : undefined}
            // Windows: the page's own opaque fill (the window's color) would hide the Acrylic under the floating pane.
            contentBackground={!(platform.os === "windows" && seeThrough(route))}
            style={{ backgroundColor: seeThrough(route) ? "transparent" : colors.background }}
          >
            {content(route)}
          </NavPage>
        )}
      </NavStack>
      <If when={!wide() && !touch && drawer()}>
        <View testID="drawer-dismiss" role="button" accessibilityLabel={L("Close sidebar", "关闭侧栏")} onPress={() => drawer.set(false)} pan={{ x: drawerX }} onPanStart={() => { Keyboard.dismiss(); drawerDragging.set(true); }} onPanEnd={finishDrawerPan} style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: "rgba(0,0,0,0.08)" }} />
      </If>
      </View>

      {/* A report opened from a message: a dialog over the window, closed with Escape, a press beside it or its close button. */}
      <If when={!touch}>
        <Dialog
          testID="doc-dialog"
          open={!!shownDoc()}
          animation="fade"
          onOpenChange={({ open }) => { if (!open) reading.set(null); }}
          backdropClass="bg-scrim"
          style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: readerWide() ? 0 : 32, pointerEvents: "box-none" }}
        >
          <View testID="doc-side" style={{
            width: readerWide() ? "100%" : Math.min(windowSize().width - 64, READER_WIDTH + 120), height: "100%", maxHeight: readerWide() ? "100%" : 1000,
            borderRadius: readerWide() ? 0 : corner.dialog, borderCurve: "continuous", borderWidth: readerWide() ? 0 : 0.5, borderColor: colors.border,
            backgroundColor: colors.background, overflow: "hidden", boxShadow: readerWide() ? "none" : "0 18px 48px rgba(0,0,0,0.22)",
          }}>
            {readerPane()}
          </View>
        </Dialog>
      </If>

      {/* A touch screen: the sidebar is a sheet from the left edge, the report reader one from the bottom over the chat. */}
      <If when={touch}>
        <Sheet
          side="left"
          open={drawer() && !wide()}
          onOpenChange={({ open }) => { if (!open) drawer.set(false); }}
          backdropClass="bg-scrim"
          popupStyle={{ width: drawerWidth(), paddingTop: safeArea().top, ...drawerGlass() }}
        >
          <View testID="drawer" pan={{ x: sheetPanX }} onPanEnd={(e) => { sheetPanX.set(0); if (!e.cancelled && e.translation.x < -45) drawer.set(false); }} style={{ flex: 1 }}>
            {sidebar(true)}
          </View>
        </Sheet>
        <Sheet
          side="bottom"
          open={!!shownDoc()}
          onOpenChange={({ open }) => { if (!open) reading.set(null) }}
          closeOnSwipe
          backdropClass="bg-scrim"
          popupStyle={{
            height: windowSize().height - safeArea().top - 8, paddingBottom: safeArea().bottom, overflow: "hidden",
            borderTopLeftRadius: corner.sheet, borderTopRightRadius: corner.sheet, borderCurve: "continuous", backgroundColor: colors.background,
          }}
        >
          <View testID="doc-sheet" style={{ flex: 1 }}>{readerPane()}</View>
        </Sheet>
      </If>

      <If when={!(hasWindow && settingsOpen() && wide())}>
        <SettingsToast state={settings.toast} />
      </If>
      <If when={toast()}>
        {(t) => (
          <Overlay style={{ top: touch ? safeArea().top + 8 : size.bar + 10, left: 0, right: 0, alignItems: "center", paddingHorizontal: 12, pointerEvents: "box-none" }}>
            <ToastStack placement="topCenter" onCancel={() => toast.set(null)}
              motion={reduceMotion() ? { duration: 0 } : undefined}
              style={{ width: "100%", maxWidth: 520 }}>
              <Toast testID="decision-notification" transitionStatus="present" swipeDirection="up"
                accessibilityLabel={L(`New decision ${t().ref}: ${t().text}`, `新决策 ${t().ref}：${t().text}`)}
                onDismissRequest={() => toast.set(null)}
                style={{ width: "100%", flexDirection: "row", alignItems: "flex-start", ...toastGlassSurface(touch ? 18 : 14) }}>
                <BaseButton testID="toast" accessibilityLabel={L(`View ${t().ref}`, `查看 ${t().ref}`)}
                  class="focus-visible:ring-2 focus-visible:ring-ring active:opacity-70"
                  onPress={() => {
                    const ref = t().ref;
                    toast.set(null);
                    pick(ref);
                  }}
                  style={{ flex: 1, minWidth: 0, minHeight: 44, padding: 12, alignItems: "stretch", gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Indicator status="waiting" />
                    <Text style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: "600", color: colors.muted, numberOfLines: 1 }}>
                      {L(`New decision ${t().ref}`, `新决策 ${t().ref}`)}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 16, color: colors.text, numberOfLines: 2 }}>{shortGitHubRefs(t().text)}</Text>
                </BaseButton>
                <BaseButton testID="dismiss-decision-notification" accessibilityLabel={L("Dismiss notification", "关闭通知")}
                  onPress={() => toast.set(null)} class="focus-visible:ring-2 focus-visible:ring-ring active:opacity-70"
                  style={{ width: 44, height: 44, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
                  <Icon name="close" size={16} tint={colors.muted} />
                </BaseButton>
              </Toast>
            </ToastStack>
          </Overlay>
        )}
      </If>

      {/* Native secondary Settings Window on desktop (Nex-style 780×600, parentCenter, closeOnEscape); centered Dialog fallback on Web */}
      <If
        when={hasWindow}
        else={
          <Dialog
            testID="settings-dialog"
            open={settingsOpen() && wide()}
            animation="fade"
            onOpenChange={({ open }) => { if (!open) settingsOpen.set(false); }}
            backdropClass="bg-scrim"
            style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, pointerEvents: "box-none" }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: 860,
                height: "100%",
                maxHeight: 660,
                borderRadius: 16,
                borderCurve: "continuous",
                borderWidth: 0.5,
                borderColor: colors.border,
                backgroundColor: colors.background,
                overflow: "hidden",
                boxShadow: isDark() ? "0 24px 64px rgba(0,0,0,0.65)" : "0 24px 64px rgba(15,23,42,0.22)",
              }}
            >
              <If when={settingsOpen() && wide()}>
                <TeamSettings
                  hub={hub}
                  push={push}
                  settings={settings}
                  wide={true}
                  onClose={() => settingsOpen.set(false)}
                  onRules={() => { settingsOpen.set(false); openRules(true); }}
                  onConnection={props.onConnection}
                  onDisconnect={() => { settingsOpen.set(false); props.onDisconnect(); }}
                  onMachine={(host) => { settingsOpen.set(false); nav.push({ name: "host", host }); }}
                />
              </If>
            </View>
          </Dialog>
        }
      >
        <Window
          id="settings"
          open={settingsOpen()}
          ref={(r) => settingsWinRef.set(r)}
          onOpenChange={({ open }) => settingsOpen.set(open)}
          title={L("Settings", "设置")}
          titleBar={{ style: "hidden", height: 52, controlsOffset: { x: 18, y: 23 } }}
          parent="main"
          defaultPosition="parentCenter"
          defaultSize={{ width: 780, height: 600 }}
          minSize={{ width: 660, height: 460 }}
          transparent={platform.os === "macos"}
          backdrop={platform.os === "windows" ? "sidebar" : "none"}
          closeOnEscape={layers().length === 0}
        >
          <View
            style={{ flex: 1 }}
            macos={{
              backdrop:
                platform.os === "macos" && Number.parseInt(platform.version, 10) < 26
                  ? { material: "underWindowBackground", blending: "behindWindow", state: "active" }
                  : undefined,
            }}
          >
            <If when={settingsOpen()}>
              <TeamSettings
                hub={hub}
                push={push}
                settings={settings}
                wide={true}
                inWindow={true}
                windowFocused={settingsWinFocused}
                onClose={() => settingsOpen.set(false)}
                onRules={() => { settingsOpen.set(false); Window.get("main")?.focus(); openRules(true); }}
                onConnection={props.onConnection}
                onDisconnect={() => { settingsOpen.set(false); props.onDisconnect(); }}
                onMachine={(host) => { settingsOpen.set(false); Window.get("main")?.focus(); nav.push({ name: "host", host }); }}
              />
            </If>
            <SettingsToast state={settings.toast} />
          </View>
        </Window>
      </If>

      <HelpSheet open={help()} onClose={() => help.set(false)} />
      <If when={dropping()}>
        {(files) => <DropTarget files={files()} />}
      </If>
    </View>
  );
}

/** What a file drag over the window shows: the whole window becomes the target, saying what the drop will do. */
function DropTarget(props: { files: string[] }) {
  const names = () => props.files.map((u) => { const n = u.split(/[\\/]/).pop() ?? ""; try { return decodeURIComponent(n); } catch { return n; } });
  const images = () => names().filter((n) => imageType(undefined, n)).length;
  const detail = () => {
    const n = names().length;
    if (n === 0) return L("Images are added to the message", "图片会添加到消息中");
    if (images() === 0) return L("Only images can be sent", "只能发送图片");
    if (images() < n) return L(`${images()} of ${n} files are images`, `${n} 个文件中有 ${images()} 张图片`);
    return n === 1 ? names()[0] : L(`${n} images`, `${n} 张图片`);
  };
  const ok = () => names().length === 0 || images() > 0;
  return (
    <View testID="drop-target" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, padding: 12, pointerEvents: "none" }}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, borderRadius: 20, borderCurve: "continuous", borderWidth: 2, borderStyle: "dashed", borderColor: ok() ? colors.accent : colors.faint, backgroundColor: alpha(colors.background, 0.88) }}>
        <View style={{ width: 56, height: 56, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: ok() ? tints.accent : colors.raised }}>
          <Icon name="image" size={28} tint={ok() ? colors.accent : colors.muted} />
        </View>
        <Text style={{ fontSize: 17, fontWeight: "600", color: colors.text }}>{L("Drop to attach", "松开以添加附件")}</Text>
        <Text testID="drop-detail" style={{ fontSize: 14, color: colors.muted, numberOfLines: 1, maxWidth: 360 }}>{detail()}</Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- connect

/**
 * The settings editors' dialog (keys, MCP servers, commands): one frame for all of them. A floating card with a soft
 * drop instead of a hard edge, the title (and what it edits, `subtitle`) in the header without a rule under it, and
 * the footer's actions: a destructive one (`danger`) on the leading side, as quiet text, Cancel and the main action
 * on the trailing side.
 */
function FormDialog(props: {
  testID: string;
  open: boolean;
  title: string;
  subtitle?: string;
  /** The subtitle is an identifier (a key's name): monospace. */
  mono?: boolean;
  width?: number;
  onClose: () => void;
  footer: JSX.Element;
  /** The body scrolls when it outgrows the window (the MCP server form). */
  scroll?: boolean;
  children: JSX.Element;
}) {
  dialogLayer(() => props.open, () => props.onClose(), true);
  const body = <View style={{ gap: 18, paddingHorizontal: 24, paddingTop: 18, paddingBottom: 4 }}>{props.children}</View>;
  return (
    <Dialog
      testID={props.testID}
      open={props.open}
      animation="fade"
      onOpenChange={({ open }) => !open && props.onClose()}
      backdropClass="bg-scrim"
      style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
    >
      <View
        style={{
          width: "100%",
          maxWidth: props.width ?? 460,
          maxHeight: "100%",
          borderRadius: corner.dialog,
          borderCurve: "continuous",
          borderWidth: 0.5,
          borderColor: alpha(colors.text, isDark() ? 0.14 : 0.08),
          backgroundColor: colors.surface,
          boxShadow: isDark() ? "0 24px 56px -12px rgba(0,0,0,0.6), 0 2px 8px rgba(0,0,0,0.3)" : "0 24px 56px -16px rgba(0,0,0,0.22), 0 2px 8px rgba(0,0,0,0.06)",
          overflow: "hidden",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingLeft: 24, paddingRight: 14, paddingTop: 18 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4, paddingTop: 2 }}>
            <Text style={{ fontSize: font.lg, lineHeight: leading.lg, fontWeight: "600", color: colors.text }}>{props.title}</Text>
            <If when={props.subtitle}>
              <Text testID={`${props.testID}-subtitle`} style={{ fontSize: props.mono ? 12.5 : font.xs + 1, lineHeight: leading.xs + 2, color: colors.muted, numberOfLines: 2, ...(props.mono ? { fontFamily: MONO } : {}) }}>{props.subtitle}</Text>
            </If>
          </View>
          <IconButton icon="close" size="sm" label={L("Close", "关闭")} shortcut="Esc" onPress={props.onClose} />
        </View>
        <If when={props.scroll} else={body}>
          <Scroll fadingEdgeLength={LIST_FADE} style={{ flexShrink: 1, minHeight: 0 }}>{body}</Scroll>
        </If>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 24, paddingTop: 22, paddingBottom: 20 }}>{props.footer}</View>
      </View>
    </Dialog>
  );
}

/** A form field's label: quieter than the dialog's title, so the fields read as one group under it. */
function FieldLabel(props: { label: string }) {
  return <Text style={{ fontSize: font.xs + 1, lineHeight: leading.xs, fontWeight: "500", color: colors.muted }}>{props.label}</Text>;
}

/** A field's hint under it. */
function FieldHint(props: { text: string }) {
  return <Text style={{ fontSize: font.xs, lineHeight: leading.xs + 1, color: colors.faint }}>{props.text}</Text>;
}

/**
 * The look every text field of a form shares (`Field`, a multi-line field): the field fill and hairline, a firmer edge
 * under the pointer, and on focus a stronger edge (`fieldFocus`) with no ring around it.
 */
const fieldLook = (): InputStyle => ({
  paddingHorizontal: 12,
  borderRadius: corner.field,
  borderCurve: "continuous",
  borderWidth: 1,
  borderColor: colors.fieldBorder,
  backgroundColor: colors.field,
  color: colors.text,
  transitionProperty: "border-color, outline-color",
  transitionDuration: 120,
});
const fieldHover = (): ViewStyle => ({ borderColor: alpha(colors.text, 0.24) });

function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  masked?: boolean;
  testID?: string;
  hint?: string;
  autoFocus?: boolean;
  keyboardType?: "email-address" | "number-pad" | "url";
  autoComplete?: "email" | "one-time-code" | "url";
  maxLength?: number;
  big?: boolean;
}) {
  return (
    <View style={{ gap: 6 }}>
      <FieldLabel label={props.label} />
      <Input
        testID={props.testID}
        value={props.value}
        masked={props.masked}
        autoFocus={props.autoFocus}
        keyboardType={props.keyboardType}
        autoComplete={props.autoComplete ?? "off"}
        maxLength={props.maxLength}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={props.placeholder}
        class="placeholder:text-faint"
        submitBehavior="submit"
        onSubmit={() => props.onSubmit?.()}
        onChange={({ value }) => props.onChange(value)}
        hoverStyle={fieldHover()}
        focusStyle={fieldFocus()}
        style={{
          ...fieldLook(),
          height: props.big ? 56 : touch ? 44 : 36,
          fontSize: controlFont,
          ...(props.big ? { fontSize: 26, letterSpacing: 10, textAlign: "center", fontVariant: ["tabular-nums"] } : {}),
        }}
      />
      <If when={props.hint}>
        <FieldHint text={props.hint!} />
      </If>
    </View>
  );
}

const RESEND = 60;

async function postJson(url: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  let r: Awaited<ReturnType<typeof hubFetch>>;
  try {
    r = await hubFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("unreachable");
  }
  let data: Record<string, unknown> = {};
  try {
    data = ((await r.json()) ?? {}) as Record<string, unknown>;
  } catch {
    /* no body */
  }
  return { status: r.status, data };
}

/** Login: the email gets a one-time code. On the web served by the hub the server is the page's own origin. */
function Login(props: { url: string; served: boolean; email: string; notice?: string; onLogin: (c: Config) => void }) {
  const url = signal(props.url);
  const editUrl = signal(!props.served);
  const email = signal(props.email);
  const code = signal("");
  const totp = signal(""); // the authenticator app's 6 digits: every sign-in needs it (bound on the host: noop 2fa setup)
  const step = signal<"email" | "code">("email");
  const error = signal(props.notice ?? "");
  const busy = signal(false);
  const wait = signal(0);
  let timer: ReturnType<typeof setInterval> | undefined;
  cleanup(() => clearInterval(timer));
  const server = () => normalizeUrl(url());
  const unreachable = () => L(`Can’t reach ${server()}. Check the address and your network.`, `连不上服务器 ${server()}，请检查地址和网络`);

  const viaCli = signal(false); // email not set up yet: the code is shown by `noop login` on the owner's machine
  const viaDemo = signal(false); // the demo server (address "demo"): any code works
  async function sendCode() {
    const e = email().trim();
    // The test account (App Review): straight into the on-device demo, whatever the server.
    if (!props.served && e.toLowerCase() === DEMO_EMAIL) return enterDemo();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return error.set(L("Enter a valid email address", "请填写有效的邮箱地址"));
    if (!server()) return error.set(L("Enter the server address", "请填写服务器地址"));
    busy.set(true);
    error.set("");
    try {
      const r = await postJson(`${server()}/api/auth/start`, { email: e });
      if (r.status === 429) throw new Error(String(r.data.error ?? L("Too many requests. Try again later.", "请求太频繁，请稍后再试")));
      const ip = ipBlocked(r.status, r.data);
      if (ip) throw new Error(L(`This device's public IP ${ip} isn't on the allow-list (HUB_ALLOW_IPS). Add it under Settings › IP allow-list on a device that can connect, then try again.`, `这台设备的出口 IP ${ip} 不在允许名单（HUB_ALLOW_IPS）里，在能连上的设备的 设置 › IP 白名单 里加进去后再试。`));
      if (r.data.error === "totp_not_setup") throw new Error(L("Two-step verification isn’t set up yet, so nobody can sign in. Run noop 2fa setup on your host first.", "还没有绑定两步验证，任何人都无法登录：先在你的主机上运行 noop 2fa setup"));
      if (r.status === 403) throw new Error(L("This email isn’t allowed to sign in", "这个邮箱不允许登录"));
      if (r.status === 503) throw new Error(L("The server can’t send email yet, so email sign-in isn’t available", "服务器还没有配置发信，暂时无法用邮箱登录"));
      if (r.status >= 400) throw new Error(L(`The server returned ${r.status}. This address may not be a noop server.`, `服务器返回 ${r.status}，这个地址可能不是 noop`));
      await Storage.setItem(KEYS.email, e);
      viaCli.set(r.data.delivery === "cli");
      viaDemo.set(r.data.delivery === "demo");
      code.set("");
      step.set("code");
      wait.set(RESEND);
      clearInterval(timer);
      timer = setInterval(() => {
        wait.update((w) => Math.max(0, w - 1));
        if (untracked(wait) === 0) clearInterval(timer);
      }, 1000);
    } catch (err) {
      error.set(err instanceof Error && err.message !== "unreachable" ? err.message : unreachable());
    } finally {
      busy.set(false);
    }
  }

  async function verify() {
    const c = code().toUpperCase().replace(/[^A-Z0-9]/g, ""), t = totp().replace(/\D/g, "");
    if (c.length !== CODE_LEN || t.length !== 6 || busy()) return;
    busy.set(true);
    error.set("");
    try {
      const r = await postJson(`${server()}/api/auth/verify`, { email: email().trim(), code: c, totp: t });
      if (r.status === 401) throw new Error(typeof r.data.error === "string" ? r.data.error : L("The code is wrong or expired. Enter it again.", "验证码不对或已过期，请重新输入"));
      if (r.status === 403 && typeof r.data.error === "string") throw new Error(r.data.error);
      if (r.status === 429) throw new Error(String(r.data.error ?? L("Too many attempts. Try again later.", "尝试太频繁，请稍后再试")));
      if (r.status >= 400 || typeof r.data.session !== "string") throw new Error(L(`The server returned ${r.status}`, `服务器返回 ${r.status}`));
      await Storage.setItem(KEYS.url, server());
      await Storage.setItem(KEYS.token, r.data.session);
      props.onLogin({ url: server(), token: r.data.session });
    } catch (err) {
      totp.set(""); // a TOTP is good for 30 s: retype it; the email code stays (it survives a wrong TOTP)
      error.set(err instanceof Error && err.message !== "unreachable" ? err.message : unreachable());
    } finally {
      busy.set(false);
    }
  }
  /** The in-app demo server: a simulated team, nothing leaves the device (src/state/demo.ts). */
  async function enterDemo() {
    await Storage.setItem(KEYS.email, DEMO_EMAIL);
    await Storage.setItem(KEYS.url, DEMO_URL);
    await Storage.setItem(KEYS.token, DEMO_TOKEN);
    props.onLogin({ url: DEMO_URL, token: DEMO_TOKEN });
  }
  const onCode = (v: string) => {
    const c = v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, CODE_LEN);
    code.set(c);
    if (c.length === CODE_LEN && totp().length === 6) verify();
  };
  const onTotp = (v: string) => {
    const t = v.replace(/\D/g, "").slice(0, 6);
    totp.set(t);
    if (t.length === 6 && code().length === CODE_LEN) verify();
  };

  return (
    <Scroll style={{ flex: 1, backgroundColor: colors.background }} keyboardShouldPersistTaps="handled">
      <View style={{ minHeight: windowSize().height - (touch ? safeArea().top : 0), alignItems: "center", justifyContent: "center", paddingHorizontal: 16, paddingTop: 48, paddingBottom: 48 }}>
        <View style={{ width: "100%", maxWidth: 440, gap: 24 }}>
          <View style={{ alignItems: "center", gap: 12 }}>
            <Mark size={48} />
            <Text style={{ fontSize: 28, fontWeight: "600", color: colors.text, letterSpacing: -0.3 }}>{L("Sign in to Noop", "登录 Noop")}</Text>
            <Text style={{ fontSize: 15.5, lineHeight: 23, color: colors.muted, textAlign: "center" }}>
              {step() === "email" ? L("Sign in with email. We’ll send you an 8-character code.", "用邮箱登录：我们会发一个 8 位验证码给你（字母和数字）。") : viaDemo() ? L(`Demo server: enter ${DEMO_CODE} and ${DEMO_TOTP}.`, `演示服务器：验证码填 ${DEMO_CODE}，两步验证码填 ${DEMO_TOTP}。`) : viaCli() ? L("Email isn’t set up yet. Run noop login in your host’s terminal to see the code.", "还没配置发信邮箱：在你的主机终端运行 noop login 查看验证码。") : L(`We sent a code to ${email().trim()}. Check your email.`, `验证码已发到 ${email().trim()}，请查收邮件。`)}
            </Text>
          </View>
          <View style={{ gap: 18, padding: 22, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
            <If
              when={step() === "code"}
              else={
                <>
                  <Field
                    label={L("Email", "邮箱")}
                    value={email()}
                    onChange={(v) => email.set(v)}
                    onSubmit={sendCode}
                    placeholder="you@example.com"
                    keyboardType="email-address"
                    autoComplete="email"
                    autoFocus
                    testID="email"
                  />
                  <If
                    when={editUrl()}
                    else={
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Indicator status="online" />
                        <Text style={{ flex: 1, fontSize: 14, color: colors.muted, numberOfLines: 1 }}>{L(`Server: ${server()}`, `服务器：${server()}`)}</Text>
                        <View role="button" accessibilityLabel={L("Change server", "更改服务器")} onPress={() => editUrl.set(true)} hoverStyle={hovered()} style={{ height: 30, justifyContent: "center", paddingHorizontal: 8, borderRadius: 6 }}>
                          <Text style={{ fontSize: 14, fontWeight: "500", color: colors.accent }}>{L("Change", "更改")}</Text>
                        </View>
                      </View>
                    }
                  >
                    <Field label={L("Server address", "服务器地址")} value={url()} onChange={(v) => url.set(v)} onSubmit={sendCode} placeholder={L("https://noop.<your-account>.workers.dev", "https://noop.<你的账号>.workers.dev")} keyboardType="url" testID="url" hint={L("Your noop address. It’s shown after install, or run noop status --brief on the host.", "你的 noop 地址：安装完成时显示，也可以在主机上运行 noop status --brief 查看")} autoComplete="url" />
                  </If>
                </>
              }
            >
              <View style={{ gap: 6 }}>
                <FieldLabel label={L("Code", "验证码")} />
                <CodeField
                  length={CODE_LEN}
                  validationType="alphanumeric"
                  groups={2}
                  value={code()}
                  onChange={onCode}
                  autoFocus
                  accessibilityLabel={L(`Email code, ${CODE_LEN} letters and digits`, `邮箱验证码，${CODE_LEN} 位字母和数字`)}
                  testID="code"
                />
              </View>
              <View style={{ gap: 6 }}>
                <FieldLabel label={L("Authenticator code", "两步验证码（验证器 App）")} />
                <CodeField
                  length={6}
                  groups={2}
                  value={totp()}
                  onChange={onTotp}
                  accessibilityLabel={L("Authenticator code, 6 digits", "两步验证码，6 位数字")}
                  testID="totp"
                />
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View role="button" accessibilityLabel={L("Use another email", "换个邮箱")} onPress={() => { step.set("email"); error.set(""); }} hoverStyle={hovered()} style={{ height: 30, justifyContent: "center", paddingHorizontal: 8, borderRadius: 6 }}>
                  <Text style={{ fontSize: 14, color: colors.muted }}>{L("‹ Use another email", "‹ 换个邮箱")}</Text>
                </View>
                <View style={{ flex: 1 }} />
                <View
                  role="button"
                  testID="resend"
                  accessibilityLabel={L("Resend", "重新发送")}
                  accessibilityState={{ disabled: wait() > 0 }}
                  onPress={() => wait() === 0 && !busy() && sendCode()}
                  hoverStyle={wait() ? undefined : hovered()}
                  style={{ height: 30, justifyContent: "center", paddingHorizontal: 8, borderRadius: 6 }}
                >
                  <Text style={{ fontSize: 14, fontWeight: "500", color: wait() ? colors.faint : colors.accent, fontVariant: ["tabular-nums"] }}>
                    {wait() ? L(`Resend (${wait()}s)`, `重新发送（${wait()}s）`) : L("Resend", "重新发送")}
                  </Text>
                </View>
              </View>
            </If>
            <If when={error()}>
              <View style={{ paddingHorizontal: 12, paddingVertical: 10, borderRadius: radius.control, backgroundColor: tints.danger }}>
                <Text testID="login-error" style={{ fontSize: 14, lineHeight: 20, color: colors.danger }}>{error()}</Text>
              </View>
            </If>
            <If
              when={step() === "code"}
              else={<Button testID="send-code" label={busy() ? L("Sending…", "发送中…") : L("Send code", "发送验证码")} variant="primary" loading={busy()} grow onPress={sendCode} />}
            >
              <Button testID="verify" label={busy() ? L("Signing in…", "登录中…") : L("Sign in", "登录")} variant="primary" loading={busy()} disabled={code().length !== CODE_LEN || totp().length !== 6} grow onPress={verify} />
            </If>
          </View>
          <If when={!props.served && step() === "email"}>
            <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 4 }}>
              <Text style={{ fontSize: 14, color: colors.muted }}>{L("No Noop server yet?", "还没有 Noop 服务器？")}</Text>
              <View role="button" testID="try-demo" accessibilityLabel={L("Try the demo", "试用演示")} onPress={enterDemo} hoverStyle={hovered()} style={{ height: 30, justifyContent: "center", paddingHorizontal: 6, borderRadius: 6 }}>
                <Text style={{ fontSize: 14, fontWeight: "500", color: colors.accent }}>{L("Try the demo", "试用演示")}</Text>
              </View>
            </View>
          </If>
        </View>
      </View>
    </Scroll>
  );
}

// ---------------------------------------------------------------- app

function Connected(props: { config: Config; openRef: string | null; onExpired: () => void; onLogout: () => void; onTray: (chat: TrayChat | null) => void; onMenu: (chat: MenuChat | null) => void }) {
  const hub = createHub(props.config);
  cleanup(hub.dispose);
  // The service worker answers decisions from notifications with the session.
  hostCall("setSession", { session: props.config.token, origin: props.config.url });
  // A 401 on any call: the session is gone, back to the login.
  effect(() => {
    if (hub.conn() === "unauthorized") props.onExpired();
  });
  return (
    <Chat
      hub={hub}
      openRef={props.openRef}
      onConnection={props.onExpired}
      onTray={props.onTray}
      onMenu={props.onMenu}
      onDisconnect={async () => {
        const off = await hostCall<{ endpoint: string | null }>("pushDisable");
        if (off?.endpoint) await hub.api("POST", "/api/push/unsubscribe", { endpoint: off.endpoint });
        await hostCall("setSession", { session: null });
        for (const id of [...showing]) closeNotification(id);
        setBadge(0);
        await hub.logout();
        clearDocCache();
        props.onLogout();
      }}
    />
  );
}

function App() {
  if (hasWindow) {
    // macOS: the traffic lights in line with the sidebar rows' icons (a row's 10 pt margin and 10 pt padding), shown or
    // folded sidebar alike, so they also sit inside the chat card's corner when it is folded; centred on the header
    // row (26 pt down).
    currentWindow().set({ title: "Noop", titleBar: { style: "hidden", height: size.bar, ...(platform.os === "macos" ? { controlsOffset: { x: 20, y: 19 } } : {}) } });
    // The window's background is the system's material (`nsh.json` `window.backdrop`, which Windows needs when the
    // window is made): macOS's sidebar material and Windows 11's Acrylic, what is behind the window blurred through it
    // (Mica only tints the window with the wallpaper).
    if (windowMaterial) currentWindow().set({ backdrop: platform.os === "windows" ? "popover" : "sidebar" });
    keepMainWindow();
  }
  Scrollbar.setTheme(scrollbarTheme);
  watchUpdates();
  const trayChat = signal<TrayChat | null>(null);
  setupTray(trayChat);
  const menuChat = signal<MenuChat | null>(null);
  setupAppMenu(menuChat, () => ({
    appearance: themePref(),
    setAppearance: setTheme,
    toggleAppearance: toggleTheme,
    lang: lang(),
    setLang: pickLang,
    checkForUpdates: () => void (promptForUpdate ? askForUpdate(false) : updates.check()),
    open: (url) => void openUrl(url).catch(() => {}),
  }));
  const ready = signal(false);
  const config = signal<Config | null>(null);
  const url = signal("");
  const served = signal(false);
  const email = signal("");
  const notice = signal("");
  let openRef: string | null = null;
  // Analytics: a screen view per page (login, chat, a task...), flushed in batches and when the app goes to the background.
  useNsMetry(nsmetry);
  useScreenTracking(nsmetry, () => (!ready() ? null : config() ? chatScreen() : "/login"));
  loadConfig().then(async (r) => {
    openRef = r.ref;
    parkedRealUrl.set((await Storage.getItem(REAL.url)) || null);
    config.set(r.config);
    url.set(r.config?.url ?? r.suggested);
    served.set(r.served);
    email.set(r.email);
    ready.set(true);
  });
  switchHub = (c) => {
    // Unmount the old hub first so its socket closes, then mount the new one.
    ready.set(false);
    config.set(null);
    setTimeout(() => {
      url.set(c.url);
      config.set(c);
      ready.set(true);
    }, 0);
  };
  async function forget(message: string) {
    await Storage.removeItem(KEYS.token);
    await Storage.removeItem(REAL.url);
    await Storage.removeItem(REAL.token);
    await Storage.removeItem(REAL.email);
    parkedRealUrl.set(null);
    email.set((await Storage.getItem(KEYS.email)) ?? untracked(email));
    notice.set(message);
    config.set(null);
  }
  return (
    // Windows, signed in: the chat's own tint lies over the window's Acrylic, which an opaque fill here would hide.
    <View style={{ flex: 1, backgroundColor: platform.os === "windows" && windowMaterial && config() ? "transparent" : colors.background, paddingTop: touch && !(systemHeader && config()) ? safeArea().top : 0 }}>
      <If when={ready()}>
        <If
          when={config()}
          else={
            <Login
              url={url()}
              served={served()}
              email={email()}
              notice={notice()}
              onLogin={(c) => {
                notice.set("");
                url.set(c.url);
                config.set(c);
              }}
            />
          }
        >
          {(c) => <Connected config={c()} openRef={openRef} onExpired={() => forget(L("Your session expired. Please sign in again.", "登录已过期，请重新登录"))} onLogout={() => forget("")} onTray={(chat) => trayChat.set(chat)} onMenu={(chat) => menuChat.set(chat)} />}
        </If>
      </If>
    </View>
  );
}

mount(App);

/** A small section label on the task page: a quiet uppercase-weight title, an optional count or detail, and, when it
 * folds a section, a chevron that turns with it. The whole row is the hit target. */
function SectionHead(props: { label: string; detail?: string; count?: number; open?: boolean; onPress?: () => void; testID?: string }) {
  const foldable = () => props.onPress !== undefined;
  return (
    <View testID={props.testID} role={foldable() ? "button" : undefined} accessibilityState={foldable() ? { expanded: !!props.open } : undefined}
      onPress={props.onPress} hoverStyle={foldable() ? { opacity: 0.8 } : undefined}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 2, cursor: foldable() ? "pointer" : undefined }}>
      <Text style={{ fontSize: 12, fontWeight: "600", letterSpacing: 0.3, color: colors.muted }}>{props.label}</Text>
      <If when={props.count}><Text style={{ fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{String(props.count)}</Text></If>
      <If when={props.detail}><Text style={{ fontSize: 12, color: colors.faint }}>{"· " + props.detail}</Text></If>
      <If when={foldable()}>
        <View style={{ transform: [{ rotate: props.open ? "0deg" : "-90deg" }] }}><Icon name="chevron-down" size={11} tint={colors.faint} /></View>
      </If>
    </View>
  );
}

/** A task's reports and files under a small head, hung off a thin rail on the left like a task's own outputs; a report
 * opens in the reader, a file opens itself. Three at most, the rest behind "Show all". */
/** The head's "Decisions & updates": each question the task asked, a time, and what the owner chose (or that it waits),
 *  then where the last run ended. A small mark tells answered, waiting and ignored apart by shape, not only by color. */
function TaskDecisions(props: { items: { ref: string; ts: string; question: string; answer: string | null; ignored: boolean }[]; result: { ts: string; status: string; summary: string } | null; pending: (ref: string) => boolean }) {
  const row = (mark: JSX.Element, time: string, title: string, detail: string, tint: string, testID: string) => (
    <View testID={testID} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
      <View style={{ width: 16, height: 20, alignItems: "center", justifyContent: "center" }}>{mark}</View>
      <View style={{ flexShrink: 1, minWidth: 0, flexGrow: 1, gap: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text style={{ flexShrink: 1, minWidth: 0, flexGrow: 1, fontSize: 13.5, lineHeight: 20, color: colors.text }}>{title}</Text>
          <Text style={{ flexShrink: 0, fontSize: 12, color: colors.faint, fontVariant: ["tabular-nums"] }}>{time}</Text>
        </View>
        <Text style={{ fontSize: 13, lineHeight: 19, color: tint }}>{detail}</Text>
      </View>
    </View>
  );
  const ring = (c: string) => <View style={{ width: 13, height: 13, borderRadius: 7, borderWidth: 1.5, borderColor: c }} />;
  const check = (c: string) => <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: c, alignItems: "center", justifyContent: "center" }}><Icon name="check" size={9} tint="#ffffff" weight={3} /></View>;
  const failed = () => props.result && /fail|error/i.test(props.result.status);
  return (
    <View testID="task-decisions" style={{ marginTop: 18, gap: 8 }}>
      <SectionHead label={L("Decisions & updates", "决定与更新")} count={props.items.length} />
      <View style={{ gap: 10 }}>
        <Each of={props.items}>
          {(d) => d().answer === null
            ? row(ring(colors.warn), clock(d().ts), d().question, props.pending(d().ref) ? L(`${d().ref} · Needs your decision`, `${d().ref} · 等你决定`) : d().ref, colors.warn, "task-decision")
            : row(d().ignored ? ring(colors.faint) : check(colors.up), clock(d().ts), d().question, `${d().ref} · ${d().answer}`, colors.muted, "task-decision")}
        </Each>
        <If when={props.result}>
          {(r) => row(failed() ? <Icon name="close" size={12} tint={colors.danger} weight={2.5} /> : check(colors.muted), clock(r().ts), L("Result", "结果"), firstLine(r().summary), failed() ? colors.danger : colors.muted, "task-result")}
        </If>
      </View>
    </View>
  );
}

function TaskOutputs(props: { hub: Hub; paths: string[] }) {
  const all = signal(false);
  const shown = () => (all() ? props.paths : props.paths.slice(0, 3));
  return (
    <View testID="task-outputs" style={{ marginTop: 18, gap: 8 }}>
      <SectionHead label={L("Outputs", "产物")} count={props.paths.length} />
      <View style={{ gap: 6, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: alpha(colors.text, 0.1), marginLeft: 4 }}>
        <Each of={shown()}>
          {(p) => {
            const src = mediaUrl(props.hub.cfg.url, props.hub.cfg.token, p());
            return isDoc(p()) ? <DocAttachment testID="task-output" src={src} name={attachmentName(p())} /> : <FileAttachment testID="task-output" src={src} name={attachmentName(p())} />;
          }}
        </Each>
        <If when={props.paths.length > 3 && !all()}>
          <View testID="task-outputs-more" role="button" onPress={() => all.set(true)} hoverStyle={{ opacity: 0.8 }} style={{ alignSelf: "flex-start", paddingVertical: 2, cursor: "pointer" }}>
            <Text style={{ fontSize: 12.5, color: colors.muted }}>{L(`Show all ${props.paths.length}`, `显示全部 ${props.paths.length} 个`)}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}

/** The running agent's plan as a checklist: a filled check when done, a spinner on the step in progress, an empty ring
 * for what is still ahead. A count above it says how far along the run is. */
function PlanList(props: { items: { text: string; state: "done" | "active" | "todo" }[] }) {
  const done = () => props.items.filter((i) => i.state === "done").length;
  return (
    <View testID="task-plan" style={{ marginTop: 14, paddingHorizontal: 14, paddingVertical: 12, gap: 8, borderRadius: radius.inset, backgroundColor: colors.inset }}>
      <SectionHead label={L("Plan", "计划")} detail={L(`${done()} of ${props.items.length} done`, `已完成 ${done()}/${props.items.length}`)} />
      <Each of={props.items}>
        {(it) => (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
            <View style={{ width: 16, height: 20, alignItems: "center", justifyContent: "center" }}>
              <If when={it().state === "active"} else={
                <If when={it().state === "done"} else={<View style={{ width: 13, height: 13, borderRadius: 7, borderWidth: 1.5, borderColor: colors.faint }} />}>
                  <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: colors.up, alignItems: "center", justifyContent: "center" }}><Icon name="check" size={9} tint="#ffffff" weight={3} /></View>
                </If>
              }>
                <Spinner size={13} tint={colors.accent} />
              </If>
            </View>
            <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 13.5, lineHeight: 20,
              color: it().state === "active" ? colors.text : colors.muted, fontWeight: it().state === "active" ? "500" : "400" }}>{it().text}</Text>
          </View>
        )}
      </Each>
    </View>
  );
}
