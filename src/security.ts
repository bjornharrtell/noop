// `noop security`: a deterministic check of this Noop deployment and this machine's Noop setup. The weekly built-in
// routine `security-check` runs it first, then looks at the rest of the computer. Read-only: it never changes anything.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { okRedirect } from "../cloud/src/mcp";
import { parseAllowList } from "../cloud/src/ipallow";
import { type Cfg, HOME_DIR, L, P } from "./core";
import { allowIps } from "./cloud";

export type Finding = { level: "ok" | "warn" | "bad"; area: "Worker" | "本机"; text: string };

export async function securityReport(cfg: Cfg, host: string, primary: boolean): Promise<Finding[]> {
  const out: Finding[] = [];
  const add = (level: Finding["level"], area: Finding["area"], text: string) => out.push({ level, area, text });
  const url = String(cfg.cloud?.url ?? "").replace(/\/$/, "");
  const token = String(cfg.server?.token ?? "");
  let live: number | null | undefined; // entries in the Worker's HUB_ALLOW_IPS (null: off; undefined: Worker didn't say)

  // ---- the Worker (the owner's own Cloudflare deployment)
  if (!url) add("warn", "Worker", L("[cloud] url is not configured: no cloud deployment to check", "没有配置 [cloud] url：没有云端部署可查"));
  else {
    // A dead or unroutable Worker must fail this check quickly, not hang the whole command.
    const call = (path: string) =>
      fetch(`${url}${path}`, { headers: { Authorization: `Bearer ${token}`, "x-noop-host": host }, signal: AbortSignal.timeout(15_000) });
    const tf = await call("/api/host/2fa").catch((e) => e as Error);
    if (tf instanceof Error) add("bad", "Worker", L(`Cannot reach ${url}: ${tf.message}`, `连不上 ${url}：${tf.message}`));
    else if (tf.status === 403 && (await tf.clone().json().catch(() => ({})) as { error?: string }).error === "ip_blocked") {
      const { ip } = await tf.json().catch(() => ({})) as { ip?: string };
      add("bad", "Worker", L(`This machine's public IP is blocked by HUB_ALLOW_IPS: ${ip}`, `本机出口 IP 被 HUB_ALLOW_IPS 挡住了：${ip}`));
    } else if (tf.status === 404) add("bad", "Worker", L("The Worker runs old code (no 2FA): run noop cloud deploy", "Worker 运行的是旧代码（没有两步验证）：运行 noop cloud deploy"));
    else if (tf.status === 401) add("bad", "Worker", L("The Worker rejected the machine key (401): this machine's [server] token does not match the Worker's HUB_TOKEN", "机器密钥被 Worker 拒绝（401）：本机的 [server] token 和 Worker 的 HUB_TOKEN 不一致"));
    else if (!tf.ok) add("bad", "Worker", L(`Checking 2FA failed: HTTP ${tf.status}`, `查询两步验证失败：HTTP ${tf.status}`));
    else {
      const d = (await tf.json()) as { bound: boolean; since: number | null; allow_ips?: number | null };
      live = d.allow_ips;
      add(d.bound ? "ok" : "bad", "Worker", d.bound ? L(`2FA is bound (${new Date(d.since ?? 0).toISOString().slice(0, 10)})`, `两步验证已绑定（${new Date(d.since ?? 0).toISOString().slice(0, 10)}）`) : L("2FA is not bound: nobody can log in. Run noop 2fa setup", "两步验证还没绑定：任何人都无法登录。运行 noop 2fa setup"));
      const rows = async (table: string) => {
        const r = await call(`/api/host/export?table=${table}&after=0&limit=200`).catch(() => null);
        return r?.ok ? ((await r.json()) as { rows: Record<string, any>[] }).rows : null;
      };
      const ownerList = owners(cfg).map((e) => e.toLowerCase());
      const sessions = await rows("sessions");
      if (sessions) {
        const strangers = sessions.filter((s) => ownerList.length && !ownerList.includes(String(s.email).toLowerCase()));
        const lines = sessions.map((s) => L(`${s.email} · ${s.scope ?? (String(s.ua).startsWith("mcp:") ? "mcp" : "owner")} · ${String(s.ua ?? "").slice(0, 40)} · last ${new Date(Number(s.last_seen)).toISOString().slice(0, 10)}`, `${s.email} · ${s.scope ?? (String(s.ua).startsWith("mcp:") ? "mcp" : "owner")} · ${String(s.ua ?? "").slice(0, 40)} · 最近 ${new Date(Number(s.last_seen)).toISOString().slice(0, 10)}`));
        add(strangers.length ? "bad" : sessions.length > 6 ? "warn" : "ok", "Worker",
          L(`${sessions.length} login session(s)${strangers.length ? `, ${strangers.length} not from an owner email` : ""}${sessions.length > 6 ? " (a lot; if you do not recognise them run noop revoke-sessions)" : ""}${lines.length ? `:\n    ${lines.join("\n    ")}` : ""}`, `${sessions.length} 个登录会话${strangers.length ? `，其中 ${strangers.length} 个不是 owner 邮箱` : ""}${sessions.length > 6 ? "（偏多，不认识的就运行 noop revoke-sessions）" : ""}${lines.length ? `：\n    ${lines.join("\n    ")}` : ""}`));
      }
      const clients = await rows("oauth_clients");
      if (clients) {
        const view = clients.map((c) => { const j = JSON.parse(String(c.json)); return { name: String(j.client_name), uris: (j.redirect_uris ?? []) as string[] }; });
        const bad = view.filter((c) => c.uris.some((u) => !okRedirect(u)));
        add(bad.length ? "warn" : "ok", "Worker", L(`${view.length} MCP/OAuth client(s)${bad.length ? `, ${bad.length} with a callback outside the allowed range (can no longer authorize): ${bad.map((c) => `${c.name} → ${c.uris.join(" ")}`).join("; ")}` : ""}`, `${view.length} 个 MCP/OAuth 客户端${bad.length ? `，${bad.length} 个回调地址不在允许范围（已无法授权）：${bad.map((c) => `${c.name} → ${c.uris.join(" ")}`).join("；")}` : ""}`));
      }
      const kv = await rows("kv");
      const fails = kv?.find((r) => r.k === "auth_fails");
      if (fails) {
        const f = JSON.parse(String(fails.v));
        if (f.day === new Date().toISOString().slice(0, 10) && f.n > 0) add(f.n >= 10 ? "warn" : "ok", "Worker", L(`${f.n} failed verification(s) today (locks at 20)`, `今天验证失败 ${f.n} 次（20 次锁定）`));
      }
    }
    // configuration that `noop cloud deploy` turns into Worker secrets
    add(owners(cfg).length ? "ok" : "bad", "Worker", owners(cfg).length ? L(`Owner email allow-list: ${owners(cfg).join(", ")}`, `owner 邮箱白名单：${owners(cfg).join(", ")}`) : L("[email] to is not configured: no owner allow-list, and login notices cannot be sent", "没有配置 [email] to：没有 owner 白名单，登录通知也发不出去"));
    add(cfg.email?.host || cfg.email?.from ? "ok" : "warn", "Worker", cfg.email?.host || cfg.email?.from ? L("Email sending is configured (codes, login notices)", "发信已配置（验证码、登录通知）") : L("Email sending is not configured: no new-login notices", "没有配置发信：收不到新登录通知"));
    // what the Worker enforces (live) against what config.toml says the next deploy will set
    const allow = allowIps(cfg);
    const { nets, bad } = parseAllowList(allow ?? "");
    if (bad.length) add("bad", "Worker", L(`[cloud] allow_ips has entries that cannot be parsed: ${bad.join(" ")}`, `[cloud] allow_ips 有无法识别的项：${bad.join(" ")}`));
    if (live === null) add("warn", "Worker", allow ? L(`The IP allow-list is not active (empty on the Worker), but [cloud] allow_ips has ${nets.length} entries: run noop cloud deploy`, `IP 白名单没有生效（Worker 上为空），但 [cloud] allow_ips 有 ${nets.length} 项：运行 noop cloud deploy`) : L("No IP allow-list: any network can reach the login page", "没有开启 IP 白名单：任何网络都能访问登录页"));
    else if (typeof live === "number") add(allow !== undefined && nets.length !== live ? "warn" : "ok", "Worker",
      L(`IP allow-list active: ${live} entries${allow === undefined ? " (no allow_ips in config.toml, deploying will not change it)" : nets.length !== live ? `, but [cloud] allow_ips has ${nets.length}: run noop cloud deploy` : ` (${allow})`}`, `IP 白名单生效中：${live} 项${allow === undefined ? "（config.toml 里没有 allow_ips，部署不会改动它）" : nets.length !== live ? `，但 [cloud] allow_ips 有 ${nets.length} 项：运行 noop cloud deploy` : `（${allow}）`}`));
    else if (allow) add("ok", "Worker", L(`IP allow-list (config): ${allow}`, `IP 白名单（配置）：${allow}`));
  }

  // ---- this machine's Noop setup
  if (token.length < 32) add("bad", "本机", L("The machine key is too short (< 32 characters)", "机器密钥太短（< 32 个字符）"));
  for (const f of [join(HOME_DIR, "noop.toml"), join(HOME_DIR, "vapid.json"), P("config.local.toml")]) {
    if (!existsSync(f) || process.platform === "win32") continue;
    const mode = statSync(f).mode & 0o777;
    if (mode & 0o077) add("bad", "本机", L(`${f} has mode ${mode.toString(8)}, readable by other users: chmod 600 ${f}`, `${f} 权限是 ${mode.toString(8)}，其他用户可读：chmod 600 ${f}`));
  }
  const shared = existsSync(P("config.toml")) ? sharedSecrets(Bun.TOML.parse(readFileSync(P("config.toml"), "utf8")) as Cfg) : [];
  if (shared.length) add("warn", "本机", L(`The shared config.toml (synced to every host and the cloud) holds secrets: ${shared.join(", ")}. Move them to config.local.toml (never synced) and rotate them`, `共享的 config.toml（会同步到每台主机和云端）里有密钥：${shared.join("、")}。移到 config.local.toml（不同步）并更换`));
  const srv = cfg.server ?? {};
  if (primary && srv.enabled !== false) {
    const h = String(srv.host ?? "0.0.0.0");
    if (h === "0.0.0.0" || h === "::") add("warn", "本机", L(`The local chat server listens on ${h}:${srv.port ?? 8787} (plain HTTP, machine key): anyone on the LAN can connect. With the cloud in use, change it to 127.0.0.1 or bind only the Tailscale IP`, `本机聊天服务监听 ${h}:${srv.port ?? 8787}（明文 HTTP、机器密钥）：局域网里的人都能连。用了云端就改成 127.0.0.1，或只绑 Tailscale IP`));
    else add("ok", "本机", L(`The local chat server listens only on ${h}`, `本机聊天服务只监听 ${h}`));
  }
  return out;
}

// Secret values that belong in config.local.toml, not in the shared config.toml that sync uploads.
const SECRET_KEYS = [["email", "pass"], ["server", "token"], ["notify", "slack_bot_token"], ["notify", "discord_bot_token"]] as const;
export const sharedSecrets = (shared: Cfg): string[] =>
  SECRET_KEYS.filter(([s, k]) => String(shared?.[s]?.[k] ?? "").trim() !== "").map(([s, k]) => `[${s}] ${k}`);

const owners = (cfg: Cfg) => String(cfg.email?.to ?? "").split(",").map((e) => e.trim()).filter(Boolean);

export function formatReport(host: string, items: Finding[]): string {
  const icon = { ok: "✓", warn: "⚠", bad: "✗" };
  const bad = items.filter((i) => i.level === "bad").length, warn = items.filter((i) => i.level === "warn").length;
  const head = L(`Noop security check · ${host} · ${bad ? `${bad} high-risk` : "no high-risk"}${warn ? `, ${warn} warning(s)` : ""}`, `Noop 安全检查 · ${host} · ${bad ? `${bad} 个高风险` : "无高风险"}${warn ? `，${warn} 个提醒` : ""}`);
  return [head, ...(["Worker", "本机"] as const).flatMap((a) => {
    const xs = items.filter((i) => i.area === a);
    return xs.length ? [`\n[${a === "本机" ? L("This machine", a) : a}]`, ...xs.map((i) => `  ${icon[i.level]} ${i.text}`)] : [];
  })].join("\n");
}
