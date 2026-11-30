//! Email over SMTP (HUB_SMTP), and security alerts. Port of cloud/src/smtp.ts and Hub.alert().
//! Cloudflare Email Routing (the `send_email` binding) has no VPS equivalent; SMTP is the only mail path.
use std::sync::Arc;

use lettre::message::header::ContentType;
use lettre::message::MultiPart;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::json;

use crate::app::{App, Req};

#[derive(Clone, Debug, Deserialize)]
pub struct SmtpCfg {
    pub host: String,
    pub port: Option<u16>,
    pub secure: Option<bool>,
    pub starttls: Option<bool>,
    pub user: Option<String>,
    pub pass: Option<String>,
    pub from: Option<String>,
}

fn is_local(h: &str) -> bool {
    h == "localhost" || h == "127.0.0.1"
}

/// port 465 → implicit TLS · 587 (or secure:false) → STARTTLS · localhost with starttls:false → plain (local tests only)
pub async fn send(c: &SmtpCfg, to: &str, subject: &str, text: &str) -> Result<(), String> {
    send_mail(c, to, subject, text, None).await
}

/// `send`, with an HTML part beside the plain text (multipart/alternative) when `html` is given.
pub async fn send_mail(c: &SmtpCfg, to: &str, subject: &str, text: &str, html: Option<&str>) -> Result<(), String> {
    let port = c.port.unwrap_or(if c.secure == Some(false) { 587 } else { 465 });
    let user = c.user.clone().filter(|u| !u.is_empty());
    let from = c.from.clone().filter(|f| !f.is_empty()).or_else(|| user.clone()).unwrap_or_else(|| format!("agent-hub@{}", c.host));
    let msg = Message::builder()
        .from(from.parse().map_err(|e| format!("smtp from: {e}"))?)
        .to(to.parse().map_err(|e| format!("smtp to: {e}"))?)
        .subject(subject);
    let msg = match html {
        Some(h) => msg.multipart(MultiPart::alternative_plain_html(text.to_string(), h.to_string())),
        None => msg.header(ContentType::TEXT_PLAIN).body(text.to_string()),
    }
    .map_err(|e| format!("smtp message: {e}"))?;
    let mut b = if is_local(&c.host) && c.starttls == Some(false) {
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&c.host)
    } else if port == 465 && c.secure != Some(false) {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&c.host).map_err(|e| format!("smtp: {e}"))?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&c.host).map_err(|e| format!("smtp: {e}"))?
    }
    .port(port)
    .timeout(Some(std::time::Duration::from_secs(20)));
    if let Some(u) = user {
        b = b.credentials(Credentials::new(u, c.pass.clone().unwrap_or_default()));
    }
    b.build().send(msg).await.map(|_| ()).map_err(|e| format!("smtp: {e}"))
}

/// Where a request came from, for an alert: time, IP, device.
pub fn origin(app: &App, req: &Req) -> Vec<String> {
    let ip = req.ip(&app.cfg);
    vec![
        alert_time(app),
        format!("IP: {}", if ip.is_empty() { app.l("unknown", "未知") } else { ip }),
        format!("{}: {}", app.l("Device", "设备"), req.header("user-agent").map(|u| crate::app::truncate(u, 200)).unwrap_or_else(|| app.l("unknown", "未知"))),
    ]
}

pub fn alert_time(app: &App) -> String {
    let now = app.now();
    if app.cfg.en {
        format!("Time: {}", app.iso(now))
    } else {
        let t = chrono::DateTime::from_timestamp_millis(now).unwrap_or_default() + chrono::Duration::hours(8);
        format!("时间：{}（北京时间）", t.format("%Y/%-m/%-d %H:%M:%S"))
    }
}

/// A security event: put in the feed and mailed to every HUB_OWNER_EMAIL address. Never blocks or fails the request.
pub fn alert(app: &Arc<App>, c: &Connection, title: &str, lines: &[String]) {
    let body: Vec<&str> = lines.iter().map(String::as_str).filter(|l| !l.is_empty()).collect();
    crate::db::append(app, c, json!({ "from": "hub", "kind": "notice", "text": format!("🔐 {title}\n{}", body.join("\n")) }));
    let Some(smtp) = app.cfg.smtp.clone() else { return };
    let subject = app.l(&format!("Noop security alert: {title}"), &format!("Noop 安全提醒：{title}"));
    let text = format!("{subject}\n\n{}\n", lines.join("\n"));
    for to in app.owners().to_vec() {
        let (smtp, subject, text) = (smtp.clone(), subject.clone(), text.clone());
        tokio::spawn(async move {
            if let Err(e) = send(&smtp, &to, &subject, &text).await {
                tracing::error!("alert mail to {to}: {e}");
            }
        });
    }
}

/// The login-code mail (upstream cloud/src/codemail.ts, #430): mail apps that offer to copy a code don't publish how
/// they spot one, so this follows the mails they do pick up: the code leads the subject, and the first text line and a
/// hidden HTML preheader say "verification code is <code>", once and unsplit; the HTML part shows the code large.
pub struct CodeMail {
    pub subject: String,
    pub text: String,
    pub html: String,
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub fn login_code_mail(app: &App, code: &str) -> CodeMail {
    let line = app.l(&format!("Your Noop verification code is {code}."), &format!("你的 Noop 验证码是 {code}。"));
    let valid = app.l("It expires in 10 minutes.", "10 分钟内有效。");
    let ignore = app.l("If you didn't try to sign in to Noop, ignore this email.", "如果不是你本人在登录 Noop，请忽略这封邮件。");
    let subject = app.l(&format!("{code} is your Noop verification code"), &format!("{code} 是你的 Noop 验证码"));
    let heading = app.l("Your Noop verification code", "你的 Noop 验证码");
    let lang = app.l("en", "zh-CN");
    let text = format!("{line}\n\n{valid}\n\n{ignore}\n");
    let font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
    let html = format!(
        r#"<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<div style="display:none;max-height:0;overflow:hidden;">{} {}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;">
<tr><td style="padding:32px 32px 8px;font:600 18px/1.4 {font};color:#18181b;">{}</td></tr>
<tr><td style="padding:16px 32px;"><div style="padding:16px 0;background:#f4f4f5;border-radius:8px;text-align:center;font:700 32px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:6px;color:#18181b;">{}</div></td></tr>
<tr><td style="padding:8px 32px 32px;font:14px/1.6 {font};color:#52525b;">{}<br>{}</td></tr>
</table></td></tr></table></body></html>"#,
        esc(&subject), esc(&line), esc(&valid), esc(&heading), esc(code), esc(&valid), esc(&ignore)
    );
    CodeMail { subject, text, html }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;

    fn app(en: bool) -> Arc<App> {
        let conn = Connection::open_in_memory().unwrap();
        App::new(conn, Config { hub_token: "k".into(), en, ..Default::default() }, None).unwrap()
    }

    #[test]
    fn the_code_leads_the_subject_and_the_first_line_once() {
        let m = login_code_mail(&app(true), "482913");
        assert_eq!(m.subject, "482913 is your Noop verification code");
        assert_eq!(m.text.lines().next(), Some("Your Noop verification code is 482913."));
        assert_eq!(m.text.matches("482913").count(), 1, "unsplit and once: {}", m.text);
        assert!(!m.text.contains("    482913"), "no indented code line");
        assert!(m.html.contains(r#"<div style="display:none;max-height:0;overflow:hidden;">Your Noop verification code is 482913."#));
        assert!(m.html.contains("letter-spacing:6px;color:#18181b;\">482913</div>"));
        let zh = login_code_mail(&app(false), "482913");
        assert_eq!(zh.subject, "482913 是你的 Noop 验证码");
        assert!(zh.html.contains(r#"<html lang="zh-CN">"#));
    }

    #[test]
    fn the_mail_is_text_and_html_alternatives() {
        let m = login_code_mail(&app(true), "482913");
        let msg = Message::builder()
            .from("noop@example.com".parse().unwrap())
            .to("owner@example.com".parse().unwrap())
            .subject(&m.subject)
            .multipart(MultiPart::alternative_plain_html(m.text.clone(), m.html.clone()))
            .unwrap();
        let raw = String::from_utf8(msg.formatted()).unwrap();
        assert!(raw.contains("multipart/alternative"), "{raw}");
        assert!(raw.contains("text/plain") && raw.contains("text/html"));
        assert!(raw.contains("Subject: 482913 is your Noop verification code"));
    }
}
