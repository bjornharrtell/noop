//! Shared secrets and MCP server configuration for agent runs.
//!
//! Secrets are fetched on demand from `GET /api/secrets/values` (sealed on the server; includes MCP OAuth tokens)
//! and filtered against dangerous OS loader variables before entering a run's environment. MCP servers come from
//! `mcp_servers` in `config.toml` (same schema as `src/state/mcp-servers.ts`), with `${VAR}` placeholders expanded
//! from shared secrets and this machine's environment; servers with missing variables are skipped.

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use regex::Regex;

use crate::Ctx;

static VAR_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}").unwrap());
static MCP_NAME_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9][\w-]{0,39}$").unwrap());

/// Environment variable names that a synced secret must never overwrite.
pub fn is_safe_env_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 128 {
        return false;
    }
    let mut bytes = name.bytes();
    let Some(first) = bytes.next() else { return false };
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return false;
    }
    if !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return false;
    }
    let up = name.to_ascii_uppercase();
    if up.starts_with("LD_") || up.starts_with("DYLD_") {
        return false;
    }
    !matches!(
        up.as_str(),
        "PATH"
            | "HOME"
            | "SHELL"
            | "USER"
            | "LOGNAME"
            | "PWD"
            | "IFS"
            | "TMPDIR"
            | "TMP"
            | "TEMP"
            | "NOOP_AGENT"
            | "NOOP_HOME"
            | "HUB_CONF"
            | "BASH_ENV"
            | "ENV"
            | "NODE_OPTIONS"
            | "PYTHONPATH"
            | "RUSTFLAGS"
            | "CARGO_BUILD_RUSTC_WRAPPER"
            | "GIT_SSH_COMMAND"
    )
}

/// Fetch shared secrets (and MCP OAuth tokens) from the server. Best-effort: returns empty on failure.
pub async fn fetch(ctx: &Ctx) -> HashMap<String, String> {
    let Ok((200, body)) = ctx.call("GET", "/api/secrets/values", None).await else {
        return HashMap::new();
    };
    body.get("values")
        .and_then(|v| v.as_object())
        .into_iter()
        .flatten()
        .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
        .filter(|(k, _)| is_safe_env_name(k))
        .collect()
}

/// One resolved MCP server ready to pass to the Copilot SDK.
#[derive(Debug, Clone, PartialEq)]
pub enum McpServer {
    Stdio {
        command: String,
        args: Vec<String>,
        env: HashMap<String, String>,
    },
    Http {
        url: String,
        headers: HashMap<String, String>,
    },
}

/// Expand `${VAR}` from `secrets` then process env. Returns `None` if any referenced variable is missing.
fn expand_vars(input: &str, secrets: &HashMap<String, String>) -> Option<String> {
    let mut missing = false;
    let out = VAR_RE.replace_all(input, |caps: &regex::Captures| {
        let key = &caps[1];
        if let Some(v) = secrets.get(key) {
            v.clone()
        } else if let Ok(v) = std::env::var(key) {
            v
        } else {
            missing = true;
            String::new()
        }
    });
    (!missing).then(|| out.into_owned())
}

/// Resolve enabled MCP servers from `config.toml` (`mcp_servers = [...]`), expanding `${VAR}` placeholders.
pub fn mcp_servers(ctx: &Ctx, secrets: &HashMap<String, String>) -> BTreeMap<String, McpServer> {
    let mut out = BTreeMap::new();
    let doc: toml::Value = match std::fs::read_to_string(ctx.mirror().join("config.toml"))
        .ok()
        .and_then(|t| t.parse().ok())
    {
        Some(d) => d,
        None => return out,
    };
    let Some(list) = doc.get("mcp_servers").and_then(|v| v.as_array()) else {
        return out;
    };
    for entry in list {
        let Some(tbl) = entry.as_table() else { continue };
        if tbl.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
            continue;
        }
        let Some(name) = tbl.get("name").and_then(|v| v.as_str()).filter(|n| MCP_NAME_RE.is_match(n)) else {
            continue;
        };
        let kind = tbl.get("type").and_then(|v| v.as_str()).unwrap_or("stdio");
        if kind == "http" {
            let Some(url) = tbl
                .get("url")
                .and_then(|v| v.as_str())
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                .and_then(|u| expand_vars(u.trim(), secrets))
            else {
                continue;
            };
            let mut headers = HashMap::new();
            let mut ok = true;
            if let Some(h) = tbl.get("headers").and_then(|v| v.as_table()) {
                for (k, v) in h {
                    let Some(s) = v.as_str() else { continue };
                    match expand_vars(s, secrets) {
                        Some(exp) => {
                            headers.insert(k.clone(), exp);
                        }
                        None => {
                            ok = false;
                            break;
                        }
                    }
                }
            }
            if ok {
                out.insert(name.to_string(), McpServer::Http { url, headers });
            }
        } else {
            let Some(cmd) = tbl.get("command").and_then(|v| v.as_str()).map(str::trim).filter(|c| !c.is_empty()) else {
                continue;
            };
            let mut args = Vec::new();
            let mut ok = true;
            if let Some(arr) = tbl.get("args").and_then(|v| v.as_array()) {
                for a in arr {
                    let Some(s) = a.as_str() else { continue };
                    match expand_vars(s, secrets) {
                        Some(exp) => args.push(exp),
                        None => {
                            ok = false;
                            break;
                        }
                    }
                }
            }
            let mut env = HashMap::new();
            if ok {
                if let Some(e) = tbl.get("env").and_then(|v| v.as_table()) {
                    for (k, v) in e {
                        let Some(s) = v.as_str() else { continue };
                        match expand_vars(s, secrets) {
                            Some(exp) => {
                                env.insert(k.clone(), exp);
                            }
                            None => {
                                ok = false;
                                break;
                            }
                        }
                    }
                }
            }
            if ok {
                out.insert(name.to_string(), McpServer::Stdio { command: cmd.to_string(), args, env });
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_dangerous_env_names() {
        assert!(is_safe_env_name("MY_API_KEY"));
        assert!(is_safe_env_name("MCP_OAUTH_LINEAR"));
        assert!(!is_safe_env_name("LD_PRELOAD"));
        assert!(!is_safe_env_name("DYLD_INSERT_LIBRARIES"));
        assert!(!is_safe_env_name("PATH"));
        assert!(!is_safe_env_name("NOOP_AGENT"));
        assert!(!is_safe_env_name("1BAD"));
    }

    #[test]
    fn resolves_mcp_servers_and_skips_missing_vars_or_disabled() {
        let d = std::env::temp_dir().join(format!("noop-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let ctx = Ctx::new("http://x", "k", &d);
        std::fs::create_dir_all(ctx.mirror()).unwrap();
        std::fs::write(
            ctx.mirror().join("config.toml"),
            r#"
[[mcp_servers]]
name = "linear"
type = "http"
url = "https://mcp.linear.app/sse"
headers = { Authorization = "Bearer ${MCP_OAUTH_LINEAR}" }

[[mcp_servers]]
name = "local-tool"
type = "stdio"
command = "npx"
args = ["-y", "@example/mcp"]
env = { TOKEN = "${TOOL_TOKEN}" }

[[mcp_servers]]
name = "missing-var"
type = "http"
url = "https://example.com/mcp"
headers = { Authorization = "Bearer ${NO_SUCH_SECRET_XYZ}" }

[[mcp_servers]]
name = "off"
type = "stdio"
command = "npx"
enabled = false
"#,
        )
        .unwrap();
        let secrets = HashMap::from([
            ("MCP_OAUTH_LINEAR".into(), "tok-123".into()),
            ("TOOL_TOKEN".into(), "abc".into()),
        ]);
        let got = mcp_servers(&ctx, &secrets);
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(
            got.get("linear"),
            Some(&McpServer::Http {
                url: "https://mcp.linear.app/sse".into(),
                headers: HashMap::from([("Authorization".into(), "Bearer tok-123".into())]),
            })
        );
        assert_eq!(
            got.get("local-tool"),
            Some(&McpServer::Stdio {
                command: "npx".into(),
                args: vec!["-y".into(), "@example/mcp".into()],
                env: HashMap::from([("TOKEN".into(), "abc".into())]),
            })
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
