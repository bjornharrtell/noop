//! `noop security`: a deterministic, read-only check of this Noop server and this machine's Noop setup, ported from the
//! TypeScript `security.ts`. The weekly built-in routine `security-check` runs it first and then looks at the rest of
//! the computer.

use crate::Ctx;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Level {
    Ok,
    Warn,
    Bad,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Finding {
    pub level: Level,
    /// `Server` or `This machine`.
    pub area: &'static str,
    pub text: String,
}

fn owners(ctx: &Ctx) -> Vec<String> {
    std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse::<toml::Value>().ok())
        .and_then(|d| d.get("email")?.get("to")?.as_str().map(String::from))
        .unwrap_or_default()
        .split(',')
        .map(|e| e.trim().to_lowercase())
        .filter(|e| !e.is_empty())
        .collect()
}

/// Secret settings found in the shared config.toml, which sync uploads to the server and every machine.
pub fn shared_secrets(config: &str) -> Vec<String> {
    let Ok(d) = config.parse::<toml::Value>() else { return Vec::new() };
    [("email", "pass"), ("server", "token"), ("notify", "slack_bot_token"), ("notify", "discord_bot_token")]
        .iter()
        .filter(|(s, k)| d.get(s).and_then(|t| t.get(k)).and_then(|v| v.as_str()).is_some_and(|v| !v.trim().is_empty()))
        .map(|(s, k)| format!("[{s}] {k}"))
        .collect()
}

/// `YYYY-MM-DD` (UTC) of a time in milliseconds.
fn day(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// The findings, server first.
pub async fn report(ctx: &Ctx) -> Vec<Finding> {
    let mut out = Vec::new();
    let mut add = |level, area, text: String| out.push(Finding { level, area, text });
    const S: &str = "Server";
    const M: &str = "This machine";

    match ctx.call("GET", "/api/host/2fa", None).await {
        Err(e) => add(Level::Bad, S, format!("Cannot reach {}: {e}", ctx.url)),
        Ok((401, _)) => add(Level::Bad, S, "The server rejected the machine key (401): this machine's token does not match HUB_TOKEN".into()),
        Ok((403, b)) if b.get("error").and_then(|e| e.as_str()) == Some("ip_blocked") => add(
            Level::Bad,
            S,
            format!("This machine's public IP is blocked by the allow-list: {}", b.get("ip").and_then(|v| v.as_str()).unwrap_or("?")),
        ),
        Ok((code, _)) if code != 200 => add(Level::Bad, S, format!("Checking 2FA failed: HTTP {code}")),
        Ok((_, d)) => {
            let bound = d.get("bound").and_then(|v| v.as_bool()).unwrap_or(false);
            if bound {
                add(Level::Ok, S, format!("2FA is bound ({})", day(d.get("since").and_then(|v| v.as_i64()).unwrap_or(0))));
            } else {
                add(Level::Bad, S, "2FA is not bound: nobody can sign in. On the server run: sudo -u noop noop-server 2fa-setup".into());
            }
            match d.get("allow_ips").and_then(|v| v.as_i64()) {
                Some(n) => add(Level::Ok, S, format!("IP allow-list active: {n} entries")),
                None => add(Level::Warn, S, "No IP allow-list: any network can reach the sign-in page".into()),
            }
            let rows = |table: &'static str| async move {
                match ctx.call("GET", &format!("/api/host/export?table={table}&after=0&limit=200"), None).await {
                    Ok((200, b)) => b.get("rows").and_then(|r| r.as_array()).cloned(),
                    _ => None,
                }
            };
            if let Some(sessions) = rows("sessions").await {
                let known = owners(ctx);
                let email = |s: &serde_json::Value| s.get("email").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                let strangers = sessions.iter().filter(|s| !known.is_empty() && !known.contains(&email(s))).count();
                let lines: Vec<String> = sessions
                    .iter()
                    .map(|s| {
                        let ua: String = s.get("ua").and_then(|v| v.as_str()).unwrap_or("").chars().take(40).collect();
                        format!("{} · {ua} · last {}", email(s), day(s.get("last_seen").and_then(|v| v.as_i64()).unwrap_or(0)))
                    })
                    .collect();
                let level = if strangers > 0 { Level::Bad } else if sessions.len() > 6 { Level::Warn } else { Level::Ok };
                let mut text = format!("{} sign-in session(s)", sessions.len());
                if strangers > 0 {
                    text.push_str(&format!(", {strangers} not from an owner email"));
                }
                if sessions.len() > 6 {
                    text.push_str(" (a lot; if you do not recognise them, sign them all out from Settings)");
                }
                if !lines.is_empty() {
                    text.push_str(&format!(":\n    {}", lines.join("\n    ")));
                }
                add(level, S, text);
            }
            if let Some(kv) = rows("kv").await {
                let fails = kv.iter().find(|r| r.get("k").and_then(|v| v.as_str()) == Some("auth_fails"));
                let parsed = fails
                    .and_then(|r| r.get("v").and_then(|v| v.as_str()))
                    .and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok());
                if let Some(f) = parsed {
                    let n = f.get("n").and_then(|v| v.as_i64()).unwrap_or(0);
                    // the server counts failures per UTC day
                    if f.get("day").and_then(|v| v.as_str()) == Some(&day(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0))) && n > 0 {
                        add(if n >= 10 { Level::Warn } else { Level::Ok }, S, format!("{n} failed verification(s) today (locks at 20)"));
                    }
                }
            }
        }
    }

    if ctx.token.len() < 32 {
        add(Level::Bad, M, "The machine key is too short (< 32 characters)".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let shared = shared_secrets(&std::fs::read_to_string(ctx.mirror().join("config.toml")).unwrap_or_default());
        if !shared.is_empty() {
            add(Level::Warn, M, format!("The shared config.toml (synced to the server and every machine) holds secrets: {}. Move them to config.local.toml (never synced) and change them", shared.join(", ")));
        }
        for f in [ctx.config_path(), ctx.mirror().join("config.local.toml")] {
            let Ok(m) = std::fs::metadata(&f) else { continue };
            let mode = m.permissions().mode() & 0o777;
            if mode & 0o077 != 0 {
                add(Level::Bad, M, format!("{} has mode {mode:o}, readable by other users: chmod 600 {}", f.display(), f.display()));
            } else {
                add(Level::Ok, M, format!("{} is private ({mode:o})", f.display()));
            }
        }
    }
    out
}

pub fn format(host: &str, items: &[Finding]) -> String {
    let bad = items.iter().filter(|i| i.level == Level::Bad).count();
    let warn = items.iter().filter(|i| i.level == Level::Warn).count();
    let mut head = format!("Noop security check · {host} · {}", if bad > 0 { format!("{bad} high-risk") } else { "no high-risk".into() });
    if warn > 0 {
        head.push_str(&format!(", {warn} warning(s)"));
    }
    let mut lines = vec![head];
    for area in ["Server", "This machine"] {
        let xs: Vec<&Finding> = items.iter().filter(|i| i.area == area).collect();
        if xs.is_empty() {
            continue;
        }
        lines.push(format!("\n[{area}]"));
        for i in xs {
            let icon = match i.level {
                Level::Ok => "✓",
                Level::Warn => "⚠",
                Level::Bad => "✗",
            };
            lines.push(format!("  {icon} {}", i.text));
        }
    }
    lines.join("\n")
}

/// The built-in weekly routine's prompt: the deterministic check, then the rest of the computer, read-only.
pub const ROUTINE_PROMPT: &str = "Weekly security check of THIS computer and of the Noop deployment. Read-only: observe and report, change nothing.
1. Run `noop security` and include its output as is (server: 2FA, sessions, allow-list, failed sign-ins; this machine's Noop files).
2. Check this computer with read-only commands that fit its OS (skip what doesn't apply, never use sudo or anything that prompts):
   - OS and package updates pending (security ones first); last reboot if a kernel update is waiting
   - firewall on; listening sockets reachable beyond localhost (ss -ltnp) and what owns them
   - SSH server: running? PasswordAuthentication / PermitRootLogin; ~/.ssh keys and authorized_keys permissions
   - disk encryption, screen lock / auto-login on a laptop
   - recent logins (last) from unexpected places; new systemd user units or cron jobs
   - secrets readable by others: ~/.noop, ~/.copilot, ~/.config/gh, ~/.aws, .env files in ~/work (permissions only, never print contents)
3. Write the full report to reports/security/<YYYY-MM-DD>-<host>.md: a verdict line, then findings by risk (high / medium / low), each with the evidence and the exact fix command.
4. Your answer is the result the owner reads: one verdict line (e.g. \"This machine: 2 high-risk\") plus the high-risk items and the report path.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn days() {
        assert_eq!(day(0), "1970-01-01");
        assert_eq!(day(1_796_012_237_961), "2026-11-30");
        assert_eq!(day(951_782_400_000), "2000-02-29");
    }

    #[test]
    fn the_report_groups_by_area_and_counts_risks() {
        let items = vec![
            Finding { level: Level::Ok, area: "Server", text: "2FA is bound".into() },
            Finding { level: Level::Warn, area: "Server", text: "No IP allow-list".into() },
            Finding { level: Level::Bad, area: "This machine", text: "noop.toml is readable".into() },
        ];
        let r = format("m1", &items);
        assert!(r.starts_with("Noop security check · m1 · 1 high-risk, 1 warning(s)"), "{r}");
        assert!(r.contains("[Server]\n  ✓ 2FA is bound\n  ⚠ No IP allow-list"), "{r}");
        assert!(r.contains("[This machine]\n  ✗ noop.toml is readable"), "{r}");
    }
}

#[cfg(test)]
mod shared_tests {
    use super::shared_secrets;

    #[test]
    fn secrets_in_the_shared_config_are_named() {
        let c = "[email]\nto = \"a@b.c\"\npass = \"x\"\n[server]\ntoken = \"\"\n";
        assert_eq!(shared_secrets(c), vec!["[email] pass".to_string()]);
        assert!(shared_secrets("[email]\nto = \"a@b.c\"\n").is_empty());
        assert!(shared_secrets("not toml [").is_empty());
    }
}
