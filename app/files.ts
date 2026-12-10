/** A Markdown document (an agent's report) rather than an image: shown as a file card, opened in a reader. */
export const isDoc = (url: string) => /\.(md|markdown)(\?|$)/i.test(url);
/** A file the client can decode as an image: the types the server serves inline as images (cloud/src/uploads.ts).
 *  Anything else — a log, a patch, a pptx, an svg the server sends as a download — is a file card; sending it to the image
 *  decoder only ever fails, and a failed load reads as "the image expired" while the file is perfectly fine.
 *  Extensionless uploads and local previews keep their image behavior: the composer only takes images. */
export const isImage = (url: string) => {
  if (/^(blob:|data:image\/)/i.test(url)) return true;
  const name = url.replace(/[?#].*$/, "").split("/").pop() || "";
  return !name.includes(".") || /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp)$/i.test(name);
};
/** An attachment's file name for display, without the storage timestamps ("1731-1732-report.md" → "report.md"). */
export const attachmentName = (url: string) => {
  const last = decodeURIComponent(url.replace(/[?#].*$/, "").split("/").pop() || "");
  return last.replace(/^(\d{10,}-)+/, "") || last;
};
/** How far back the reader's file switcher reaches. */
export const RECENT_DOC_DAYS = 7;
/**
 * The Markdown reports attached to `events` in the last `RECENT_DOC_DAYS` days, newest first, each file once: the list
 * the reader switches between. A file uploaded again (a report rewritten after its first post) gets a new storage
 * timestamp, so files are told apart by their display name and only the newest upload is listed.
 */
export function recentDocs(events: { ts: string; attachments?: string[] }[], now = Date.now()): { path: string; name: string; ts: string }[] {
  const since = new Date(now - RECENT_DOC_DAYS * 86_400_000).toISOString();
  const seen = new Set<string>();
  const out: { path: string; name: string; ts: string }[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.ts < since) break;
    for (const path of [...(e.attachments ?? [])].reverse()) {
      const name = attachmentName(path);
      if (!isDoc(path) || seen.has(name)) continue;
      seen.add(name);
      out.push({ path, name, ts: e.ts });
    }
  }
  return out;
}

/**
 * A report's title for lists: its first level-1 heading as plain text ("# **Q4** [plan](x)" → "Q4 plan"), or null
 * when it has none and the file name has to do.
 */
export function docTitle(text: string): string | null {
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^ {0,3}#\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (!m) continue;
    const plain = m[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|\*|_|~~|`)(\S(?:.*?\S)?)\1/g, "$2")
      .trim();
    if (plain) return plain;
  }
  return null;
}
