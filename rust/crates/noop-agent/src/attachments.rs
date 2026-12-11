//! Files the owner attached to a chat message. They are downloaded next to the shared files (not into them) and listed
//! by path in the message, so a run can open them. Ported from `saveAttachments` and `withAttachments` in upstream
//! src/server.ts; the app reads the same list back to show the images on a task's page.

use std::path::PathBuf;

use crate::Ctx;

const HEADING: &str = "Attached images from the owner (absolute paths on this machine; open them to see; a .md is a long text the owner pasted, already included above):";
/// A pasted text longer than this is cut where it is quoted.
const PASTED_MAX: usize = 60_000;

pub fn dir(ctx: &Ctx) -> PathBuf {
    ctx.home.join("attachments")
}

/// The media id of `/media/<id>` or of a saved path, when it is safe as a file name.
fn id_of(path: &str) -> Option<&str> {
    let id = path.rsplit('/').next()?;
    (!id.is_empty() && !id.starts_with('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))).then_some(id)
}

async fn save(ctx: &Ctx, id: &str) -> Result<PathBuf, String> {
    let file = dir(ctx).join(id);
    if !file.is_file() {
        let bytes = ctx.bytes(&format!("/media/{id}")).await?;
        std::fs::create_dir_all(dir(ctx)).map_err(|e| format!("attachments: {e}"))?;
        std::fs::write(&file, bytes).map_err(|e| format!("{}: {e}", file.display()))?;
    }
    Ok(file)
}

/// The owner's text with the files saved and listed for the agent. A message of files only gets a placeholder text.
pub async fn with_attachments(ctx: &Ctx, text: &str, urls: &[&str]) -> String {
    if urls.is_empty() {
        return text.to_string();
    }
    crate::gates::allow_dir(&dir(ctx));
    let (mut lines, mut pasted, mut missing) = (Vec::new(), String::new(), 0);
    for url in urls {
        let saved = match id_of(url) {
            Some(id) => save(ctx, id).await.ok(),
            None => None,
        };
        let Some(file) = saved else {
            missing += 1;
            continue;
        };
        let name = file.file_name().unwrap_or_default().to_string_lossy().to_string();
        if name.ends_with(".md") || name.ends_with(".txt") {
            if let Ok(body) = std::fs::read_to_string(&file) {
                let cut: String = body.chars().take(PASTED_MAX).collect();
                pasted.push_str(&format!("\n\n--- pasted text ({name}) ---\n{}\n--- end of pasted text ---", cut.trim()));
            }
        }
        lines.push(format!("- {}", file.display()));
    }
    if missing > 0 {
        lines.push(format!("- ({missing} more file(s) could not be downloaded)"));
    }
    let text = match text.trim() {
        "" if !pasted.is_empty() => "(the owner pasted a long text, below)",
        "" => "(see the attached files)",
        t => t,
    };
    format!("{text}{pasted}\n\n{HEADING}\n{}", lines.join("\n"))
}

/// A task may run on another machine than the one that saved its files: fetch them here and point the paths here.
pub async fn localize(ctx: &Ctx, body: &str) -> String {
    crate::gates::allow_dir(&dir(ctx));
    let mut out = body.to_string();
    for line in body.lines() {
        let Some(path) = line.strip_prefix("- /").map(|_| line[2..].trim()) else { continue };
        if !path.contains("/attachments/") {
            continue;
        }
        let Some(id) = id_of(path) else { continue };
        if let Ok(local) = save(ctx, id).await {
            out = out.replace(path, &local.to_string_lossy());
        }
    }
    out
}
