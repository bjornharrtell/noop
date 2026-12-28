import { describe, expect, open, test } from "nsh/test";
import { URL as ParsedURL } from "url";

const URL = "http://hub.test:8787";
// most tests start with the Channels section open; the fold tests clear "hub.channelsOpen"
const STORAGE = { "hub.url": URL, "hub.token": "tok", "hub.channelsOpen": "1" };
const ts = (min: number) => new Date(Date.now() - (60 - min) * 60000).toISOString();

const events = [
  { id: "e1", ts: ts(1), from: "lead@mac", kind: "notice", text: "开始处理 `T-0007`，*很快*完成" },
  {
    id: "e2", ts: ts(2), from: "hub", kind: "decision", ref: "D-0001",
    text: "要不要升级依赖？建议：B", options: ["A: 不升级", "B: 升级", "C: 先评估"],
  },
  {
    id: "e3", ts: ts(3), from: "hub", kind: "proposals", ref: "P-0002",
    text: "待批准清单", options: ["1 写测试", "2 修文档", "all", "none"],
  },
  { id: "e4", ts: ts(4), from: "owner", kind: "owner", text: "P-0002 1" },
  { id: "e5", ts: ts(5), from: "hub", kind: "system", text: "⚙️ 设置已更新：{\"routines\":{}}" },
  { id: "e6", ts: ts(6), from: "dev@linux-box", kind: "notice", text: "T-0005 修好了，见 https://github.com/acme/app/pull/42" },
];
const status = {
  tasks: { proposed: 1, inbox: 2, active: 1, blocked: 0, failed: 0, done: 9 },
  active: [{ id: "T-0007", title: "截图检查 gallery", agent: "dev", host: "linux-box" }],
  decisions: [{ id: "D-0001", kind: "decision", question: "要不要升级依赖？", held: true }],
  recent: [{ id: "T-0005", title: "修复登录页", agent: "dev", host: "linux-box", state: "done", finished: ts(30), updated: ts(30) }],
  hosts: [{
    host: "linux-box", caps: ["os:linux", "arch:x64", "cli:claude"], primary: true, seen: ts(59), busy: 1,
    stats: { loadRatio: 0.42, cores: 8, memFreePct: 40, diskFreeGB: 120, diskFreePct: 60 },
    os: "linux", arch: "x64", lan: "192.168.1.20", clis: ["claude"], accounts: [{ cli: "claude", name: "default", state: "ok" }],
    running: [{ id: "T-0007", title: "截图检查 gallery", agent: "dev", started: ts(50) }],
    recent: [{ id: "T-0005", title: "修复登录页", state: "done", finished: ts(30) }],
    rev: "c1cc0851234567890abcdef1234567890abcdef0", rev_url: "https://github.com/acme/noop/commit/c1cc0851234567890abcdef1234567890abcdef0",
  }],
};

const prDecision = {
  id: "e7", ts: ts(7), from: "hub", kind: "decision", ref: "D-H0003",
  text: "合并 nsh #747 吗？按 D-H0002 的反馈改好了，见 `nsh#1` 和 other#3\n\n建议：*A*",
  options: ["A: squash 合并 https://github.com/acme/nsh/pull/747 — 进入发布", "B: 继续修改"],
};

function hub(posts: { text: string; reply_to?: string }[], extra: unknown[] = []) {
  return {
    [`GET ${URL}/api/feed`]: { body: { events: [...events, ...extra] } },
    [`GET ${URL}/api/feed?*`]: { body: { events: [] } },
    [`GET ${URL}/api/status`]: { body: status },
    [`POST ${URL}/api/messages`]: (r: { body?: string | null }) => {
      const m = JSON.parse(r.body!);
      posts.push(m);
      return { body: { id: `o${posts.length}`, ts: new Date().toISOString(), from: "owner", kind: "owner", text: m.text, ref: m.reply_to, client_id: m.client_id, ...(m.channel ? { channel: m.channel } : {}) } };
    },
  };
}

type Auth = { starts: unknown[]; verifies: unknown[]; logouts: number };
function auth(log: Auth, opts: { start?: number; code?: string } = {}) {
  return {
    [`POST ${URL}/api/auth/start`]: (r: { body?: string | null }) => {
      log.starts.push(JSON.parse(r.body!));
      return opts.start ? { status: opts.start, body: { error: opts.start === 429 ? "请求太频繁" : "email not configured" } } : { body: { ok: true } };
    },
    [`POST ${URL}/api/auth/verify`]: (r: { body?: string | null }) => {
      const b = JSON.parse(r.body!);
      log.verifies.push(b);
      return b.code === (opts.code ?? "AB12CD34") ? { body: { session: "sess" } } : { status: 401, body: { error: "bad code" } };
    },
    [`POST ${URL}/api/auth/logout`]: () => {
      log.logouts++;
      return { body: { ok: true } };
    },
  };
}
const newLog = (): Auth => ({ starts: [], verifies: [], logouts: 0 });

const here = (f: string) => decodeURIComponent(new (globalThis as any).URL(`./${f}`, import.meta.url).pathname);

describe("login", () => {
  test("email and authenticator codes log in and keep the session", async () => {
    const log = newLog();
    const app = await open("./App.tsx", { network: { ...hub([]), ...auth(log) } });
    await app.waitFor("Sign in to Noop");
    await app.clear("id:url");
    await app.type("id:url", "hub.test:8787/");
    await app.type("id:email", "ceo@example.com");
    await app.press("id:send-code");
    await app.waitFor("id:code");
    expect(log.starts).toEqual([{ email: "ceo@example.com" }]);
    expect(app.shows("text:/Resend \\(\\d+s\\)/")).toBe(true);
    await app.type("id:totp", "654321");
    await app.type("id:code", "AB12CD34"); // submits only with both factors
    await app.waitFor("id:composer");
    expect(log.verifies).toEqual([{ email: "ceo@example.com", code: "AB12CD34", totp: "654321" }]);
    expect(app.storage()["hub.token"]).toBe("sess");
    expect(app.storage()["hub.url"]).toBe(URL);
    expect(app.storage()["hub.email"]).toBe("ceo@example.com");
  });

  test("served by the hub: no address field; a pasted code with spaces works", async () => {
    const log = newLog();
    const app = await open("./App.tsx", {
      host: { handlers: { page: { origin: URL } } },
      storage: { "hub.email": "ceo@example.com" },
      network: { ...hub([]), ...auth(log) },
    });
    await app.waitFor("Sign in to Noop");
    expect(app.shows("id:url")).toBe(false);
    expect(app.value("id:email")).toBe("ceo@example.com");
    await app.submit("id:email");
    await app.waitFor("id:code");
    await app.type("id:totp", "654321");
    await app.paste("id:code", { text: "AB12 CD34" });
    await app.waitFor("id:composer");
  });

  test("a wrong code, rate limits and no email configured are explained", async () => {
    const log = newLog();
    const app = await open("./App.tsx", { host: { handlers: { page: { origin: URL } } }, network: { ...hub([]), ...auth(log) } });
    await app.type("id:email", "ceo@example.com");
    await app.press("id:send-code");
    await app.type("id:totp", "654321");
    await app.type("id:code", "00000000");
    await app.waitFor("bad code");
    expect(app.value("id:code")).toBe("00000000");
    // OtpInput keeps the caret at the end (Select All collapses to it), so a
    // user empties it one Backspace per cell, as here.
    for (let i = 0; i < 8; i++) await app.keyboard.press("backspace");
    expect(app.value("id:code")).toBe("");
    await app.type("id:code", "AB12CD34");
    expect(app.value("id:totp")).toBe("");
    await app.type("id:totp", "654321");
    await app.waitFor("id:composer");

    const limited = await open("./App.tsx", { host: { handlers: { page: { origin: URL } } }, network: auth(newLog(), { start: 429 }) });
    await limited.type("id:email", "ceo@example.com");
    await limited.press("id:send-code");
    await limited.waitFor("text:/请求太频繁/");

    const noMail = await open("./App.tsx", { host: { handlers: { page: { origin: URL } } }, network: auth(newLog(), { start: 503 }) });
    await noMail.type("id:email", "ceo@example.com");
    await noMail.press("id:send-code");
    await noMail.waitFor("text:/can’t send email yet/");
  });

  test("an unreachable server is told apart", async () => {
    const app = await open("./App.tsx", { network: {} });
    await app.clear("id:url");
    await app.type("id:url", "nowhere.test:1");
    await app.type("id:email", "ceo@example.com");
    await app.press("id:send-code");
    await app.waitFor("text:/Can’t reach/");
  });

  test("a 401 sends you back to the login", async () => {
    const app = await open("./App.tsx", {
      storage: STORAGE,
      network: { [`GET ${URL}/api/feed`]: { status: 401 }, [`GET ${URL}/api/status`]: { status: 401 } },
    });
    await app.waitFor("Your session expired. Please sign in again.");
    expect(app.storage()["hub.token"]).toBe(undefined);
  });

  test("退出登录 calls logout and forgets the session", async () => {
    const log = newLog();
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), ...auth(log), [`GET ${URL}/api/settings`]: { status: 500 } },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-account");
    await app.press("id:logout");
    await app.waitFor("Sign in to Noop");
    expect(log.logouts).toBe(1);
    expect(app.storage()["hub.token"]).toBe(undefined);
  });
  test("the server address, email and IPs show as **** until the one privacy switch shows them", async () => {
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.url": "https://noop.example.io", "hub.email": "ceo@example.com" }, width: 1200, height: 800, platform: "macos",
      network: {
        ...Object.fromEntries(Object.entries(hub([])).map(([k, v]) => [k.replace(URL, "https://noop.example.io"), v])),
        "GET https://noop.example.io/api/settings": { status: 500 },
        "GET https://noop.example.io/api/allow-ips": { body: { entries: [{ value: "203.0.113.7", mine: true }], on: true, ip: "203.0.113.7", machines: [], pending: null } },
      },
    });
    await app.press("id:user-menu");
    expect(app.shows("text:****")).toBe(false); // the account menu shows only the user name
    expect(app.shows("example")).toBe(false);
    await app.press("id:settings");
    await app.press("id:settings-tab-account");
    await app.waitFor("id:account-url");
    await app.waitFor("id:show-private");
    expect(app.shows("example")).toBe(false);
    expect(app.shows("203.0")).toBe(false);
    expect(app.count("text:****")).toBeGreaterThanOrEqual(3); // sidebar tile, account row, allow-list row
    await app.press("id:show-private");
    await app.waitFor("text:noop.example.io");
    expect(app.count("text:noop.example.io")).toBe(2);
    expect(app.shows("text:203.0.113.7")).toBe(true);
    expect(app.storage()["hub.showPrivate"]).toBe("1");
    await app.press("id:show-private");
    await app.waitUntil(() => !app.shows("text:203.0.113.7"));
    expect(app.shows("example")).toBe(false);
    expect(app.storage()["hub.showPrivate"]).toBe("0");
  });
  test("showing private info is remembered on this device", async () => {
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.email": "ceo@example.com", "hub.showPrivate": "1" }, width: 1200, height: 800, platform: "macos", network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 } } });
    await app.press("id:user-menu");
    expect(app.shows("text:ceo@example.com")).toBe(true);
  });
  test("the settings sidebar searches sections by name and by what is on them", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 } } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.waitFor("id:settings-tab-members");
    expect(app.shows("id:settings-conn")).toBe(true);
    await app.type("id:settings-search", "language");
    await app.waitUntil(() => !app.shows("id:settings-tab-members"));
    expect(app.shows("id:settings-tab-account")).toBe(true);
    await app.clear("id:settings-search");
    await app.type("id:settings-search", "routines");
    await app.waitFor("id:settings-tab-routines");
    expect(app.shows("id:settings-tab-account")).toBe(false);
    await app.press("id:settings-tab-routines");
    expect(app.accessibility("id:settings-tab-routines")?.selected).toBe(true);
    await app.clear("id:settings-search");
    await app.type("id:settings-search", "nothing-like-this");
    await app.waitFor("id:settings-search-empty");
  });
  test("the iOS account menu is the system sheet, and its settings row closes it", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 390, height: 844, platform: "ios" });
    await app.press("label:Menu");
    await app.press("id:user-menu");
    await app.waitFor("id:user-sheet");
    expect(app.shows("id:user-menu-avatar")).toBe(false);
    // The email stays out while private info is hidden, and there is nothing unread to mark.
    expect(app.shows("****")).toBe(false);
    expect(app.shows("id:mark-all-read")).toBe(false);
    await app.press("id:settings");
    await app.waitUntil(() => !app.shows("id:user-sheet"));
  });
  test("the iOS account sheet switches appearance in place and keeps the languages behind their row", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 390, height: 844, platform: "ios" });
    await app.press("label:Menu");
    await app.press("id:user-menu");
    await app.waitFor("id:theme-dark");
    await app.press("id:theme-dark");
    expect(app.storage()["hub.theme"]).toBe("dark");
    expect(app.accessibility("id:theme-dark")?.selected).toBe(true);
    // The title follows the appearance as it is switched, or it is white on the light sheet.
    const dark = app.spanStyle("id:user-sheet >> text:Account").color;
    await app.press("id:theme-light");
    await app.waitUntil(() => app.spanStyle("id:user-sheet >> text:Account").color !== dark);
    // Auto follows the system again: no appearance of its own is kept.
    await app.press("id:theme-system");
    expect(app.storage()["hub.theme"]).toBeUndefined();
    expect(app.shows("id:menu-lang-zh")).toBe(false);
    await app.press("id:menu-language");
    await app.waitFor("id:menu-lang-zh");
    expect(app.shows("id:settings")).toBe(false);
    await app.press("id:menu-language-back");
    await app.waitFor("id:settings");
    await app.press("id:menu-language");
    await app.press("id:menu-lang-zh");
    expect(app.storage()["hub.lang"]).toBe("zh");
    // Picking goes back to the menu, which shows the choice on its row.
    await app.waitFor("id:settings");
    expect(app.shows("id:menu-lang-zh")).toBe(false);
    expect(app.shows("简体中文")).toBe(true);
    // The sheet opens on the menu again, wherever it was closed.
    await app.press("id:menu-language");
    await app.waitFor("id:menu-lang-zh");
    await app.back();
    await app.waitUntil(() => !app.shows("id:user-sheet"));
    await app.press("id:user-menu");
    await app.waitFor("id:settings");
    expect(app.shows("id:menu-lang-zh")).toBe(false);
  });
  test("the iOS account sheet opens memory and closes", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 390, height: 844, platform: "ios" });
    await app.press("label:Menu");
    await app.press("id:user-menu");
    await app.waitFor("id:user-sheet");
    await app.press("id:menu-memory");
    await app.waitUntil(() => !app.shows("id:user-sheet"));
    await app.waitFor("id:rules");
  });
  for (const platform of ["android"] as const) {
    test(`the mobile account menu on ${platform} switches appearance and language`, async () => {
      const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 1200, height: 844, platform });
      await app.press("id:user-menu");
      await app.waitFor("id:theme-dark");
      expect(app.shows("id:user-menu-avatar")).toBe(false);
      await app.press("id:theme-dark");
      expect(app.storage()["hub.theme"]).toBe("dark");
      await app.press("id:theme-light");
      expect(app.storage()["hub.theme"]).toBe("light");
      // Auto follows the system again: no appearance of its own is kept.
      await app.press("id:theme-system");
      expect(app.storage()["hub.theme"]).toBeUndefined();
      await app.press("id:menu-language");
      await app.press("id:menu-language-back");
      await app.waitFor("id:settings");
      await app.press("id:menu-language");
      await app.press("id:menu-lang-zh");
      expect(app.storage()["hub.lang"]).toBe("zh");
      await app.waitUntil(() => !app.shows("id:menu-lang-zh"));
      await app.press("id:user-menu");
      await app.press("id:settings");
      await app.waitFor("id:settings-tab-account");
    });
  }
  test("the sidebar user menu switches appearance and language and opens settings", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 1200, height: 800, platform: "macos" });
    await app.press("id:user-menu");
    await app.press("id:theme-dark");
    expect(app.storage()["hub.theme"]).toBe("dark");
    await app.press("id:menu-language");
    await app.press("id:menu-lang-zh");
    expect(app.storage()["hub.lang"]).toBe("zh");
    await app.waitFor("主会话");
    await app.waitFor("唐僧");
    expect(app.shows("Tripitaka")).toBe(false);
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.waitFor("id:settings-tab-account");
  });
});

describe("channel", () => {
  test("virtualized timeline recycles messages and jumps to an off-screen decision", async () => {
    const many = Array.from({ length: 90 }, (_, i) => ({
      id: `long-${i}`, ts: ts(10 + i / 100), from: "agent", kind: "notice", text: `Long timeline message ${i}`,
    }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 800, platform: "ios", network: hub([], many) });
    await app.waitFor("Long timeline message 89");
    expect(app.shows("Long timeline message 0")).toBe(false);
    await app.scroll("id:timeline", -20000);
    await app.waitFor("Long timeline message 0");
    expect(app.shows("Long timeline message 89")).toBe(false);
    await app.scroll("id:timeline", 20000);
    await app.waitFor("Long timeline message 89");
    expect(app.shows("Long timeline message 0")).toBe(false);
  });
  test("decision jumps load older history and return to the bottom promptly", async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      id: `jump-${i}`, ts: ts(10 + i / 100), from: "agent", kind: "notice",
      text: `Jump message ${i}\n${"Long message content. ".repeat(i % 9 + 1)}`,
    }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: hub([], many) });
    await app.waitFor("text:/Jump message 499/");
    await app.wait(350);
    const start = Date.now();
    await app.press("label:D-0001");
    await app.waitFor("id:opt-D-0001-B", { timeout: 2000 });
    expect(Date.now() - start).toBeLessThan(2000);
    await app.waitFor("label:Back to bottom");
    await app.wait(700);
    await app.press("label:Back to bottom");
    await app.waitFor("text:/Jump message 499/", { timeout: 2000 });
    await app.waitUntil(() => !app.shows("label:Back to bottom"), { timeout: 2000 });
  });
  test("sending while reading history keeps the place and shows a floating sent status", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const many = Array.from({ length: 120 }, (_, i) => ({ id: `read-${i}`, ts: ts(10 + i / 100), from: "agent", kind: "notice", text: `Read message ${i}` }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: hub(posts, many) });
    await app.waitFor("Read message 119");
    await app.wait(300);
    await app.scroll("id:timeline", -2500);
    await app.waitFor("label:Back to bottom");
    const onScreen = () => app.texts().filter((t) => t.startsWith("Read message"));
    const before = onScreen();
    await app.type("id:composer", "顺带一句");
    await app.keyboard.press("mod+enter");
    // it says so at once, as the bubble does, not after the hold for Undo and the hub's answer
    await app.waitFor("id:send-status >> text:Sent", { timeout: 1000 });
    expect(posts.length).toBe(0);
    expect(app.shows("label:Back to bottom")).toBe(true); // still reading where it was
    expect(app.shows("text:/new messages/")).toBe(false); // the owner's own message is not news to them
    expect(onScreen().filter((t) => !before.includes(t))).toEqual([]);
    await app.waitUntil(() => !app.shows("id:send-status"), { timeout: 4000 });
    // a second one, sent while the first one's status still shows, gets its own and that one goes away too
    for (const text of ["再来一句", "还有一句"]) {
      await app.type("id:composer", text);
      await app.keyboard.press("mod+enter");
      await app.waitFor("id:send-status >> text:Sent", { timeout: 1000 });
    }
    await app.waitUntil(() => !app.shows("id:send-status"), { timeout: 4000 });
    await app.waitUntil(() => posts.length === 3, { timeout: 10000 });
  });
  test("a message that could not be delivered says so while the reader is up in the history", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ id: `lost-${i}`, ts: ts(10 + i / 100), from: "agent", kind: "notice", text: `Lost message ${i}` }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: { ...hub([], many), [`POST ${URL}/api/messages`]: { status: 500, body: {} } } });
    await app.waitFor("Lost message 119");
    await app.wait(300);
    await app.scroll("id:timeline", -2500);
    await app.waitFor("label:Back to bottom");
    await app.type("id:composer", "发不出去的一句");
    await app.keyboard.press("mod+enter");
    await app.waitFor("id:send-status >> text:Failed to send", { timeout: 10000 });
  });
  for (const platform of ["ios", "macos"] as const) test(`a sent message is the last one at once, though the device's clock is behind the hub's (${platform})`, async () => {
    const posts: { text: string }[] = [];
    const ahead = Array.from({ length: 60 }, (_, i) => ({ id: `ahead-${i}`, ts: new Date(Date.now() + 90_000 - (60 - i) * 1000).toISOString(), from: "agent", kind: "notice", text: `Ahead message ${i}` }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 800, platform, network: hub(posts, ahead) });
    await app.waitFor("Ahead message 59");
    await app.wait(300);
    for (const text of ["马上出现", "紧接着也出现"]) {
      await app.type("id:composer", text);
      if (platform === "ios") await app.press("label:Send");
      else await app.keyboard.press("mod+enter");
      await app.waitFor(`id:timeline >> text:${text}`, { timeout: 1000 });
      expect(posts.length).toBe(0); // before the hub has it
    }
  });
  test("the channel shows the newest 200 messages; older ones load on request", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ id: `page-${i}`, ts: ts(i / 5), from: "agent", kind: "notice", text: `Paged message ${i}` }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 800, platform: "ios", network: hub([], many) });
    await app.waitFor("Paged message 249");
    const toTop = async (seen: string) => { for (let i = 0; i < 100 && !app.shows(seen); i++) await app.scroll("id:timeline", -2000).catch(() => {}); };
    await toTop("id:timeline-more");
    expect(app.shows("id:timeline-more")).toBe(true);
    expect(app.shows("Paged message 0")).toBe(false);
    await app.press("id:timeline-more");
    await toTop("Paged message 0");
    expect(app.shows("Paged message 0")).toBe(true);
  });
  for (const platform of ["ios", "macos", "android"] as const) test(`a new message leaves a timeline scrolled up where it is; at the end it follows (${platform})`, async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ id: `tail-${i}`, ts: ts(10 + i / 100), from: "agent", kind: "notice", text: `Tail message ${i}` }));
    const later: unknown[] = [];
    const arrive = (text: string) => later.push({ id: text, ts: new Date().toISOString(), from: "agent", kind: "notice", text });
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 390, height: 800, platform,
      network: { ...hub([], many), [`GET ${URL}/api/feed?*`]: () => ({ body: { events: later.splice(0) } }) },
    });
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("Tail message")));
    if (app.shows("label:Back to bottom")) await app.press("label:Back to bottom");
    await app.waitFor("Tail message 249");
    await app.wait(300); // Let initial list measurements and the initial scroll settle.
    expect(app.shows("label:Back to bottom")).toBe(false);

    // Just off the end, closer than a message: it stays put and counts what came below.
    await app.scroll("id:timeline", platform === "ios" ? -40 : -240);
    await app.waitFor("Back to bottom");
    arrive("Below the fold");
    await app.waitFor("1 new messages", { timeout: 10000 });
    await app.wait(300); // following would reach the end, and the end clears the count
    expect(app.shows("1 new messages")).toBe(true);

    // Further up, what is on screen does not change.
    await app.scroll("id:timeline", -1500);
    const onScreen = () => app.texts().filter((t) => t.startsWith("Tail message"));
    const before = onScreen();
    expect(before.length).toBeGreaterThan(0);
    arrive("Further below");
    await app.waitFor("2 new messages", { timeout: 10000 });
    await app.wait(300);
    // Rows mounted around the viewport come and go; none from nearer the end may appear.
    expect(onScreen().filter((t) => !before.includes(t))).toEqual([]);

    // Back at the end, new messages show by themselves.
    await app.press("label:Back to bottom");
    await app.waitFor("Further below");
    await app.waitUntil(() => !app.shows("label:Back to bottom"));
    arrive("Followed");
    await app.waitFor("Followed", { timeout: 10000 });
    expect(app.shows("label:Back to bottom")).toBe(false);
  });

  test("a new message preserves existing content", async () => {
    const url = "http://hub.test:8787";
    let arrival = false;
    const old = { id: "old", ts: "2026-11-07T01:00:00Z", from: "lead", kind: "notice", text: "Existing message stays in place" };
    const next = { id: "next", ts: "2026-11-07T02:00:00Z", from: "lead", kind: "notice", text: "New message enters smoothly" };
    const app = await open("./App.tsx", {
      width: 600, height: 800,
      storage: { "hub.url": url, "hub.token": "tok" },
      network: {
        [`GET ${url}/api/feed`]: { body: { events: [old] } },
        [`GET ${url}/api/feed?*`]: () => ({ body: { events: arrival ? [next] : [] } }),
        [`GET ${url}/api/status`]: { body: { tasks: {}, active: [], decisions: [], recent: [], hosts: [] } },
      },
    });
    await app.waitFor(old.text);
    arrival = true;
    await app.waitFor(next.text, { timeout: 10000 });
    await app.wait(300);
    expect(app.shows(old.text)).toBe(true);
  });

  test("proposal selection survives a recycled timeline cell", async () => {
    const proposal = { id: "proposal-long", ts: ts(8), from: "hub", kind: "proposals", ref: "P-0900", text: "请选择\n1. 保存选择" };
    const many = Array.from({ length: 90 }, (_, i) => ({ id: `recycle-${i}`, ts: ts(10 + i / 100), from: "agent", kind: "notice", text: `Recycled message ${i}` }));
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 800, platform: "ios", network: hub([], [proposal, ...many]) });
    await app.waitFor("Recycled message 89");
    await app.scroll("id:timeline", -20000);
    await app.waitFor("id:proposal-P-0900-1");
    await app.press("id:proposal-P-0900-1");
    await app.waitFor("Approve selected (1)");
    await app.scroll("id:timeline", 20000);
    await app.waitFor("Recycled message 89");
    await app.scroll("id:timeline", -20000);
    await app.waitFor("Approve selected (1)");
  });

  test("a message's avatar sits in the name's row on a phone, and in its own column when wide", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 390, height: 800, platform: "ios" });
    await app.waitFor("text:/修好了/");
    expect(app.shows("id:avatar-inline-e6")).toBe(true);
    expect(app.shows("id:avatar-column-e6")).toBe(false);
    await app.setViewport(1200, 800);
    await app.waitFor("id:avatar-column-e6");
    expect(app.shows("id:avatar-inline-e6")).toBe(false);
  });

  test("shows the timeline, cards and sidebar", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("要不要升级依赖？建议：B");
    expect(app.shows(new Date(events[0].ts).toDateString() === new Date().toDateString() ? "Today" : "Yesterday")).toBe(true);
    expect(app.shows("Decide")).toBe(true);
    expect(app.shows("id:opt-D-0001-B")).toBe(true);
    expect(app.shows("All")).toBe(true);
    expect(app.shows("None")).toBe(true);
    expect(app.shows("↳ P-0002") || app.shows("P-0002")).toBe(true);
    // sidebar
    expect(app.shows("text:/设置已更新/")).toBe(false);
    await app.waitFor("截图检查 gallery");
    expect(app.shows("Needs your decision")).toBe(true);
    expect(app.shows("text:/linux-box/")).toBe(true);
    expect(app.shows("text:/Queued 2/")).toBe(true);
  });

  for (const os of ["macos", "linux"] as const) test(`a task tag opens the task on ${os}; a GitHub PR link stays a plain link`, async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 1200, height: 800, platform: os });
    await app.waitFor("text:app#42");
    expect(app.shows("id:gh-chip-app-42")).toBe(false);
    expect(app.shows("text:/github\\.com\\/acme\\/app/")).toBe(false);
    await app.press("text:app#42");
    expect(app.openedUrls()).toEqual(["https://github.com/acme/app/pull/42"]);
    expect(app.shows("id:task-chip-T-0005")).toBe(os !== "macos");
    await app.press(os === "macos" ? "text:T-0005" : "id:task-chip-T-0005");
    await app.waitFor("Task T-0005");
  });

  test("macOS decision and proposal tags remain visible message text", async () => {
    const extra = [{ id: "e30", ts: ts(40), from: "dev@linux-box", kind: "notice", text: "按 D-0408 选 A 处理，参考 P-H0001" }];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], extra), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("text:/按 D-0408 选 A 处理/");
    expect(app.shows("text:/P-H0001/")).toBe(true);
  });

  test("an id inside a file path stays plain text; one on its own is a chip", async () => {
    const extra = [{ id: "e30", ts: ts(40), from: "dev@linux-box", kind: "notice", text: "依据 tasks/done/T-0005.md 和 D-0294/notes，不重复 T-0005" }];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], extra), width: 1200, height: 800, platform: "linux" });
    await app.waitFor("text:/tasks\\/done\\/T-0005\\.md/");
    expect(app.shows("text:/D-0294\\/notes/")).toBe(true);
    // The chip of the id on its own (the earlier message has one too).
    expect(app.shows("id:task-chip-T-0005 >> nth=1")).toBe(true);
    expect(app.shows("id:task-chip-T-0005 >> nth=2")).toBe(false);
  });

  test("a task page is its conversation: what was said about it, and a box that adds to it", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const said = [
      { id: "e10", ts: ts(10), from: "owner", kind: "owner", ref: "T-0005", text: "登录页在手机上也看一下" },
      { id: "e11", ts: ts(11), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "手机上也正常，截图附上" },
      { id: "e12", ts: ts(12), from: "hub", kind: "system", ref: "T-0005", text: "收到，已补充到 T-0005" },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, network: {
      ...hub(posts, said),
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "修复登录页", agent: "dev", state: "done", created: ts(1), request: "请修复登录页在手机上的布局", runs: [
        { ts: ts(5), host: "linux-box", cli: "codex", status: "done", summary: "已修复登录页布局，桌面验证通过" },
      ] } },
    }, width: 1200, height: 800, platform: "macos" });
    await app.press("text:T-0005 >> nth=0");
    await app.waitFor("id:task-head");
    await app.waitFor("text:已修复登录页布局，桌面验证通过");
    expect(app.shows("text:请修复登录页在手机上的布局")).toBe(true);
    expect(app.shows("text:登录页在手机上也看一下")).toBe(true);
    expect(app.shows("text:手机上也正常，截图附上")).toBe(true);
    // task header stays cleanly anchored at the top of the page (never drops into empty space)
    expect(app.layout("id:task-head")!.y).toBeLessThan(180);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-page.png`);
    await app.type("id:task-composer", "再看下 iPad");
    await app.press("id:task-send");
    expect(app.value("id:task-composer")).toBe(""); // reads as sent before the hub answers
    expect(app.shows("Sending…")).toBe(false);
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toEqual({ text: "再看下 iPad", reply_to: "T-0005", thread: true });
    await app.waitUntil(() => app.value("id:task-composer") === "");
    await app.waitFor("text:再看下 iPad");
  });

  test("a short task keeps its header anchored at the top of the page", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: {
      ...hub([], []),
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0007", title: "截图检查 gallery", agent: "dev", state: "active", created: ts(1), request: "只有一句话的任务", runs: [] } },
    }, width: 1200, height: 800, platform: "macos" });
    await app.press("text:截图检查 gallery");
    await app.waitFor("text:只有一句话的任务");
    expect(app.layout("id:task-head")!.y).toBeLessThan(180);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-short.png`);
  });

  test("a running task shows its agent's plan as a checklist", async () => {
    const plan = [
      { text: "Read the reference screenshots", state: "done" },
      { text: "Merge the task list PR", state: "done" },
      { text: "Building the plan checklist", state: "active" },
      { text: "Screenshot it in light and dark", state: "todo" },
      { text: "Open the PR", state: "todo" },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, network: {
      ...hub([], []),
      [`GET ${URL}/api/status`]: { body: { ...status, active: [{ ...status.active[0], state: "active", started: ts(1),
        activity: { at: new Date().toISOString(), step: "Bash · bun test", steps: 12, plan } }] } },
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0007", title: "截图检查 gallery", agent: "dev", state: "active", created: ts(1), started: ts(1), request: "做计划清单", runs: [] } },
    }, width: 1200, height: 800, platform: "macos" });
    await app.press("text:截图检查 gallery");
    await app.waitFor("id:task-plan");
    expect(app.shows("text:Plan")).toBe(true);
    expect(app.shows("text:· 2 of 5 done")).toBe(true);
    expect(app.shows("text:Building the plan checklist")).toBe(true);
    expect(app.shows("text:Open the PR")).toBe(true);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-plan.png`).catch(() => {});
  });

  test("a task page labels its conversation and folds the activity log behind a counted section head", async () => {
    const said = [{ id: "s1", ts: ts(5), from: "dev@linux-box", kind: "notice", ref: "T-0007", text: "Started on the gallery screenshots" }];
    const app = await open("./App.tsx", { storage: STORAGE, network: {
      ...hub([], said),
      [`GET ${URL}/api/status`]: { body: { ...status, active: [{ ...status.active[0], state: "active", started: ts(1),
        steps: [{ day: "12-12", time: "15:01", text: "Read the screenshots" }, { day: "12-12", time: "15:04", text: "Opened the PR" }] }] } },
    }, width: 1200, height: 800, platform: "macos" });
    await app.press("text:截图检查 gallery >> nth=0");
    await app.waitFor("id:task-activity-toggle");
    expect(app.shows("id:task-talk-head")).toBe(true);
    expect(app.shows("text:Opened the PR")).toBe(false);
    await app.screenshot("/tmp/noop-frame.png").catch(() => {}); // a frame must land before the press registers
    await app.press("id:task-activity-toggle");
    await app.waitFor("text:Opened the PR");
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-sections.png`).catch(() => {});
  });

  test("a task page lists its reports and files under Outputs, newest first, and opens a report in the reader", async () => {
    const said = [
      { id: "o1", ts: ts(5), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "First pass", attachments: ["/media/1762650000000-first-pass.md", "/media/1762650000001-shot.png"] },
      { id: "o2", ts: ts(6), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "Logs", attachments: ["/media/1762650000002-build.log"] },
      { id: "o3", ts: ts(7), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "Final", attachments: ["/media/1762650000003-final-review.md", "/media/1762650000009-first-pass.md"] },
      { id: "o4", ts: ts(8), from: "owner", kind: "owner", ref: "T-0005", text: "mine", attachments: ["/media/1762650000004-owner-notes.md"] },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...hub([], said),
      [`GET ${URL}/media/*`]: { body: "# Final review\n\nAll checks pass." },
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "修复登录页", agent: "dev", state: "done", created: ts(1), runs: [] } },
    } });
    await app.waitFor("text:T-0005 >> nth=0");
    await app.press("text:T-0005 >> nth=0");
    await app.waitFor("id:task-outputs");
    expect(app.shows("text:Outputs")).toBe(true);
    // the image stays in the conversation, the owner's own file is not an output
    expect(app.count("id:task-output")).toBe(3);
    const at = (name: string) => app.layout(`text:${name} >> nth=0`)!.y;
    // a report sent again (uploaded anew) lists once, at its newest place
    expect(at("first-pass")).toBeLessThan(at("final-review"));
    expect(at("final-review")).toBeLessThan(at("build.log"));
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-outputs.png`).catch(() => {});
    await app.screenshot("/tmp/noop-frame.png").catch(() => {}); // a frame must land before the press registers
    await app.press("id:task-output >> nth=0");
    await app.waitUntil(() => app.shows("text:All checks pass."));
  });

  test("a main-chat message about a task names the task and its state on a light line that opens it", async () => {
    const said = [{ id: "r1", ts: ts(5), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "Opened PR #42 and asked about the release." }];
    for (const scheme of ["light", "dark"] as const) {
      const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
        ...hub([], said),
        [`GET ${URL}/api/status`]: { body: { ...status, recent: [{ ...status.recent[0], state: "blocked" }] } },
        [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "修复登录页", agent: "dev", state: "blocked", created: ts(1), runs: [] } },
      } });
      app.setColorScheme(scheme);
      await app.waitFor("id:task-ref-T-0005");
      expect(app.shows("text:· Needs your decision")).toBe(true);
      if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-ref-${scheme}.png`).catch(() => {});
      await app.screenshot("/tmp/noop-frame.png").catch(() => {}); // a frame must land before the press registers
      await app.press("id:task-ref-T-0005");
      await app.waitFor("id:task-head");
    }
  });

  test("a task page sums up its decisions, their answers and the last result under Decisions & updates", async () => {
    const said = [
      { id: "d1", ts: ts(5), from: "dev@linux-box", kind: "decision", ref: "D-0101", text: "Merge NSH #5771 now?\n\nDetails", options: ["A: Merge now — ships today", "B: Wait — keeps it open"] },
      { id: "d2", ts: ts(6), from: "owner", kind: "owner", text: "D-0101 A" },
      { id: "d3", ts: ts(7), from: "dev@linux-box", kind: "decision", ref: "D-0102", text: "Release it this week?", options: ["A: Yes", "B: No"] },
    ];
    for (const scheme of ["light", "dark"] as const) {
      const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
        ...hub([], said),
        [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "修复登录页", agent: "dev", state: "blocked", created: ts(1), decisions: ["D-0101", "D-0102"],
          runs: [{ ts: ts(8), host: "linux-box", cli: "claude", status: "needs_decision", summary: "Opened PR #5771; waiting on the release question." }] } },
      } });
      app.setColorScheme(scheme);
      await app.waitFor("text:T-0005 >> nth=0");
      await app.press("text:T-0005 >> nth=0");
      await app.waitFor("id:task-decisions");
      expect(app.shows("text:Decisions & updates")).toBe(true);
      expect(app.count("id:task-decision")).toBe(2);
      await app.waitFor("text:/D-0101 · A: Merge now/");
      await app.waitFor("text:/D-0102 · Needs your decision/");
      await app.waitFor("id:task-result");
      if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-decisions-${scheme}.png`).catch(() => {});
    }
  });

  test("a task page's box takes a pasted image and sends it with the words, landing on the end", async () => {
    const posts: { text: string; attachments?: string[] }[] = [];
    const said = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, ts: ts(10 + i), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: `Task line ${i}\n${"Longer progress text. ".repeat(6)}` }));
    const app = await open("./App.tsx", { storage: STORAGE, network: {
      ...hub(posts, said),
      [`POST ${URL}/api/uploads`]: { body: { url: "/media/shot-1.png" } },
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "修复登录页", agent: "dev", state: "active", created: ts(1), request: "请修复登录页", runs: [] } },
    }, width: 1200, height: 800, platform: "macos" });
    await app.press("text:截图检查 gallery");
    await app.waitFor("id:task-composer");
    await app.paste("id:task-composer", { files: [here("assets/icon/icon.png")] });
    await app.waitFor("id:task-attachment");
    await app.rightClick("id:task-attachment >> label:icon.png");
    await app.waitFor("id:copy-image");
    await app.keyboard.press("Escape");
    await app.waitUntil(() => !app.shows("id:copy-image"));
    await app.paste("id:task-composer", { files: [here("src/state/hub.ts")] });
    await app.waitFor("id:task-attach-note");
    await app.type("id:task-composer", "看这张图");
    await app.press("id:task-send");
    expect(app.count("id:task-attachment")).toBe(0);
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(posts[0]).toMatchObject({ text: "看这张图", reply_to: "T-0007", thread: true, attachments: ["/media/shot-1.png"] });
    await app.waitFor("text:看这张图");
  });

  // macOS sends Copy to the input that has the keyboard: a press on what a page shows takes it back, as the main timeline does
  test("on macOS a press on a task page's messages or its report takes the keyboard from the task's box", async () => {
    const said = [
      { id: "e11", ts: ts(11), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "手机上也正常，截图附上" },
      { id: "r1", ts: ts(12), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "验收报告", attachments: ["/media/1762650000000-acceptance.md"] },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...hub([], said),
      [`GET ${URL}/media/*`]: { body: "# Acceptance\n\nCopy works on every page." },
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "修复登录页", agent: "dev", state: "done", created: ts(1), runs: [] } },
    } });
    await app.waitFor("text:T-0005 >> nth=0");
    await app.press("text:T-0005 >> nth=0");
    await app.waitFor("text:手机上也正常，截图附上");
    await app.type("id:task-composer", "草稿");
    await app.keyboard.press("a");
    await app.waitUntil(() => app.value("id:task-composer") === "草稿a");
    await app.drag("text:手机上也正常，截图附上", { x: 40, y: 0 });
    await app.keyboard.press("b");
    expect(app.value("id:task-composer")).toBe("草稿a");
    await app.press("id:doc-attachment");
    await app.waitUntil(() => app.shows("text:Copy works on every page."));
    await app.type("id:task-composer", "草稿");
    const draft = app.value("id:task-composer");
    await app.drag("text:Copy works on every page.", { x: 40, y: 0 });
    await app.keyboard.press("c");
    expect(app.value("id:task-composer")).toBe(draft);
  });

  test("on macOS a press on the main chat's messages or its report takes the keyboard from the composer", async () => {
    const talk = [
      { id: "c2", ts: ts(4), from: "lead@primary", kind: "notice", text: "日文已完成 80%，剩下 API 文档" },
      { id: "c3", ts: ts(5), from: "lead@primary", kind: "notice", text: "日文报告", attachments: ["/media/1762650000000-ja.md"] },
    ];
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1400, height: 800, platform: "macos",
      network: { ...hub([], talk), [`GET ${URL}/media/*`]: { body: "# Japanese\n\nAll strings are translated." } },
    });
    await app.waitFor("text:日文已完成 80%，剩下 API 文档");
    await app.type("id:composer", "草稿");
    const draft = app.value("id:composer");
    await app.drag("text:日文已完成 80%，剩下 API 文档", { x: 40, y: 0 });
    await app.keyboard.press("x");
    expect(app.value("id:composer")).toBe(draft);
    // the report stays closed until the user opens it
    await app.press("id:doc-attachment");
    await app.waitUntil(() => app.shows("text:All strings are translated."));
    await app.type("id:composer", "草稿");
    const again = app.value("id:composer");
    await app.drag("text:All strings are translated.", { x: 40, y: 0 });
    await app.keyboard.press("y");
    expect(app.value("id:composer")).toBe(again);
  });

  test("a task's conversation stays on its page: the main channel skips it, old messages load, and its cards can be answered there", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const said = [
      { id: "e20", ts: ts(20), from: "owner", kind: "owner", ref: "T-0005", thread: true, text: "只在任务里说的话" },
      { id: "e21", ts: ts(21), from: "hub", kind: "system", ref: "T-0005", thread: true, text: "任务里的回复" },
      { id: "e22", ts: ts(22), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "主要结果在主会话" },
    ];
    const net = {
      ...hub(posts, said),
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "t", agent: "lead", state: "done", decisions: ["D-0701"], events: [
        { id: "e1", ts: ts(1), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "很久以前的对话" },
        { id: "e2", ts: ts(2), from: "dev@linux-box", kind: "decision", ref: "D-0701", text: "要合并吗？", options: ["A: 合并", "B: 等"] },
      ] } },
    };
    const app = await open("./App.tsx", { storage: STORAGE, network: net, width: 1200, height: 800, platform: "macos" });
    await app.waitFor("text:主要结果在主会话");
    expect(app.shows("text:只在任务里说的话")).toBe(false);
    expect(app.shows("text:任务里的回复")).toBe(false);
    await app.press("text:T-0005 >> nth=0");
    await app.waitFor("text:很久以前的对话");
    expect(app.shows("text:只在任务里说的话")).toBe(true);
    expect(app.shows("text:任务里的回复")).toBe(true);
    await app.press("text:/A: 合并/");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toEqual({ text: "D-0701 A", reply_to: "D-0701", thread: true });
  });

    test("a decision's PR references are links, host-lettered ids are chips, option buttons shorten PR links", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], [prDecision]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("text:/D-H0002/");
    expect(app.shows("id:gh-chip-nsh-747")).toBe(false);
    expect(app.shows("text:/A: squash 合并 nsh#747 — 进入发布/")).toBe(true);
    expect(app.shows("text:/github\\.com\\/acme\\/nsh/")).toBe(false);
    await app.press("text:nsh #747");
    expect(app.openedUrls()).toEqual(["https://github.com/acme/nsh/issues/747"]);
    // repositories no link names stay text
    expect(app.shows("text:/other#3/")).toBe(true);
    // the recommendation marks its option instead of a line of its own
    expect(app.shows("text:/建议：\\*?A/")).toBe(false);
    expect(app.shows("text:Recommended")).toBe(true);
  });

  test("a bare #746 links to the repository its thread names", async () => {
    const thread = [
      prDecision,
      { id: "e10", ts: ts(10), from: "owner", kind: "owner", ref: "T-0129", text: "Review NSH#746, 754 770" },
      { id: "e11", ts: ts(11), from: "lead@linux-box", kind: "notice", ref: "T-0129", text: "都审完了。可以合并：#746（重跑 CI）、#770（要等 `#763` 先合）。" },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], thread), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("text:#770");
    await app.press("text:#770");
    await app.press("text:NSH#746");
    expect(app.openedUrls()).toEqual(["https://github.com/acme/nsh/issues/770", "https://github.com/acme/nsh/issues/746"]);
  });

  test("a #N after a repository the channel never linked stays text, not the one named before it", async () => {
    const thread = [
      { id: "e10", ts: ts(10), from: "lead@linux-box", kind: "notice", text: "见 https://github.com/acme/core-api/pull/41" },
      { id: "e11", ts: ts(11), from: "lead@linux-box", kind: "notice", text: "core-api #41 只等评审。video-tool #2、#3 和 docs #12 都能合并。\ncore-api：#42 待审；\ndocs：#13 无检查记录。" },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], thread), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("text:#42");
    for (const n of ["#2", "#3", "#12", "#13"]) expect(app.shows(`text:${n}`)).toBe(false);
    await app.press("text:core-api #41");
    await app.press("text:#42");
    expect(app.openedUrls()).toEqual(["https://github.com/acme/core-api/issues/41", "https://github.com/acme/core-api/issues/42"]);
  });

  test("a paragraph links each PR once: the bare URL after its ref is dropped", async () => {
    const thread = [
      { id: "e10", ts: ts(10), from: "reviewer@linux-box", kind: "notice", text: "已评审 NSH #1394 https://github.com/acme/nsh/pull/1394 ，没发现问题。" },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], thread), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("text:NSH #1394");
    expect(app.shows("text:nsh#1394")).toBe(false);
    await app.press("text:NSH #1394");
    expect(app.openedUrls()).toEqual(["https://github.com/acme/nsh/issues/1394"]);
  });

  test("an answer quotes the card it replies to; pressing the quote previews it, Go to message goes back", async () => {
    const reply = { id: "e9", ts: ts(9), from: "owner", kind: "owner", ref: "D-0001", text: "B，但先跑一遍测试" };
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([], [reply]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:reply-to-D-0001");
    expect(app.shows("text:要不要升级依赖？建议：B >> nth=1")).toBe(true);
    await app.press("id:reply-to-D-0001");
    await app.waitFor("id:reply-preview-D-0001");
    await app.press("id:reply-goto-D-0001");
    await app.waitUntil(() => !app.shows("id:reply-preview-D-0001"));
  });

  test("answers a decision with one tap", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:opt-D-0001-B");
    expect(app.shows("text:要不要升级依赖？")).toBe(true);
    await app.press("id:opt-D-0001-B");
    // the sidebar's 待你决定 drops it the moment the answer is chosen, before it is even posted
    expect(app.shows("text:要不要升级依赖？")).toBe(false);
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "D-0001 B" });
    expect(app.shows("text:要不要升级依赖？")).toBe(false);
  });

  test("a next-steps menu takes several items at once", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const menu = { id: "menu-1", ts: ts(9), from: "Tudi@lb", kind: "menu", ref: "D-0900", text: "*D-0900* · Tudi：团队空闲了，下一步做哪些？\n1. [rust-maintainer] 修复快捷键串窗\n2. [rust-maintainer] 修复窗口属性丢失\n3. [rust-maintainer] 修复依赖冲突\n建议：*1*",
      options: ["1. [rust-maintainer] 修复快捷键串窗", "2. [rust-maintainer] 修复窗口属性丢失", "3. [rust-maintainer] 修复依赖冲突"] };
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts, [menu]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:proposal-D-0900-1");
    await app.press("id:proposal-D-0900-1");
    await app.press("id:proposal-D-0900-3");
    await app.waitFor("Approve selected (2)");
    await app.press("id:approve-D-0900");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "D-0900 1,3" });
  });

  test("replies to an agent's message: the reply names its task and quotes it", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const kai = { id: "e9", ts: ts(9), from: "Kai@lb", kind: "notice", ref: "T-0125", text: "\n  \t nsh #812   主要修的是文字排版\n细节在 PR 里" };
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts, [kai]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:reply-e9");
    expect(app.shows("id:reply-e1")).toBe(false); // a message with no task can't be replied to
    await app.hover("text:/主要修的是文字排版/");
    await app.press("id:reply-e9");
    await app.waitFor("id:reply-chip");
    expect(app.shows("id:reply-chip >> text:nsh #812 主要修的是文字排版")).toBe(true);
    expect(app.shows("text:/^Reply to Tripitaka:/")).toBe(false);
    await app.type("id:composer", "为何我看图片不清晰呢");
    await app.press("id:send");
    await app.waitUntil(() => posts.length === 1, { timeout: 10_000 });
    expect(posts[0]).toMatchObject({ text: "为何我看图片不清晰呢", reply_to: "T-0125" });
    expect(app.shows("id:reply-chip")).toBe(false);
    await app.waitFor("id:reply-to-T-0125");
    expect(app.shows("text:/Tripitaka: nsh #812 +主要修的是文字排版/")).toBe(true);
  });

  test("a question can be ignored from its card or from the sidebar", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts, [prDecision]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:ignore-D-H0003");
    await app.press("id:ignore-D-H0003");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "D-H0003 忽略" });
    await app.waitFor("text:/^Ignored$/");
    await app.rightClick("text:要不要升级依赖？ >> nth=0");
    await app.press("id:side-ignore-D-0001");
    await app.waitUntil(() => posts.length === 2);
    expect(posts[1]).toMatchObject({ text: "D-0001 忽略" });
    await app.waitUntil(() => !app.shows("id:ignore-D-0001"));
  });

  test("the sidebar's right-click menu cancels a stuck task or marks it done", async () => {
    const cancels: unknown[] = [];
    const withTask = { ...status, decisions: [{ ...status.decisions[0], task: "T-0003" }] };
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/status`]: { body: withTask }, [`POST ${URL}/api/tasks/cancel`]: (r: { body?: string | null }) => { cancels.push(JSON.parse(r.body!)); return { body: { ok: true } }; } },
    });
    await app.waitFor("text:要不要升级依赖？ >> nth=0");
    app.onDialog((d) => (d.title === "Cancel T-0003?" ? "Cancel task" : null));
    await app.rightClick("text:要不要升级依赖？ >> nth=0");
    await app.press("id:side-cancel-T-0003");
    await app.waitUntil(() => cancels.length === 1);
    expect(cancels[0]).toEqual({ id: "T-0003" });
    app.onDialog((d) => (d.title === "Mark T-0007 as done?" ? "Mark as done" : null));
    await app.rightClick("text:截图检查 gallery >> nth=0");
    await app.press("id:side-done-T-0007");
    await app.waitUntil(() => cancels.length === 2);
    expect(cancels[1]).toEqual({ id: "T-0007", done: true });
  });

  test("Other instructions replies to the item from the composer", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:opt-D-0001-B");
    await app.press("id:other-D-0001");
    await app.waitFor("id:reply-chip >> text:要不要升级依赖？建议：B");
    await app.type("id:composer", "先等一周");
    await app.keyboard.press("mod+enter");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "先等一周", reply_to: "D-0001" });
    expect(app.value("id:composer")).toBe("");
  });

  test("a message's quick actions copy its text and reply to its task", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const done = { id: "e8", ts: ts(8), from: "lead@mac", kind: "notice", ref: "T-0009", text: "T-0009 已完成，PR 已开" };
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts, [done]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:copy-e8");
    await app.hover("text:/已完成，PR 已开/");
    await app.press("id:copy-e8");
    await app.waitUntil(() => app.clipboard() === "T-0009 已完成，PR 已开");
    await app.waitFor("label:Copied");
    // an open question answers through its card, so it has no reply action
    expect(app.shows("id:reply-e2")).toBe(false);
    await app.press("id:reply-e8");
    await app.waitFor("id:reply-chip >> text:T-0009 已完成，PR 已开");
    await app.type("id:composer", "再加个截图");
    await app.keyboard.press("mod+enter");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "再加个截图", reply_to: "T-0009" });
  });

  test("a machine in the sidebar opens its page, and its tasks open theirs", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("Channel");
    await app.press("label:Load 42% · Disk 120 GB free · 1 running");
    await app.waitFor("Machine linux-box");
    await app.waitFor("Running");
    await app.waitFor("60% used");
    await app.waitFor("修复登录页");
    await app.press("label:T-0005 修复登录页");
    await app.waitFor("Task T-0005");
  });

  test("a machine page on a phone keeps a long latest step inside the screen", async () => {
    const step = "Bash · Capture phone screenshots and compare every page with the desktop layout";
    const host = { ...status.hosts[0], running: [{ ...status.hosts[0].running[0], activity: { at: new Date().toISOString(), step, model: "claude-opus-5-5" } }] };
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 390, height: 844, platform: "ios",
      network: { ...hub([]), [`GET ${URL}/api/status`]: { body: { ...status, hosts: [host] } } },
    });
    await app.press("label:Menu");
    await app.press("label:Load 42% · Disk 120 GB free · 1 running");
    await app.waitFor("Running");
    expect(app.shows("截图检查 gallery")).toBe(true);
  });

  test("all tasks: older ones load page by page, and any of them opens", async () => {
    const row = (i: number) => ({ id: `T-${1000 + i}`, title: `旧任务 ${i}`, agent: "lead", state: "done", updated: ts(1) });
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: {
        ...hub([]),
        [`GET ${URL}/api/tasks?*`]: (r: { url: string }) => {
          const u = new ParsedURL(r.url), offset = Number(u.searchParams.get("offset"));
          if (u.searchParams.get("q")) return { body: { tasks: [row(70)], total: 1 } };
          return { body: { tasks: Array.from({ length: offset ? 20 : 50 }, (_, i) => row(i + offset)), total: 70 } };
        },
        [`GET ${URL}/api/tasks/get?*`]: { body: { ...row(1), request: "很久以前的请求", runs: [{ ts: ts(1), host: "h", cli: "claude", status: "done", summary: "早就做完了" }] } },
      },
    });
    await app.waitFor("Channel");
    await app.press("label:All tasks");
    await app.waitFor("旧任务 0");
    await app.waitFor("Load more (20 left)");
    await app.press("id:task-more");
    await app.waitFor("旧任务 69");
    await app.press("label:T-1001 旧任务 1");
    await app.waitFor("很久以前的请求");
    await app.waitFor("早就做完了");
  });

  test("all tasks: Return searches, the result line names the query, and clearing brings every task back", async () => {
    const row = (i: number) => ({ id: `T-${1000 + i}`, title: `旧任务 ${i}`, agent: "lead", state: "done", updated: ts(1) });
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: {
        ...hub([]),
        [`GET ${URL}/api/tasks?*`]: (r: { url: string }) => {
          const q = new ParsedURL(r.url).searchParams.get("q");
          if (q) return { body: { tasks: [row(70)], total: 1 } };
          return { body: { tasks: Array.from({ length: 3 }, (_, i) => row(i)), total: 3 } };
        },
      },
    });
    await app.waitFor("Channel");
    await app.press("label:All tasks");
    await app.waitFor("旧任务 0");
    expect(app.shows("Search")).toBe(false); // no separate button: Return searches
    await app.type("id:task-search", "旧任务 70");
    await app.submit("id:task-search");
    await app.waitFor("1 task matches “旧任务 70”");
    expect(app.shows("旧任务 0")).toBe(false);
    await app.press("id:task-search-clear");
    await app.waitFor("旧任务 0");
    expect(app.shows("task matches")).toBe(false);
  });

  test("all tasks: each row reads the state and the latest result under its title", async () => {
    const tasks = [
      { id: "T-2001", title: "Release NsVim v0.2.7", agent: "release-manager", state: "active", updated: ts(1) },
      { id: "T-2002", title: "Review NSH #5767 input method prefix", agent: "reviewer", state: "blocked", updated: ts(8), summary: "Asked the author to keep start internal; the fix stays, the public API does not change." },
      { id: "T-2003", title: "Fix ScrollView blank space after a taller window", agent: "rust-maintainer", state: "done", updated: ts(30), summary: "Opened PR #5771: the offset is clamped again whenever the viewport grows." },
      { id: "T-2004", title: "Windows Input shows boxes for Chinese typed via WM_CHAR", agent: "rust-maintainer", state: "failed", updated: ts(90), summary: "RichEdit kept the Latin font for WM_CHAR input; needs the paste path instead." },
      { id: "T-2005", title: "Triage new NSH issues", agent: "dispatcher", state: "inbox", updated: ts(120) },
      { id: "T-2006", title: "Retry the gui-bench run", agent: "planner", state: "cancelled", updated: ts(200) },
    ];
    for (const scheme of ["light", "dark"] as const) {
      const app = await open("./App.tsx", {
        storage: STORAGE, width: 1100, height: 640, platform: "macos",
        network: { ...hub([]), [`GET ${URL}/api/tasks?*`]: { body: { tasks, total: tasks.length } } },
      });
      app.setColorScheme(scheme);
      await app.waitFor("Channel");
      await app.press("label:All tasks");
      await app.waitFor("Fix ScrollView blank space after a taller window");
      await app.waitFor("text:/Opened PR #5771/");
      await app.waitFor("Needs your decision");
      if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-history-${scheme}.png`);
    }
  });

  test("all tasks: the filter menu narrows the list to one status and Show all clears it", async () => {
    const tasks = [
      { id: "T-2101", title: "Release NsVim v0.2.7", agent: "release-manager", state: "active", updated: ts(1) },
      { id: "T-2102", title: "Fix ScrollView blank space after a taller window", agent: "rust-maintainer", state: "done", updated: ts(30), summary: "Opened PR #5771." },
      { id: "T-2103", title: "Measure Spotish sidebar frames", agent: "rust-maintainer", state: "done", updated: ts(60), summary: "Worst frame 7.9 ms." },
    ];
    const asked: string[] = [];
    for (const scheme of ["light", "dark"] as const) {
      const app = await open("./App.tsx", {
        storage: STORAGE, width: 1100, height: 640, platform: "macos",
        network: { ...hub([]), [`GET ${URL}/api/tasks?*`]: (req: { url: string }) => {
          asked.push(req.url);
          const shown = req.url.includes("state=done") ? tasks.filter((t) => t.state === "done") : tasks;
          return { body: { tasks: shown, total: shown.length } };
        } },
      });
      app.setColorScheme(scheme);
      await app.waitFor("Channel");
      await app.press("label:All tasks");
      await app.waitFor("Release NsVim v0.2.7");
      // a frame has to land before the trigger takes a press in the headless window; a capture waits for one
      // without --target there is no platform to draw, and no frame to wait for either
      await app.screenshot(`${process.env.NOOP_SHOT ?? "/tmp"}/task-filter-closed-${scheme}.png`).catch(() => {});
      await app.press("id:task-filter");
      await app.waitFor("id:task-filter-done");
      await app.press("id:task-filter-done");
      await app.waitFor("id:task-filter-count");
      expect(app.shows("Release NsVim v0.2.7")).toBe(false);
      expect(app.shows("Measure Spotish sidebar frames")).toBe(true);
      if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/task-filter-done-${scheme}.png`);
      await app.press("id:task-filter-clear");
      await app.waitFor("Release NsVim v0.2.7");
      // the same menu orders the list: newest created first
      await app.press("id:task-filter");
      await app.waitFor("id:task-sort-created");
      await app.press("id:task-sort-created");
      await app.waitFor("Release NsVim v0.2.7");
    }
    expect(asked.some((u) => u.includes("state=done"))).toBe(true);
    expect(asked.some((u) => u.includes("sort=created"))).toBe(true);
  });

  test("channels are removed from the sidebar in favor of Pull Requests", async () => {
    const chans = [{ slug: "omamail", name: "Omamail", goal: "omamail 的 PR 与 issue", status: "active", created: ts(-900), last_activity: ts(5), stale: false, count: 2, items: [] }];
    const app = await open("./App.tsx", {
      storage: { "hub.url": URL, "hub.token": "tok" }, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/channels`]: { body: { channels: chans } } },
    });
    await app.waitFor("id:sidebar-prs");
    expect(app.shows("id:side-channels")).toBe(false);
    expect(app.shows("id:side-channel-omamail")).toBe(false);
  });

  test("a dropped connection stays quiet until reconnecting keeps failing", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]) });
    await app.waitFor("id:composer");
    expect(app.shows("text:/Lost connection/")).toBe(false);
    await app.waitUntil(() => app.shows("text:/Lost connection/"), { timeout: 30_000 });
  });

  test("a task no online machine can run says which machine it waits for", async () => {
    const nohost = { id: "T-0097", title: "在 Windows 上实测拖入文件", agent: "reviewer", state: "nohost", needs: "os:windows", created: ts(40), updated: ts(40) };
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/status`]: { body: { ...status, recent: [nohost, ...status.recent] } } },
    });
    await app.waitFor("id:side-queued");
    await app.press("id:side-queued");
    await app.waitFor("Waiting for Windows machine");
    await app.press("label:T-0097 · Waiting for a machine");
    await app.waitFor("id:task-nohost");
    expect(app.shows("id:cancel-task")).toBe(true);
    expect(app.shows("id:finish-task")).toBe(true);
  });

  test("a routine run waiting on something slow stays in the list, and can be cancelled", async () => {
    const parked = { id: "T-0236", title: "macos-check · 2026-11-04 10:00", agent: "rust-maintainer", state: "parked", started: ts(40), updated: ts(40) };
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/status`]: { body: { ...status, recent: [parked, ...status.recent] } } },
    });
    await app.waitFor("id:side-queued");
    await app.press("id:side-queued");
    await app.waitFor("Waiting");
    await app.press("label:T-0236 · Waiting on external result");
    await app.waitFor("id:cancel-task");
  });

  test("a downloaded OTA keeps its restart while settings offers the newer shell in NSH's update window", async () => {
    const calls: string[] = [];
    const prompts: unknown[] = [];
    let downloads = 0;
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 } },
      modules: { "nsh/updater": {
        shellInfo: { version: "0.3.18", build: 18, nshVersion: "0.5.0", packages: true },
        runningPackage: null,
        checkForPackage: () => { calls.push("package-check"); return { version: "0.3.19", build: 19 }; },
        downloadPackage: () => { calls.push("package-download"); },
        checkForUpdate: () => { calls.push("shell-check"); return { version: "0.3.19", url: "https://example.com/noop.zip", canInstall: true, shell: false }; },
        downloadUpdate: () => { downloads++; },
        installAndRestart: () => { calls.push("install"); },
        promptForUpdate: (options: unknown) => { prompts.push(options); },
      } },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-version");
    await app.waitFor("Update shell to 0.3.19", { timeout: 15000 });
    expect(calls).toEqual(["package-check", "package-download", "shell-check"]);
    expect(downloads).toBe(0);
    expect(app.shows("id:shell-update-dot")).toBe(true);
    // The OTA is not hidden behind the shell: the sidebar still restarts into it.
    expect(app.shows("id:app-update")).toBe(true);
    await app.press("label:Update shell to 0.3.19");
    // NSH's window shows the notes, then downloads and installs; the button itself downloads nothing.
    await app.waitUntil(() => prompts.some((o) => (o as { quiet?: boolean }).quiet === false));
    expect(prompts.at(-1)).toEqual({ quiet: false, locale: "en" });
    expect(downloads).toBe(0);
    expect(calls).not.toContain("install");
  });

  test("machines show the code they run, and settings updates them all after a confirm", async () => {
    let updates = 0;
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 }, [`POST ${URL}/api/fleet/update`]: () => { updates++; return { body: { ok: true } }; } },
    });
    await app.press("label:Load 42% · Disk 120 GB free · 1 running");
    await app.waitFor("id:rev-linux-box");
    expect(app.shows("c1cc085")).toBe(true);
    await app.waitFor("id:lan-linux-box");
    expect(app.shows("text:****")).toBe(true);
    expect(app.shows("192.168.1.20")).toBe(false);
    expect(app.count("id:primary-linux-box")).toBe(1); // marked on its page, not in the sidebar
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-version");
    await app.waitFor("id:version-linux-box");
    await app.waitFor("id:primary-linux-box");
    app.onDialog((d) => (d.title === "Update all machines?" ? "Cancel" : null));
    await app.press("id:update-fleet");
    await app.waitUntil(() => app.dialogs().length === 1);
    expect(updates).toBe(0);
    app.onDialog((d) => (d.title === "Update all machines?" ? "Update" : null));
    await app.press("id:update-fleet");
    await app.waitUntil(() => updates === 1);
    // busy at once, before any machine reports: a second click sends nothing
    await app.waitFor("Asking every machine to update…");
    expect(app.shows("Updating…")).toBe(true);
    const pressed = await app.press("id:update-fleet").then(() => "pressed", (e: Error) => e.message);
    expect(pressed).toContain("is disabled");
    expect(updates).toBe(1);
  });

  test("pinning an account shows the pin at once and holds the other Use until the machine takes it", async () => {
    const pins: unknown[] = [];
    const withAccounts = (mode: string) => ({ ...status, hosts: [{ ...status.hosts[0], accounts: [
      { cli: "claude", name: "default", auth: "oauth", mode, identity: "setup-token (shared)", state: "login" },
      { cli: "claude", name: "api", auth: "api", mode, identity: "gateway · shared key", state: "cooldown", until: ts(90) },
    ] }] });
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/status`]: { body: withAccounts("auto") },
        [`POST ${URL}/api/fleet/auth`]: (r: { body?: string | null }) => { pins.push(JSON.parse(r.body!)); return { body: { ok: true } }; } },
    });
    await app.press("label:Load 42% · Disk 120 GB free · 1 running");
    await app.waitFor("id:auth-use-claude-default");
    expect(app.shows("id:auth-stuck-claude")).toBe(false);
    await app.press("id:auth-use-claude-default");
    await app.waitUntil(() => pins.length === 1);
    expect(pins[0]).toEqual({ host: "linux-box", cli: "claude", mode: "oauth" });
    // the click shows at once: the subscription reads Pinned, the other Use waits for the machine
    await app.waitFor("id:auth-badge-claude-default");
    expect(app.shows("Pinned")).toBe(true);
    expect(app.shows("Switching… the machine picks it up with its next sync.")).toBe(true);
    const again = await app.press("id:auth-use-claude-api").then(() => "pressed", (e: Error) => e.message);
    expect(again).toContain("is disabled");
    // the machine took the pin, but the pinned login cannot run: say so instead of looking idle
    expect(app.shows("id:auth-stuck-claude")).toBe(false);
  });

  test("a machine pinned to an account that cannot run says it is stuck", async () => {
    const withAccounts = (mode: string) => ({ ...status, hosts: [{ ...status.hosts[0], accounts: [
      { cli: "claude", name: "default", auth: "oauth", mode, identity: "setup-token (shared)", state: "login" },
      { cli: "claude", name: "api", auth: "api", mode, identity: "gateway · shared key", state: "cooldown", until: ts(90) },
    ] }] });
    const taken = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/status`]: { body: withAccounts("oauth") } },
    });
    await taken.press("label:Load 42% · Disk 120 GB free · 1 running");
    await taken.waitFor("id:auth-stuck-claude");
    expect(taken.shows("id:auth-badge-claude-default")).toBe(true);
    expect(taken.shows("id:auth-use-claude-api")).toBe(true);
    expect(taken.shows("Switching… the machine picks it up with its next sync.")).toBe(false);
  });

  test("a failed update request says so and lets the owner try again", async () => {
    let updates = 0;
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 }, [`POST ${URL}/api/fleet/update`]: () => { updates++; return { status: 503, body: {} }; } },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-version");
    app.onDialog((d) => (d.title === "Update all machines?" ? "Update" : null));
    await app.press("id:update-fleet");
    await app.waitFor("id:update-fleet-error");
    expect(app.shows("Couldn't start the update: the server answered 503. Try again.")).toBe(true);
    await app.press("id:update-fleet");
    await app.waitUntil(() => updates === 2);
  });

  test("while an update runs, each machine shows its progress and the button waits", async () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    const mk = (state: string, detail?: string) => ({ at, ts: new Date().toISOString(), state, detail });
    const hosts = [
      { ...status.hosts[0], update: mk("waiting", "等 1 个任务跑完后重启") },
      { ...status.hosts[0], host: "mac-mini", update: mk("done", "abc1234") },
      { ...status.hosts[0], host: "old-box", update: undefined },
      { ...status.hosts[0], host: "win-box", update: mk("failed", "有本地改动或测试没通过，仍在运行旧代码") },
    ];
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 }, [`GET ${URL}/api/status`]: { body: { ...status, hosts, update: { at } } } },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-version");
    await app.waitFor("等 1 个任务跑完后重启…");
    expect(app.shows("Updated to abc1234")).toBe(true);
    expect(app.shows("Waiting for a reply…")).toBe(true);
    expect(app.shows("Update failed: 有本地改动或测试没通过，仍在运行旧代码")).toBe(true);
    expect(app.shows("Updating · 1/4 done · 1 with problems")).toBe(true);
    expect(app.shows("Updating…")).toBe(true);
  });

  test("sends a task with the button, and the drawer opens on phones", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts) });
    await app.waitFor("id:composer");
    await app.press("label:Menu");
    await app.waitFor("Needs your decision");
    await app.press("label:Close menu");
    await app.waitUntil(() => !app.shows("Needs your decision"));
    await app.type("id:composer", "截图检查\n两个平台");
    await app.press("id:send");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "截图检查\n两个平台" });
  });
});

describe("images", () => {
  const desk = { storage: STORAGE, width: 1200, height: 800, platform: "linux" as const };
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0d, 0x0a, 0x2d, 0xb4, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  function withUploads(posts: { text: string; reply_to?: string; attachments?: string[] }[], uploads: string[]) {
    return {
      ...hub(posts),
      [`POST ${URL}/api/uploads`]: () => {
        uploads.push(`/media/shot-${uploads.length + 1}.png`);
        return { body: { url: uploads[uploads.length - 1] } };
      },
    };
  }

  test("a log or a report file is a file card that opens it, not an expired image", async () => {
    const files = {
      id: "f1", ts: ts(8), from: "lead@mac", kind: "notice", text: "收口完成",
      attachments: ["/media/1794484440777-report.md", "/media/1794484440793-verify.log"],
    };
    // the app's nsh.json grants openUrl only for https, as the real hub is; a secure hub keeps the press recordable
    const secure = URL.replace("http:", "https:");
    const network = Object.fromEntries(
      Object.entries({ ...hub([], [files]), [`GET ${URL}/media/*`]: { body: "# report" } }).map(([key, value]) => [key.replace(URL, secure), value]),
    );
    const app = await open("./App.tsx", { ...desk, storage: { ...STORAGE, "hub.url": secure }, network });
    await app.waitFor("id:file-attachment");
    expect(app.count("id:file-attachment")).toBe(1);
    expect(app.shows("text:verify.log")).toBe(true);
    expect(app.shows("id:media-gone")).toBe(false);
    await app.press("id:file-attachment");
    await app.waitUntil(() => app.openedUrls().length === 1);
    expect(app.openedUrls()).toEqual([`${secure}/media/1794484440793-verify.log?token=tok`]);
    // a report opens in the reader, whose download button saves the file itself
    await app.press("id:doc-attachment");
    await app.waitFor("id:doc-download");
    await app.press("id:doc-download");
    await app.waitUntil(() => app.openedUrls().length === 2);
    expect(app.openedUrls()[1]).toBe(`${secure}/media/1794484440777-report.md?token=tok`);
  });

  test("a sound attachment plays inline, pauses, and is never an image or a file card", async () => {
    const sounds = {
      id: "s1", ts: ts(8), from: "lead@mac", kind: "notice", text: "提示音",
      attachments: ["/media/1794484440777-success.wav", "/media/1794484440793-error.wav"],
    };
    const app = await open("./App.tsx", { ...desk, network: hub([], [sounds]) });
    await app.waitFor("id:audio-attachment");
    expect(app.count("id:audio-attachment")).toBe(2);
    expect(app.count("id:file-attachment")).toBe(0);
    expect(app.shows("id:media-gone")).toBe(false);
    expect(app.shows("text:success.wav")).toBe(true);
    expect(app.audio()).toEqual([]); // nothing opened until a press
    await app.press("id:audio-play >> nth=0");
    await app.waitUntil(() => app.audio().some((c) => c.command === "resume" || c.command === "play"));
    expect(app.audio()[0].src).toBe(`${URL}/media/1794484440777-success.wav?token=tok`);
    await app.press("id:audio-play >> nth=0");
    await app.waitUntil(() => app.audio().some((c) => c.command === "pause"));
  });

  test("images page in one row and each file gets its own line below it", async () => {
    const mixed = {
      id: "f2", ts: ts(8), from: "lead@mac", kind: "notice", text: "图表",
      attachments: ["/media/1-a.png", "/media/2-b.png", "/media/3-report.md", "/media/4-verify.log"],
    };
    const app = await open("./App.tsx", { ...desk, network: hub([], [mixed]) });
    await app.waitFor("id:doc-attachment");
    expect(app.count("id:media-row")).toBe(1);
    expect(app.count("id:file-attachment")).toBe(1);
    // the row pages only the two images; the report and the log are cards outside it
    expect(app.count("id:media-row >> id:doc-attachment")).toBe(0);
    expect(app.count("id:media-row >> id:file-attachment")).toBe(0);
  });

  test("a zoomed image pages through its message's images in a loop", async () => {
    const shots = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png", "/media/2-b.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shots]) } });
    await app.waitFor("label:View full size");
    await app.press("label:View full size >> nth=0");
    await app.waitFor("text:1 / 2");
    await app.press("id:image-next");
    await app.waitFor("text:2 / 2");
    await app.press("id:image-next");
    await app.waitFor("text:1 / 2");
  });

  test("an image's context menu copies it, saves it and opens the full-size viewer", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shot]) } });
    await app.waitFor("label:View full size");
    await app.rightClick("label:View full size");
    await app.waitFor("id:zoom-image");
    expect(app.shows("id:copy-image")).toBe(true);
    expect(app.shows("id:save-image")).toBe(true);
    await app.press("id:zoom-image");
    await app.waitFor("id:image-viewer");
  });

  test("the full-size viewer has the image's menu; closing the menu keeps the image open", async () => {
    const shots = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png", "/media/2-b.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shots]) } });
    await app.waitFor("label:View full size");
    await app.press("label:View full size >> nth=0");
    await app.waitFor("text:1 / 2");
    await app.rightClick("label:Close image >> nth=0");
    await app.waitFor("id:copy-image");
    expect(app.shows("id:save-image")).toBe(true);
    expect(app.shows("id:zoom-image")).toBe(false); // it is open already
    await app.keyboard.press("Escape");
    await app.waitUntil(() => !app.shows("id:copy-image"));
    expect(app.shows("id:image-viewer")).toBe(true);
  });

  test("where there is no save dialog an image opens in the browser; Android, whose clipboard has no images, offers no copy", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const secure = URL.replace("http:", "https:");
    const network = Object.fromEntries(Object.entries(hub([], [shot])).map(([route, reply]) => [route.replace(URL, secure), reply]));
    for (const platform of ["ios", "android"] as const) {
      const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.url": secure }, width: 390, height: 844, platform, network });
      await app.waitFor("label:View full size");
      await app.longPress("label:View full size");
      await app.waitFor("id:open-image");
      expect(app.shows("id:save-image")).toBe(false);
      expect(app.shows("id:copy-image")).toBe(platform === "ios");
      expect(app.shows("id:zoom-image")).toBe(true);
      await app.press("id:open-image");
      await app.waitUntil(() => app.openedUrls().length === 1);
      expect(app.openedUrls()[0]).toBe(`${secure}/media/1-a.png?token=tok`);
    }
  });

  test("an image nothing can be done with has no menu: over http on Android its full-size view stays bare", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 844, platform: "android", network: hub([], [shot]) });
    await app.waitFor("label:View full size");
    // the thumbnail still opens it full size, and offers no browser for an address the app may not open
    await app.longPress("label:View full size");
    await app.waitFor("id:zoom-image");
    expect(app.shows("id:open-image")).toBe(false);
    await app.press("id:zoom-image");
    await app.waitFor("label:Close image");
    await app.longPress("label:Close image");
    expect(app.count("role:menu")).toBe(0);
    expect(app.shows("id:image-viewer")).toBe(true);
  });

  test("an image that cannot be copied or saved says so", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shot]), [`GET ${URL}/media/1-a.png?*`]: { status: 404 } } });
    for (const [row, title] of [["id:copy-image", "Couldn’t copy the image"], ["id:save-image", "Couldn’t save the image"]]) {
      await app.waitFor("label:View full size");
      await app.rightClick("label:View full size");
      await app.waitFor(row);
      await app.press(row);
      await app.waitUntil(() => app.dialogs().some((d) => d.title === title));
    }
  });

  test("on a phone the zoomed images page by swipe, without side arrows", async () => {
    const shots = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png", "/media/2-b.png"] };
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 844, platform: "ios", network: { ...hub([], [shots]) } });
    await app.waitFor("label:View full size");
    await app.press("label:View full size >> nth=0");
    await app.waitFor("text:1 / 2");
    expect(app.shows("id:image-prev")).toBe(false);
    expect(app.shows("id:image-next")).toBe(false);
    await app.drag("label:Close image >> nth=0", { x: -300, y: 0 });
    await app.waitFor("text:2 / 2");
  });

  test("desktops get zoom buttons over an image that fills the page; at full view a press still closes it", async () => {
    // (a headless run does not zoom: the zoom itself was checked in a macOS window, PR #548)
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shot]) } });
    await app.waitFor("label:View full size");
    await app.press("label:View full size");
    await app.waitFor("id:image-zoom-in");
    expect(app.shows("id:image-zoom-out")).toBe(true);
    const page = app.layout("id:image-zoom-0")!;
    const img = app.layout("label:Close image")!;
    expect(Math.abs(img.width - page.width)).toBeLessThan(1);
    expect(Math.abs(img.height - page.height)).toBeLessThan(1);
    await app.press("label:Close image");
    await app.waitFor("id:image-viewer", { state: "gone" });
  });

  test("phones have no zoom buttons: images zoom by pinch", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { storage: STORAGE, width: 390, height: 844, platform: "ios", network: { ...hub([], [shot]) } });
    await app.waitFor("label:View full size");
    await app.press("label:View full size >> nth=0");
    await app.waitFor("id:image-zoom-0");
    expect(app.shows("id:image-zoom-in")).toBe(false);
  });

  test("a zoomed image fills the window, centered", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shot]) } });
    await app.waitFor("label:View full size");
    await app.press("label:View full size");
    await app.waitFor("id:image-viewer");
    const v = app.layout("id:image-viewer")!;
    const root = { x: 0, width: 1200 };
    console.log("viewer", JSON.stringify(v), "root", JSON.stringify(root));
    // equal margins left and right: the viewer is not pushed to one side
    expect(Math.abs(v.x - root.x - (root.x + root.width - v.x - v.width))).toBeLessThan(1);
  });

  test("Escape closes the full-size viewer, not the task page under it; an open image menu closes first", async () => {
    const shot = { id: "r9", ts: ts(9), from: "dev@linux-box", kind: "notice", ref: "T-0005", thread: true, text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", {
      ...desk,
      network: {
        ...hub([], [{ id: "e1", ts: ts(1), from: "dev@linux-box", kind: "notice", text: "见 T-0005" }, shot]),
        [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "调研", agent: "dev", state: "done", created: ts(1), request: "调研", runs: [] } },
      },
    });
    await app.press("id:task-chip-T-0005 >> nth=0");
    await app.waitFor("label:View full size");
    await app.press("label:View full size");
    await app.waitFor("id:image-viewer");
    await app.rightClick("label:Close image");
    await app.waitFor("id:copy-image");
    await app.keyboard.press("Escape");
    await app.waitFor("id:copy-image", { state: "gone" });
    expect(app.shows("id:image-viewer")).toBe(true);
    await app.keyboard.press("Escape");
    await app.waitFor("id:image-viewer", { state: "gone" });
    expect(app.shows("id:task-composer")).toBe(true);
    // the next one leaves the page as before
    await app.keyboard.press("Escape");
    await app.waitUntil(() => !app.shows("id:task-composer"));
  });

  test("Escape closes the full-size viewer before it cancels a pending reply", async () => {
    const shot = { id: "i1", ts: ts(8), from: "lead@mac", kind: "notice", text: "截图", attachments: ["/media/1-a.png"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shot]) } });
    await app.waitFor("id:opt-D-0001-B");
    await app.keyboard.press("r");
    await app.waitFor("id:reply-chip");
    await app.press("label:View full size");
    await app.waitFor("id:image-viewer");
    await app.keyboard.press("Escape");
    await app.waitFor("id:image-viewer", { state: "gone" });
    expect(app.shows("id:reply-chip")).toBe(true);
    await app.keyboard.press("Escape");
    await app.waitFor("id:reply-chip", { state: "gone" });
  });

  test("a video is a still with a play badge that plays full size in the viewer, paged with its message's images", async () => {
    const clip = { id: "v1", ts: ts(8), from: "lead@mac", kind: "notice", text: "录屏", attachments: ["/media/1-shot.png", "/media/2-clip.mp4"] };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [clip]) } });
    await app.waitFor("id:video-thumb");
    // nothing plays at thumbnail size: the player lives only in the zoomed viewer
    expect(app.shows("id:video-player")).toBe(false);
    await app.press("id:video-thumb");
    await app.waitFor("id:image-viewer");
    await app.waitFor("text:2 / 2");
    expect(app.shows("id:video-player")).toBe(true);
    // paging away stops the video: its player leaves with the page
    await app.press("id:image-next");
    await app.waitFor("text:1 / 2");
    await app.waitUntil(() => !app.shows("id:video-player"));
    await app.press("id:media-close");
    await app.waitUntil(() => !app.shows("id:image-viewer"));
  });

  test("a report in a message opens in a dialog that zooms, maximizes and closes; entering the chat leaves it closed", async () => {
    const report = { id: "r1", ts: ts(8), from: "lead@mac", kind: "notice", text: "推送通知梳理完成", attachments: ["/media/1762650000000-push-notifications.md"] };
    const app = await open("./App.tsx", {
      ...desk,
      network: { ...hub([], [report]), [`GET ${URL}/media/*`]: { body: "# T-9170 Push notifications\n\nAPNs and **FCM** support. D-O0011 remains readable." } },
    });
    await app.waitFor("id:doc-attachment");
    expect(app.shows("text:push-notifications")).toBe(true);
    // a report already in the conversation stays closed until the user opens it
    await app.wait(300);
    expect(app.shows("id:doc-reader")).toBe(false);
    await app.press("id:doc-attachment");
    await app.waitFor("id:doc-dialog");
    await app.waitFor("id:doc-side");
    await app.waitUntil(() => app.shows("text:T-9170 Push notifications"));
    expect(app.shows("id:task-chip-T-9170")).toBe(false);
    expect(app.shows("text:100%")).toBe(true);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/report-dialog.png`);
    // a single report: no list or switcher in the dialog
    expect(app.shows("id:doc-list")).toBe(false);
    expect(app.shows("id:doc-older")).toBe(false);
    await app.press("id:doc-zoom-in");
    await app.waitUntil(() => app.shows("text:113%"));
    await app.press("id:doc-zoom-out");
    await app.press("id:doc-zoom-out");
    await app.waitUntil(() => app.shows("text:88%"));
    await app.press("id:doc-expand");
    await app.waitFor("label:Restore reader");
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/report-dialog-maximized.png`);
    await app.keyboard.press("Shift+Escape");
    await app.waitFor("label:Maximize reader");
    await app.press("id:doc-close");
    await app.waitUntil(() => !app.shows("id:doc-reader"));
    // the card reopens it, and Escape closes it again without leaving the page
    await app.press("id:doc-attachment");
    await app.waitFor("id:doc-reader");
    await app.keyboard.press("Escape");
    await app.waitUntil(() => !app.shows("id:doc-reader"));
    expect(app.shows("id:composer")).toBe(true);
  });

  test("the Reports page under the main chat lists every report, shows the newest and switches between them", async () => {
    const old = { id: "r0", ts: new Date(Date.now() - 8 * 86_400_000).toISOString(), from: "lead@mac", kind: "notice", text: "旧报告", attachments: ["/media/1762000000000-stale.md"] };
    const first = { id: "r1", ts: ts(6), from: "lead@mac", kind: "notice", text: "第一份", attachments: ["/media/1762650000000-alpha.md"] };
    const second = { id: "r2", ts: ts(8), from: "lead@mac", kind: "notice", text: "第二份", attachments: ["/media/1762650000001-beta.md"] };
    const app = await open("./App.tsx", {
      ...desk,
      network: { ...hub([], [old, first, second]), [`GET ${URL}/media/*`]: (req: { url: string }) => ({ body: req.url.includes("alpha") ? "# Alpha body" : req.url.includes("stale") ? "# Stale body" : "# Beta body" }) },
    });
    await app.waitFor("id:doc-attachment");
    await app.press("id:sidebar-reports");
    await app.waitFor("id:reports");
    expect(app.shows("id:page-title")).toBe(true);
    // the newest opens by itself, inline: no dialog, no close button
    await app.waitUntil(() => app.shows("text:Beta body"));
    expect(app.shows("id:doc-dialog")).toBe(false);
    expect(app.shows("id:doc-close")).toBe(false);
    // every report is listed, older than 7 days too, by title
    expect(app.count("id:doc-list-item")).toBe(3);
    await app.waitFor("label:Alpha body");
    expect(app.shows("text:alpha.md")).toBe(false);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/reports-page.png`);
    await app.press("id:doc-list-item >> nth=1");
    await app.waitUntil(() => app.shows("text:Alpha body"));
    await app.press("id:doc-older");
    await app.waitUntil(() => app.shows("text:Stale body"));
    await app.press("id:doc-newer");
    await app.waitUntil(() => app.shows("text:Alpha body"));
    // the list folds away for a wider text, and the title switches reports meanwhile
    await app.press("id:doc-list-toggle");
    await app.waitUntil(() => !app.shows("id:doc-list"));
    await app.waitFor("id:doc-switch");
    await app.press("id:doc-list-toggle");
    await app.waitFor("id:doc-list");
    // the main chat's header button leads here too
    await app.press("label:Channel");
    await app.waitFor("id:doc-reopen");
    await app.press("id:doc-reopen");
    await app.waitFor("id:reports");
  });

  test("a table too wide for a report's text reaches past it as far as it needs, others keep the text's width", async () => {
    const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
    // a first column named for the table, then `n` narrow ones
    const table = (name: string, n: number, last = "ms") => [
      row([name, ...Array.from({ length: n }, () => "Search ms")]), row(Array.from({ length: n + 1 }, () => "---")), row(["GPUI", ...Array.from({ length: n - 1 }, () => "12.4"), last]),
    ].join("\n");
    const prose = "A long note that wraps in its own cell and never asks for more room. ".repeat(6);
    const body = `# Benchmarks\n\nIntro\n\n${table("small", 1)}\n\n${table("note", 1, prose)}\n\n${table("wide", 7, "end")}\n\n${table("wider", 8)}\n\n${table("widest", 20)}\n\n- Item\n\n${table("nested", 20).replace(/^/gm, "  ")}\n\n<details>\n<summary>More</summary>\n\nOpened\n\n</details>`;
    const report = { id: "r1", ts: ts(8), from: "lead@mac", kind: "notice", text: "报告", attachments: ["/media/1762650000000-bench.md"] };
    const app = await open("./App.tsx", { ...desk, width: 1500, network: { ...hub([], [report]), [`GET ${URL}/media/*`]: { body } } });
    await app.waitFor("id:doc-attachment");
    await app.press("id:sidebar-reports");
    await app.waitUntil(() => app.shows("text:Benchmarks"));
    const text = app.layout("text:Intro")!.x;
    const cell = 13; // a cell's padding and the table's border
    const left = (name: string) => Math.round(app.layout(`text:${name}`)!.x - cell - text);
    await app.waitUntil(() => left("widest") < 0);
    // starts at the text's edge while the room on the right is enough
    expect(left("small")).toBe(0);
    expect(left("note")).toBe(0);
    expect(left("wide")).toBe(0);
    // more columns than that take the room on the left too, up to its most
    expect(left("wider")).toBeLessThan(0);
    expect(left("wider")).toBeGreaterThan(-200);
    expect(left("widest")).toBe(-200);
    // the note wraps inside the text's 704 points; the wide table's last column shows past them
    const note = app.layout("text:/never asks for more room/")!;
    expect(Math.round(note.x + note.width + cell - text)).toBe(704);
    expect(app.layout("text:end")!.x - text).toBeGreaterThan(704);
    // a table in a list stays in it
    expect(left("nested")).toBe(Math.round(app.layout("text:Item")!.x - text));
    // a narrower window takes the room back, and an opened disclosure stays open through it
    await app.press("text:/More/");
    await app.waitFor("text:Opened");
    await app.setViewport(1060, 900);
    await app.waitUntil(() => Math.round(app.layout("text:widest")!.x - cell - app.layout("text:Intro")!.x) === 0);
    expect(app.shows("text:Opened")).toBe(true);
    // the dialog's 880 points leave 60 a side
    await app.setViewport(1500, 900);
    await app.press("label:Channel");
    await app.press("id:doc-attachment");
    await app.waitFor("id:doc-dialog");
    await app.waitUntil(() => app.shows("text:Intro"));
    expect(Math.round(app.layout("text:widest")!.x - cell - app.layout("text:Intro")!.x)).toBe(-60);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/reports-wide-table.png`);
  });

  test("the Reports page says so when there are none", async () => {
    const app = await open("./App.tsx", { ...desk, network: hub([]) });
    await app.waitFor("id:composer");
    await app.press("id:sidebar-reports");
    await app.waitFor("id:reports-empty");
    // with no report, the main chat has no Reports button in its header either
    await app.press("label:Channel");
    await app.waitFor("id:composer");
    expect(app.shows("id:doc-reopen")).toBe(false);
  });

  test("a report on a task page opens in a dialog that belongs to that page", async () => {
    const report = { id: "r9", ts: ts(9), from: "dev@linux-box", kind: "notice", ref: "T-0005", thread: true, text: "调研完成", attachments: ["/media/1762650000000-task-report.md"] };
    const app = await open("./App.tsx", {
      ...desk,
      network: {
        ...hub([], [{ id: "e1", ts: ts(1), from: "dev@linux-box", kind: "notice", text: "见 T-0005" }, report]),
        [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "调研", agent: "dev", state: "done", created: ts(1), request: "调研", runs: [] } },
        [`GET ${URL}/media/*`]: { body: "# Task findings" },
      },
    });
    await app.press("id:task-chip-T-0005 >> nth=0");
    await app.waitFor("id:doc-attachment");
    expect(app.shows("id:doc-reader")).toBe(false);
    await app.press("id:doc-attachment");
    await app.waitFor("id:doc-dialog");
    await app.waitUntil(() => app.shows("text:Task findings"));
    // Escape closes the dialog, not the task page under it
    await app.keyboard.press("Escape");
    await app.waitUntil(() => !app.shows("id:doc-reader"));
    expect(app.shows("id:task-composer")).toBe(true);
    await app.press("label:Channel");
    await app.waitUntil(() => app.shows("text:开始处理 T-0007，很快完成"));
    expect(app.shows("id:doc-reader")).toBe(false);
  });

  test("a report that fails to load offers Retry, which loads it", async () => {
    let calls = 0;
    const report = { id: "r1", ts: ts(8), from: "lead@mac", kind: "notice", text: "报告", attachments: ["/media/1762650000000-flaky.md"] };
    const app = await open("./App.tsx", {
      ...desk,
      network: { ...hub([], [report]), [`GET ${URL}/media/*`]: () => (++calls === 1 ? { status: 500, body: "" } : { body: "# Second try" }) },
    });
    await app.press("id:doc-attachment");
    await app.waitFor("id:doc-retry");
    expect(app.shows("text:Couldn’t load (500)")).toBe(true);
    await app.press("id:doc-retry");
    await app.waitUntil(() => app.shows("text:Second try"));
    expect(calls).toBe(2);
  });

  test("a report that arrives while the chat is open does not open by itself", async () => {
    const later: unknown[] = [];
    const app = await open("./App.tsx", {
      ...desk,
      network: { ...hub([]), [`GET ${URL}/api/feed?*`]: () => ({ body: { events: later.splice(0) } }), [`GET ${URL}/media/*`]: { body: "# Fresh report" } },
    });
    await app.waitFor("id:composer");
    later.push({ id: "r2", ts: new Date().toISOString(), from: "lead@mac", kind: "notice", text: "新报告", attachments: ["/media/1762650000001-fresh.md"] });
    await app.waitFor("id:doc-attachment", { timeout: 10000 });
    await app.wait(300);
    expect(app.shows("id:doc-reader")).toBe(false);
  });

  for (const platform of ["ios", "android"] as const) test(`on a phone the report reader is a sheet the user opens (${platform})`, async () => {
    const later: unknown[] = [];
    const report = { id: "r1", ts: ts(8), from: "lead@mac", kind: "notice", text: "报告", attachments: ["/media/1762650000000-report.md"] };
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform,
      network: { ...hub([], [report]), [`GET ${URL}/api/feed?*`]: () => ({ body: { events: later.splice(0) } }), [`GET ${URL}/media/*`]: { body: "# Report" } },
    });
    await app.waitFor("id:doc-attachment");
    // neither entering the chat nor a new report opens it on a phone
    later.push({ id: "r2", ts: new Date().toISOString(), from: "lead@mac", kind: "notice", text: "新报告", attachments: ["/media/1762650000001-new.md"] });
    await app.waitFor("新报告", { timeout: 10000 });
    await app.wait(300);
    expect(app.shows("id:doc-sheet")).toBe(false);
    expect(app.shows("id:drawer")).toBe(false);
    await app.press("id:doc-attachment >> nth=0");
    await app.waitFor("id:doc-sheet");
    expect(app.shows("id:doc-expand")).toBe(false);
    await app.press("id:doc-close");
    await app.waitUntil(() => !app.shows("id:doc-sheet"));
  });

  test("a picked image shows as a thumbnail, can be removed, and is sent with the text", async () => {
    const posts: { text: string; attachments?: string[] }[] = [];
    const uploads: string[] = [];
    const app = await open("./App.tsx", { ...desk, network: withUploads(posts, uploads) });
    await app.waitFor("id:composer");
    app.onPick(() => [{ name: "a.png", type: "image/png", data: PNG }, { name: "b.png", type: "image/png", data: PNG }]);
    await app.press("id:attach");
    await app.waitUntil(() => app.count("id:attachment") === 2);
    await app.press("label:Remove b.png");
    expect(app.count("id:attachment")).toBe(1);
    await app.type("id:composer", "看这个报错");
    await app.press("id:send");
    expect(app.count("id:attachment")).toBe(0);
    expect(app.shows("id:owner-images")).toBe(true); // the held bubble shows the image
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(uploads.length).toBe(1);
    expect(posts[0]).toMatchObject({ text: "看这个报错", attachments: ["/media/shot-1.png"] });
  });

  test("several images in a message stay on one line in a pageable row", async () => {
    const shots = { id: "m6", ts: ts(8), from: "lead@mac", kind: "notice", text: "六张截图", attachments: ["a", "b", "c", "d", "e", "f"].map((n) => `/media/1762650000000-${n}.png`) };
    const app = await open("./App.tsx", { ...desk, network: { ...hub([], [shots]), [`GET ${URL}/media/*`]: { body: PNG, headers: { "content-type": "image/png" } } } });
    await app.waitFor("id:media-row", { timeout: 10000 });
    expect(app.count("id:media-row")).toBe(1); // one carousel, not wrapped rows
  });

  test("a composer thumbnail opens the full-size viewer, pages through the attached images, and still removes", async () => {
    const app = await open("./App.tsx", { ...desk, network: withUploads([], []) });
    await app.waitFor("id:composer");
    await app.dropFiles("id:drop-window", [`file://${here("assets/icon/icon.png")}`]);
    await app.waitFor("id:attachment");
    await app.dropFiles("id:drop-window", [`file://${here("assets/icon/icon.png")}`]);
    await app.waitUntil(() => app.count("id:attachment") === 2);
    // pressing the picture, not the close button, is what opens it
    await app.press("label:View icon.png >> nth=0");
    await app.waitFor("text:1 / 2");
    await app.press("id:image-next");
    await app.waitFor("text:2 / 2");
    await app.press("label:Close image >> nth=0");
    await app.waitUntil(() => !app.shows("text:1 / 2"));
    expect(app.count("id:attachment")).toBe(2);
    // reopening on the second picture starts there, not back at the first
    await app.press("label:View icon.png >> nth=1");
    await app.waitFor("text:2 / 2");
    await app.press("label:Close image >> nth=0");
    await app.waitUntil(() => !app.shows("text:2 / 2"));
    // its menu: not sent yet, so there is a copy and a save but no address to open
    await app.rightClick("label:View icon.png >> nth=0");
    await app.waitFor("id:copy-image");
    expect(app.shows("id:save-image")).toBe(true);
    expect(app.shows("id:open-image")).toBe(false);
    await app.press("id:zoom-image");
    await app.waitFor("text:1 / 2");
    await app.press("label:Close image >> nth=0");
    await app.waitUntil(() => !app.shows("text:1 / 2"));
    // the close button still removes the attachment
    await app.press("label:Remove icon.png >> nth=1");
    expect(app.count("id:attachment")).toBe(1);
    expect(app.shows("id:image-viewer")).toBe(false); // removing is not a press on the picture
  });

  test("undo brings the image back to the composer; nothing is uploaded", async () => {
    const posts: { text: string }[] = [];
    const uploads: string[] = [];
    const app = await open("./App.tsx", { ...desk, network: withUploads(posts, uploads) });
    await app.waitFor("id:composer");
    app.onPick(() => [{ name: "a.png", type: "image/png", data: PNG }]);
    await app.press("id:attach");
    await app.waitFor("id:attachment");
    await app.press("id:send"); // an image alone can be sent
    await app.keyboard.press("mod+z");
    expect(app.count("id:attachment")).toBe(1);
    await app.wait(6000);
    expect(uploads.length).toBe(0);
    expect(posts.length).toBe(0);
  });

  test("a pasted screenshot attaches; a non-image is refused", async () => {
    const posts: { text: string; attachments?: string[] }[] = [];
    const uploads: string[] = [];
    const app = await open("./App.tsx", { ...desk, network: withUploads(posts, uploads) });
    await app.waitFor("id:composer");
    await app.paste("id:composer", { files: [here("assets/icon/icon.png")] });
    await app.waitFor("id:attachment");
    await app.paste("id:composer", { files: [here("src/state/hub.ts")] });
    await app.waitFor("id:attach-note");
    expect(app.shows("Only images can be sent")).toBe(true);
    expect(app.count("id:attachment")).toBe(1);
    await app.submit("id:composer");
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(posts[0]).toMatchObject({ text: "", attachments: ["/media/shot-1.png"] });
  });

  test("a long paste goes as a Markdown file; a short one goes into the box", async () => {
    const posts: { text: string; attachments?: string[] }[] = [];
    const uploads: string[] = [];
    const app = await open("./App.tsx", { ...desk, network: withUploads(posts, uploads) });
    await app.waitFor("id:composer");
    await app.paste("id:composer", { text: "看这个" });
    expect(app.value("id:composer")).toBe("看这个");
    await app.paste("id:composer", { text: Array(200).fill("log line").join("\n") });
    await app.waitFor("id:pasted-doc");
    expect(app.value("id:composer")).toBe("看这个");
    await app.submit("id:composer");
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(posts[0]).toMatchObject({ text: "看这个", attachments: ["/media/shot-1.png"] });
  });

  test("a pasted Markdown or text file goes as a Markdown document", async () => {
    const posts: { text: string; attachments?: string[] }[] = [];
    const uploads: string[] = [];
    const app = await open("./App.tsx", { ...desk, network: withUploads(posts, uploads) });
    await app.waitFor("id:composer");
    await app.paste("id:composer", { files: [here("tests/fixtures/notes.txt")] });
    await app.waitFor("id:pasted-doc");
    expect(app.shows("label:notes.md")).toBe(true);
    await app.type("id:composer", "读一下");
    await app.submit("id:composer");
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(posts[0].attachments?.length).toBe(1);
  });

  test("images sent without words do not move when the hub has them and the recall button goes away", async () => {
    const posts: { text: string; attachments?: string[] }[] = [];
    const above = { id: "above", ts: ts(1), from: "agent", kind: "notice", text: "上面的一句" };
    const network = { ...withUploads(posts, []), [`GET ${URL}/api/feed`]: { body: { events: [above] } }, [`POST ${URL}/api/messages`]: (r: { body?: string | null }) => {
      const m = JSON.parse(r.body!);
      posts.push(m);
      return { body: { id: "sent-1", ts: new Date().toISOString(), from: "owner", kind: "owner", text: m.text, client_id: m.client_id, attachments: m.attachments } };
    } };
    const app = await open("./App.tsx", { ...desk, network });
    await app.waitFor("text:上面的一句");
    await app.paste("id:composer", { files: [here("assets/icon/icon.png")] });
    await app.waitFor("id:attachment");
    await app.submit("id:composer");
    await app.waitFor("id:recall-send");
    const gap = () => app.layout("id:owner-images")!.y - app.layout("text:上面的一句")!.y;
    await app.wait(400); // the bubble has settled
    const held = gap();
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    await app.waitUntil(() => !app.shows("id:recall-send"));
    expect(gap()).toBe(held);
  });

  test("a pasted image sends without leaving the reading place", async () => {
    const talk = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, ts: ts(i), from: "lead@primary", kind: "notice", text: `Timeline line ${i}\n${"Some longer content. ".repeat(6)}` }));
    const posts: { text: string; attachments?: string[] }[] = [];
    const uploads: string[] = [];
    const app = await open("./App.tsx", { ...desk, network: { ...withUploads(posts, uploads), [`GET ${URL}/api/feed`]: { body: { events: talk } } } });
    await app.waitFor("text:/Timeline line 59/");
    await app.scroll("id:timeline", -3000);
    await app.waitUntil(() => !app.shows("text:/Timeline line 59/"));
    await app.paste("id:composer", { files: [here("assets/icon/icon.png")] });
    await app.waitFor("id:attachment");
    await app.type("id:composer", "see this");
    await app.submit("id:composer");
    await app.waitFor("id:send-status >> text:Sent", { timeout: 1000 });
    expect(app.shows("text:/Timeline line 59/")).toBe(false);
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(posts[0]).toMatchObject({ text: "see this", attachments: ["/media/shot-1.png"] });
  });

  test("an image file dropped anywhere on the window attaches", async () => {
    const app = await open("./App.tsx", { ...desk, network: withUploads([], []) });
    await app.waitFor("id:composer");
    await app.dropFiles("id:drop-window", [`file://${here("assets/icon/icon.png")}`]);
    await app.waitFor("id:attachment");
    expect(app.count("id:attachment")).toBe(1);
  });
});

describe("keyboard", () => {
  const desk = { storage: STORAGE, width: 1200, height: 800, platform: "macos" as const };

  test("a sent message looks sent right away; only a failure shows, and retry sends at once", async () => {
    let fail = true;
    const attempts: string[] = [];
    const posts: { text: string }[] = [];
    const ok = hub(posts);
    const network = { ...ok, [`POST ${URL}/api/messages`]: (r: { body?: string | null }) =>
      { attempts.push(JSON.parse(r.body!).client_id); return fail ? { status: 500, body: {} } : (ok as any)[`POST ${URL}/api/messages`](r); } };
    const app = await open("./App.tsx", { ...desk, network });
    await app.waitFor("id:composer");
    await app.type("id:composer", "看一下日志");
    await app.submit("id:composer");
    await app.waitFor("text:看一下日志");
    expect(app.shows("即将发送")).toBe(false);
    expect(app.shows("Sending…")).toBe(false);
    await app.waitFor("text:Couldn’t send", { timeout: 8000 });
    fail = false;
    await app.press("label:Retry sending");
    await app.waitUntil(() => posts.length === 1, { timeout: 1000 }); // no second undo window
    await app.waitUntil(() => !app.shows("Couldn’t send"));
    expect(attempts.length).toBe(2);
    expect(attempts[0]).toBe(attempts[1]);
    expect(attempts[0].startsWith("local:")).toBe(true);
  });

  for (const delay of [0, 4000]) test(`a delivery receipt clears the local bubble when the lost response takes ${delay}ms`, async () => {
    let receipt: any = null;
    const app = await open("./App.tsx", { ...desk, network: {
      ...hub([]),
      [`GET ${URL}/api/feed?*`]: () => ({ body: { events: receipt ? [receipt] : [] } }),
      [`POST ${URL}/api/messages`]: (r: { body?: string | null }) => {
        const m = JSON.parse(r.body!);
        receipt = { id: "accepted", client_id: m.client_id, ts: new Date().toISOString(), from: "owner", kind: "owner", text: m.text };
        return { error: "response lost", delay };
      },
    } });
    await app.waitFor("id:composer");
    await app.type("id:composer", "receipt regression");
    await app.submit("id:composer");
    await app.waitUntil(() => receipt !== null, { timeout: 8000 });
    await app.wait(7500); // covers feed replay both before and after the POST failure
    expect(app.shows("Couldn’t send")).toBe(false);
    expect(app.count("text:receipt regression")).toBe(1);
    expect(app.requests().filter((r) => r.method === "POST" && r.url.endsWith("/api/messages")).length).toBe(1);
  });

  test("a just-sent message can be recalled by its button: the words return and nothing is posted", async () => {
    const posts: { text: string }[] = [];
    const app = await open("./App.tsx", { ...desk, network: hub(posts) });
    await app.waitFor("id:composer");
    await app.type("id:composer", "发错了");
    await app.submit("id:composer");
    await app.waitFor("text:发错了");
    expect(app.shows("即将发送")).toBe(false);
    await app.press("id:recall-send");
    await app.waitUntil(() => app.value("id:composer") === "发错了");
    await app.waitUntil(() => app.count("id:composer-sweep") === 0, { timeout: 3000 }); // nothing is under way any more
    await app.wait(6000);
    expect(posts.length).toBe(0);
  });

  test("the recall button goes away once the message has left", async () => {
    const posts: { text: string }[] = [];
    const app = await open("./App.tsx", { ...desk, network: hub(posts) });
    await app.waitFor("id:composer");
    await app.type("id:composer", "看一下");
    await app.submit("id:composer");
    await app.waitFor("id:recall-send");
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    await app.waitUntil(() => !app.shows("id:recall-send"));
  });

  for (const platform of ["ios", "macos"] as const) test(`nothing moves when the hub has the message and the recall button goes away (${platform})`, async () => {
    const posts: { text: string }[] = [];
    const above = { id: "above", ts: ts(1), from: "agent", kind: "notice", text: "上面的一句" };
    const app = await open("./App.tsx", { ...desk, platform, network: hub(posts, [above]) });
    await app.waitFor("text:上面的一句");
    await app.type("id:composer", "看一下");
    if (platform === "ios") await app.press("label:Send");
    else await app.submit("id:composer");
    await app.waitFor("id:recall-send");
    const gap = () => app.layout("text:看一下")!.y - app.layout("text:上面的一句")!.y;
    await app.wait(400); // the bubble has settled
    const held = gap();
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    await app.waitUntil(() => !app.shows("id:recall-send"));
    expect(gap()).toBe(held);
  });

  test("a delivered message shows a check that goes away on its own", async () => {
    const posts: { text: string }[] = [];
    const app = await open("./App.tsx", { ...desk, network: hub(posts) });
    await app.waitFor("id:composer");
    await app.type("id:composer", "送达了吗");
    await app.submit("id:composer");
    expect(app.shows("id:sent-check")).toBe(false);
    await app.waitFor("id:sent-check", { timeout: 8000 });
    await app.waitUntil(() => !app.shows("id:sent-check"), { timeout: 4000 });
  });

  test("Enter sends from the composer", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { ...desk, network: hub(posts) });
    await app.waitFor("id:composer");
    await app.type("id:composer", "看一下日志");
    await app.submit("id:composer");
    await app.waitFor("id:composer-sweep"); // a faint light circles the composer while the message can be recalled
    await app.wait(2500);
    expect(app.count("id:composer-sweep")).toBe(1); // still there after the first lap
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 }); // sent after the 5 s undo window
    await app.waitUntil(() => app.count("id:composer-sweep") === 0, { timeout: 3000 }); // gone once it has left
    expect(posts[0]).toMatchObject({ text: "看一下日志" });
    expect(app.value("id:composer")).toBe("");
  });

  test("number keys answer the pending decision; r replies to it", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { ...desk, network: hub(posts) });
    await app.waitFor("id:opt-D-0001-B");
    // P-0002 is answered (e4), so D-0001 is the pending one.
    await app.keyboard.press("2");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "D-0001 B" });
  });

  test("Alt+number answers while the cursor is in the composer", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { ...desk, network: hub(posts) });
    await app.waitFor("id:opt-D-0001-B");
    await app.type("id:composer", "");
    await app.keyboard.press("alt+2");
    await app.waitUntil(() => posts.length === 1, { timeout: 8000 });
    expect(posts[0]).toMatchObject({ text: "D-0001 B" });
  });

  test("r replies, Escape cancels the reply, ? shows the shortcuts", async () => {
    const app = await open("./App.tsx", { ...desk, network: hub([]) });
    await app.waitFor("id:opt-D-0001-B");
    await app.keyboard.press("r");
    await app.waitFor("id:reply-chip >> text:要不要升级依赖？建议：B");
    await app.keyboard.press("escape");
    expect(app.shows("id:reply-chip")).toBe(false);
    await app.keyboard.press("escape");
    await app.keyboard.press("shift+/");
    await app.waitFor("Keyboard shortcuts");
    await app.keyboard.press("escape");
    expect(app.shows("Keyboard shortcuts")).toBe(false);
  });

  test("mod+, opens team settings", async () => {
    const app = await open("./App.tsx", { ...desk, network: { ...hub([]), [`GET ${URL}/api/settings`]: { status: 500 } } });
    await app.waitFor("id:composer");
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-window");
    // Escape closes the Settings window.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:settings-window"));
    expect(app.shows("Channel")).toBe(true);
  });
});

describe("team settings", () => {
  test("changes an agent's models, a routine and max parallel", async () => {
    const puts: unknown[] = [];
    let view = {
      current: {},
      effective: {
        agents: [{ id: "reporter", clis: ["codex", "claude"], autonomy: "onboarding" }],
        autonomy: "onboarding",
        routines: [{ name: "triage-inbound", desc: "扫描收件箱", every: "30m", agent: "lead", enabled: true }],
        max_parallel: 4,
      },
      options: { clis: [["claude"], ["codex", "claude"], ["claude", "codex"], ["codex"]], autonomy: ["onboarding", "assisted", "autonomous"] },
    };
    const app = await open("./App.tsx", {
      storage: STORAGE,
      width: 1200,
      height: 800,
      platform: "macos",
      network: {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => ({ body: view }),
        [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
          const p = JSON.parse(r.body!);
          puts.push(p);
          if (p.clis) view = { ...view, effective: { ...view.effective, agents: [{ ...view.effective.agents[0], clis: p.clis.agents.reporter }] } };
          if (p.host) view = { ...view, effective: { ...view.effective, max_parallel: p.host.max_parallel } };
          return { body: view };
        },
      },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-members");
    await app.waitFor("id:cli-reporter");
    await app.press("id:cli-reporter");
    await app.press("id:cli-reporter-claude");
    await app.waitUntil(() => puts.length === 1);
    await app.press("id:autonomy-reporter");
    await app.press("id:autonomy-reporter-assisted");
    await app.press("id:settings-tab-routines");
    await app.waitFor("text:扫描收件箱");
    await app.waitFor("text:Every 30 min");
    await app.press("id:routine-triage-inbound");
    await app.press("id:every-triage-inbound");
    await app.press("id:every-triage-inbound-1h");
    await app.press("id:settings-tab-parallel");
    await app.press("id:parallel-inc");
    await app.waitUntil(() => puts.length === 5);
    expect(puts).toEqual([
      { clis: { agents: { reporter: ["claude"] } } },
      { autonomy: { agents: { reporter: "assisted" } } },
      { routines: { "triage-inbound": { enabled: false } } },
      { routines: { "triage-inbound": { every: "1h" } } },
      { host: { max_parallel: 5 } },
    ]);
    await app.waitFor("text:5");
    await app.keyboard.press("escape");
    await app.waitFor("id:composer");
  });

  test("sets a machine's task priority", async () => {
    const puts: unknown[] = [];
    let view = { current: {} as Record<string, unknown>, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2, hosts: [{ host: "mini", priority: 0, primary: true }, { host: "box", priority: 0 }] }, options: { clis: [], autonomy: [] } };
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => ({ body: view }),
        [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
          const p = JSON.parse(r.body!);
          puts.push(p);
          view = { ...view, effective: { ...view.effective, hosts: [{ host: "mini", priority: p.fleet.host_priority.mini, primary: true }, { host: "box", priority: 0 }] } };
          return { body: view };
        },
      },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-parallel");
    await app.waitFor("text:Machine priority");
    await app.waitFor("id:primary-mini"); // the primary is marked, the other machine is not
    expect(app.count("id:primary-box")).toBe(0);
    await app.press("id:priority-mini-inc");
    await app.press("id:priority-mini-inc");
    expect(puts).toEqual([]); // clicks stay a draft
    await app.press("id:priority-save");
    await app.waitUntil(() => puts.length === 1);
    expect(puts).toEqual([{ fleet: { host_priority: { mini: 2 } } }]);
  });

  test("edits a machine's tags", async () => {
    const puts: unknown[] = [];
    let view = { current: {} as Record<string, unknown>, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2, hosts: [{ host: "mini", priority: 0, primary: true, tags: [], caps: ["os:macos", "host:mini", "cli:gh", "ios", "android"] }, { host: "box", priority: 0, tags: ["bench"], caps: ["os:linux", "bench"] }] }, options: { clis: [], autonomy: [] } };
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => ({ body: view }),
        [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => { puts.push(JSON.parse(r.body!)); return { body: view }; },
      },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-parallel");
    await app.waitFor("text:Machine tags");
    await app.waitFor("id:tags-row-mini");
    await app.type("id:tags-mini", "Android, windows-vm");
    expect(puts).toEqual([]); // typing stays a draft
    await app.press("id:tags-save");
    await app.waitUntil(() => puts.length === 1);
    expect(puts).toEqual([{ fleet: { host_tags: { mini: ["android", "windows-vm"] } } }]);
  });

  test("picks how long images are kept", async () => {
    const puts: unknown[] = [];
    let view = { current: {} as Record<string, unknown>, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2 }, options: { clis: [], autonomy: [] } };
    const app = await open("./App.tsx", {
      storage: STORAGE,
      width: 1200,
      height: 800,
      platform: "macos",
      network: {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => ({ body: view }),
        [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
          const p = JSON.parse(r.body!);
          puts.push(p);
          view = { ...view, current: { ...view.current, ...p } };
          return { body: view };
        },
      },
    });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-storage");
    await app.waitFor("id:media-days-90");
    await app.press("id:media-days-30");
    await app.waitUntil(() => puts.length === 1);
    expect(puts).toEqual([{ media_days: 30 }]);
    expect(app.shows("text:14 days")).toBe(true);
  });
});

describe("notifications", () => {
  type Info = { supported: boolean; ios: boolean; standalone: boolean; permission: string; subscribed: boolean; endpoint: string | null; device: string };
  const device = (over: Partial<Info> = {}): Info => ({
    supported: true, ios: false, standalone: false, permission: "default", subscribed: false, endpoint: null, device: "Android · Chrome", ...over,
  });
  /** The browser host.js wraps (Notification, PushManager, the service worker), played by the test. */
  function browser(info: Info, permission = "granted") {
    let state = { ...info };
    return {
      page: { origin: URL },
      pushState: () => state,
      pushEnable: () => {
        state = { ...state, permission, subscribed: permission === "granted", endpoint: "https://push.test/e1" };
        return { permission, subscription: permission === "granted" ? { endpoint: "https://push.test/e1", keys: { p256dh: "k", auth: "a" } } : null, device: state.device };
      },
      pushDisable: () => {
        state = { ...state, subscribed: false };
        return { endpoint: "https://push.test/e1" };
      },
      setSession: {},
      setBadge: {},
      clearNotifications: {},
      vibrate: {},
    };
  }
  function server(log: { subs: unknown[]; unsubs: unknown[]; tests: number; puts: unknown[] }) {
    return {
      ...hub([]),
      [`GET ${URL}/api/push/vapid`]: { body: { publicKey: "BPublicKey" } },
      [`POST ${URL}/api/push/subscribe`]: (r: { body?: string | null }) => (log.subs.push(JSON.parse(r.body!)), { body: { ok: true } }),
      [`POST ${URL}/api/push/unsubscribe`]: (r: { body?: string | null }) => (log.unsubs.push(JSON.parse(r.body!)), { body: { ok: true } }),
      [`POST ${URL}/api/push/test`]: () => (log.tests++, { body: { ok: true } }),
      [`GET ${URL}/api/settings`]: { body: { current: {}, effective: { agents: [], autonomy: "assisted", routines: [], max_parallel: 2 }, options: { clis: [], autonomy: [] } } },
      [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
        const p = JSON.parse(r.body!);
        log.puts.push(p);
        return { body: { current: p, effective: { agents: [], autonomy: "assisted", routines: [], max_parallel: 2 }, options: { clis: [], autonomy: [] } } };
      },
    };
  }
  const newLog = () => ({ subs: [] as unknown[], unsubs: [] as unknown[], tests: 0, puts: [] as unknown[] });

  test("enable on this device, send a test, turn a kind off, set quiet hours", async () => {
    const log = newLog();
    const app = await open("./App.tsx", { storage: STORAGE, host: { handlers: browser(device()) }, network: server(log) });
    await app.press("id:settings-top");
    await app.press("id:settings-notify");
    await app.waitFor("id:push-enable");
    expect(app.texts()).toContain("Off");
    await app.press("id:push-enable");
    await app.waitUntil(() => log.subs.length === 1);
    expect(log.subs[0]).toEqual({ subscription: { endpoint: "https://push.test/e1", keys: { p256dh: "k", auth: "a" } }, device_label: "Android · Chrome" });
    await app.waitFor("id:push-test");
    await app.press("id:push-test");
    await app.waitUntil(() => log.tests === 1);
    await app.waitFor("id:settings-toast >> text:/Test notification sent/");
    expect(app.shows("id:push-note")).toBe(false);
    await app.press("id:notify-result");
    await app.waitUntil(() => log.puts.length === 1);
    const p = log.puts[0] as { notify_prefs: { kinds: Record<string, boolean>; quiet_hours: unknown; tz: string } };
    expect(p.notify_prefs.kinds).toEqual({ decision: true, menu: true, proposals: true, login: true, result: false });
    expect(p.notify_prefs.quiet_hours).toBe(null);
    await app.press("id:quiet-22:00-08:00");
    await app.waitUntil(() => log.puts.length === 2);
    expect((log.puts[1] as typeof p).notify_prefs).toMatchObject({ quiet_hours: { start: "22:00", end: "08:00" }, kinds: { result: false } });
    await app.press("id:push-disable");
    await app.waitUntil(() => log.unsubs.length === 1);
    expect(log.unsubs[0]).toEqual({ endpoint: "https://push.test/e1" });
  });

  test("a refused permission is explained", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, host: { handlers: browser(device(), "denied") }, network: server(newLog()) });
    await app.press("id:settings-top");
    await app.press("id:settings-notify");
    await app.press("id:push-enable");
    await app.waitFor("text:/Notifications are blocked/");
  });

  test("iPhone in Safari: notification setup is in settings", async () => {
    const app = await open("./App.tsx", {
      storage: STORAGE,
      host: { handlers: browser(device({ supported: false, ios: true, permission: "unsupported", device: "iPhone · Safari" })) },
      network: server(newLog()),
    });
    await app.waitFor("id:composer");
    expect(app.shows("id:notify-banner")).toBe(false);
    await app.press("id:settings-top");
    await app.press("id:settings-notify");
    await app.waitFor("text:/Add to Home Screen/");
    expect(app.enabled("id:push-enable")).toBe(false);
  });

  test("notification setup enables from settings", async () => {
    const log = newLog();
    const app = await open("./App.tsx", { storage: STORAGE, host: { handlers: browser(device()) }, network: server(log) });
    await app.waitFor("id:composer");
    expect(app.shows("id:notify-banner")).toBe(false);
    await app.press("id:settings-top");
    await app.press("id:settings-notify");
    await app.press("id:push-enable");
    await app.waitUntil(() => log.subs.length === 1);
  });

  test("badge, unread divider, and a notification opening an event", async () => {
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.lastSeen": events[0].ts, "hub.notifyAsked": "1" },
      host: { handlers: browser(device()) },
      network: server(newLog()),
      width: 1200, height: 800, platform: "macos",
    });
    await app.waitFor("New messages");
    await app.waitUntil(() => app.host.calls().some((c) => c.name === "setBadge" && (c.data as { count: number }).count === 1));
    expect(app.host.calls().some((c) => c.name === "setSession" && (c.data as { session: string }).session === "tok")).toBe(true);
    await app.host.send("open", { ref: "D-0001" });
    await app.waitUntil(() => app.host.calls().some((c) => c.name === "clearNotifications" && (c.data as { ref: string }).ref === "D-0001"));
  });

  test("a card the hub has already closed leaves the badge, though its ask stays in the feed", async () => {
    // D-0001 answered from the chat: the brain's answer_decision posts a notice, not an owner message naming the id, so
    // the feed still reads it pending while the hub has no card open. Counting the feed kept the badge on "1" for days
    // (D-0004); what counts is the hub's open list, the one the sidebar shows.
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" },
      host: { handlers: browser(device()) },
      network: { ...server(newLog()), [`GET ${URL}/api/status`]: { body: { ...status, decisions: [] } } },
      width: 1200, height: 800, platform: "macos",
    });
    await app.waitFor("text:/要不要升级依赖/"); // the ask is on screen: the feed did load
    await app.waitUntil(() => {
      const badge = app.host.calls().filter((c) => c.name === "setBadge");
      return badge.length > 0 && (badge[badge.length - 1].data as { count: number }).count === 0;
    });
  });

  test("a withdrawn card stops offering its options and shows why, in the chat and on its task's page", async () => {
    const said = [
      { id: "e31", ts: ts(31), from: "dev@linux-box", kind: "decision", ref: "D-0702", text: "App #12 怎么合并？", options: ["A: 合并 https://github.com/acme/app/pull/12", "B: 先不合并"] },
      { id: "e32", ts: ts(32), from: "hub@linux-box", kind: "system", ref: "D-0702", text: "已撤回 D-0702，不用再回答：https://github.com/acme/app/pull/12 已关闭", withdrawn: "https://github.com/acme/app/pull/12 已关闭" },
      { id: "e33", ts: ts(33), from: "dev@linux-box", kind: "notice", ref: "T-0005", text: "关闭了重复的 PR" },
    ];
    const old = [
      { id: "o2", ts: ts(2), from: "dev@linux-box", kind: "decision", ref: "D-0701", text: "旧卡还合并吗？", options: ["A: 合并", "B: 等"] },
      { id: "o3", ts: ts(3), from: "hub@linux-box", kind: "system", ref: "D-0701", text: "已撤回 D-0701，不用再回答：已被替代", withdrawn: "已被替代" },
    ];
    const app = await open("./App.tsx", { storage: STORAGE, network: {
      ...hub([], said),
      [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0005", title: "t", agent: "dev", state: "done", decisions: ["D-0701", "D-0702"], events: old } },
    }, width: 1200, height: 800, platform: "macos" });
    await app.waitFor("id:withdrawn-D-0702");
    expect(app.shows("id:withdrawn-reason-D-0702")).toBe(true);
    expect(app.shows("id:replied-D-0702")).toBe(false);
    expect(app.shows("id:other-D-0702")).toBe(false);
    expect(app.shows("id:ignore-D-0702")).toBe(false);
    expect(app.shows("id:other-D-0001")).toBe(true); // the open card is untouched
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/withdrawn-chat.png`);
    await app.press("text:T-0005 >> nth=0");
    await app.waitFor("id:withdrawn-D-0701"); // only the task's older messages carry this one
    expect(app.shows("id:withdrawn-D-0702")).toBe(true);
    expect(app.shows("text:D-0701 · Withdrawn")).toBe(true);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/withdrawn-task.png`);
  });

  test("mark a message unread, the channel's unread count, and mark all as read", async () => {
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.lastSeen": events[0].ts, "hub.notifyAsked": "1" },
      network: hub([]),
      width: 1200, height: 800, platform: "macos",
    });
    await app.waitFor("New messages");
    await app.waitFor("id:toggle-read-e6");
    await app.waitUntil(() => app.count("id:unread-dot-e6") === 0);
    await app.press("id:toggle-read-e6");
    await app.waitUntil(() => app.count("id:unread-dot-e6") > 0 && app.count("id:channel-unread") > 0);
    await app.press("id:toggle-read-e6");
    await app.waitUntil(() => app.count("id:unread-dot-e6") === 0);
    await app.press("id:toggle-read-e6");
    await app.waitUntil(() => app.count("id:channel-unread") > 0);
    await app.rightClick("id:channel-unread");
    await app.press("id:read-all");
    await app.waitUntil(() => app.count("id:channel-unread") === 0 && app.count("id:unread-dot-e6") === 0);
    expect(app.storage()["hub.markedUnread"]).toBe("[]");
  });

  test("the unread divider skips an event the channel hides", async () => {
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.lastSeen": events[3].ts, "hub.notifyAsked": "1" },
      network: hub([]),
      width: 1200, height: 800, platform: "macos",
    });
    await app.waitFor("New messages");
  });

  test("logging out turns this device's notifications off", async () => {
    const log = newLog();
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" },
      host: { handlers: browser(device({ subscribed: true, permission: "granted", endpoint: "https://push.test/e1" })) },
      network: { ...server(log), [`POST ${URL}/api/auth/logout`]: { body: { ok: true } } },
    });
    await app.press("id:settings-top");
    await app.press("id:settings-section-account");
    app.onDialog((d) => (d.title === "Sign out?" ? "Sign out" : null));
    await app.press("id:logout");
    await app.waitFor("Sign in to Noop");
    expect(app.dialogs()[0].title).toBe("Sign out?");
    expect(log.unsubs).toEqual([{ endpoint: "https://push.test/e1" }]);
  });
});

describe("voice input", () => {
  test("the microphone dictates into the composer until pressed again; nothing is sent", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts), width: 1200, height: 800, platform: "macos" });
    await app.waitFor("label:Voice input");
    await app.type("id:composer", "提醒我：");
    expect(app.count("id:composer-sweep")).toBe(0);
    await app.press("label:Voice input");
    await app.waitFor("id:composer-sweep");
    const requests = (await app.fake("nsh-extra/speech", "requests", [])) as { lang: string }[];
    expect(requests.length).toBe(1);
    expect(requests[0].lang).toBe("zh-CN");
    await app.waitFor("label:Stop voice input");
    expect(app.shows("text:Listening…")).toBe(true);

    // interim results replace each other; the words land after what was typed
    await app.fake("nsh-extra/speech", "hear", ["明天"]);
    expect(app.value("id:composer")).toBe("提醒我：明天");
    await app.fake("nsh-extra/speech", "hear", ["明天上午开会"]);
    expect(app.value("id:composer")).toBe("提醒我：明天上午开会");
    await app.wait(2000);
    expect(app.count("id:composer-sweep")).toBe(1); // the light keeps circling while listening

    await app.press("label:Stop voice input");
    await app.waitFor("label:Voice input");
    await app.waitUntil(() => app.count("id:composer-sweep") === 0, { timeout: 3000 });
    expect(app.value("id:composer")).toBe("提醒我：明天上午开会");
    expect(app.shows("id:dictating")).toBe(false);
    expect(posts).toEqual([]);
  });

  test("sending while listening stops it; a refused microphone is explained", async () => {
    const app = await open("./App.tsx", { storage: STORAGE, network: hub([]), width: 1200, height: 800, platform: "macos" });
    await app.press("label:Voice input");
    await app.fake("nsh-extra/speech", "hear", ["看一下日志"]);
    expect(app.value("id:composer")).toBe("看一下日志");
    await app.press("id:send");
    await app.waitFor("label:Voice input");
    expect(app.value("id:composer")).toBe("");

    await app.press("label:Voice input");
    await app.fake("nsh-extra/speech", "end", ["not-allowed"]);
    await app.waitFor("id:attach-note");
    expect(app.shows("text:/No microphone or speech recognition permission/")).toBe(true);
    expect(app.shows("label:Stop voice input")).toBe(false);
  });

  test("in a browser, a refused microphone points to the browser settings", async () => {
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, network: hub([]), width: 1200, height: 800, platform: "web" });
    await app.waitFor("label:Voice input");
    await app.press("label:Voice input");
    await app.waitFor("label:Stop voice input");
    await app.fake("nsh-extra/speech", "end", ["not-allowed"]);
    await app.waitFor("id:attach-note");
    expect(app.shows("text:/Allow the microphone in your browser settings/")).toBe(true);
    expect(app.shows("text:/System Settings/")).toBe(false);
    expect(app.shows("label:Stop voice input")).toBe(false);
  });

  test("on a phone, listening shows a red stop button where the mic was; stopping keeps the words", async () => {
    const posts: { text: string; reply_to?: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, network: hub(posts), width: 390, height: 844, platform: "ios" });
    await app.waitFor("label:Voice input");
    await app.press("label:Voice input");
    await app.waitFor("label:Stop voice input");
    expect(app.shows("id:dictate")).toBe(true);
    expect(app.shows("label:Voice input")).toBe(false);
    await app.fake("nsh-extra/speech", "hear", ["部署一下"]);
    await app.press("label:Stop voice input");
    await app.waitFor("label:Voice input");
    expect(app.value("id:composer")).toBe("部署一下");
    expect(posts).toEqual([]);
  });
});

test("clicking outside the macOS composer collapses an empty draft", async () => {
  const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 1100, height: 760, platform: "macos", network: hub([]) });
  await app.waitFor("id:composer");
  expect(app.count("id:attach")).toBe(1);
  expect(app.shows("id:send")).toBe(false);
  await app.keyboard.press("mod+k");
  await app.waitFor("id:send");
  expect(app.count("id:attach")).toBe(1);
  await app.press("id:attach");
  expect(app.picks().length).toBe(1);
  await app.press("label:Channel");
  await app.waitUntil(() => !app.shows("id:send"));
  expect(app.count("id:attach")).toBe(1);
  await app.press("id:attach");
  expect(app.picks().length).toBe(2);
});

describe("phones", () => {
  const view = () => ({
    current: {},
    effective: {
      agents: [{ id: "reporter", clis: ["codex", "claude"], autonomy: "onboarding" }],
      autonomy: "onboarding",
      routines: [{ name: "triage-inbound", every: "30m", agent: "lead", enabled: true }],
      max_parallel: 4,
    },
    options: { clis: [["claude"], ["codex", "claude"], ["claude", "codex"], ["codex"]], autonomy: ["onboarding", "assisted", "autonomous"] },
  });
  function settingsServer(puts: unknown[]) {
    let v = view();
    return {
      ...hub([]),
      [`GET ${URL}/api/settings`]: () => ({ body: v }),
      [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
        const p = JSON.parse(r.body!);
        puts.push(p);
        if (p.clis) v = { ...v, effective: { ...v.effective, agents: [{ ...v.effective.agents[0], clis: p.clis.agents.reporter }] } };
        if (p.routines) v = { ...v, effective: { ...v.effective, routines: [{ ...v.effective.routines[0], ...p.routines["triage-inbound"] }] } };
        return { body: v };
      },
    };
  }

  for (const platform of ["ios", "android", "macos"] as const) {
    test(`${platform}: settings success uses a dismissible toast without an inline note`, async () => {
      const desktop = platform === "macos";
      const app = await open("./App.tsx", {
        storage: { ...STORAGE, "hub.notifyAsked": "1" },
        width: desktop ? 1100 : 390, height: 844, platform, network: settingsServer([]),
      });
      await app.waitFor("id:composer");
      if (desktop) await app.keyboard.press("mod+,");
      else await app.press("id:settings-top");
      if (desktop) {
        await app.waitFor("id:settings-tab-members");
        await app.press("id:settings-tab-members");
        await app.waitFor("id:cli-reporter");
        await app.press("id:cli-reporter");
      } else {
        await app.press("id:settings-section-members");
        await app.press("id:member-reporter");
      }
      await app.press("id:cli-reporter-claude");
      await app.waitFor("id:settings-toast");
      expect(app.shows("id:settings-toast >> text:Saved")).toBe(true);
      expect(app.shows("id:settings-note")).toBe(false);
      await app.waitUntil(() => !app.shows("id:settings-toast"));
      if (desktop) await app.press("id:cli-reporter");
      await app.press("id:cli-reporter-codex");
      await app.waitFor("id:settings-toast");
      if (desktop) await app.keyboard.press("Escape");
      await app.waitUntil(() => !app.shows("id:settings-toast"));
    });
  }

  test("phone settings checks a model immediately while saving", async () => {
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform: "ios",
      network: { ...settingsServer([]), [`PUT ${URL}/api/settings`]: { body: view(), delay: 5000 } },
    });
    await app.waitFor("id:composer");
    await app.press("id:settings-top");
    await app.press("id:settings-section-members");
    await app.waitFor("id:member-reporter");
    await app.press("id:member-reporter");
    await app.waitFor("id:phone-member");
    await app.press("id:cli-reporter-claude");
    expect(app.shows("id:choice-check-cli-reporter-claude")).toBe(true);
    expect(app.shows("id:settings-note")).toBe(false);
  });

  test("phone model keeps the accepted selection when effective settings are stale", async () => {
    const stale = { ...view(), current: { clis: { agents: { reporter: ["claude"] } } } };
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform: "ios",
      network: { ...settingsServer([]), [`PUT ${URL}/api/settings`]: { body: stale } },
    });
    await app.waitFor("id:composer");
    await app.press("id:settings-top");
    await app.press("id:settings-section-members");
    await app.waitFor("id:member-reporter");
    await app.press("id:member-reporter");
    await app.waitFor("id:phone-member");
    await app.press("id:cli-reporter-claude");
    await app.wait(200);
    expect(app.shows("id:choice-check-cli-reporter-claude")).toBe(true);
  });

  test("phone settings shows an error when saving fails", async () => {
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform: "ios",
      network: { ...settingsServer([]), [`PUT ${URL}/api/settings`]: { status: 500, body: "error" } },
    });
    await app.waitFor("id:composer");
    await app.press("id:settings-top");
    await app.press("id:settings-section-members");
    await app.waitFor("id:member-reporter");
    await app.press("id:member-reporter");
    await app.waitFor("id:phone-member");
    await app.press("id:cli-reporter-claude");
    await app.waitFor("id:settings-note");
    expect(app.shows("id:settings-note")).toBe(true);
    expect(app.shows("id:choice-check-cli-reporter-claude")).toBe(false);
  });

  test("iOS settings allows logout", async () => {
    const log = newLog();
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, network: { ...settingsServer([]), ...auth(log) } });
    await app.waitFor("id:composer");
    await app.press("id:settings-top");
    await app.waitFor("id:phone-settings");
    await app.press("id:settings-section-account");
    app.onDialog((d) => d.title === "Sign out?" ? "Sign out" : null);
    await app.press("id:logout");
    await app.waitFor("Sign in to Noop");
    expect(log.logouts).toBe(1);
  });

  for (const platform of ["ios", "android"] as const) {
    test(`${platform}: settings is an index whose rows push section pages; back returns to the channel`, async () => {
      const puts: unknown[] = [];
      const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform, network: settingsServer(puts) });
      await app.waitFor("id:composer");
      await app.press("id:settings-top");
      await app.waitFor("id:phone-settings");
      for (const t of ["Notifications", "Members", "Routines", "Parallelism", "Commands", "MCP", "AI accounts", "Slack", "Discord", "Storage", "Version", "Rules & memory"]) expect(app.shows(`id:phone-settings >> text:${t}`)).toBe(true);
      // The connection opens the index as a card: the server and its status.
      expect(app.shows("id:phone-settings >> id:settings-section-account >> text:****")).toBe(true);
      // The index lists sections only; their rows live on the pages they push.
      expect(app.shows("id:phone-settings >> text:Sign out")).toBe(false);
      expect(app.shows("id:member-reporter")).toBe(false);
      // iOS has the appearance as segments; Android has no such section.
      expect(app.shows(`id:phone-settings >> text:${platform === "ios" ? "Appearance & language" : "Language"}`)).toBe(true);
      // Members: a page of members, each pushing its own page with models and autonomy as radio rows.
      await app.press("id:settings-section-members");
      await app.waitFor("id:phone-settings-members");
      await app.press("id:member-reporter");
      await app.waitFor("id:phone-member");
      await app.press("id:cli-reporter-claude");
      await app.waitUntil(() => puts.length === 1);
      await app.press("id:autonomy-reporter-assisted");
      await app.waitUntil(() => puts.length === 2);
      await app.back();
      await app.waitUntil(() => !app.shows("id:phone-member"));
      await app.back();
      await app.waitUntil(() => !app.shows("id:phone-settings-members"));
      // A routine: a real switch and the interval.
      await app.press("id:settings-section-routines");
      await app.press("id:routine-row-triage-inbound");
      await app.waitFor("id:phone-routine");
      await app.press("id:routine-triage-inbound");
      await app.press("id:every-triage-inbound-1h");
      await app.waitUntil(() => puts.length === 4);
      expect(puts).toEqual([
        { clis: { agents: { reporter: ["claude"] } } },
        { autonomy: { agents: { reporter: "assisted" } } },
        { routines: { "triage-inbound": { enabled: false } } },
        { routines: { "triage-inbound": { every: "1h" } } },
      ]);
      await app.back();
      await app.back();
      await app.waitFor("id:phone-settings");
      // Account: the connection, then sign out on a group of its own.
      await app.press("id:settings-section-account");
      await app.waitFor("id:phone-settings-account");
      expect(app.shows("id:logout")).toBe(true);
      await app.back();
      await app.back();
      await app.waitUntil(() => !app.shows("id:phone-settings"));
      expect(app.shows("id:composer")).toBe(true);
    });
  }

  test("iPhone Duo: the inner display puts the sidebar beside the chat, the outer one stays a phone, the draft survives", async () => {
    // iPhone Duo's outer display is 466x678 points, its inner one 669x951 (Xcode 27.2 simulator); opening it resizes the app.
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 466, height: 678, platform: "ios", network: hub([]) });
    await app.waitFor("id:composer");
    expect(app.shows("id:sidebar-scroll")).toBe(false);
    expect(app.shows("label:Menu")).toBe(true);
    await app.type("id:composer", "草稿");
    await app.setViewport(669, 951);
    await app.waitFor("id:sidebar-scroll");
    expect(app.shows("label:Menu")).toBe(false);
    expect(app.value("id:composer")).toBe("草稿");
    // turned on the inner display, and back to the outer one
    await app.setViewport(951, 669);
    expect(app.shows("id:sidebar-scroll")).toBe(true);
    await app.setViewport(466, 678);
    await app.waitUntil(() => !app.shows("id:sidebar-scroll"));
    expect(app.shows("label:Menu")).toBe(true);
    expect(app.value("id:composer")).toBe("草稿");
    // an iPhone on its side is still a phone, however long it is
    await app.setViewport(678, 466);
    expect(app.shows("id:sidebar-scroll")).toBe(false);
  });

  test("a horizontal swipe opens the phone sidebar", async () => {
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, network: settingsServer([]) });
    await app.waitFor("id:composer");
    await app.drag("id:channel-swipe", { x: 0, y: -100 });
    expect(app.shows("id:drawer")).toBe(false);
    await app.drag("id:channel-swipe", { x: -100, y: 0 });
    expect(app.shows("id:drawer")).toBe(false);
    await app.drag("id:channel-swipe", { x: 100, y: 0 });
    await app.waitFor("id:drawer");
    await app.drag("id:drawer", { x: -100, y: 0 });
    await app.waitUntil(() => !app.shows("id:drawer"));
  });

  test("the sidebar opens from the left; a machine opens its page and back returns to the channel", async () => {
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, network: hub([]) });
    await app.waitFor("id:composer");
    expect(app.shows("Needs your decision")).toBe(false);
    await app.press("label:Menu");
    await app.waitFor("Needs your decision");
    await app.press("label:Load 42% · Disk 120 GB free · 1 running");
    await app.waitFor("60% used");
    await app.waitUntil(() => !app.shows("Needs your decision"));
    await app.back();
    await app.waitUntil(() => !app.shows("60% used"));
    expect(app.shows("id:composer")).toBe(true);
  });

  test("a phone browser draws its own header with a back button", async () => {
    const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform: "web", network: settingsServer([]) });
    await app.waitFor("id:composer");
    await app.press("id:settings-top");
    await app.waitFor("id:phone-settings");
    await app.press("label:Back to Channel");
    await app.waitUntil(() => !app.shows("id:phone-settings"));
    expect(app.shows("id:composer")).toBe(true);
  });
});

describe("rules and memory", () => {
  const enc = encodeURIComponent;
  const day = "2026-10-30T08:00:00.000Z";
  const files: Record<string, unknown[]> = {
    "policies/": [{ path: "policies/fleet.md", size: 10, updated: day }, { path: "policies/projects/app.md", size: 10, updated: day }],
    "memory/": [{ path: "memory/owner.md", size: 10, updated: day }, { path: "memory/archive/taste-2026-11-27.md", size: 10, updated: day }, { path: "memory/principles-archive.md", size: 10, updated: day }],
    "agents/": [{ path: "agents/dev/profile.md", size: 1, updated: day }, { path: "agents/dev/memory.md", size: 1, updated: day }, { path: "agents/dev/notes.txt", size: 1, updated: day }],
    "decisions/closed/": [],
  };
  // 22 precedents, D-0001 oldest … D-0022 newest; a P- batch answered last must sort first, not by name
  const precedentList = [
    ...Array.from({ length: 21 }, (_, i) => ({ path: `decisions/closed/D-${String(i + 1).padStart(4, "0")}.md`, size: 1, updated: `2026-10-${String(i + 1).padStart(2, "0")}T08:00:00.000Z` })),
    { path: "decisions/closed/P-0001.md", size: 1, updated: "2026-10-29T08:00:00.000Z" },
  ];
  const docs: Record<string, string> = {
    "policies/fleet.md": "---\nid: fleet\n---\n# 全队规则\n\n- 先写测试再改代码",
    "agents/dev/profile.md": "# dev 的档案\n\n负责前端",
  };
  function rulesServer(reads: string[]) {
    const routes: Record<string, any> = { ...hub([]) };
    for (const [pre, list] of Object.entries(files)) routes[`GET ${URL}/api/files/list?prefix=${enc(pre)}`] = { body: { files: list } };
    for (const [p, content] of Object.entries(docs)) {
      routes[`GET ${URL}/api/files/read?path=${enc(p)}`] = () => {
        reads.push(p);
        return { body: { path: p, content, size: content.length, updated: day, version: 1 } };
      };
    }
    return routes;
  }

  test("desktop: the account menu opens the grouped list; an item renders its markdown", async () => {
    const reads: string[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: rulesServer(reads) });
    await app.waitFor("id:composer");
    await app.press("id:user-menu");
    await app.press("id:menu-memory");
    await app.waitFor("id:rules-policies");
    for (const t of ["Rules", "My preferences", "Agents", "Precedents", "fleet", "projects/app", "owner", "dev · Profile", "dev · Memory", "Nothing yet"]) expect(app.shows(`id:rules >> text:${t}`)).toBe(true);
    expect(app.shows("text:notes")).toBe(false);
    await app.press("id:rule-policies/fleet.md");
    await app.waitFor("全队规则");
    expect(app.shows("text:先写测试再改代码")).toBe(true);
    expect(app.shows("text:id: fleet")).toBe(false);
    expect(reads).toEqual(["policies/fleet.md"]);
    await app.press("label:Back to Memory");
    await app.waitFor("id:rules");
  });

  test("archived memory and older precedents stay folded until asked for", async () => {
    const app = await open("./App.tsx", {
      storage: STORAGE, width: 1200, height: 800, platform: "macos",
      network: { ...rulesServer([]), [`GET ${URL}/api/files/list?prefix=${enc("decisions/closed/")}`]: { body: { files: precedentList } } },
    });
    await app.waitFor("id:composer");
    await app.press("id:user-menu");
    await app.press("id:menu-memory");
    await app.waitFor("id:rules-decisions");
    expect(app.shows("id:rule-memory/owner.md")).toBe(true);
    expect(app.shows("id:rule-memory/archive/taste-2026-11-27.md")).toBe(false);
    expect(app.shows("id:rule-memory/principles-archive.md")).toBe(false);
    expect(app.shows("id:rules-more-memory >> text:Archived (2)")).toBe(true);
    expect(app.shows("id:rules-more-policies")).toBe(false);
    // newest 20 shown, newest first; the 2 oldest folded
    expect(app.shows("id:rule-decisions/closed/P-0001.md")).toBe(true);
    expect(app.shows("id:rule-decisions/closed/D-0003.md")).toBe(true);
    expect(app.shows("id:rule-decisions/closed/D-0002.md")).toBe(false);
    expect(app.shows("id:rule-decisions/closed/D-0001.md")).toBe(false);
    expect(app.shows("id:rules-more-decisions >> text:2 older")).toBe(true);
    await app.press("id:rules-more-memory");
    await app.waitFor("id:rule-memory/archive/taste-2026-11-27.md");
    expect(app.shows("id:rule-memory/principles-archive.md")).toBe(true);
    expect(app.shows("id:rule-decisions/closed/D-0001.md")).toBe(false);
    await app.press("id:rules-more-decisions");
    await app.waitFor("id:rule-decisions/closed/D-0001.md");
    await app.press("id:rules-more-memory");
    await app.waitUntil(() => !app.shows("id:rule-memory/archive/taste-2026-11-27.md"));
  });

  test("phone: settings opens the list; an agent's profile pushes a page; back walks down", async () => {
    const reads: string[] = [];
    const view = { current: {}, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2 }, options: { clis: [], autonomy: [] } };
    const app = await open("./App.tsx", {
      storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform: "ios",
      network: { ...rulesServer(reads), [`GET ${URL}/api/settings`]: { body: view } },
    });
    await app.waitFor("id:composer");
    await app.press("id:settings-top");
    await app.waitFor("id:phone-settings");
    await app.press("id:settings-rules");
    await app.waitFor("id:rules-agents");
    await app.press("id:rule-agents/dev/profile.md");
    await app.waitFor("负责前端");
    await app.back();
    await app.waitUntil(() => !app.shows("id:rule-doc"));
    expect(app.shows("id:rules")).toBe(true);
    await app.back();
    await app.waitFor("id:phone-settings");
  });
});

describe("commands", () => {
  const view = (commands: unknown[]) => ({
    current: { commands },
    effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2 },
    options: { clis: [], autonomy: [] },
  });
  function server(posts: { text: string; reply_to?: string }[], puts: unknown[], updates: { n: number }) {
    let v = view([{ name: "日报", text: "把今天各项目的进展整理成日报发给我" }]);
    return {
      ...hub(posts),
      [`GET ${URL}/api/settings`]: () => ({ body: v }),
      [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
        const p = JSON.parse(r.body!);
        puts.push(p);
        v = { ...v, current: { ...v.current, ...p } };
        return { body: v };
      },
      [`POST ${URL}/api/fleet/update`]: () => { updates.n++; return { body: { ok: true } }; },
    };
  }

  test("/ lists the commands; Return runs the first match: a saved one sends its text, the built-in updates the fleet", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: unknown[] = [], updates = { n: 0 };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: server(posts, puts, updates) });
    await app.waitFor("id:composer");
    await app.type("id:composer", "/");
    await app.waitFor("id:command-builtin:update-fleet");
    await app.waitFor("id:command-saved:0");
    await app.type("id:composer", "日报");
    await app.waitUntil(() => !app.shows("id:command-builtin:update-fleet"));
    await app.keyboard.press("mod+enter");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "把今天各项目的进展整理成日报发给我" });
    expect(app.value("id:composer")).toBe("");
    expect(app.shows("id:commands")).toBe(false);

    app.onDialog((d) => (d.title === "Update all machines?" ? "Update" : null));
    await app.type("id:composer", "/Update");
    await app.press("id:command-builtin:update-fleet");
    await app.waitUntil(() => updates.n === 1);
    expect(posts.length).toBe(1);
  });

  test("the / list takes the keyboard: Down picks the next, Return runs it, Escape closes", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: unknown[] = [], updates = { n: 0 };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: server(posts, puts, updates) });
    await app.waitFor("id:composer");
    await app.type("id:composer", "/");
    await app.waitFor("id:command-saved:0");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:commands"));
    expect(app.value("id:composer")).toBe("");
    await app.type("id:composer", "/");
    await app.waitFor("id:command-saved:0");
    await app.keyboard.press("down");
    await app.keyboard.press("mod+enter");
    await app.waitUntil(() => posts.length === 1);
    expect(posts[0]).toMatchObject({ text: "把今天各项目的进展整理成日报发给我" });
    expect(updates.n).toBe(0);
  });

  test("settings adds, edits and deletes saved commands in an editor", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: unknown[] = [], updates = { n: 0 };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: server(posts, puts, updates) });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-commands");
    await app.waitFor("id:command-row-日报");
    // new: a name taken by another command is refused
    await app.press("id:command-new");
    await app.waitFor("id:command-editor");
    await app.type("id:command-name", "/日报");
    await app.type("id:command-text", "整理本周进展\n按项目分段");
    await app.press("id:command-save");
    await app.waitFor("id:command-note");
    expect(puts.length).toBe(0);
    await app.clear("id:command-name");
    await app.type("id:command-name", "周报");
    await app.press("id:command-save");
    await app.waitUntil(() => puts.length === 1);
    expect(puts[0]).toEqual({ commands: [{ name: "日报", text: "把今天各项目的进展整理成日报发给我" }, { name: "周报", text: "整理本周进展\n按项目分段" }] });
    await app.waitUntil(() => !app.shows("id:command-editor"));
    // edit: renaming keeps its place
    await app.press("id:command-row-日报");
    expect(app.value("id:command-name")).toBe("日报");
    await app.clear("id:command-name");
    await app.type("id:command-name", "今日");
    await app.press("id:command-save");
    await app.waitUntil(() => puts.length === 2);
    expect(puts[1]).toEqual({ commands: [{ name: "今日", text: "把今天各项目的进展整理成日报发给我" }, { name: "周报", text: "整理本周进展\n按项目分段" }] });
    // delete
    await app.waitFor("id:command-row-周报");
    await app.press("id:command-row-周报");
    await app.press("id:command-delete");
    await app.waitUntil(() => puts.length === 3);
    expect(puts[2]).toEqual({ commands: [{ name: "今日", text: "把今天各项目的进展整理成日报发给我" }] });
  });

  test("settings adds and toggles shared MCP servers, refusing literal keys", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: server(posts, puts, updates) });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-mcp");
    await app.press("id:mcp-new");
    await app.waitFor("id:mcp-editor");
    await app.type("id:mcp-name", "github");
    await app.type("id:mcp-command", "npx -y @modelcontextprotocol/server-github");
    await app.type("id:mcp-env", "GITHUB_PERSONAL_ACCESS_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123");
    await app.press("id:mcp-save");
    await app.waitFor("id:mcp-note");
    expect(puts.length).toBe(0);
    await app.clear("id:mcp-env");
    await app.type("id:mcp-env", "GITHUB_PERSONAL_ACCESS_TOKEN=${GITHUB_TOKEN}");
    await app.press("id:mcp-save");
    await app.waitUntil(() => puts.length === 1);
    expect(puts[0]).toEqual({ mcp_servers: [{ name: "github", type: "stdio", enabled: true, command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_TOKEN}" } }] });
    await app.waitFor("id:mcp-row-github");
    await app.press("id:mcp-enabled-github");
    await app.waitUntil(() => puts.length === 2);
    expect(puts[1].mcp_servers[0].enabled).toBe(false);
  });

  test("settings signs a remote MCP server in once and out again", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    let servers: { name: string; signed_in: boolean; renewable: boolean }[] = [];
    const starts: any[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/mcp-oauth`]: () => ({ body: { servers } }),
      [`POST ${URL}/api/mcp-oauth/start`]: (r: { body?: string | null }) => {
        starts.push(JSON.parse(r.body!));
        servers = [{ name: "linear", signed_in: true, renewable: true }]; // as if the browser finished at once
        return { body: { url: "https://auth.example.com/authorize?state=x" } };
      },
      [`DELETE ${URL}/api/mcp-oauth?name=linear`]: () => { servers = []; return { body: { servers } }; },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-mcp");
    await app.press("id:mcp-new");
    await app.waitFor("id:mcp-editor");
    await app.type("id:mcp-name", "linear");
    await app.press("text:Remote (HTTP)");
    await app.type("id:mcp-url", "https://mcp.linear.app/mcp");
    await app.press("id:mcp-save");
    await app.waitUntil(() => puts.length === 1);
    await app.press("id:mcp-signin-linear");
    await app.waitUntil(() => starts.length === 1);
    expect(starts[0]).toEqual({ name: "linear" });
    await app.waitFor("id:mcp-signout-linear");
    await app.press("id:mcp-signout-linear");
    await app.waitFor("id:mcp-signin-linear");
  });

  test("settings adds, replaces and deletes shared keys without ever showing a value", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const sent: any[] = [];
    let keys: { name: string; updated: string }[] = [];
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
      [`PUT ${URL}/api/secrets`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); sent.push(b);
        keys = keys.filter((k) => k.name !== b.name);
        if (b.value) keys.push({ name: b.name, updated: "2026-11-17T00:00:00Z" });
        return { body: { secrets: keys } };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-mcp");
    await app.press("id:secret-new");
    await app.waitFor("id:secret-editor");
    await app.type("id:secret-name", "GITHUB_TOKEN");
    await app.type("id:secret-value", "ghp_live_value");
    await app.press("id:secret-save");
    await app.waitUntil(() => sent.length === 1);
    expect(sent[0]).toEqual({ name: "GITHUB_TOKEN", value: "ghp_live_value" });
    await app.waitFor("id:secret-row-GITHUB_TOKEN");
    expect(app.shows("text:ghp_live_value")).toBe(false);
    await app.press("id:secret-row-GITHUB_TOKEN"); // the whole row opens the editor
    expect(app.value("id:secret-value")).toBe("");
    await app.press("id:secret-delete");
    await app.waitUntil(() => sent.length === 2);
    expect(sent[1]).toEqual({ name: "GITHUB_TOKEN", value: null });
    // AI accounts live in their own tab, not under MCP
    await app.press("id:settings-tab-claude");
    expect(app.count("id:secret-row-GITHUB_TOKEN")).toBe(0);
    // no fixed Claude login / API Key / Base URL rows: an account is added like any other, Codex sits beside it
    expect(app.count("id:account-api")).toBe(0);
    await app.waitFor("id:account-codex.default");
    await app.press("id:account-new");
    await app.waitFor("id:account-editor");
    await app.type("id:account-name", "gateway");
    await app.press("text:Claude API Key");
    await app.type("id:account-key", "sk-ant-live");
    await app.type("id:account-base", "https://gw.example.com");
    await app.press("id:account-save");
    await app.waitUntil(() => sent.length === 4);
    expect(sent.slice(2)).toEqual([{ name: "CLAUDE_ACCOUNT_GATEWAY_API_KEY", value: "sk-ant-live" }, { name: "CLAUDE_ACCOUNT_GATEWAY_BASE_URL", value: "https://gw.example.com" }]);
    await app.waitFor("id:account-gateway");
    expect(app.count("id:secret-row-CLAUDE_ACCOUNT_GATEWAY_API_KEY")).toBe(0);
  });

  test("settings edits a Claude API account's one key and one host in place", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const sent: any[] = [], asked: any[] = [];
    let keys: { name: string; updated: string }[] = [
      { name: "CLAUDE_ACCOUNT_GW_API_KEY", updated: "2026-12-01T00:00:00Z" },
      { name: "CLAUDE_ACCOUNT_GW_BASE_URL", updated: "2026-12-01T00:00:00Z" },
    ];
    const vals: Record<string, string> = { CLAUDE_ACCOUNT_GW_API_KEY: "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-wxyz", CLAUDE_ACCOUNT_GW_BASE_URL: "https://a.example.com" };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
      [`POST ${URL}/api/secrets/reveal`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); asked.push(b.names);
        return { body: { values: Object.fromEntries((b.names as string[]).filter((n) => vals[n]).map((n) => [n, vals[n]])) } };
      },
      [`PUT ${URL}/api/secrets`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); sent.push(b);
        keys = keys.filter((k) => k.name !== b.name);
        if (b.value) { keys.push({ name: b.name, updated: "2026-12-07T00:00:00Z" }); vals[b.name] = b.value; }
        return { body: { secrets: keys } };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-claude");
    await app.waitFor("text:Claude · API Key · Host · priority 0");
    // the list row shows the key's first and last characters, only the middle hidden, so accounts can be told apart
    await app.waitFor("id:account-peek-gw");
    expect(app.shows("text:sk-ant-api03-AbCd••••wxyz")).toBe(true);
    expect(asked[0]).toEqual(["CLAUDE_ACCOUNT_GW_API_KEY"]);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/account-peek.png`);
    await app.press("id:account-gw");
    await app.waitFor("id:account-keys");
    // stored values come back as labels: the host in full, the key masked until shown
    await app.waitFor("text:https://a.example.com");
    expect(asked.at(-1).sort()).toEqual(["CLAUDE_ACCOUNT_GW_API_KEY", "CLAUDE_ACCOUNT_GW_BASE_URL"]);
    expect(app.count("text:sk-ant-api03-AbCd••••wxyz")).toBe(2); // the list row and the editor
    expect(app.shows("text:sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-wxyz")).toBe(false);
    await app.press("id:account-cred-claude_account_gw_api_key-show");
    await app.waitFor("text:sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-wxyz");
    // the only key cannot be deleted on its own (Delete removes the account)
    expect(app.count("id:account-cred-claude_account_gw_api_key-delete")).toBe(0);
    // one key and one host per account: nothing to add beside them
    expect(app.count("id:account-add-key")).toBe(0);
    expect(app.count("id:account-add-base")).toBe(0);
    // Edit turns the key into a field showing the full stored value, not dots
    await app.press("id:account-cred-claude_account_gw_api_key-edit");
    expect(app.value("id:account-cred-claude_account_gw_api_key-input")).toBe("sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-wxyz");
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/account-key-edit.png`);
    // Edit turns the host into a field holding its old value
    await app.press("id:account-cred-claude_account_gw_base_url-edit");
    expect(app.value("id:account-cred-claude_account_gw_base_url-input")).toBe("https://a.example.com");
    await app.clear("id:account-cred-claude_account_gw_base_url-input");
    await app.type("id:account-cred-claude_account_gw_base_url-input", "https://a2.example.com");
    await app.press("id:account-save");
    await app.waitUntil(() => sent.length === 1);
    expect(sent).toEqual([{ name: "CLAUDE_ACCOUNT_GW_BASE_URL", value: "https://a2.example.com" }]);
    await app.waitUntil(() => app.count("id:account-editor") === 0);
    // an untouched editor writes no credential
    await app.press("id:account-gw");
    await app.waitFor("text:https://a2.example.com");
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/one-key-editor.png`);
    await app.press("id:account-save");
    await app.waitUntil(() => app.count("id:account-editor") === 0);
    expect(sent.length).toBe(1);
  });

  test("saving an account left with numbered keys from 1.2.11 keeps one key under the plain name", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const sent: any[] = [];
    let keys: { name: string; updated: string }[] = [
      { name: "CLAUDE_ACCOUNT_SE_API_KEY_2", updated: "2026-12-07T00:00:00Z" },
      { name: "CLAUDE_ACCOUNT_SE_API_KEY_3", updated: "2026-12-07T00:00:00Z" },
      { name: "CLAUDE_ACCOUNT_SE_BASE_URL", updated: "2026-12-07T00:00:00Z" },
    ];
    const vals: Record<string, string> = { CLAUDE_ACCOUNT_SE_API_KEY_2: "sk-two", CLAUDE_ACCOUNT_SE_API_KEY_3: "sk-three", CLAUDE_ACCOUNT_SE_BASE_URL: "https://gw.example.com" };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
      [`POST ${URL}/api/secrets/reveal`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!);
        return { body: { values: Object.fromEntries((b.names as string[]).filter((n) => vals[n]).map((n) => [n, vals[n]])) } };
      },
      [`PUT ${URL}/api/secrets`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); sent.push(b);
        keys = keys.filter((k) => k.name !== b.name);
        if (b.value) { keys.push({ name: b.name, updated: "2026-12-07T00:00:00Z" }); vals[b.name] = b.value; }
        return { body: { secrets: keys } };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-claude");
    await app.waitFor("text:Claude · API Key · Host · priority 0");
    await app.press("id:account-se");
    // the key in use (the lowest number) is the one shown
    await app.waitFor("id:account-cred-claude_account_se_api_key_2-show");
    expect(app.count("id:account-cred-claude_account_se_api_key_3-show")).toBe(0);
    await app.waitFor("text:https://gw.example.com");
    await app.press("id:account-save");
    await app.waitUntil(() => sent.length === 3);
    expect(sent).toEqual([
      { name: "CLAUDE_ACCOUNT_SE_API_KEY", value: "sk-two" },
      { name: "CLAUDE_ACCOUNT_SE_API_KEY_2", value: null },
      { name: "CLAUDE_ACCOUNT_SE_API_KEY_3", value: null },
    ]);
    expect(keys.map((k) => k.name).sort()).toEqual(["CLAUDE_ACCOUNT_SE_API_KEY", "CLAUDE_ACCOUNT_SE_BASE_URL"]);
  });

  test("AI accounts show what the machines report, and a machine lists its accounts by the same names", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const keys = [{ name: "CLAUDE_ACCOUNT_GW_API_KEY", updated: "2026-12-01T00:00:00Z" }];
    const st = { ...status, hosts: [{ ...status.hosts[0], accounts: [
      { cli: "claude", name: "gw", label: "Gateway", auth: "api", mode: "auto", identity: "gw.example.com", state: "cooldown", until: ts(90) },
      { cli: "codex", name: "default", auth: "oauth", mode: "auto", state: "ok", active: true },
    ] }] };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/status`]: { body: st },
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
    } });
    await app.press("label:Load 42% · Disk 120 GB free · 1 running");
    await app.waitFor("id:auth-row-claude-gw");
    // the name from Settings, then how it signs in; no "Available" badge on every idle row
    expect(app.shows("text:Gateway")).toBe(true);
    expect(app.shows("text:API Key · gw.example.com")).toBe(true);
    expect(app.shows("text:Available")).toBe(false);
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-claude");
    await app.waitFor("id:account-status-gw-cooldown");
    await app.waitFor("id:account-status-codex.default-active");
    expect(app.shows("text:In use · linux-box")).toBe(true);
    // no switch on the rows: pausing lives in the editor
    expect(app.count("id:account-enabled-gw")).toBe(0);
  });

  test("an account's cooldown names the machines cooling and drops one already over", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const keys = [{ name: "CLAUDE_ACCOUNT_GW_API_KEY", updated: "2026-12-01T00:00:00Z" }, { name: "CLAUDE_ACCOUNT_OLD_API_KEY", updated: "2026-12-01T00:00:00Z" }];
    const h = status.hosts[0];
    const st = { ...status, hosts: [
      { ...h, accounts: [
        { cli: "claude", name: "gw", auth: "api", mode: "auto", state: "cooldown", until: ts(90) },
        { cli: "claude", name: "old", auth: "api", mode: "auto", state: "cooldown", until: ts(30) },
      ] },
      { ...h, host: "mac-box", accounts: [
        { cli: "claude", name: "gw", auth: "api", mode: "auto", state: "ok", active: true },
        { cli: "claude", name: "old", auth: "api", mode: "auto", state: "ok" },
      ] },
    ] };
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/status`]: { body: st },
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-claude");
    await app.waitFor("id:account-status-gw-cooldown");
    expect(app.shows("text:In use · mac-box")).toBe(true);
    expect(app.shows("text:/^Cooling down · linux-box until /")).toBe(true);
    // the heartbeat still says "cooldown" but its time is over: no badge claiming a past time
    expect(app.count("id:account-status-old-cooldown")).toBe(0);
  });

  test("Escape in a settings dialog's field closes the dialog, not the page", async () => {
    for (const platform of ["macos", "windows", "linux"] as const) {
      const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform, network: {
        ...server([], [], { n: 0 }),
        [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: [{ name: "CLAUDE_ACCOUNT_HUACNLEE_APPLY_TOKEN", updated: "2026-12-05T00:00:00Z" }] } }),
      } });
      await app.press("id:user-menu");
      await app.press("id:settings");
      await app.press("id:settings-tab-claude");
      await app.press("id:account-huacnlee_apply");
      await app.waitFor("id:account-label");
      await app.type("id:account-label", "x");
      await app.keyboard.press("Escape");
      await app.waitUntil(() => app.count("id:account-label") === 0);
      expect(app.count("id:account-huacnlee_apply")).toBe(1);
    }
  });

  test("settings renames a Claude account and sets its priority", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const keys = [{ name: "CLAUDE_ACCOUNT_HUACNLEE_APPLY_TOKEN", updated: "2026-12-05T00:00:00Z" }];
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-claude");
    await app.press("id:account-huacnlee_apply");
    await app.waitFor("id:account-label");
    // the token shows as a label (masked when its value can be read, else when it was saved), not as an empty field
    expect(app.count("id:account-token")).toBe(0);
    await app.waitFor("id:account-cred-claude_account_huacnlee_apply_token");
    // the on/off switch lives in the editor, not on the list row
    expect(app.count("id:account-enabled")).toBe(1);
    // the current name and priority are filled in, not only shown as placeholders
    expect(app.value("id:account-label")).toBe("huacnlee_apply");
    expect(app.value("id:account-priority")).toBe("0");
    // Escape closes the dialog and stays on the settings page
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:account-label") === 0);
    expect(app.count("id:account-huacnlee_apply")).toBe(1);
    await app.press("id:account-huacnlee_apply");
    await app.waitFor("id:account-label");
    await app.clear("id:account-label");
    await app.type("id:account-label", "Longbridge");
    await app.clear("id:account-priority");
    await app.type("id:account-priority", "5");
    await app.press("id:account-save");
    await app.waitUntil(() => puts.some((p) => p.claude_accounts));
    expect(puts.find((p) => p.claude_accounts).claude_accounts).toEqual({ huacnlee_apply: { label: "Longbridge", priority: 5 } });
    // Codex is configured the same way
    await app.press("id:account-codex.default");
    await app.clear("id:account-priority");
    await app.type("id:account-priority", "-1");
    await app.press("id:account-save");
    await app.waitUntil(() => puts.some((p) => p.claude_accounts?.["codex.default"]));
    expect(puts.find((p) => p.claude_accounts?.["codex.default"]).claude_accounts).toEqual({ "codex.default": { label: "", priority: -1 } });
    // pausing an account is done in its editor and saved with it; the list row only says "Paused"
    await app.waitUntil(() => app.count("id:account-editor") === 0);
    expect(app.count("id:account-enabled-huacnlee_apply")).toBe(0);
    await app.press("id:account-huacnlee_apply");
    await app.waitFor("id:account-enabled");
    await app.press("id:account-enabled");
    await app.press("id:account-save");
    await app.waitUntil(() => puts.some((p) => p.claude_accounts?.huacnlee_apply?.enabled === false));
    expect(puts.find((p) => p.claude_accounts?.huacnlee_apply?.enabled === false).claude_accounts.huacnlee_apply.enabled).toBe(false);
    await app.waitFor("id:account-status-huacnlee_apply-paused");
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/accounts.png`);
  });

  test("settings connects Slack: turn it on, paste the two tokens, and set what Noop may answer", async () => {
    const puts: any[] = [], sent: any[] = [];
    let keys: { name: string; updated: string }[] = [];
    const manifest = { display_information: { name: "Noop" }, settings: { socket_mode_enabled: true } };
    let slack = { state: "off", received: 0, replied: 0, waiting: 0, names: { C0456EFGH: "eng-release" } as Record<string, string>, rules: { enabled: false, channels: [] as string[], daily_limit: 10, signature: "" }, manifest };
    const view = () => ({ current: {}, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2, slack }, options: { clis: [], autonomy: [] } });
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...hub([]),
      [`GET ${URL}/api/settings`]: () => ({ body: view() }),
      [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
        const p = JSON.parse(r.body!); puts.push(p);
        slack = { ...slack, rules: { ...slack.rules, ...p.slack }, state: p.slack?.enabled ? "setup" : slack.state };
        return { body: view() };
      },
      [`POST ${URL}/api/slack/check`]: () => ({ body: { ok: true, check: { at: "2026-12-02T10:30:00Z", items: [
        { id: "app_token", status: "ok" }, { id: "user_token", status: "ok", detail: "@jason · Acme" },
        { id: "scope:channels:history", status: "ok" }, { id: "scope:channels:read", status: "fail", code: "missing" },
        { id: "channel:C0456EFGH", status: "warn", detail: "eng-release", code: "not_in_channel" },
      ] } } }),
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
      [`PUT ${URL}/api/secrets`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); sent.push(b);
        keys = keys.filter((k) => k.name !== b.name);
        if (b.value) keys.push({ name: b.name, updated: "2026-12-02T00:00:00Z" });
        return { body: { secrets: keys } };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-slack");
    await app.waitFor("id:slack-status");
    await app.press("id:slack-enabled");
    await app.waitUntil(() => puts.length === 1);
    expect(puts[0]).toEqual({ slack: { enabled: true } });
    await app.waitFor("text:Waiting for the two tokens");
    // a token pasted into the wrong row is caught before it is stored
    await app.press("id:slack-key-set-SLACK_APP_TOKEN");
    await app.waitFor("id:secret-editor");
    await app.type("id:secret-value", "xoxp-wrong-row");
    await app.press("id:secret-save");
    await app.waitFor("text:This token starts with xapp-");
    expect(sent.length).toBe(0);
    await app.press("id:secret-cancel");
    await app.press("id:slack-key-set-SLACK_APP_TOKEN");
    await app.waitFor("id:secret-editor");
    await app.type("id:secret-value", "xapp-1-A0-live");
    await app.press("id:secret-save");
    await app.waitUntil(() => sent.length === 1);
    expect(sent[0]).toEqual({ name: "SLACK_APP_TOKEN", value: "xapp-1-A0-live" });
    await app.waitUntil(() => app.count("id:slack-key-set-SLACK_APP_TOKEN") === 0);
    expect(app.shows("text:xapp-1-A0-live")).toBe(false);
    // the rules: the daily limit is a dropdown
    await app.press("id:slack-limit-menu");
    await app.press("id:slack-limit-0");
    await app.waitUntil(() => puts.length === 2);
    expect(puts[1]).toEqual({ slack: { daily_limit: 0 } });
    // channels are a list: DMs always, add by link or ID (several at once), remove one by one; each change saves
    await app.waitFor("id:slack-channel-dm");
    await app.press("id:slack-channel-add");
    await app.waitFor("id:slack-channel-editor");
    await app.type("id:slack-channel-entry", "not a channel");
    await app.press("id:slack-channel-confirm");
    await app.waitFor("id:slack-channel-note");
    await app.type("id:slack-channel-entry", "https://acme.slack.com/archives/C0123ABCD, c0456efgh");
    await app.press("id:slack-channel-confirm");
    await app.waitUntil(() => puts.length === 3);
    expect(puts[2]).toEqual({ slack: { channels: ["C0123ABCD", "C0456EFGH"] } });
    await app.waitFor("id:slack-channel-C0456EFGH");
    // a channel the primary could name shows its name over the ID; one it could not shows the ID
    await app.waitFor("text:#eng-release");
    await app.waitFor("text:#C0123ABCD");
    await app.press("id:slack-channel-remove-C0123ABCD");
    await app.waitUntil(() => puts.length === 4);
    expect(puts[3]).toEqual({ slack: { channels: ["C0456EFGH"] } });
    await app.waitUntil(() => app.count("id:slack-channel-C0123ABCD") === 0);
    // Check: the result folds to one line, opened by itself when something needs attention, and folds on a press
    await app.press("id:slack-check-run");
    await app.waitFor("text:2 of 5 checks need attention");
    await app.waitFor("id:slack-check-item-scope:channels:read");
    await app.waitFor("text:You are not in this channel: Noop only sees conversations you are in");
    await app.press("id:slack-check-summary");
    await app.waitUntil(() => app.count("id:slack-check-item-scope:channels:read") === 0);
    await app.press("id:slack-check-summary");
    await app.waitFor("id:slack-check-item-app_token");
    // the signature: Noop's own by default, previewed as the muted line under a reply
    await app.waitFor("text:🤖 Noop (lead) · Opus 5.6 acting for @you");
    await app.type("id:slack-signature", "Sent by my assistant");
    await app.waitFor("text:Sent by my assistant");
    await app.press("id:slack-save");
    await app.waitUntil(() => puts.length === 5);
    expect(puts[4]).toEqual({ slack: { signature: "Sent by my assistant" } });
  });

  test("settings connects Discord: turn it on, paste the bot token, invite it, and pick the channels to watch", async () => {
    const puts: any[] = [], sent: any[] = [];
    let keys: { name: string; updated: string }[] = [];
    const G = "1100000000000000001", HELP = "2200000000000000001", FORUM = "2200000000000000002";
    let discord: any = { state: "off", received: 0, replied: 0, waiting: 0, permissions: "274877991936", rules: { enabled: false, guilds: [], daily_limit: 20, signature: "" } };
    const view = () => ({ current: {}, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2, discord }, options: { clis: [], autonomy: [] } });
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 900, platform: "macos", network: {
      ...hub([]),
      [`GET ${URL}/api/settings`]: () => ({ body: view() }),
      [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
        const p = JSON.parse(r.body!); puts.push(p);
        discord = { ...discord, rules: { ...discord.rules, ...p.discord }, state: p.discord?.enabled ? "setup" : discord.state };
        return { body: view() };
      },
      [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: keys } }),
      [`PUT ${URL}/api/secrets`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); sent.push(b);
        keys = keys.filter((k) => k.name !== b.name);
        if (b.value) keys.push({ name: b.name, updated: "2026-12-16T00:00:00Z" });
        return { body: { secrets: keys } };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-discord");
    await app.waitFor("id:discord-status");
    await app.press("id:discord-enabled");
    await app.waitUntil(() => puts.length === 1);
    expect(puts[0]).toEqual({ discord: { enabled: true } });
    await app.waitFor("text:Waiting for the bot token");
    await app.waitFor("id:discord-step-intent");
    await app.waitFor("id:discord-no-servers");
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/discord-setup.png`);
    await app.press("id:discord-key-set");
    await app.waitFor("id:secret-editor");
    await app.type("id:secret-value", "MTIz.bot.token");
    await app.press("id:secret-save");
    await app.waitUntil(() => sent.length === 1);
    expect(sent[0]).toEqual({ name: "DISCORD_BOT_TOKEN", value: "MTIz.bot.token" });
    expect(app.shows("text:MTIz.bot.token")).toBe(false);
    // the primary connects: the bot's servers and channels appear (the next settings answer carries them)
    discord = { ...discord, state: "connected", bot: "noop-bot", app: "123", received: 4, replied: 1,
      guilds: [{ id: G, name: "NSH Community", channels: [{ id: HELP, name: "help" }, { id: FORUM, name: "questions", forum: true }, { id: "2200000000000000003", name: "general" }] }] };
    await app.press("id:discord-limit-menu");
    await app.press("id:discord-limit-0");
    await app.waitUntil(() => puts.length === 2);
    expect(puts[1]).toEqual({ discord: { daily_limit: 0 } });
    await app.waitFor("text:@noop-bot · 1 server");
    await app.press(`id:discord-add-${G}`);
    await app.press(`id:discord-add-${HELP}`);
    await app.waitUntil(() => puts.length === 3);
    expect(puts[2]).toEqual({ discord: { guilds: [{ id: G, name: "NSH Community", channels: [HELP] }] } });
    await app.press(`id:discord-add-${G}`);
    await app.press(`id:discord-add-${FORUM}`);
    await app.waitUntil(() => puts.length === 4);
    expect(puts[3].discord.guilds[0].channels).toEqual([HELP, FORUM]);
    await app.waitFor(`id:discord-channel-${FORUM}`);
    if (process.env.NOOP_SHOT) await app.screenshot(`${process.env.NOOP_SHOT}/discord-connected.png`);
    await app.press(`id:discord-channel-remove-${HELP}`);
    await app.waitUntil(() => puts.length === 5);
    expect(puts[4].discord.guilds[0].channels).toEqual([FORUM]);
  });

  for (const [layout, size] of [["wide", { width: 1200, height: 800, platform: "macos" }], ["phone", { width: 390, height: 844, platform: "ios" }]] as const) {
    test(`${layout}: settings pick the agent order of Slack and Discord separately, apart from the lead's own`, async () => {
      const puts: any[] = [];
      const current: any = { slack: {}, discord: {} };
      const base = { received: 4, replied: 1, waiting: 0 };
      // an older primary reports no `cli`: the row stays hidden there
      let known: object = { cli: [] };
      const view = () => ({ current, options: { clis: [["claude"], ["codex", "claude"], ["claude", "codex"], ["codex"]], autonomy: [] }, effective: {
        agents: [{ id: "lead", clis: ["claude"], autonomy: "assisted" }], autonomy: "assisted", routines: [], max_parallel: 2,
        slack: { ...base, state: "connected", team: "Acme", user: "you", rules: { enabled: true, channels: [], daily_limit: 10, signature: "", ...known }, manifest: {} },
        discord: { ...base, state: "connected", bot: "acme-bot", app: "123", permissions: "1", guilds: [], rules: { enabled: true, guilds: [], daily_limit: 20, signature: "", keywords: [], ...known } },
      } });
      const network = {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => ({ body: view() }),
        [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
          const p = JSON.parse(r.body!); puts.push(p);
          for (const k of ["slack", "discord"]) current[k] = { ...current[k], ...p[k] };
          return { body: view() };
        },
        [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: [] } }),
      };
      const start = async (id: string) => {
        const app = await open("./App.tsx", { storage: STORAGE, ...size, network });
        if (layout === "wide") { await app.press("id:user-menu"); await app.press("id:settings"); await app.press(`id:settings-tab-${id}`); }
        else { await app.press("id:settings-top"); await app.press(`id:settings-section-${id}`); }
        await app.waitFor(`id:${id}-status`);
        return app;
      };
      for (const id of ["slack", "discord"]) {
        const app = await start(id);
        await app.waitFor(`id:${id}-agent-menu >> text:Same as Tripitaka`);
        await app.press(`id:${id}-agent-menu`);
        await app.waitFor(`id:${id}-agent-default >> text:Now Claude only, set in Members`);
        await app.waitFor(`id:${id}-agent-codex >> text:Only Codex`);
        await app.waitFor(`id:${id}-agent-codex,claude >> text:Codex first, then Claude on failure or when out of quota`);
        await app.press(`id:${id}-agent-codex,claude`);
        await app.waitFor(`id:${id}-agent-menu >> text:Codex → Claude`);
        // the closing menu still covers its button
        await app.waitUntil(() => !app.shows(`id:${id}-agent-default`));
        expect(puts.pop()).toEqual({ [id]: { cli: ["codex", "claude"] } });
        // the other one keeps its own
        expect(current[id === "slack" ? "discord" : "slack"].cli).toEqual(id === "slack" ? undefined : []);
        await app.press(`id:${id}-agent-menu`);
        await app.press(`id:${id}-agent-default`);
        await app.waitFor(`id:${id}-agent-menu >> text:Same as Tripitaka`);
        expect(puts.pop()).toEqual({ [id]: { cli: [] } });
      }
      // before the setting existed, a primary with `cli` in settings.json reported (and had saved) one name
      for (const old of [{}, { cli: "codex" }, { cli: "auto" }]) {
        known = old;
        for (const id of ["slack", "discord"]) {
          current[id] = { ...old };
          const app = await start(id);
          expect(app.count(`id:${id}-agent`)).toBe(0);
          expect(app.count("text:not a function")).toBe(0);
        }
      }
    });
  }

  for (const platform of ["ios", "android"] as const) {
    test(`${platform}: the phone settings open Discord, with its state on the index`, async () => {
      const puts: any[] = [];
      const G = "1100000000000000001", HELP = "2200000000000000001";
      const discord = { state: "connected", bot: "noop-bot", app: "123", received: 4, replied: 1, waiting: 0, permissions: "274877991936",
        guilds: [{ id: G, name: "NSH Community", channels: [{ id: HELP, name: "help" }, { id: "2200000000000000002", name: "general" }] }],
        rules: { enabled: true, guilds: [{ id: G, name: "NSH Community", channels: [HELP] }], daily_limit: 20, signature: "" } };
      const view = { current: {}, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2, discord }, options: { clis: [], autonomy: [] } };
      const app = await open("./App.tsx", { storage: { ...STORAGE, "hub.notifyAsked": "1" }, width: 390, height: 844, platform, network: {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => ({ body: view }),
        [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => { puts.push(JSON.parse(r.body!)); return { body: view }; },
        [`GET ${URL}/api/secrets`]: () => ({ body: { secrets: [{ name: "DISCORD_BOT_TOKEN", updated: "2026-12-16T00:00:00Z" }] } }),
      } });
      await app.waitFor("id:composer");
      await app.press("id:settings-top");
      await app.waitFor("id:settings-section-discord >> text:Connected");
      await app.press("id:settings-section-discord");
      await app.waitFor("id:phone-settings-discord >> id:discord-status");
      await app.waitFor("text:@noop-bot · 1 server");
      await app.waitFor(`id:discord-channel-${HELP}`);
      await app.press("id:discord-enabled");
      await app.waitUntil(() => puts.length === 1);
      expect(puts[0]).toEqual({ discord: { enabled: false } });
    });
  }

  test("settings keeps a saved switch on when the cloud answers with the old effective settings", async () => {
    // through the cloud a save updates only `current`; `effective` stays as the primary last reported it
    const puts: any[] = [];
    let current: Record<string, any> = {};
    const slack = { state: "off", received: 0, replied: 0, waiting: 0, rules: { enabled: false, channels: [] as string[], daily_limit: 10, signature: "" }, manifest: {} };
    const view = () => ({ current, effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2, slack }, options: { clis: [], autonomy: [] } });
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...hub([]),
      [`GET ${URL}/api/settings`]: () => ({ body: view() }),
      [`PUT ${URL}/api/settings`]: (r: { body?: string | null }) => {
        const p = JSON.parse(r.body!); puts.push(p);
        current = { ...current, slack: { ...current.slack, ...p.slack } };
        return { body: view() };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-slack");
    await app.waitFor("id:slack-status");
    await app.press("id:slack-enabled");
    await app.waitUntil(() => puts.length === 1);
    await app.waitFor("text:Saved");
    await app.waitFor("text:Connecting…");
    await app.waitUntil(() => app.accessibility("id:slack-enabled")?.checked === "true");
    await app.press("id:slack-limit-menu");
    await app.press("id:slack-limit-5");
    await app.waitUntil(() => puts.length === 2);
    await app.waitFor("text:5 replies");
  });

  test("settings edits the IP allow-list as a draft and saves it once", async () => {
    const posts: { text: string; reply_to?: string }[] = [], puts: any[] = [], updates = { n: 0 };
    const sent: any[] = [];
    let live = ["203.0.113.7", "198.51.100.0/24"];
    const view = () => ({ entries: live.map((value) => ({ value, mine: value === "203.0.113.7" })), on: true, ip: "203.0.113.7", machines: [], pending: null });
    const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "macos", network: {
      ...server(posts, puts, updates),
      [`GET ${URL}/api/allow-ips`]: () => ({ body: view() }),
      [`PUT ${URL}/api/allow-ips`]: (r: { body?: string | null }) => {
        const b = JSON.parse(r.body!); sent.push(b);
        if (!b.entries.includes("203.0.113.7")) return { status: 400, body: { error: "would lock you out", code: "self", ips: ["203.0.113.7"] } };
        live = b.entries;
        return { body: view() };
      },
    } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-account");
    await app.waitFor("id:allow-row-198.51.100.0/24");
    await app.waitFor("text:This device");
    // nothing goes out until Save
    await app.press("id:allow-remove-198.51.100.0/24");
    await app.press("id:allow-add");
    await app.waitFor("id:allow-editor");
    await app.type("id:allow-entry", "not-an-ip");
    await app.press("id:allow-confirm");
    await app.waitFor("id:allow-entry-note");
    await app.clear("id:allow-entry");
    await app.type("id:allow-entry", "192.220.47.149");
    await app.press("id:allow-confirm");
    await app.waitFor("id:allow-row-192.220.47.149");
    expect(sent.length).toBe(0);
    await app.press("id:allow-save");
    await app.waitUntil(() => sent.length === 1);
    expect(sent[0]).toEqual({ entries: ["203.0.113.7", "192.220.47.149"], force: false });
    await app.waitUntil(() => app.count("id:allow-row-198.51.100.0/24") === 0);
    // removing this device's own entry is refused by the server, and the reason stays on screen
    await app.press("id:allow-remove-203.0.113.7");
    await app.press("id:allow-save");
    await app.waitFor("id:allow-note");
    expect(app.shows("text:would lock you out")).toBe(true);
  });
});


test("Menu can mark all unread main chat messages as read", async () => {
  const later: unknown[] = [];
  const app = await open("./App.tsx", { storage: STORAGE, width: 1200, height: 800, platform: "linux", network: {
    ...hub([]),
    [`GET ${URL}/api/feed?*`]: () => ({ body: { events: later.splice(0) } }),
  } });
  await app.waitFor("Channel");
  await app.press("label:Load 42% · Disk 120 GB free · 1 running");
  await app.waitFor("Machine linux-box");
  later.push({ id: "main-new", ts: ts(59.5), from: "agent", kind: "notice", text: "Main chat result" });
  await app.press("id:user-menu");
  await app.waitUntil(() => app.enabled("id:mark-all-read"), { timeout: 10000 });
  await app.press("id:mark-all-read");
  await app.waitUntil(() => { const raw = app.storage()[`hub.read:${URL}`]; return !!raw && !!JSON.parse(raw).through; });
  expect(app.shows("id:menu-unread-count")).toBe(false);
});

describe("folding page heads", () => {

  for (const platform of ["macos", "ios"] as const) {
    test(`a task's Done and Cancel stay in the page's bar as its title folds (${platform})`, async () => {
      const said = Array.from({ length: 40 }, (_, i) => ({ id: `task-said-${i}`, ts: ts(10 + i / 100), from: "dev@linux-box", kind: "notice", ref: "T-0007", thread: true, text: `Task progress ${i}` }));
      const app = await open("./App.tsx", { storage: STORAGE, width: platform === "macos" ? 1200 : 390, height: 800, platform, network: {
        ...hub([], said),
        [`GET ${URL}/api/status`]: { body: { ...status, active: [{ ...status.active[0], state: "parked", started: ts(50) }] } },
        [`GET ${URL}/api/tasks/get?*`]: { body: { id: "T-0007", title: "截图检查 gallery", agent: "dev", host: "linux-box", state: "parked", started: ts(50), request: "截图检查 gallery", runs: [] } },
      } });
      await app.waitFor("id:composer");
      if (platform !== "macos") await app.press("label:Menu");
      await app.press("text:截图检查 gallery");
      await app.waitFor("id:cancel-task");
      // it opens on the latest message, as the main chat does: the title has already folded into the bar
      await app.waitFor("id:page-title-folded");
      expect(app.shows("id:finish-task")).toBe(true);
      expect(app.shows("label:截图检查 gallery, back to the top")).toBe(true);
      expect(app.shows("text:T-0007 · Waiting on external result")).toBe(true);
      expect(app.shows("text:Task progress 39")).toBe(true);

      await app.scroll("id:task-page", -20000);
      await app.waitUntil(() => !app.shows("id:page-title-folded"));
      // no band of its own: the state reads in the head, under the title
      expect(app.shows("id:task-head")).toBe(true);
      expect(app.shows("id:task-toolbar")).toBe(false);
      expect(app.shows("id:task-state")).toBe(true);
      expect(app.shows("text:Live")).toBe(false);
      expect(app.shows("id:cancel-task")).toBe(true);

      await app.scroll("id:task-page", 1200);
      await app.waitFor("id:page-title-folded");
      await app.press("id:page-title-folded");
      await app.waitUntil(() => !app.shows("id:page-title-folded"));
      await app.waitFor("id:cancel-task");
      await app.waitFor("id:finish-task");

      // leaving the task leaves its folded title behind
      await app.scroll("id:task-page", 1200);
      await app.waitFor("id:page-title-folded");
      if (platform === "macos") await app.press("label:Back to Channel");
      else await app.back();
      await app.waitUntil(() => !app.shows("id:task-head"));
      expect(app.shows("id:page-title-folded")).toBe(false);
    });
  }
});


describe("decision notification", () => {
  for (const platform of ["ios", "android", "macos", "web"] as const) {
    test(`${platform}: a long decision can be dismissed or opened on a narrow screen`, async () => {
      let next: unknown[] = [];
      const app = await open("./App.tsx", {
        storage: STORAGE, platform, width: 320, height: 740,
        safeArea: { top: 59, bottom: 34, left: 0, right: 0 },
        network: {
          ...hub([]),
          [`GET ${URL}/api/feed?*`]: () => ({ body: { events: next } }),
        },
      });
      await app.waitFor("id:composer");
      expect(app.shows("id:decision-notification")).toBe(false);
      next = [{ ...prDecision, id: "toast-1", ref: "D-0203", ts: new Date().toISOString(),
        text: "https://github.com/longbridge/gpui-kit/pull/3848 需要你点合并：按需给窗口加圆角，所有检查已通过" }];
      await app.waitFor("id:decision-notification", { timeout: 10000 });
      expect(app.shows("text:gpui-kit#3848 需要你点合并：按需给窗口加圆角，所有检查已通过")).toBe(true);
      await app.press("id:dismiss-decision-notification");
      expect(app.shows("id:decision-notification")).toBe(false);
      next = [{ ...prDecision, id: "toast-2", ref: "D-0204", ts: new Date().toISOString() }];
      await app.waitFor("id:decision-notification", { timeout: 10000 });
      await app.press("id:toast");
      expect(app.shows("id:decision-notification")).toBe(false);
      await app.waitFor("id:opt-D-0204-A");
    });
  }
});

describe("resilience", () => {
  test("typing a slash command deduplicates in-flight GET /api/settings requests", async () => {
    let settingsCalls = 0;
    const app = await open("./App.tsx", {
      storage: STORAGE,
      width: 1200,
      height: 800,
      platform: "macos",
      clock: {},
      network: {
        ...hub([]),
        [`GET ${URL}/api/settings`]: () => {
          settingsCalls++;
          return {
            delay: 500,
            body: {
              current: {},
              effective: { agents: [], autonomy: "onboarding", routines: [], max_parallel: 2 },
              options: { clis: [], autonomy: [] },
            },
          };
        },
      },
    });
    await app.waitFor("id:composer");
    await app.type("id:composer", "/status");
    expect(settingsCalls).toBe(1);
    await app.wait(600);
    expect(settingsCalls).toBe(1);
  });

  test("handles partial /api/status without active array and malformed /api/settings without crashing", async () => {
    const app = await open("./App.tsx", {
      storage: STORAGE,
      width: 1200,
      height: 800,
      platform: "macos",
      network: {
        ...hub([], [{ id: "e1", ts: ts(-1), from: "lead@mac", kind: "notice", text: "Finished T-0007", ref: "T-0007" }]),
        [`GET ${URL}/api/status`]: () => ({
          body: { tasks: { proposed: 0, inbox: 0, active: 0, blocked: 0, failed: 0, done: 1 }, decisions: [], recent: [], hosts: [] },
        }),
        [`GET ${URL}/api/settings`]: () => ({ body: { ok: true } }),
      },
    });
    await app.waitFor("id:composer");
    await app.type("id:composer", "/status");
    await app.wait(100);
    expect(app.shows("id:composer")).toBe(true);
  });
});


