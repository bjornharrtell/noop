// Multi-account rotation for Claude Code / Codex / Antigravity + remote-assisted login via Slack/Discord.
// Antigravity (`agy`) keeps every signed-in account in its own store and picks one with AGY_ACCOUNT=<name>; it has
// no headless login, so an agy account that needs signing in is parked for an hour and the owner is told once a day.
// Accounts are per machine (credentials never enter the shared data repo):
//   ~/.noop/accounts/<cli>-<name>/   → CLAUDE_CONFIG_DIR or CODEX_HOME for that account
//   ~/.noop/accounts/state.json      → cooldowns, auth status, pending logins
import { existsSync, statSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Cfg, AGENT_CLIS, L, P, allowedClis, cliName, failoverAllowed, hm, hostName, journal, setBeatAccounts, HOME_DIR } from "./core";
import { notify } from "./notify";
import { cachedSecrets, sharedSecrets } from "./secrets";

const HOME = join(HOME_DIR, "accounts");
const STATE = join(HOME, "state.json");

export type Account = { cli: string; name: string; dir: string; default?: boolean; auth?: "oauth" | "api";
  /** A named account from Settings → Keys: the <NAME> of its CLAUDE_ACCOUNT_<NAME>_* keys. */ shared?: string };
type AState = { cooldown_until?: string; needs_login?: boolean; last_error?: string; login_id?: string; token?: string; cred?: number; told?: string; login_fails?: number; login_tried?: number; key?: string };
type State = { accounts: Record<string, AState>; seq: number; alerted?: Record<string, string>; modes?: Record<string, AuthMode> };

const load = (): State => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { accounts: {}, seq: 0 });
const save = (s: State) => { mkdirSync(HOME, { recursive: true }); writeFileSync(STATE, JSON.stringify(s, null, 2), { mode: 0o600 }); };
const key = (a: Account) => `${a.cli}-${a.name}`;

/** How a machine signs in to a CLI, chosen by the owner on the machine page: "auto" fails over between the
 *  subscription and the API key; "oauth" / "api" pin one, so a run never silently lands on the other. */
export type AuthMode = string; // "auto" | "oauth" | "api" | an account's name
export const AUTH_MODES = ["auto", "oauth", "api"];
/** A mode the owner may pin: auto, a kind, or one account by name. */
export const validMode = (m: unknown): m is AuthMode => typeof m === "string" && /^[\w.-]{1,40}$/.test(m);
/** fleet/auth.json (synced): { "<host>": { "claude": "api" } }. Written by the primary on the owner's request. */
export const AUTH_FILE = () => P("fleet", "auth.json");
export function authModes(): Record<string, Record<string, AuthMode>> {
  try { return JSON.parse(readFileSync(AUTH_FILE(), "utf8")) ?? {}; } catch { return {}; }
}
export function authMode(cfg: Cfg, cli: string, all = authModes()): AuthMode {
  const m = all[hostName(cfg)]?.[cli];
  return validMode(m) ? m : "auto";
}
/** Apply a pinned mode: keep only that kind of account. A pin with no such account changes nothing. */
export function applyMode(list: Account[], mode: AuthMode): Account[] {
  if (mode === "auto") return list;
  const kept = AUTH_MODES.includes(mode) ? list.filter((a) => (a.auth ?? "oauth") === mode) : list.filter((a) => a.name === mode);
  return kept.length ? kept : list;
}

/** Configured accounts; a CLI with none configured uses its normal default login. */
export function accounts(cfg: Cfg, cli: string): Account[] {
  const mode = authMode(cfg, cli);
  const s = load();
  if ((s.modes?.[cli] ?? "auto") !== mode) {
    // the owner just switched this machine: try the chosen account now instead of waiting out an old cooldown
    (s.modes ??= {})[cli] = mode;
    save(s);
    clearCooldown(cfg, cli, mode);
    journal(hostName(cfg), `🔐 ${cli} sign-in switched to ${mode} by the owner`);
  }
  return applyMode(allAccounts(cfg, cli).filter((a) => enabled(a, cfg)), mode);
}

/** The owner's on/off switch for an account (Settings → AI accounts): off parks it on every machine until switched
 *  back on, whatever its quota. A pin on a switched-off account falls back to the others, like a pin on a missing one. */
export const enabled = (a: Pick<Account, "cli" | "name">, cfg: Cfg) => accountPrefs(cfg)[prefKey(a)]?.enabled !== false;

/** Every account this machine has for a CLI, whatever the owner pinned. */
export function allAccounts(cfg: Cfg, cli: string): Account[] {
  return cli === "claude" ? byPriority([...baseAccounts(cfg, cli), ...namedAccounts()], cfg) : byPriority(baseAccounts(cfg, cli), cfg);
}

/** The owner's per-account settings (settings.json `claude_accounts`, keyed by account name: "default" is the
 *  subscription login, "api" the API key, a named account its lowercase name; Codex accounts as "codex.<name>"):
 *  a display label, a priority, and whether it is switched on (default on). */
export type AccountPref = { label?: string; priority?: number; enabled?: boolean };
export function accountPrefs(cfg: Cfg): Record<string, AccountPref> {
  const t = cfg.claude_accounts;
  return t && typeof t === "object" && !Array.isArray(t) ? t : {};
}
/** The settings key of an account's label and priority. */
export const prefKey = (a: Pick<Account, "cli" | "name">) => (a.cli === "claude" ? a.name : `${a.cli}.${a.name}`);
/** Use order: the owner's priority first (higher first, default 0), then subscriptions before API keys so paid
 *  credits wait until every subscription is spent, then the configured order. Every pick walks this order, so a
 *  higher account is used again as soon as its limit resets. */
export function byPriority(list: Account[], cfg: Cfg): Account[] {
  const prefs = accountPrefs(cfg);
  const prio = (a: Account) => { const p = Number(prefs[prefKey(a)]?.priority); return Number.isFinite(p) ? p : 0; };
  const api = (a: Account) => (a.auth === "api" || (a.auth === undefined && usesGateway(a)) ? 1 : 0);
  return list.map((a, i) => ({ a, i })).sort((x, y) => prio(y.a) - prio(x.a) || api(x.a) - api(y.a) || x.i - y.i).map((x) => x.a);
}

/** Named Claude accounts the owner added in Settings → Keys, shared by every machine:
 *  CLAUDE_ACCOUNT_<NAME>_TOKEN (a `claude setup-token` subscription token), or
 *  CLAUDE_ACCOUNT_<NAME>_API_KEY with an optional CLAUDE_ACCOUNT_<NAME>_BASE_URL (an API key, at a gateway or not). */
export const NAMED = /^CLAUDE_ACCOUNT_([A-Z0-9]+(?:_[A-Z0-9]+)*?)_(TOKEN|API_KEY|BASE_URL)(?:_([2-9]|[1-9]\d))?$/;
/** A shared credential by name. One account holds one API key and one host. Noop 1.2.11 could store extra ones as
 *  numbered siblings (NAME_2, NAME_3 …), and an account may still have only those (its first one deleted): the
 *  lowest-numbered one stands in until the owner saves the account again in Settings, which tidies them up. */
export function sharedValue(shared: Record<string, string>, name: string): string {
  if (shared[name]) return shared[name];
  const re = new RegExp(`^${name}_([2-9]|[1-9]\\d)$`);
  const legacy = Object.keys(shared).flatMap((k) => { const m = k.match(re); return m && shared[k] ? [{ n: +m[1], v: shared[k] }] : []; });
  return legacy.sort((x, y) => x.n - y.n)[0]?.v ?? "";
}
export function namedAccounts(shared: Record<string, string> = cachedSecrets()): Account[] {
  const names = new Map<string, "oauth" | "api">();
  for (const k of Object.keys(shared)) {
    const m = k.match(NAMED);
    if (!m || !shared[k]) continue;
    if (m[2] === "TOKEN" && !m[3]) names.set(m[1], "oauth");
    else if (m[2] === "API_KEY" && !names.has(m[1])) names.set(m[1], "api");
  }
  return [...names].sort(([a], [b]) => a.localeCompare(b))
    .map(([n, auth]) => ({ cli: "claude", name: n.toLowerCase(), dir: "", default: true, auth, shared: n }));
}
/** The env a named account runs with, from the shared keys. */
export function namedEnv(a: Account, shared: Record<string, string> = cachedSecrets()): Record<string, string> {
  const v = (k: string) => sharedValue(shared, `CLAUDE_ACCOUNT_${a.shared}_${k}`);
  return a.auth === "api"
    ? { NOOP_CLAUDE_AUTH: "api", ANTHROPIC_API_KEY: v("API_KEY"), ANTHROPIC_BASE_URL: v("BASE_URL"), ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "" }
    : { NOOP_CLAUDE_AUTH: "oauth", CLAUDE_CODE_OAUTH_TOKEN: v("TOKEN"), ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_BASE_URL: "" };
}

function baseAccounts(cfg: Cfg, cli: string): Account[] {
  const list: Account[] = (cfg.accounts ?? []).filter((a: Account) => a.cli === cli)
    .map((a: Account) => ({ ...a, dir: (a.dir ?? join(HOME, `${a.cli}-${a.name}`)).replace(/^~/, homedir()) }));
  if (list.length) return list;
  const primary: Account = { cli, name: "default", dir: "", default: true };
  // An explicitly parked key is a fallback, never the subscription's replacement.
  const api = cli === "claude" ? claudeApiEnv() : {};
  if (api.ANTHROPIC_API_KEY || api.ANTHROPIC_AUTH_TOKEN) return [
    { ...primary, auth: "oauth" }, { ...primary, name: "api", auth: "api" },
  ];
  return [primary];
}

/** Claude API credentials, in order: the team's shared keys set once in Noop's Settings → Keys (every machine), then
 *  this machine's ~/.claude/settings.json, where underscore-prefixed entries are the owner's parked fallback.
 *  A shared key always comes with its own base URL (or none): a machine's gateway URL never pairs with a shared key. */
export const CLAUDE_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"] as const;
export function claudeApiEnv(dir = join(homedir(), ".claude"), shared: Record<string, string> = cachedSecrets()): Record<string, string> {
  const key = sharedValue(shared, "ANTHROPIC_API_KEY"), base = sharedValue(shared, "ANTHROPIC_BASE_URL");
  if (key) return Object.fromEntries([["ANTHROPIC_API_KEY", key], ...(base ? [["ANTHROPIC_BASE_URL", base]] : [])]);
  try {
    const env = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))?.env ?? {};
    return Object.fromEntries(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]
      .map((key) => [key, env[key] || env[`_${key}`]])
      .filter(([, value]) => typeof value === "string" && value.length));
  } catch { return {}; }
}

/** The subscription login: a `claude setup-token` token shared in Settings → Keys (one login, every machine),
 *  else the one this machine's assisted login saved. */
export function claudeOAuthToken(a: Account, shared: Record<string, string> = cachedSecrets()): string | undefined {
  return shared.CLAUDE_CODE_OAUTH_TOKEN || load().accounts[key(a)]?.token;
}

/** Override user-level API auth without rewriting settings or putting secrets in argv. */
export function claudeAuthArgs(env: Record<string, string | undefined>): string[] {
  return env.NOOP_CLAUDE_AUTH === "oauth" ? ["--settings", JSON.stringify({ apiKeyHelper: "", env: {
    ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_BASE_URL: "",
  } })] : [];
}

/** Claude Code can authenticate through an API gateway instead of an Anthropic OAuth login: the `env` block of
 *  settings.json (or the inherited environment) sets ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN. `claude
 *  setup-token` only performs the OAuth dance and cannot finish there, so an auth-shaped failure must not park
 *  the account behind a login link that can never complete. Returns what makes the account gateway-backed. */
export function gatewayAuth(dir: string, env: Record<string, string | undefined> = process.env): string | null {
  let fileEnv: Record<string, string> = {};
  try {
    const parsed = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))?.env;
    if (parsed && typeof parsed === "object") fileEnv = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  } catch {}
  const merged = { ...fileEnv, ...env };
  if (merged.ANTHROPIC_AUTH_TOKEN) return "auth-token";
  if (merged.ANTHROPIC_API_KEY) return "api-key";
  const base = merged.ANTHROPIC_BASE_URL;
  return base && !/^https?:\/\/api\.anthropic\.com(\/|$)/.test(base) ? "base-url" : null;
}

/** Codex can authenticate through a gateway too: `model_provider` in ~/.codex/config.toml names an entry of
 *  `[model_providers.*]` that carries a bearer token / env key / non-OpenAI base URL. `codex login --device-auth`
 *  only performs the ChatGPT OAuth dance and exits immediately against such a config, so it can never renew the
 *  key. Returns what makes the account gateway-backed. */
export function codexGatewayAuth(dir: string): string | null {
  let conf: { model_provider?: string; model_providers?: Record<string, Record<string, unknown>> };
  try { conf = Bun.TOML.parse(readFileSync(join(dir, "config.toml"), "utf8")) as typeof conf; } catch { return null; }
  const id = conf.model_provider;
  if (!id || id === "openai") return null;
  const p = conf.model_providers?.[id];
  if (!p) return null;
  if (p.experimental_bearer_token || p.env_key) return "api-key";
  const base = typeof p.base_url === "string" ? p.base_url : "";
  return base && !/^https?:\/\/api\.openai\.com(\/|$)/.test(base) ? "base-url" : null;
}

function usesGateway(a: Account): boolean {
  if (a.auth) return a.auth === "api";
  if (a.cli === "agy") return false;
  const dir = a.default ? join(homedir(), a.cli === "claude" ? ".claude" : ".codex") : a.dir;
  if (a.cli === "claude") return !!gatewayAuth(dir);
  if (a.cli === "codex") return !!codexGatewayAuth(dir);
  return false;
}

/** When the CLI's login was last written: a new login (another account) changes it. */
function credStamp(a: Account): number {
  if (a.cli === "agy") return 0; // agy's sign-in store is internal; its parking is a timed cooldown instead
  const dir = a.default ? join(homedir(), a.cli === "claude" ? ".claude" : ".codex") : a.dir;
  const f = join(dir, a.cli === "claude" ? ".credentials.json" : "auth.json");
  try { return statSync(f).mtimeMs; } catch {}
  // On macOS Claude Code keeps the default login in the Keychain, not .credentials.json: without this the stamp is
  // always 0, a stale needs_login never clears after the owner logs in again, and the fleet stays paused for good.
  if (a.cli === "claude" && a.default && process.platform === "darwin") return keychainStamp("Claude Code-credentials");
  return 0;
}

/** Modification time of a macOS Keychain generic password (no secret is read), 0 if missing. */
function keychainStamp(service: string): number {
  try {
    const r = Bun.spawnSync(["security", "find-generic-password", "-s", service], { stdout: "pipe", stderr: "pipe" });
    return r.exitCode === 0 ? parseKeychainMdat(r.stdout.toString()) : 0;
  } catch { return 0; }
}

/** `"mdat"<timedate>=0x… "20261126020914Z\000"` → epoch ms, 0 if absent. */
export function parseKeychainMdat(out: string): number {
  const m = out.match(/"mdat"<timedate>=\S*\s+"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
}

/** Which Settings → Keys credential an account runs with (a fingerprint, never the secret); "" for a machine's own login.
 *  When it changes (the owner added or replaced a shared token or key), an old login flag or limit no longer applies. */
export function sharedKeyId(a: Account, shared: Record<string, string> = cachedSecrets()): string {
  if (a.cli !== "claude") return "";
  const v = a.shared ? (a.auth === "api" ? sharedValue(shared, `CLAUDE_ACCOUNT_${a.shared}_API_KEY`) : shared[`CLAUDE_ACCOUNT_${a.shared}_TOKEN`])
    : a.auth === "api" ? sharedValue(shared, "ANTHROPIC_API_KEY") : shared.CLAUDE_CODE_OAUTH_TOKEN;
  return v ? Bun.hash(v).toString(36) : "";
}

export function usable(a: Account): boolean {
  const all = load();
  const s = all.accounts[key(a)] ?? {};
  if ((s.needs_login || s.cooldown_until) && (s.key ?? "") !== sharedKeyId(a)) {
    // A subscription parked for login before the owner shared a setup-token in Settings → Keys stayed parked for good:
    // the shared token never touches .credentials.json, and setup-token cannot replace it. Try the new credential now.
    all.accounts[key(a)] = { ...s, needs_login: false, cooldown_until: undefined, cred: undefined, told: undefined, login_fails: undefined, key: undefined };
    save(all);
    return true;
  }
  if (s.cooldown_until && !s.needs_login && s.last_error && /API Error: 50[234]\b/.test(s.last_error) && classify(s.last_error) === null) {
    // Older versions treated the gateway's vague retry hint as exhausted credits.
    all.accounts[key(a)] = { ...s, cooldown_until: undefined, told: undefined };
    save(all);
    return true;
  }
  if ((s.needs_login || s.cooldown_until) && s.cred !== undefined && credStamp(a) > s.cred) {
    // the owner logged in again (maybe another account): try it right away instead of waiting out the old limit
    all.accounts[key(a)] = { ...s, needs_login: false, cooldown_until: undefined, cred: undefined, told: undefined };
    save(all);
    return true;
  }
  if (s.needs_login) return false;
  return !s.cooldown_until || Date.parse(s.cooldown_until) < Date.now();
}

/** The command that signs a CLI in on a machine, for notices. */
export const loginHint = (cli: string) => (cli === "claude" ? "claude /login" : cli === "codex" ? "codex login" : cli === "agy" ? "agy" : `${cli} login`);

/** Pick an available (cli, account) honoring preference order. */
export function pickAccount(cfg: Cfg, clis: string[]): Account | null {
  for (const cli of clis) for (const a of accounts(cfg, cli)) if (usable(a)) return a;
  return null;
}

// agy falls back to Claude; Claude and Codex never fall over to agy, which runs only where the owner asked for it.
const OTHER_CLI: Record<string, string> = { claude: "codex", codex: "claude", agy: "claude" };

/** After `failed` hit a quota/login wall (or nothing in `wanted` is usable when failed is null):
 *  another usable account of the same CLI first, else the other CLI (codex <-> claude) when `crossOk` allows it. */
export function failoverAccount(cfg: Cfg, failed: Account | null, wanted: string[], installed: (cli: string) => boolean = (c) => !!Bun.which(c), crossOk: (cli: string) => boolean = () => true): Account | null {
  const same = failed ? [failed.cli] : wanted;
  const first = same.filter(installed);
  for (const cli of first) for (const a of accounts(cfg, cli)) if (usable(a) && !(failed && key(a) === key(failed))) return a;
  const others = [...new Set(same.map((c) => OTHER_CLI[c]).filter((c) => c && !first.includes(c) && installed(c) && crossOk(c)))];
  return pickAccount(cfg, others);
}

/** The account a task would start on here right now: a usable account of one of its own CLIs, else the failover
 *  its member policy allows. The picker asks this before claiming and processTask starts on it, so both follow one
 *  rule. Before they shared it the picker only checked that the CLI was installed: a Claude-only task with every
 *  Claude account cooling, on a host whose Codex was usable, was claimed, found unrunnable and put back on every
 *  tick — T-J0506 went inbox ↔ active over 4,100 times in an evening, ~95% of the Durable Object's rows written. */
export function taskAccount(cfg: Cfg, meta: Record<string, string>, installed: (cli: string) => boolean = (c) => !!Bun.which(c)): Account | null {
  const wanted = allowedClis(meta, cfg);
  return pickAccount(cfg, wanted.filter(installed)) ?? failoverAccount(cfg, null, wanted, installed, failoverAllowed(meta, cfg));
}

/** Runs `attempt` on the CLI's usable accounts in order, the first configured one when none is usable. An attempt that
 *  hit a quota or login wall parks that account (as a task's would) and the next one is tried; any other miss stops,
 *  since another account would fail the same way. Used by one-shot calls (the judge) that have no task to requeue. */
export async function onAccounts<T>(cfg: Cfg, cli: string, attempt: (a: Account) => Promise<{ result: T | null; output: string }>): Promise<T | null> {
  await sharedSecrets(cfg).catch(() => {}); // the shared setup-token decides the env; without it claude says "Not logged in"
  const list = accounts(cfg, cli);
  const tries = list.filter(usable);
  for (const a of tries.length ? tries : list.slice(0, 1)) {
    const { result, output } = await attempt(a);
    if (result !== null) return result;
    const kind = classify(output);
    if (!kind) break;
    await reportFailure(a, kind, output, cfg);
  }
  return null;
}

export function accountEnv(a: Account): Record<string, string> {
  if (a.shared) return namedEnv(a);
  const env: Record<string, string> = {};
  if (a.auth === "oauth") Object.assign(env, { NOOP_CLAUDE_AUTH: "oauth", ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_BASE_URL: "" });
  if (a.auth === "api") Object.assign(env, claudeApiEnv(a.default ? undefined : a.dir), { NOOP_CLAUDE_AUTH: "api", CLAUDE_CODE_OAUTH_TOKEN: "" });
  // setup-token is saved in Noop's account state, including the default account.
  if (a.cli === "claude" && a.auth !== "api") {
    const tok = claudeOAuthToken(a);
    if (tok) env.CLAUDE_CODE_OAUTH_TOKEN = tok;
  }
  if (a.default) return env;
  if (a.cli === "agy") return { ...env, AGY_ACCOUNT: a.name }; // one of agy's signed-in accounts, by name
  mkdirSync(a.dir, { recursive: true });
  if (a.cli === "claude") {
    env.CLAUDE_CONFIG_DIR = a.dir;
  }
  if (a.cli === "codex") env.CODEX_HOME = a.dir;
  return env;
}

// ------------------------------------------------------------------ failure classification
// "try again at/in <time>" is a quota reset hint. A vague "try again in a moment" is what a gateway 5xx says
// ("a server-side issue, usually temporary"): counting it as quota put the account on a one-hour cooldown
// and moved all its work to the other CLI over a blip.
const QUOTA = /usage limit|rate[ -]?limit|limit reached|quota|credit balance is too low|no credits remaining|insufficient credits|purchase more credits|out of credits|\b402\b|add credits to continue|payment is past due|too many requests|\b429\b|overloaded|hit your .*limit|try again (at|in)(?! (?:a|a few|some) (?:moments?|bit|while|seconds?|minutes?)\b)/i;
// "login reached its time limit" is Claude Code's wording for a subscription login that expired and cannot be renewed.
// Unrecognised, it is not an auth failure: the account is never parked and chat never fails over to the next account.
const AUTH = /not logged in|please run \/login|invalid api key|authentication[_ ]error|\b401\b|oauth (token|session) (has )?expired|login reached its time limit|login required|unauthorized|codex login|no valid authentication found|please sign in|matches no signed-in account/i;

export type Failure = "quota" | "auth" | null;

/** The model API's edge refusing this machine's egress IP: a VPN, proxy or hosting network, or an unsupported
 *  region. It is not an account problem — "signing in again won't change this" — so it must never park the
 *  account behind a login link, and the medic cannot repair it either: only the owner's network can. */
const NETWORK = /blocked before it reached [^.\n]*API|network this request came from isn't allowed|supported-countries|not eligible for Antigravity|not currently available in your location|a web page, not an API reply[^\n]*?(?:Unable to load site|using a VPN)|Unable to load site[^\n]*?using a VPN/i;

export function networkBlocked(output: string): boolean {
  return NETWORK.test(output.slice(-4000));
}

export function classify(output: string): Failure {
  const tail = output.slice(-4000);
  if (NETWORK.test(tail)) return null; // the same network carries every account: no login, cooldown or failover helps
  if (AUTH.test(tail)) return "auth";
  if (QUOTA.test(tail)) return "quota";
  return null;
}

/** Try to read the reset time from messages like "resets at 3pm", "resets 7:20pm", "try again in 2h 13m". */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export function resetTime(output: string, now = new Date()): Date {
  return statedReset(output, now) ?? new Date(now.getTime() + 60 * 60_000);
}

/** The reset time the message itself names; null when it names none (the caller then guesses 1h). */
export function statedReset(output: string, now = new Date()): Date | null {
  // only the end of a run is its failure message: earlier log lines ("passed in 812ms") are not reset hints
  const text = output.slice(-4000);
  // Claude names its zone: "resets 7:20pm (Asia/Singapore)". Read the clock in that zone, not this machine's,
  // so a host on another zone does not park the account hours too long or too short.
  const zone = text.match(/\(([A-Za-z]+\/[A-Za-z_+\-\/]+)\)/)?.[1];
  let shift = 0, wall = now;
  if (zone) try { wall = new Date(now.toLocaleString("en-US", { timeZone: zone })); wall.setMilliseconds(now.getMilliseconds()); shift = now.getTime() - wall.getTime(); } catch { wall = now; }
  const back = (d: Date) => new Date(d.getTime() + shift);
  // A weekly limit names a date: "resets Dec 1, 4pm (Asia/Singapore)". Without this the account got a 1h cooldown
  // and every hour another run was spent finding out the subscription was still out.
  // Codex names the date and year on this machine's clock: "try again at Dec 10th, 2026 3:38 PM". Unparsed, a Codex
  // out for two days was retried, and the owner told it was "back in an hour", after every task.
  const day = text.match(/(?:resets?|again\s+at)\s+(?:on\s+)?([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  const mon = day ? MONTHS.indexOf(day[1].toLowerCase()) : -1;
  if (day && mon >= 0) {
    const h = day[6] ? +day[4] % 12 + (day[6].toLowerCase() === "pm" ? 12 : 0) : +day[4];
    const d = new Date(wall); d.setFullYear(day[3] ? +day[3] : wall.getFullYear(), mon, +day[2]); d.setHours(h, +(day[5] ?? 0) + 2, 0, 0);
    if (!day[3] && d.getTime() < wall.getTime() - 86_400_000) d.setFullYear(d.getFullYear() + 1);
    if (d > wall) return back(d);
  }
  // The API gateway's daily budget: "今日 Claude 模型的用量已达上限 $600（分组 vip），明天 0 点恢复". Unparsed it fell to a 1h
  // cooldown, so every machine spent another run on a key that stays refused until midnight (T-13928).
  const cn = text.match(/(今天|明天)\s*(\d{1,2})\s*[点時时](?:\s*(\d{1,2})\s*分)?\s*恢复/);
  if (cn) {
    const d = new Date(now); d.setHours(+cn[2], +(cn[3] ?? 0) + 2, 0, 0);
    if (cn[1] === "明天") d.setDate(d.getDate() + 1);
    if (d > now) return d;
  }
  // Claude's 5-hour limit says "resets 7:20pm (Asia/Singapore)" with no "at": unparsed it fell to a 1h cooldown,
  // so Settings showed "back at 16:35" for a subscription that stayed out until 19:20 (T-14132). Without am/pm
  // the hour must carry minutes ("resets 19:20"), so a bare number elsewhere is not read as a time.
  const at = text.match(/(?:resets?|again)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    ?? text.match(/(?:resets?|again)\s+at\s+(\d{1,2})(?::(\d{2}))?()/i)
    ?? text.match(/(?:resets?|again)\s+(\d{1,2}):(\d{2})()/i);
  if (at) {
    const h = at[3] ? +at[1] % 12 + (at[3].toLowerCase() === "pm" ? 12 : 0) : +at[1];
    const d = new Date(wall); d.setHours(h, +(at[2] ?? 0) + 2, 0, 0);
    // a time just gone (a late report, clock skew) is now, not tomorrow
    if (d < wall) d.setTime(wall.getTime() - d.getTime() < 30 * 60_000 ? wall.getTime() + 2 * 60_000 : d.getTime() + 86_400_000);
    return back(d);
  }
  const m = text.match(/\bin\s+(?=\d)(?:(\d+)\s*h(?:ours?)?(?![a-z]))?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?(?![a-z]))?/i);
  if (m && (m[1] || m[2])) return new Date(now.getTime() + ((+m[1] || 0) * 60 + (+m[2] || 0) + 2) * 60_000);
  return null;
}

/** Keep concurrent failures in the same cooldown episode so they share one notification; a later failure that
 *  names a reset well past the current one (the first only got the 1h guess) moves the cooldown to it. */
export function quotaCooldownUntil(current: string | undefined, output: string): string {
  const now = new Date();
  if (!current || Date.parse(current) <= now.getTime()) return resetTime(output, now).toISOString();
  const stated = statedReset(output, now);
  return stated && stated.getTime() - Date.parse(current) > 5 * 60_000 ? stated.toISOString() : current;
}

export async function reportFailure(a: Account, kind: Failure, output: string, cfg: Cfg) {
  if (!kind) return;
  const s = load();
  const st = (s.accounts[key(a)] ??= {});
  const host = hostName(cfg);
  st.last_error = output.slice(-300);
  st.cred = credStamp(a);
  st.key = sharedKeyId(a);
  const gateway = kind === "auth" && usesGateway(a);
  const agy = kind === "auth" && a.cli === "agy";
  // A shared setup-token outranks anything a login on this machine saves: only replacing it in Settings → Keys helps.
  const sharedToken = kind === "auth" && !gateway && !!st.key;
  if (kind === "quota") {
    st.cooldown_until = quotaCooldownUntil(st.cooldown_until, output);
    journal(host, `${key(a)} hit usage limit → cooldown until ${hm(st.cooldown_until)}`);
    if (st.told !== st.cooldown_until) {
      st.told = st.cooldown_until;
      const same = accounts(cfg, a.cli).filter((other) => key(other) !== key(a) && usable(other)).map((other) => `${other.cli}/${other.name}`);
      const others = [...same, ...(cfg.clis?.preference ?? ["claude", "codex"]).filter((c: string) => c !== a.cli && Bun.which(c) && accounts(cfg, c).some(usable))];
      const until = new Date(st.cooldown_until), loc = L("en-US", "zh-CN");
      // a reset on another day (a weekly wall) names that day, or "back around 15:40" reads as today
      const day = until.toDateString() === new Date().toDateString() ? "" : `${until.toLocaleDateString(loc, { month: "short", day: "numeric" })} `;
      const at = day + until.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
      void notify([L(`${cliName(a.cli)} (${host}) is out of quota, back around ${at}.`, `${cliName(a.cli)}（${host}）额度用完了，约 ${at} 恢复。`),
        others.length ? L(`Until then tasks go to ${others.join(", ")}.`, `这期间任务先交给 ${others.join("、")} 做。`) : L("No AI is available until then, tasks will queue.", "这期间没有可用的 AI，任务会排队等着。"),
        L(`To recover now: run ${loginHint(a.cli)} on this machine to switch account; it is picked up automatically.`, `想马上恢复：在这台机器上运行 ${loginHint(a.cli)} 换个账号，登录后会自动接着用，不用等。`)].join("\n"),
        cfg, { kind: "notice" });
    }
  } else if (agy) {
    // No headless login exists: retry in an hour (the owner may sign in meanwhile) and say how, once a day.
    st.needs_login = false;
    st.cooldown_until = new Date(Date.now() + 60 * 60_000).toISOString();
    const day = new Date().toISOString().slice(0, 10);
    if (st.told !== `agy:${day}`) {
      st.told = `agy:${day}`;
      journal(host, `🔑 ${key(a)} is not signed in → cooldown 1h`);
      void notify(L(`Antigravity (${host}) is not signed in${a.default ? "" : ` as "${a.name}"`}. Run \`agy\` on that machine once and sign in; tasks retry within an hour.`,
        `Antigravity（${host}）${a.default ? "" : `的账号「${a.name}」`}没有登录。请在那台机器上运行一次 \`agy\` 完成登录，任务会在一小时内重试。`), cfg, { kind: "notice" });
    }
  } else if (gateway) {
    // Gateway/API-key auth has no OAuth login to refresh. Retrying `claude setup-token` / `codex login --device-auth`
    // against a gateway 401s or exits at once, which used to mail a dead login link every 30 minutes while parking
    // the account forever (L-0288…L-0310 for claude, L-0019…L-0073 for a codex gateway).
    st.needs_login = false;
    st.cooldown_until = new Date(Date.now() + 60 * 60_000).toISOString();
    const day = new Date().toISOString().slice(0, 10);
    if (st.told !== `gateway:${day}`) {
      st.told = `gateway:${day}`;
      journal(host, `${key(a)} gateway auth failed → cooldown 1h (no OAuth login for gateway accounts)`);
      const other = cliName(OTHER_CLI[a.cli] ?? "claude");
      const where = a.cli === "claude" ? "~/.claude/settings.json (ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN)" : "~/.codex/config.toml ([model_providers.*]: experimental_bearer_token / env_key / base_url)";
      void notify([L(`${cliName(a.cli)} (${host}) authenticates through an API gateway and the gateway rejected the token. Tasks go to ${other} for now. No login link will be sent: replace the token in ${where}.`,
        `${cliName(a.cli)}（${host}）使用 API 网关鉴权，网关拒绝了令牌，任务暂时交给 ${other}。这里不适用 OAuth 登录，不会再发登录链接；请更换 ${where} 里的令牌。`)].join("\n"), cfg, { kind: "notice" });
    }
  } else if (sharedToken) {
    st.needs_login = true;
    const day = new Date().toISOString().slice(0, 10);
    if (st.told !== `shared:${day}`) {
      st.told = `shared:${day}`;
      journal(host, `🔑 ${key(a)} shared token rejected → parked until it is replaced in Settings → Keys`);
      void notify(L(`Claude (${host}) was refused with the subscription token shared in Settings → Keys. Tasks go to the other accounts for now. Replace the token in Settings → Keys (claude setup-token); every machine picks it up at once.`,
        `Claude（${host}）用「设置 → 密钥」里共享的订阅令牌被拒绝，任务暂时交给其他账户。请在「设置 → 密钥」换一个令牌（用 claude setup-token 生成），各机器会立刻改用新令牌。`), cfg, { kind: "notice" });
    }
  } else {
    if (!st.needs_login) {
      st.login_tried = undefined;
      st.login_fails = undefined;
    }
    st.needs_login = true;
    journal(host, `🔑 ${key(a)} needs login`);
  }
  save(s);
  if (kind === "auth" && !gateway && !sharedToken && !agy && loginRetryDue(st)) await startLogin(a, cfg);
  await alertIfAllExhausted(cfg);
}

/** The model API refused this machine's network. Retrying is worth it (a proxy picks a different exit next
 *  time) but nothing on this machine can fix it, so tell the owner at most once every 6 hours instead of
 *  waking the medic on every run. */
export async function reportNetworkBlock(cfg: Cfg, host: string) {
  const s = load();
  const last = s.alerted?.network ? Date.parse(s.alerted.network) : 0;
  if (Date.now() - last < 6 * 3600_000) return;
  (s.alerted ??= {}).network = new Date().toISOString();
  save(s);
  journal(host, `🌐 the model API refused this machine's network (VPN / proxy / unsupported region); runs keep retrying`);
  await notify(L(`${host} cannot reach the model API: it refuses this machine's network (a VPN, proxy, or an unsupported region). Signing in again does not help — check the VPN or proxy on that machine and pick an exit in a supported country.`,
    `${host} 连不上模型 API：对方拒绝了这台机器的网络（VPN、代理或不支持的地区）。重新登录没用——请检查那台机器上的 VPN/代理，换一个受支持地区的节点。`), cfg, { kind: "notice" });
}

async function alertIfAllExhausted(cfg: Cfg) {
  const clis: string[] = cfg.clis?.preference ?? ["claude", "codex"];
  const installed = clis.filter((c) => Bun.which(c));
  if (pickAccount(cfg, installed)) return;
  // every account switched off is the owner's own pause, not an outage to report
  const on = installed.flatMap((c) => accounts(cfg, c));
  if (!on.length) return;
  const s = load();
  const last = s.alerted?.all ? Date.parse(s.alerted.all) : 0;
  if (Date.now() - last < 3 * 3600_000) return;
  (s.alerted ??= {}).all = new Date().toISOString();
  save(s);
  const lines = on.map((a) => {
    const st = load().accounts[key(a)] ?? {};
    return L(`• ${key(a)}: ${st.needs_login ? "needs login" : st.cooldown_until ? `out of quota, back around ${new Date(st.cooldown_until).toLocaleTimeString()}` : "?"}`, `• ${key(a)}：${st.needs_login ? "需要登录" : st.cooldown_until ? `额度用尽，约 ${new Date(st.cooldown_until).toLocaleTimeString()} 恢复` : "?"}`);
  });
  await notify([L(`All AI accounts on ${hostName(cfg)} are unavailable, the fleet is paused:`, `${hostName(cfg)} 上所有 AI 账户都不可用，fleet 暂停中：`), ...lines,
    L(`Options: reply with a login code to finish a pending login, or add an account under [[accounts]] in config.local.toml.`, `可以：回复登录码完成待登录账户，或在 config.local.toml 的 [[accounts]] 加一个账户。`)].join("\n"), cfg);
}

// ------------------------------------------------------------------ remote-assisted login
type Pending = { id: string; account: string; proc: ReturnType<typeof Bun.spawn>; started: number };
const pending = new Map<string, Pending>();

function loginCommand(a: Account): { cmd: string[]; needsCode: boolean } {
  if (a.cli === "codex") return { cmd: ["codex", "login", "--device-auth"], needsCode: false };
  // claude setup-token prints an OAuth URL, waits for the pasted code, then prints a long-lived token
  return { cmd: ["claude", "setup-token"], needsCode: true };
}

/** How to run a login command so it can print its link without a monitor.
 * - codex `login --device-auth` prints plain text: run it as is. Wrapping it in BSD `script` on macOS broke it,
 *   because Bun's stdin pipe is a socket and `script` exits 1 with "tcgetattr/ioctl: Operation not supported on socket".
 * - claude `setup-token` is a TUI that prints nothing without a terminal: give it a real pseudo-terminal
 *   (Bun's `terminal` spawn option) on macOS, `script` on Linux, the bare command elsewhere. */
export function loginSpawn(cli: string, cmd: string[], platform: string = process.platform, hasScript = !!Bun.which("script")): { argv: string[]; pty: boolean } {
  if (cli === "codex") return { argv: cmd, pty: false };
  if (platform === "linux" && hasScript) return { argv: ["script", "-qfec", cmd.map((c) => `'${c}'`).join(" "), "/dev/null"], pty: false };
  if (platform === "darwin") return { argv: cmd, pty: true };
  return { argv: cmd, pty: false };
}

export async function startLogin(a: Account, cfg: Cfg) {
  const k = key(a);
  if ([...pending.values()].some((p) => p.account === k)) return;
  const s = load();
  const id = `L-${String(++s.seq).padStart(4, "0")}`;
  s.accounts[k] = { ...(s.accounts[k] ?? {}), login_id: id, login_tried: Date.now() };
  save(s);
  const { cmd, needsCode } = loginCommand(a);
  const { argv, pty } = loginSpawn(a.cli, [...cmd, ...claudeAuthArgs(accountEnv(a))]);
  const env = { ...process.env, ...accountEnv(a), BROWSER: "/bin/false", TERM: "xterm-256color", COLUMNS: "500" };
  const dec = new TextDecoder();
  const proc = pty
    ? Bun.spawn(argv, { env, terminal: { cols: 500, rows: 50, data: (_t, d) => void onData(dec.decode(d, { stream: true })) } })
    : Bun.spawn(argv, { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  pending.set(id, { id, account: k, proc, started: Date.now() });
  let buf = "";
  let sent = false;
  const host = hostName(cfg);
  const strip = (t: string) => t.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07/g, "");
  const onData = async (chunk: string) => {
    buf += strip(chunk);
    const url = buf.match(/https:\/\/\S+/)?.[0];
    const code = buf.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/)?.[1]; // device code (codex)
    if (url && !sent && (needsCode || code || buf.length > 2000 || /enter|code/i.test(buf))) {
      sent = true;
      await notify([
        L(`🔑 *${id}* · the ${a.cli} account "${a.name}" on ${host} needs to log in again`, `🔑 *${id}* · ${host} 上的 ${a.cli} 账户「${a.name}」需要重新登录`),
        L(`1. Open: ${url}`, `1. 打开：${url}`),
        code ? L(`2. Enter the device code: \`${code}\` (takes effect automatically, no reply needed)`, `2. 输入设备码：\`${code}\`（完成后会自动生效，无需回复）`) : L(`2. After logging in, reply with the code the page gives you: \`${id} <code>\``, `2. 登录后把页面给出的授权码回复：\`${id} <code>\``),
      ].join("\n"), cfg);
      journal(host, `🔑 ${id} login link sent for ${k}`);
    }
    const token = buf.match(/\b(sk-ant-oat[\w-]+)/)?.[1];
    if (token) { const st = load(); st.accounts[k] = { ...st.accounts[k], token }; save(st); }
  };
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const dec = new TextDecoder();
    for await (const c of stream) await onData(dec.decode(c));
  };
  if (!pty) void Promise.all([pump(proc.stdout as ReadableStream), pump(proc.stderr as ReadableStream)]);
  proc.exited.then(async (code) => {
    const started = pending.get(id)?.started; // this attempt's own start, kept across a mid-flight backoff reset
    pending.delete(id);
    const st = load();
    const ok = code === 0;
    const fails = nextLoginFails(st.accounts[k]?.login_fails ?? 0, ok);
    const prev = st.accounts[k] ?? {};
    st.accounts[k] = { ...prev, needs_login: !ok, login_id: undefined, cooldown_until: undefined, login_fails: fails || undefined };
    // A reportFailure while this login was pending resets login_tried, and startLogin's pending guard then records
    // nothing: a failed attempt must still re-arm the backoff from when it began, or the next retry skips it.
    if (!ok) st.accounts[k].login_tried = started ?? prev.login_tried ?? Date.now();
    save(st);
    const next = fails ? ` → next try in ${Math.round(loginBackoffMs(fails) / 60_000)}m` : "";
    journal(host, ok ? `${k} logged in (${id})` : `${k} login ${id} failed (exit ${code})${next}`);
    // The owner can act on a sent link or the first silent failure; repeating the same silent failure is noise.
    if (ok || sent || fails === 1)
      await notify(ok ? L(`${k} logged in, the fleet continues`, `${k} 登录成功，fleet 继续运转`) : sent ? L(`${id} login did not finish (exit ${code}), a new link will follow`, `${id} 登录未完成（exit ${code}），稍后会再发新链接`) : L(`${id} login for ${k} exited (code ${code}) without printing a link; retrying with backoff, run \`${a.cli} login\` on ${host} to fix it now`, `${id}：${k} 的登录命令没打出链接就退出了（exit ${code}），之后会逐步拉长重试间隔；可在 ${host} 上手动执行 \`${a.cli} login\` 立即修复`), cfg);
  });
  setTimeout(() => { if (pending.has(id)) proc.kill(); }, 30 * 60_000); // link expiry
}

export const pendingLoginIds = () => new Set(pending.keys());

export function submitLoginCode(id: string, code: string): boolean {
  const p = pending.get(id);
  if (!p) return false;
  if (p.proc.terminal) { p.proc.terminal.write(code.trim() + "\r"); return true; }
  const stdin = p.proc.stdin as import("bun").FileSink;
  stdin.write(code.trim() + "\r");
  stdin.flush();
  return true;
}

/** Consecutive logins that did not finish. Both kinds back off: a command that dies before printing a link
 * (L-0001…L-0019 overnight), and a link that expires unanswered — once the link could be sent, a fresh one every
 * 30 minutes meant two owner notifications per half hour while nobody was at the machine (L-0009…L-0022 overnight). */
export function nextLoginFails(prev: number, ok: boolean): number {
  return ok ? 0 : prev + 1;
}

/** Retry delay after `fails` consecutive logins that did not finish: 30m, 1h, 2h … capped at 12h. */
export function loginBackoffMs(fails: number): number {
  return Math.min(30 * 60_000 * 2 ** Math.max(0, fails - 1), 12 * 3600_000);
}

function loginRetryDue(st: AState): boolean {
  // startLogin persists the attempt before spawning, so the schedule survives daemon restarts.
  return st.login_tried === undefined || Date.now() - st.login_tried >= loginBackoffMs(st.login_fails ?? 0);
}

/** Periodically retry logins for accounts still flagged (e.g. after an expired link). */
export async function retryLogins(cfg: Cfg) {
  const s = load();
  for (const cli of ["claude", "codex"]) for (const a of accounts(cfg, cli)) { // agy has no headless login to retry
    const st = s.accounts[key(a)];
    if (!st?.needs_login || pending.size || !Bun.which(cli)) continue;
    if (sharedKeyId(a)) continue; // a shared token is replaced in Settings → Keys, a login here cannot

    if (usesGateway(a)) {
      // A gateway account signs in with its gateway token; setup-token can never finish. Clear a stale flag
      // (left by an older build) and let the next task try instead of sending another dead link.
      const cur = load();
      cur.accounts[key(a)] = { ...st, needs_login: false, told: undefined };
      save(cur);
      journal(hostName(cfg), `${key(a)} is gateway-authenticated; cleared the stale login flag instead of sending an OAuth link`);
      continue;
    }
    if (loginRetryDue(st)) await startLogin(a, cfg);
  }
}

/** Who an account signs in as, without any secret: the subscription's email, or the API host it calls. */
export function accountIdentity(a: Account, shared: Record<string, string> = cachedSecrets()): string | undefined {
  const dir = a.default ? homedir() : a.dir;
  if (a.shared) {
    const base = sharedValue(shared, `CLAUDE_ACCOUNT_${a.shared}_BASE_URL`);
    return a.auth === "api" ? (base ? (() => { try { return new URL(base).host; } catch { return base; } })() : "api.anthropic.com") : L("Subscription token", "订阅令牌");
  }
  if (a.cli === "claude" && a.auth === "api") {
    const env = claudeApiEnv(a.default ? undefined : a.dir, shared);
    const base = env.ANTHROPIC_BASE_URL;
    const where = base ? (() => { try { return new URL(base).host; } catch { return base; } })() : "api.anthropic.com";
    return where;
  }
  if (a.cli === "claude") {
    if (shared.CLAUDE_CODE_OAUTH_TOKEN) return L("Subscription token", "订阅令牌");
    try {
      const j = JSON.parse(readFileSync(join(a.default ? dir : a.dir, ".claude.json"), "utf8"));
      return j?.oauthAccount?.emailAddress || undefined;
    } catch { return undefined; }
  }
  if (a.cli === "agy") return a.default ? undefined : a.name;
  if (a.cli === "codex") {
    try {
      const tok = JSON.parse(readFileSync(join(a.default ? join(dir, ".codex") : a.dir, "auth.json"), "utf8"))?.tokens?.id_token;
      const claims = tok ? JSON.parse(Buffer.from(String(tok).split(".")[1], "base64url").toString()) : null;
      return claims?.email || undefined;
    } catch { return undefined; }
  }
  return undefined;
}

export type AccountInfo = { cli: string; name: string; label?: string; priority?: number; auth: "oauth" | "api"; mode: AuthMode; identity?: string; active?: boolean;
  state: "ok" | "cooldown" | "login" | "off"; until?: string; model?: string };

/** Structured account states for this machine (its heartbeat → the app's machine page): every account, which
 *  mode the owner pinned, and which one the next run uses. */
export function accountsInfo(cfg: Cfg): AccountInfo[] {
  const s = load();
  const modes = authModes();
  return AGENT_CLIS.filter((c) => Bun.which(c)).flatMap((c) => {
    const mode = authMode(cfg, c, modes);
    const using = accounts(cfg, c).find(usable);
    return allAccounts(cfg, c).map((a): AccountInfo => {
      const st = s.accounts[key(a)] ?? {};
      const cool = !!st.cooldown_until && Date.parse(st.cooldown_until) > Date.now();
      const pref = accountPrefs(cfg)[prefKey(a)];
      return { cli: a.cli, name: a.name, label: pref?.label || undefined, priority: pref?.priority, auth: a.auth ?? (usesGateway(a) ? "api" : "oauth"), mode, identity: accountIdentity(a),
        active: !!using && key(using) === key(a), state: !enabled(a, cfg) ? "off" : st.needs_login ? "login" : cool ? "cooldown" : "ok", until: cool ? st.cooldown_until : undefined };
    });
  });
}

/** The owner's manual switch from the machine page: clear the chosen account's cooldown so it is tried at once. */
export function clearCooldown(cfg: Cfg, cli: string, mode: AuthMode) {
  const s = load();
  for (const a of applyMode(allAccounts(cfg, cli), mode)) {
    const st = s.accounts[key(a)];
    if (st?.cooldown_until && mode !== "auto") s.accounts[key(a)] = { ...st, cooldown_until: undefined, told: undefined };
  }
  save(s);
}

export function accountsStatus(cfg: Cfg): string[] {
  const s = load();
  return AGENT_CLIS.filter((c) => Bun.which(c)).flatMap((c) => allAccounts(cfg, c)).map((a) => {
    const st = s.accounts[key(a)] ?? {};
    const state = !enabled(a, cfg) ? "off" : st.needs_login ? "needs login" : st.cooldown_until && Date.parse(st.cooldown_until) > Date.now()
      ? `cooldown → ${new Date(st.cooldown_until).toLocaleTimeString()}` : "ok";
    return `${key(a).padEnd(20)} ${state}`;
  });
}

setBeatAccounts(accountsInfo);
