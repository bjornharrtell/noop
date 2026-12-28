import { describe, expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";
import { appMenu, HOMEPAGE, type MenuApp, type MenuChat } from "../src/state/app-menu";
import { lang } from "../src/state/i18n";

type Item = Exclude<MenuItem, { type: "separator" }>;
const titles = (m: MenuItem[]) => m.map((i) => (i as Item).label);
const sub = (m: MenuItem[], label: string) => ((m.find((i) => (i as Item).label === label) as Item).submenu ?? []) as MenuItem[];
const item = (m: MenuItem[], label: string) => m.find((i) => (i as Item).label === label) as Item;

function app(calls: string[], over: Partial<MenuApp> = {}): MenuApp {
  return {
    appearance: "system",
    setAppearance: (p) => calls.push(`appearance:${p}`),
    toggleAppearance: () => calls.push("toggle"),
    lang: "en",
    setLang: (id) => calls.push(`lang:${id}`),
    checkForUpdates: () => calls.push("updates"),
    open: (url) => calls.push(`open:${url}`),
    ...over,
  };
}

function chat(calls: string[], over: Partial<MenuChat> = {}): MenuChat {
  const c = (name: string) => () => calls.push(name);
  return {
    sidebar: true, pending: 2,
    settings: c("settings"), toggleSidebar: c("sidebar"), channel: c("channel"), tasks: c("tasks"), memory: c("memory"),
    next: c("next"), previous: c("previous"), reply: c("reply"), bottom: c("bottom"), compose: c("compose"), shortcuts: c("shortcuts"),
    ...over,
  };
}

describe("application menu", () => {
  test("the standard macOS menus, in order", () => {
    lang.set("en");
    const m = appMenu(chat([]), app([]));
    expect(titles(m)).toEqual(["Noop", "Edit", "View", "Go", "Window", "Help"]);
    const roles = (label: string) => sub(m, label).map((i) => (i as Item).role ?? ("type" in i ? "---" : (i as Item).label));
    expect(roles("Noop")).toEqual(["about", "---", "Settings…", "Check for Updates…", "---", "hide", "hideOthers", "showAll", "---", "quit"]);
    expect(roles("Edit")).toEqual(["undo", "redo", "---", "cut", "copy", "paste", "selectAll"]);
    expect(roles("Window")).toEqual(["minimize", "zoom", "---", "close"]);
    expect(sub(m, "View").some((i) => (i as Item).role === "toggleFullScreen")).toBe(true);
  });

  test("signed out: the chat's items are disabled, the app's still work", () => {
    lang.set("en");
    const calls: string[] = [];
    const m = appMenu(null, app(calls));
    expect(item(sub(m, "Noop"), "Settings…").disabled).toBe(true);
    expect(sub(m, "Go").filter((i) => !("type" in i)).every((i) => (i as Item).disabled)).toBe(true);
    item(sub(m, "Noop"), "Check for Updates…").onSelect!();
    item(sub(m, "Help"), "Noop Website").onSelect!();
    expect(calls).toEqual(["updates", `open:${HOMEPAGE}`]);
  });

  test("signed in: items run the chat's commands with its keystrokes", () => {
    lang.set("en");
    const calls: string[] = [];
    const m = appMenu(chat(calls), app(calls));
    const go = sub(m, "Go");
    expect(item(go, "Next Decision").shortcut).toBe("alt+j");
    expect(item(sub(m, "Help"), "Keyboard Shortcuts").when).toBe("notEditing");
    item(sub(m, "Noop"), "Settings…").onSelect!();
    item(sub(m, "View"), "Hide Sidebar").onSelect!();
    item(go, "Next Decision").onSelect!();
    item(go, "Tasks").onSelect!();
    expect(calls).toEqual(["settings", "sidebar", "next", "tasks"]);
  });

  test("no decisions waiting disables the decision items; a folded sidebar offers to show it", () => {
    lang.set("en");
    const m = appMenu(chat([], { pending: 0, sidebar: false }), app([]));
    expect(item(sub(m, "Go"), "Next Decision").disabled).toBe(true);
    expect(item(sub(m, "Go"), "Tasks").disabled).toBe(false);
    expect(item(sub(m, "View"), "Show Sidebar")).toBeDefined();
  });

  test("appearance and language are checked and follow the language", () => {
    lang.set("zh");
    const calls: string[] = [];
    const m = appMenu(null, app(calls, { appearance: "dark", lang: "zh" }));
    expect(titles(m)).toEqual(["Noop", "编辑", "显示", "前往", "窗口", "帮助"]);
    // the system's items speak the app's language too, not NSH's default English
    expect(sub(m, "Noop").map((i) => (i as Item).label).filter(Boolean)).toEqual(["关于 Noop", "设置…", "检查更新…", "隐藏 Noop", "隐藏其他", "全部显示", "退出 Noop"]);
    expect(sub(m, "编辑").every((i) => "type" in i || !!(i as Item).label)).toBe(true);
    const look = sub(sub(m, "显示"), "外观");
    expect(look.filter((i) => (i as Item).checked).map((i) => (i as Item).label)).toEqual(["深色"]);
    item(look, "浅色").onSelect!();
    item(sub(sub(m, "显示"), "语言"), "English").onSelect!();
    expect(calls).toEqual(["appearance:light", "lang:en"]);
    lang.set("en");
  });
});
