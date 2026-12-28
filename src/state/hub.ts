// noop: the server's shapes and the pure logic of the timeline (no UI, no I/O), shared by App.tsx and the tests.
import { L } from "./i18n";
import { isWaiting } from "./badge";

export type Kind = "notice" | "decision" | "menu" | "proposals" | "login" | "owner" | "system";

export type HubEvent = {
  id: string;
  client_id?: string;
  ts: string;
  from: string;
  kind: Kind;
  text: string;
  ref?: string;
  priority?: string;
  /** Said inside a task's own conversation: on the task page, not in the main channel. */
  thread?: boolean;
  /** Said in a channel (its slug): shown there only, never in the main chat. */
  channel?: string;
  options?: string[];
  attachments?: string[];
  /** Why the card `ref` was withdrawn: nothing is left to answer (the hub's decisions.tellWithdrawn). */
  withdrawn?: string;
};

export type HostInfo = {
  host: string;
  caps: string[];
  /** The fleet's primary: it runs the server, routines and the judge. */
  primary?: boolean;
  seen?: string;
  busy?: number;
  stats?: { loadRatio?: number; load1?: number; cores?: number; memFreePct?: number; diskFreeGB?: number; diskFreePct?: number; [k: string]: unknown };
  os?: string;
  arch?: string;
  /** Its private IPv4 address on the local network, when the machine found one. */
  lan?: string;
  clis?: string[];
  accounts?: { cli: string; name: string; label?: string; state: "ok" | "cooldown" | "login" | "off"; until?: string; model?: string;
    /** How it signs in, as whom (email or API host, never a secret), the owner's pinned mode, and whether the next run uses it. */
    auth?: "oauth" | "api"; identity?: string; mode?: "auto" | "oauth" | "api"; active?: boolean }[];
  running?: { id: string; title: string; agent: string; started?: string; activity?: Activity }[];
  recent?: { id: string; title: string; state?: string; finished?: string }[];
  /** The code the machine runs: its git commit, and that commit on GitHub. */
  rev?: string;
  rev_url?: string;
  /** Its progress on the owner's latest "update every machine". */
  update?: { at: string; ts: string; state: string; detail?: string; from?: string };
};

/** A running agent's latest sign of life, and (Claude) the step it took. */
export type Activity = { at: string; step?: string; steps?: number; model?: string;
  /** Claude's plan for the run (its latest TodoWrite), in order. */
  plan?: { text: string; state: "done" | "active" | "todo" }[] };

/** "最近：Bash · gh pr checks 814 · 2 分钟前"; quiet for 10+ minutes reads as such (the fleet stops it at 20 and runs it again). */
export function activityLine(a: Activity | undefined, now = Date.now()): { text: string; quiet: boolean } | null {
  if (!a?.at) return null;
  const min = Math.max(0, Math.floor((now - Date.parse(a.at)) / 60_000));
  const when = min < 1 ? L("just now", "刚刚") : L(`${min} min ago`, `${min} 分钟前`);
  if (min >= 10) return { text: L(`Quiet for ${min} min${a.step ? `, last step: ${a.step}` : ""}; after 20 min it is stopped and run again`, `已经 ${min} 分钟没有动静${a.step ? `，最后一步：${a.step}` : ""}；20 分钟没动静会自动中止并接着跑`), quiet: true };
  return { text: a.step ? L(`Latest: ${a.step} · ${when}`, `最近：${a.step} · ${when}`) : L(`Output · ${when}`, `最近有输出 · ${when}`), quiet: false };
}

export type TaskInfo = {
  id: string; title: string; agent: string; host?: string; state?: string;
  /** state "nohost": what the task needs that no online machine has ("os:windows"). */
  needs?: string;
  started?: string; created?: string; finished?: string; updated?: string; attempt?: string; decision?: string; cli?: string; model?: string;
  request?: string;
  /** history rows: the latest run's summary, one line. */
  summary?: string;
  /** state "active": its agent's latest sign of life. */
  activity?: Activity;
  runs?: { ts: string; host: string; cli: string; status: string; summary: string }[];
  steps?: { day?: string; time?: string; host?: string; kind?: string; text: string }[];
};

const ATTACHED = /\n*Attached images from the owner \(absolute paths[^\n]*\n((?:- [^\n]*(?:\n|$))+)/;

/**
 * A task request made from a chat message lists the owner's images as host paths for the agent (server `withAttachments`).
 * The app cannot open those: it drops the list from the text and shows the images from the server's media instead, which
 * keeps the same file names.
 */
export function requestAttachments(request: string): { text: string; attachments: string[] } {
  const m = request.match(ATTACHED);
  if (!m) return { text: request, attachments: [] };
  const attachments = m[1].split("\n").map((l) => l.replace(/^- /, "").trim())
    .filter((l) => l.startsWith("/") && !l.startsWith("("))
    .map((l) => `/media/${l.slice(l.lastIndexOf("/") + 1)}`);
  return { text: request.replace(m[0], m.index! + m[0].length < request.length ? "\n\n" : "").trim(), attachments };
}

/** A task is one chronological conversation, including results missing from the live feed. */
export function taskConversation(task: TaskInfo, events: HubEvent[]): HubEvent[] {
  const all = [...events];
  const same = (text: string) => all.some((e) => e.text.trim() === text.trim());
  // The notice that reported a run repeats its summary, with the task title on the line before it and
  // "Waiting on"/"等待: …" after it when the run parked; compare inside the event text too, or the result shows twice.
  const shown = (text: string) => { const s = text.trim(); return !!s && (same(s) || all.some((e) => e.text.includes(s))); };
  if (task.request && !same(task.request)) {
    const { text, attachments } = requestAttachments(task.request);
    all.push({
      id: `request:${task.id}`, ts: task.created ?? task.started ?? events[0]?.ts ?? "1970-01-01T00:00:00Z",
      from: "owner", kind: "owner", ref: task.id, text, ...(attachments.length ? { attachments } : {}),
    });
  }
  for (const [i, run] of (task.runs ?? []).entries()) {
    if (!run.summary || shown(run.summary)) continue;
    all.push({ id: `run:${task.id}:${i}:${run.ts}`, ts: run.ts, from: `${task.agent}@${run.host}`,
      kind: "notice", ref: task.id, text: run.summary });
  }
  return all.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

export type Status = {
  channels_revision?: string;
  tasks: Record<"proposed" | "inbox" | "active" | "blocked" | "failed" | "done", number>;
  active: TaskInfo[];
  recent?: TaskInfo[];
  decisions: { id: string; kind: string; question?: string; held: boolean; task?: string }[];
  hosts: HostInfo[];
  /** The owner's latest "update every machine" request. */
  update?: { at: string };
};

/** An item id the owner answers: decisions, proposals (lists to approve) and logins. */
export const ITEM_ID = /^[DLP]-[A-Z]?\d{4}$/;
const LEADING_ID = /^\s*([DLP]-[A-Z]?\d{4})\b/;

/** Events that ask the owner something, shown as a card with buttons. */
export function isAsk(e: HubEvent): boolean {
  return !!e.ref && ITEM_ID.test(e.ref) && ["decision", "menu", "proposals", "login"].includes(e.kind);
}

/** The one-tap answers of an ask: numbers (and all / none) for menus and proposals, letters for decisions. */
export function choicesOf(e: HubEvent): string[] {
  const o = e.options ?? [];
  if (e.kind === "menu" || e.kind === "proposals") {
    const nums = o.map((x) => (x.match(/^\s*(\d+|all|none)\b/i) ?? [])[1]).filter((x): x is string => !!x);
    const rank = (x: string) => (/^\d+$/.test(x) ? 0 : x.toLowerCase() === "all" ? 1 : 2);
    return [...new Set(nums.map((x) => (/^\d+$/.test(x) ? x : x.toLowerCase())))].sort((a, b) => rank(a) - rank(b));
  }
  return [...new Set(o.map((x) => (x.match(/^\s*([A-Z])\s*[:：.]/) ?? [])[1]).filter((x): x is string => !!x))];
}

/** The option the team recommends ("Recommended: B" or "建议：B" in the text), if any. */
export function recommended(e: HubEvent): string | null {
  const m = (e.text ?? "").match(/(?:建议：|Recommended: )\*?([^*\s　]+)/);
  return m ? m[1].split(/[,，]/)[0] : null;
}

export const choiceLabel = (c: string) => (c === "all" ? L("All", "全部") : c === "none" ? L("None", "都不要") : c);

/** The ids with nothing left to answer: the owner answered them (from the owner's own messages), or the team withdrew them. */
export function answeredIds(events: HubEvent[]): Set<string> {
  const done = new Set<string>();
  for (const e of events) {
    if (e.withdrawn && e.ref) done.add(e.ref);
    if (e.kind !== "owner") continue;
    if (e.ref) done.add(e.ref);
    const m = e.text.match(LEADING_ID);
    if (m) done.add(m[1]);
  }
  return done;
}

/** The notice that withdrew a card, if it was. */
export const withdrawalOf = (events: HubEvent[], ref: string): HubEvent | undefined => events.find((e) => e.withdrawn && e.ref === ref);

export { answerOf } from "./answers";

export const TAGS = (): Partial<Record<Kind, string>> => ({ decision: L("Decide", "需要决定"), menu: L("Next", "下一步"), proposals: L("Approve", "待批准"), login: L("Login", "登录") });

export const isHub = (from: string) => /^hub/.test(from);
export const displayName = (from: string) => from.replace(/@.*/, "");
export const initials = (from: string) => (from || "?").replace(/@.*/, "").slice(0, 2).toUpperCase();
export const isVideo = (url: string) => /\.(mp4|webm|mov)(\?|$)/i.test(url);
/** A sound file: played inline in its message by an audio card, never handed to the image decoder or the browser. */
export const isAudio = (url: string) => /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac)(\?|$)/i.test(url);

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const timeOf = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** A moment with its date, e.g. "Dec 5 16:02" / "12 月 5 日 16:02"; the year only when it is not this year. */
export function dateTimeOf(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const mon = MONTHS[d.getMonth()], m = d.getMonth() + 1, day = d.getDate(), y = d.getFullYear();
  const date = y === now.getFullYear() ? L(`${mon} ${day}`, `${m} 月 ${day} 日`) : L(`${mon} ${day}, ${y}`, `${y} 年 ${m} 月 ${day} 日`);
  return `${date} ${timeOf(iso)}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayLabel(key: string, now = new Date()): string {
  if (key === dayKey(now.toISOString())) return L("Today", "今天");
  const y = new Date(now.getTime() - 86400000);
  if (key === dayKey(y.toISOString())) return L("Yesterday", "昨天");
  const [yy, mm, dd] = key.split("-").map(Number);
  const mon = MONTHS[mm - 1];
  return yy === now.getFullYear() ? L(`${mon} ${dd}`, `${mm} 月 ${dd} 日`) : L(`${mon} ${dd}, ${yy}`, `${yy} 年 ${mm} 月 ${dd} 日`);
}

/** Days as whole numbers, so the gap between two day keys is a subtraction. */
const dayNumber = (key: string) => { const [y, m, d] = key.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

/** A run of days in a newest-first list: `newest` and `oldest` are day keys, equal for a single day. */
export type DayGroup<T> = { key: string; newest: string; oldest: string; items: T[] };

/**
 * Groups a newest-first list by day. A day with fewer than `min` items joins the
 * nearer of its neighbouring groups (by days apart; the newer one on a tie), so the
 * list isn't cut into many tiny sections.
 */
export function groupByDay<T>(items: T[], dateOf: (t: T) => string, min = 3): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const t of items) {
    const d = dateOf(t) ? dayKey(dateOf(t)) : "";
    const last = groups[groups.length - 1];
    if (last && last.oldest === d) last.items.push(t);
    else groups.push({ key: d, newest: d, oldest: d, items: [t] });
  }
  for (;;) {
    const i = groups.findIndex((g) => g.items.length < min);
    if (i < 0 || groups.length < 2) break;
    const gap = (a: string, b: string) => (a && b ? Math.abs(dayNumber(a) - dayNumber(b)) : Infinity);
    const before = i > 0 ? gap(groups[i - 1].oldest, groups[i].newest) : Infinity;
    const after = i < groups.length - 1 ? gap(groups[i].oldest, groups[i + 1].newest) : Infinity;
    const j = before <= after ? i - 1 : i; // merge groups[j] and groups[j + 1]
    const a = groups[j], b = groups[j + 1];
    groups.splice(j, 2, { key: `${a.newest}~${b.oldest}`, newest: a.newest, oldest: b.oldest, items: [...a.items, ...b.items] });
  }
  return groups;
}

/** The heading of a day group: one day, or a range like "Nov 8 – Nov 6". */
export function dayRangeLabel(newest: string, oldest: string, now = new Date()): string {
  if (!newest) return L("Unknown date", "未知日期");
  return newest === oldest || !oldest ? dayLabel(newest, now) : `${dayLabel(newest, now)} – ${dayLabel(oldest, now)}`;
}

/** The timeline's rows: the events with a separator before each new day. */
export type Row = { key: string; day: string } | { key: string; event: HubEvent };
export function rows(events: HubEvent[]): Row[] {
  const out: Row[] = [];
  let last = "";
  for (const e of events) {
    const d = dayKey(e.ts);
    if (d !== last) out.push({ key: `day:${d}`, day: d });
    last = d;
    out.push({ key: e.id, event: e });
  }
  return out;
}

/** Merge newly fetched or pushed events into the timeline: no duplicates, ordered by time. */
export function merge(events: HubEvent[], incoming: HubEvent[]): HubEvent[] {
  if (!incoming.length) return events;
  const seen = new Set(events.map((e) => e.id));
  const add = incoming.filter((e) => !seen.has(e.id));
  if (!add.length) return events;
  const all = [...events, ...add];
  all.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  return all;
}

/** The time of a message sent now: the device's clock, but never before the newest message shown. A device a little behind
 *  the hub would otherwise sort what was just sent above it, out of sight, until the hub's own copy arrives. */
export function sentAt(events: readonly { ts: string }[], now = Date.now()): string {
  let newest = 0;
  for (const e of events) newest = Math.max(newest, Date.parse(e.ts) || 0);
  return new Date(Math.max(now, newest + 1)).toISOString();
}

/** Decisions waiting for the owner (held decisions and proposals). */
export const waiting = (s: Status | null) => (s?.decisions ?? []).filter(isWaiting);

export const osOf = (h: HostInfo) => (h.caps.find((c) => c.startsWith("os:")) ?? "").slice(3);
export const loadOf = (h: HostInfo) => Math.max(0, Math.min(100, Math.round((h.stats?.loadRatio ?? 0) * 100)));

export function greeting(hour = new Date().getHours()): string {
  return hour < 6 ? L("Up late", "夜深了") : hour < 12 ? L("Good morning", "早上好") : hour < 18 ? L("Good afternoon", "下午好") : L("Good evening", "晚上好");
}

/** "http://x:8787/" → "http://x:8787"; adds http:// when no scheme is given. */
export function normalizeUrl(url: string): string {
  let u = url.trim().replace(/\/+$/, "");
  if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u;
}

/** v=2: the hub also pushes {"$status": …} frames, so a connected client never polls /api/status. */
export const wsUrl = (base: string, token: string) =>
  `${base.replace(/^http/i, "ws")}/api/stream?v=2&token=${encodeURIComponent(token)}`;

export const mediaUrl = (base: string, token: string, path: string) =>
  /^(blob|data):/i.test(path)
    ? path // a local preview of an image not sent yet
    : `${/^https?:/i.test(path) ? path : base + path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;

// ---------------------------------------------------------------- attachments (images the owner sends with a message)

/** An image waiting in the composer (or in a held message): its bytes and a local URL that shows it. */
export type Attachment = { id: string; name: string; type: string; size: number; file: Blob; preview: string };

export const ATTACH_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACH_MAX_COUNT = 10;
const IMAGE_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", heif: "image/heif", bmp: "image/bmp",
};

/** The image type of a file, from its media type or else its name's extension; null when it is not an image (SVG is not taken). */
export function imageType(type: string | undefined, name: string): string | null {
  if (type && /^image\/[\w.+-]+$/i.test(type) && !/svg/i.test(type)) return type.toLowerCase();
  return IMAGE_EXT[(name.match(/\.(\w+)$/)?.[1] ?? "").toLowerCase()] ?? null;
}

/** A text file (Markdown, plain text) sent as a Markdown document: the name it goes by ("notes.txt" → "notes.md"), or null when it is not one. */
export function textDocName(type: string | undefined, name: string): string | null {
  const ext = (name.match(/\.(\w+)$/)?.[1] ?? "").toLowerCase();
  const byExt = ["md", "markdown", "txt", "text"].includes(ext);
  if (!byExt && !(type && /^text\/(markdown|x-markdown|plain)$/i.test(type.split(";")[0].trim()))) return null;
  const stem = (byExt ? name.slice(0, -ext.length - 1) : name.replace(/\.\w+$/, "")) || "pasted";
  return `${stem}.md`;
}

/** A paste this long goes with the message as a Markdown file, not into the box: it would bury the draft and the timeline. */
export const PASTE_FILE_CHARS = 4000;
export const PASTE_FILE_LINES = 80;
export function pasteAsFile(text: string): boolean {
  if (text.length > PASTE_FILE_CHARS) return true;
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0 && lines <= PASTE_FILE_LINES; i = text.indexOf("\n", i + 1)) lines++;
  return lines > PASTE_FILE_LINES;
}
/** `text` put in place of `start..end` of `value`; `at` is where the caret goes after it. */
export function insertText(value: string, text: string, sel: { start: number; end: number } | null): { value: string; at: number } {
  const start = Math.min(sel?.start ?? value.length, value.length);
  const end = Math.max(start, Math.min(sel?.end ?? start, value.length));
  return { value: value.slice(0, start) + text + value.slice(end), at: start + text.length };
}

/** Why a file cannot be attached ("" when it can). */
export function attachProblem(type: string | null, size: number, count: number): string {
  if (!type) return L("Only images can be sent", "只能发送图片");
  if (size > ATTACH_MAX_BYTES) return L("Images must be 10 MB or less", "图片不能超过 10 MB");
  if (count >= ATTACH_MAX_COUNT) return L(`Up to ${ATTACH_MAX_COUNT} images at a time`, `一次最多发送 ${ATTACH_MAX_COUNT} 张图片`);
  return "";
}

/** A `file:` URL as a local path ("file:///Users/a/My%20Shot.png" → "/Users/a/My Shot.png"; Windows drive paths too). */
export function filePath(uri: string): string {
  const p = decodeURIComponent(uri.replace(/^file:\/\/[^/]*/i, ""));
  return /^\/[A-Za-z]:\//.test(p) ? p.slice(1) : p;
}

// ---------------------------------------------------------------- team settings (GET / PUT /api/settings)

export type Autonomy = "onboarding" | "assisted" | "autonomous" | (string & {});
export type SettingsView = {
  current: Record<string, unknown>;
  effective: {
    agents: { id: string; title?: string; about?: string; clis: string[]; autonomy: Autonomy }[];
    autonomy: Autonomy;
    routines: { name: string; desc?: string; every: string; agent: string; enabled: boolean }[];
    max_parallel: number | null;
    media_days?: number;
    /** Machines and their task priority (higher takes tasks first; 0 by default). */
    hosts?: { host: string; priority: number; primary?: boolean; tags?: string[]; caps?: string[] }[];
    /** The primary's Slack connection and rules (backend/src/slack.ts); absent on an older primary. */
    slack?: SlackView;
    /** The primary's Discord community watch (backend/src/discord.ts); absent on an older primary. */
    discord?: DiscordView;
    /** Monitored GitHub repositories & default PR merge method (backend/src/prs.ts). */
    github?: { repos: string[]; default_merge_method: "squash" | "merge" | "rebase" };
  };
  options: { clis: string[][]; autonomy: string[] };
};

const CLI_LABELS = (): Record<string, string> => ({
  claude: L("Claude only", "仅 Claude"),
  "codex,claude": "Codex → Claude",
  "claude,codex": "Claude → Codex",
  codex: L("Codex only", "仅 Codex"),
});
export const cliKey = (clis: string[]) => clis.join(",");
export const cliLabel = (clis: string[]) => CLI_LABELS()[cliKey(clis)] ?? clis.join(" → ");
const AUTONOMY_LABELS = (): Record<string, string> => ({ onboarding: L("Onboarding", "学习期"), assisted: L("Assisted", "协助"), autonomous: L("Autonomous", "自主") });
export const autonomyLabel = (a: string) => AUTONOMY_LABELS()[a] ?? a;
export const INTERVALS = ["15m", "30m", "1h", "2h", "6h", "1d"];
const DAYS: Record<string, [string, string]> = { MON: ["Mon", "一"], TUE: ["Tue", "二"], WED: ["Wed", "三"], THU: ["Thu", "四"], FRI: ["Fri", "五"], SAT: ["Sat", "六"], SUN: ["Sun", "日"] };
/** A routine's schedule in words: "30m" → 每 30 分钟, "weekly FRI 17:00" → 每周五 17:00. */
export function everyLabel(every: string): string {
  const e = every.trim();
  let m = e.match(/^(\d+)\s*([mhd])$/);
  if (m) return m[1] === "1" ? { m: L("Every minute", "每分钟"), h: L("Hourly", "每小时"), d: L("Daily", "每天") }[m[2]]! : L(`Every ${m[1]} ${{ m: "min", h: "hours", d: "days" }[m[2]]}`, `每 ${m[1]} ${{ m: "分钟", h: "小时", d: "天" }[m[2]]}`);
  if (e === "hourly") return L("Hourly", "每小时");
  if ((m = e.match(/^daily\s+(\d\d?:\d\d)$/))) return L(`Daily ${m[1]}`, `每天 ${m[1]}`);
  if ((m = e.match(/^weekdays\s+(\d\d?:\d\d)$/))) return L(`Weekdays ${m[1]}`, `工作日 ${m[1]}`);
  if ((m = e.match(/^weekly\s+(\w{3})\s+(\d\d?:\d\d)$/i)) && DAYS[m[1].toUpperCase()]) {
    const [en, zh] = DAYS[m[1].toUpperCase()]!;
    return L(`Every ${en} ${m[2]}`, `每周${zh} ${m[2]}`);
  }
  return e;
}
export const intervalsWith = (every: string) => (INTERVALS.includes(every) ? INTERVALS : [...INTERVALS, every]);

/** The rules the primary reported, with the saved ones over them. A primary from before the app had the agent order
 *  reports `cli` as one name ("codex", "auto") and would save a list as "auto". `cli` is left out then, so the page
 *  hides the row until that primary updates. */
const withSaved = <T extends { cli?: string[] }>(reported: T, saved: object | undefined): T =>
  ({ ...reported, ...saved, ...(Array.isArray(reported.cli) ? {} : { cli: undefined }) });

/** The settings as the page shows them: what was saved (`current`) laid over what the primary last reported
 *  (`effective`). Through the cloud a save only updates `current` until the primary reports back, so every control
 *  that reads `effective` must find its saved value here, or it snaps back after "Saved". */
export function settingsShown(v: SettingsView): SettingsView {
  const current = (v.current ?? {}) as {
    clis?: { agents?: Record<string, string[]> };
    autonomy?: { agents?: Record<string, Autonomy> };
    routines?: Record<string, { enabled?: boolean; every?: string }>;
    host?: { max_parallel?: number };
    media_days?: number;
    fleet?: { host_priority?: Record<string, number>; host_tags?: Record<string, string[]> };
    slack?: Partial<SlackRules>;
    discord?: Partial<DiscordRules>;
  };
  const e = v.effective;
  // a rule the primary knows; `cli` saved as one name (before the app had the setting) shows as the primary reads it
  const savedRule = (rules: object) => ([k, x]: [string, unknown]) => k in rules && x !== undefined && x !== null && (k !== "cli" || Array.isArray(x));
  const dsaved = current.discord ?? {};
  const drules = e.discord && Object.fromEntries(Object.entries(dsaved).filter(savedRule(e.discord.rules)));
  const dstate = e.discord && typeof dsaved.enabled === "boolean" && dsaved.enabled !== e.discord.rules.enabled ? (dsaved.enabled ? "connecting" : "off") : e.discord?.state;
  const saved = current.slack ?? {};
  const rules = e.slack && Object.fromEntries(Object.entries(saved).filter(savedRule(e.slack.rules)));
  // turned on or off but the primary hasn't answered yet: say so instead of the old state
  const state = e.slack && typeof saved.enabled === "boolean" && saved.enabled !== e.slack.rules.enabled
    ? (saved.enabled ? "connecting" : "off") : e.slack?.state;
  return { ...v, effective: { ...e,
    agents: e.agents.map((a) => ({ ...a, clis: current.clis?.agents?.[a.id] ?? a.clis, autonomy: current.autonomy?.agents?.[a.id] ?? a.autonomy })),
    routines: e.routines.map((r) => ({ ...r, ...current.routines?.[r.name] })),
    max_parallel: current.host?.max_parallel ?? e.max_parallel,
    media_days: current.media_days ?? e.media_days,
    // the cloud answers a save with the saved `current` but the previous `effective` until the primary pushes again
    hosts: e.hosts?.map((h) => ({ ...h, priority: current.fleet?.host_priority?.[h.host] ?? h.priority, tags: current.fleet?.host_tags?.[h.host] ?? h.tags })),
    slack: e.slack && { ...e.slack, state: state!, rules: withSaved(e.slack.rules, rules) },
    discord: e.discord && { ...e.discord, state: dstate!, rules: withSaved(e.discord.rules, drules) },
  } };
}

/** The PUT bodies the settings screen sends (whitelisted keys of the hub). */
/** How long images are kept, in days: the choices and the one in force (7 by default). */
export const MEDIA_DAYS = [7, 14, 30, 90];
export const mediaDaysOf = (v: SettingsView | null | undefined): number => {
  const d = Number(v?.current?.media_days ?? v?.effective?.media_days);
  return MEDIA_DAYS.includes(d) ? d : 7;
};

/** `cli`: the AI CLIs its tasks run on, first choice first; empty = the lead's own order; absent on an older primary. */
export type SlackRules = { enabled: boolean; channels: string[]; daily_limit: number; signature: string; cli?: string[] };
/** One line of a Slack Check (backend/src/slack.ts `checkSlack`): id "app_token", "user_token", "scope:<s>" or "channel:<ID>". */
export type SlackCheckItem = { id: string; status: "ok" | "warn" | "fail"; detail?: string; code?: string };
export type SlackCheck = { at: string; items: SlackCheckItem[] };
export type SlackView = {
  state: "off" | "setup" | "connecting" | "connected" | "error";
  team?: string; user?: string; error?: string;
  /** allowed channels' names by ID, when the Slack app may read them */
  names?: Record<string, string>;
  /** the last Check (Settings → Slack → Check), from the primary */
  check?: SlackCheck;
  received: number; replied: number; waiting: number;
  rules: SlackRules;
  manifest: unknown;
};
/** The page on api.slack.com that creates the Noop app from its manifest, filled in. */
export const slackCreateUrl = (manifest: unknown) => `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
/** Channel IDs typed by the owner ("C0123ABCD, C0456" or links to them) → the IDs. */
export const slackChannels = (text: string): string[] => [...new Set((text.toUpperCase().match(/\b[CGD](?=[A-Z0-9]*\d)[A-Z0-9]{6,14}\b/g) ?? []))];
/** How Noop's default signature reads in Slack (backend/src/slack.ts `signature`), for the settings preview. */
export const slackSignature = (user?: string) => `🤖 Noop (lead) · Opus 5.6 acting for @${user || "you"}`;

export type DiscordGuildRule = { id: string; name?: string; channels: string[] };
export type DiscordRules = { enabled: boolean; guilds: DiscordGuildRule[]; daily_limit: number; signature: string; keywords?: string[]; cli?: string[] };
export type DiscordView = {
  state: "off" | "setup" | "connecting" | "connected" | "error";
  bot?: string; app?: string; error?: string;
  /** servers the bot is in, with their text and forum channels (for the channel picker) */
  guilds?: { id: string; name: string; channels: { id: string; name: string; forum?: boolean }[] }[];
  received: number; replied: number; waiting: number;
  rules: DiscordRules;
  permissions: string;
};
/** The page that adds the bot to a server with the minimum permissions (backend/src/discord.ts `inviteUrl`). */
export const discordInviteUrl = (app: string, permissions: string) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(app)}&scope=bot&permissions=${permissions}`;
/** Adds or removes one watched channel in the guild list the settings keep. */
export function toggleDiscordChannel(guilds: DiscordGuildRule[], guild: { id: string; name?: string }, channel: string, on: boolean): DiscordGuildRule[] {
  const list = guilds.map((g) => ({ ...g, channels: [...g.channels] }));
  let g = list.find((x) => x.id === guild.id);
  if (!g && on) list.push(g = { id: guild.id, ...(guild.name ? { name: guild.name } : {}), channels: [] });
  if (!g) return list;
  g.channels = on ? [...new Set([...g.channels, channel])] : g.channels.filter((c) => c !== channel);
  return list.filter((x) => x.channels.length);
}
export const discordSignature = () => "🤖 Noop · Opus 5.6 acting for the maintainers";

export const patches = {
  discord: (rules: Partial<DiscordRules>) => ({ discord: rules }),
  slack: (rules: Partial<SlackRules>) => ({ slack: rules }),
  clis: (agent: string, clis: string[]) => ({ clis: { agents: { [agent]: clis } } }),
  autonomy: (agent: string, level: string) => ({ autonomy: { agents: { [agent]: level } } }),
  routine: (name: string, change: { enabled?: boolean; every?: string }) => ({ routines: { [name]: change } }),
  maxParallel: (n: number) => ({ host: { max_parallel: n } }),
  mediaDays: (days: number) => ({ media_days: days }),
  hostPriority: (host: string, priority: number) => ({ fleet: { host_priority: { [host]: priority } } }),
  /** The whole list: an array replaces the saved one. */
  commands: (list: Command[]) => ({ commands: list }),
};

// ---------------------------------------------------------------- commands (typed after "/" in the composer)

/** A command the owner saved: its name, and what it sends to the team. */
export type Command = { name: string; text: string };
/** What a command does: a built-in action of the app, or the owner's saved message. */
export type CommandItem = { id: string; name: string; detail: string; action?: "update-fleet"; text?: string };

export const BUILTIN_COMMANDS = (): CommandItem[] => [
  { id: "builtin:update-fleet", name: L("Update all machines", "更新所有机器"), detail: L("Every machine pulls the latest code and restarts", "所有机器拉取最新代码并重启"), action: "update-fleet" },
];

/** The owner's saved commands, as settings hold them (anything malformed is left out). */
export function savedCommands(view: SettingsView | null): Command[] {
  const list = (view?.current as { commands?: unknown } | undefined)?.commands;
  return Array.isArray(list) ? list.filter((c): c is Command => !!c && typeof c.name === "string" && typeof c.text === "string" && !!c.name.trim()) : [];
}

/** Built-ins first, then the saved ones; filtered by what follows the "/" (name or text contains it). */
export function commandItems(view: SettingsView | null, query = ""): CommandItem[] {
  const all = [...BUILTIN_COMMANDS(), ...savedCommands(view).map((c, i) => ({ id: `saved:${i}`, name: c.name, detail: c.text, text: c.text }))];
  const q = query.trim().toLowerCase();
  return q ? all.filter((c) => c.name.toLowerCase().includes(q) || c.detail.toLowerCase().includes(q)) : all;
}

/** The query of a draft that is a command being typed ("/更新" → "更新"), else null. */
export function slashQuery(draft: string): string | null {
  const m = draft.match(/^\/([^\n]*)$/);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- notifications (PUT /api/settings notify_prefs; the rules are in notify.ts)

const NOTIFY_KIND_IDS = ["decision", "menu", "proposals", "login", "result"] as const;
export type NotifyKind = (typeof NOTIFY_KIND_IDS)[number];
export const NOTIFY_KINDS = (): [NotifyKind, string][] => [
  ["decision", L("Decisions", "决策")],
  ["menu", L("Menus", "菜单")],
  ["proposals", L("Proposals", "待批任务")],
  ["login", L("Login", "登录")],
  ["result", L("Results", "结果通知")],
];
export type QuietHours = { start: string; end: string } | null;
export type NotifyPrefs = { kinds: Record<NotifyKind, boolean>; quiet_hours: QuietHours; tz: string };

export const QUIET_PRESETS = (): { label: string; value: QuietHours }[] => [
  { label: L("Off", "不设"), value: null },
  { label: "22:00–08:00", value: { start: "22:00", end: "08:00" } },
  { label: "23:00–07:00", value: { start: "23:00", end: "07:00" } },
  { label: "00:00–09:00", value: { start: "00:00", end: "09:00" } },
];
export const quietKey = (q: QuietHours) => (q ? `${q.start}-${q.end}` : "off");

/** The saved preferences (every kind on and no quiet hours until the owner changes them). */
export function notifyPrefsOf(view: SettingsView | null, tz: string): NotifyPrefs {
  const saved = (view?.current?.notify_prefs ?? {}) as Partial<NotifyPrefs>;
  const kinds = Object.fromEntries(NOTIFY_KIND_IDS.map((k) => [k, saved.kinds?.[k] ?? true])) as Record<NotifyKind, boolean>;
  return { kinds, quiet_hours: saved.quiet_hours ?? null, tz: saved.tz ?? tz };
}
export const notifyPatch = (prefs: NotifyPrefs) => ({ notify_prefs: prefs });

/** The event to draw "以下为新消息" above: the first one from others after what was last seen. */
export function firstUnread(events: HubEvent[], seenTs: string | null): string | null {
  if (!seenTs) return null;
  const e = events.find((x) => x.ts > seenTs && x.kind !== "owner");
  return e ? e.id : null;
}

// ---------------------------------------------------------------- the team's rules and memory (read-only views)

export type DataFile = { path: string; size: number; updated?: string; version?: number };
export type RuleItem = { path: string; title: string; detail: string };
/** `older` is history (archived memory, older precedents): folded under one row so the files in force stay on screen. */
export type RuleGroup = { key: string; title: string; hint: string; items: RuleItem[]; older: RuleItem[] };

/** Precedents shown before the fold; the rest (hundreds of closed cards) open on demand. */
export const RECENT_PRECEDENTS = 20;
/** Archived memory: superseded entries moved out verbatim (memory/archive/, principles-archive-*.md). Never inlined into prompts. */
const isArchived = (path: string) => /archive/i.test(path);

/** The prefixes listed, in the order shown. */
export const RULE_PREFIXES = ["policies/", "memory/", "agents/", "decisions/closed/"] as const;

const stem = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** The four groups of the 团队规则与记忆 list, from what /api/files/list returned for each prefix. */
export function groupRules(lists: Record<string, DataFile[]>): RuleGroup[] {
  const md = (pre: string) => (lists[pre] ?? []).filter((f) => /\.md$/i.test(f.path));
  const day = (f: DataFile) => (f.updated ? dayKey(f.updated) : ""); // the file's own day, local like the chat
  const plain = (f: DataFile, title = stem(f.path)) => ({ path: f.path, title, detail: day(f) });
  const agents = md("agents/")
    .map((f) => f.path.match(/^agents\/([^/]+)\/(profile|memory)\.md$/i))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ path: m[0], title: `${m[1]} · ${m[2].toLowerCase() === "profile" ? L("Profile", "档案") : L("Memory", "记忆")}`, detail: day(lists["agents/"]!.find((f) => f.path === m[0])!) }));
  const memory = md("memory/").map((f) => plain(f, f.path.slice("memory/".length).replace(/\.md$/i, "")));
  const newest = (a: DataFile, b: DataFile) => ((b.updated ?? "") < (a.updated ?? "") ? -1 : (b.updated ?? "") > (a.updated ?? "") ? 1 : a.path < b.path ? 1 : -1);
  const decisions = [...md("decisions/closed/")].sort(newest).map((f) => plain(f));
  return [
    { key: "policies", title: L("Rules", "规则"), hint: L("Rules the whole team follows, including the ones you set for each project.", "全队遵守的规则，包括你为各项目定的规则。"), items: md("policies/").map((f) => plain(f, f.path.slice("policies/".length).replace(/\.md$/i, ""))), older: [] },
    { key: "memory", title: L("My preferences", "我的偏好"), hint: L("Your preferences, principles and lessons the team has noted. Archives hold superseded entries.", "团队记下的你的偏好、原则和教训。归档里是被替换的旧条目。"), items: memory.filter((it) => !isArchived(it.path)), older: memory.filter((it) => isArchived(it.path)) },
    { key: "agents", title: "Agents", hint: L("Each member's profile and memory.", "每个成员的档案和记忆。"), items: agents, older: [] },
    { key: "decisions", title: L("Precedents", "决策先例"), hint: L("Settled decisions, newest first; similar questions follow them.", "已经拍板的决策，最新的在前，之后同类问题照此处理。"), items: decisions.slice(0, RECENT_PRECEDENTS), older: decisions.slice(RECENT_PRECEDENTS) },
  ];
}

/** The markdown body without its YAML front matter. */
export const stripFrontMatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

/** A task's hard requirement as words: "os:windows" → "Windows 机器". */
export function needsLabel(needs = ""): string {
  const os: Record<string, string> = { windows: "Windows", linux: "Linux", macos: "Mac", darwin: "Mac", ios: "iOS", android: "Android" };
  const parts = needs.split(",").map((x) => x.trim()).filter(Boolean);
  const o = parts.find((x) => x.startsWith("os:"));
  if (o && parts.length === 1) return L(`${os[o.slice(3)] ?? o.slice(3)} machine`, `${os[o.slice(3)] ?? o.slice(3)} 机器`);
  return L(`A machine with ${parts.join(" + ")}`, `有 ${parts.join(" + ")} 的机器`);
}

/** Not finished and not running now: queued, waiting on sub-tasks or something slow, or waiting for a machine that can run it. */
export const isQueued = (state?: string) => state === "inbox" || state === "waiting" || state === "parked" || state === "nohost";

/** A machine's line under 版本 while (and after) an update runs; `busy` while it is still on the way. */
export type UpdateLine = { text: string; tone: "muted" | "ok" | "bad" | "busy"; busy: boolean };

/** How long a machine may stay silent on an update request before it reads as not responding (old code never reports). */
const UPDATE_SILENT_MS = 3 * 60_000;
/** After this long, a finished update is history: the rows go back to showing only the commit. */
const UPDATE_SHOWN_MS = 30 * 60_000;

export function updateLine(h: HostInfo, request: string | undefined, now = Date.now()): UpdateLine | null {
  if (!request) return null;
  const age = now - Date.parse(request);
  const u = h.update?.at === request ? h.update : undefined;
  if (!u) {
    if (age > UPDATE_SHOWN_MS) return null;
    return age < UPDATE_SILENT_MS
      ? { text: L("Waiting for a reply…", "等待响应…"), tone: "busy", busy: true }
      : { text: L("No reply: it may run an old version that doesn't report progress; update it by hand on that machine once", "没有响应：可能还在运行不会汇报进度的旧版本，需要在这台机器上手动更新一次"), tone: "bad", busy: false };
  }
  const settled = ["done", "current", "failed"].includes(u.state);
  if (settled && now - Date.parse(u.ts) > UPDATE_SHOWN_MS) return null;
  switch (u.state) {
    case "updating": return { text: L("Pulling and testing the new code…", "正在拉取并测试新代码…"), tone: "busy", busy: true };
    case "waiting": return { text: `${u.detail ?? L("Restarting once running tasks finish", "等运行中的任务跑完后重启")}…`, tone: "busy", busy: true };
    case "restarting": return { text: L("Restarting…", "正在重启…"), tone: "busy", busy: true };
    case "deploying": return { text: L("Redeploying…", "正在重新发布线上…"), tone: "busy", busy: true };
    case "done": return { text: L(`Updated to ${u.detail ?? h.rev?.slice(0, 7) ?? "latest"}`, `已更新到 ${u.detail ?? h.rev?.slice(0, 7) ?? "最新"}`), tone: "ok", busy: false };
    case "current": return { text: u.detail ? L(`Up to date · ${u.detail}`, `已是最新 · ${u.detail}`) : L("Up to date", "已是最新"), tone: "ok", busy: false };
    case "failed": return { text: L(`Update failed: ${u.detail ?? "unknown reason"}`, `更新失败：${u.detail ?? "原因未知"}`), tone: "bad", busy: false };
    default: return { text: u.state, tone: "muted", busy: false };
  }
}

/** The owner's own "update all machines" click, from the confirm until the hub reports the request: `prev` is the request the status showed before. */
export type FleetRequest = { since: number; prev?: string; error?: string };

/** The button's line between the click and the machines' own progress, so it is busy (not clickable again) at once; null once the hub has the request. */
export function requestLine(req: FleetRequest | null | undefined, s: Status | null | undefined, now = Date.now()): UpdateLine | null {
  if (!req) return null;
  if (req.error) return now - req.since < UPDATE_SHOWN_MS ? { text: L(`Couldn't start the update: ${req.error}. Try again.`, `没能发起更新：${req.error}，请重试。`), tone: "bad", busy: false } : null;
  if (s?.update?.at && s.update.at !== req.prev) return null; // the hub has it: each machine's line takes over
  if (now - req.since > UPDATE_SILENT_MS) return { text: L("The primary machine hasn't picked up the request yet: check that it is online, then try again.", "主控机还没接到更新请求：请确认它在线后重试。"), tone: "bad", busy: false };
  return { text: L("Asking every machine to update…", "正在通知所有机器更新…"), tone: "busy", busy: true };
}

/** The fleet's update as one line: "正在更新 · 1/3 完成", or null when nothing is on the way. */
export function updateSummary(s: Status | null | undefined, now = Date.now()): { text: string; busy: boolean } | null {
  const lines = (s?.hosts ?? []).map((h) => updateLine(h, s?.update?.at, now)).filter((l): l is UpdateLine => !!l);
  if (!lines.length) return null;
  const done = lines.filter((l) => l.tone === "ok").length, bad = lines.filter((l) => l.tone === "bad").length;
  const busy = lines.some((l) => l.busy);
  return { text: L(`${busy ? "Updating" : "Update finished"} · ${done}/${lines.length} done${bad ? ` · ${bad} with problems` : ""}`, `${busy ? "正在更新" : "更新结束"} · ${done}/${lines.length} 完成${bad ? ` · ${bad} 台有问题` : ""}`), busy };
}
