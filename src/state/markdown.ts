import { TextView, type MarkdownExtension, type TextViewClasses } from "nsh/base";

/** A GFM table's delimiter row ("|---|:--:|", "--- | ---"): dashes with optional colons, cells split by pipes. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * The offsets of the newlines hub text must keep plain because of a GFM table: the ones ending its lines (a header
 * row and a delimiter row, both with a pipe, then the rows up to the first blank line) and the one before its header,
 * which a table interrupts the paragraph at.
 */
function tableNewlines(text: string): Set<number> {
  const keep = new Set<number>();
  const lines = text.split("\n");
  const starts: number[] = [];
  for (let at = 0, i = 0; i < lines.length; at += lines[i].length + 1, i++) starts.push(at);
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].includes("|") || !lines[i + 1].includes("|") || !TABLE_DELIMITER.test(lines[i + 1])) continue;
    let end = i + 1;
    while (end + 1 < lines.length && lines[end + 1].trim() !== "") end++; // body rows run to the first blank line
    if (i > 0) keep.add(starts[i] - 1);
    for (let k = i; k <= end; k++) keep.add(starts[k] + lines[k].length);
    i = end;
  }
  return keep;
}

/** Hub text keeps its line breaks: single newlines become hard breaks, outside code fences and tables. */
export function hubMarkdown(text: string): string {
  return text
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) => {
      if (i % 2) return part;
      // Keep table structure untouched; let TextView handle GFM links and HTML.
      const table = tableNewlines(part);
      return part
        // Two spaces preserve chat line breaks without visible punctuation at block boundaries.
        .replace(/([^\n])\n(?!\n|\s*(?:[-*+]|\d+[.)])\s)/g, (m0, c, off, all) => table.has(off + 1) || /^\s*(?:[-*+]|\d+[.)])\s/.test(all.slice(all.lastIndexOf("\n", off) + 1, off + 1)) ? `${c}\n` : `${c}  \n`);
    })
    .join("");
}

/** Reports use the source verbatim; chat preserves single-line breaks. HTML is
 * interpreted by TextView's native document parser, never a browser/WebView. */
export function parseHubMarkdown(text: string, report = false, extensions: MarkdownExtension[] = []) {
  return TextView.parse(report ? text : hubMarkdown(text), { math: false, html: true }, extensions);
}

/** A wide table's room grows in steps of this many points, one container query each. */
const ROOM_STEP = 20;

/**
 * TextView classes that let a table too wide for the text reach past it, into the space beside a centered column
 * `column` points wide (`padding` points of it on each side), by at most `most` points a side. The nearest ancestor
 * `@container` is what the table may reach across. A table that fits keeps the text's width. A wider one takes only what
 * it needs to show every column: first the room on the right, so it still starts at the text's left edge, then the room
 * on the left. Past both it scrolls sideways, as it does with no room.
 *
 * The table's box covers the text and the room as three grid columns. Laying them out, the left one gives way only when
 * the scroll view's own minimum (`min-content`, every column at its floor) leaves it no space; the scroll view and the
 * right one then share the rest as text to room, which is the text's width when the table fits in it.
 *
 * Container queries, not styles from a measured width: new styles make every block again, which would close an opened
 * `<details>` while the window resizes. Lists and quotes are containers themselves, so a table in one stays in it.
 */
export function wideTables(column: number, padding: number, most: number): TextViewClasses {
  const text = column - 2 * padding;
  const table: string[] = [];
  const tableScroll: string[] = [];
  for (let room = ROOM_STEP; room <= most; room += ROOM_STEP) {
    // 2 points less: the hairline border of the reader dialog must not cost it a step
    const at = `@[${column + 2 * room - 2}px]:`;
    table.push(`${at}grid ${at}-mx-[${room}px] ${at}grid-cols-[minmax(0,${room}px)_minmax(min-content,${text}fr)_minmax(0,${room}fr)]`);
    tableScroll.push(`${at}col-start-2 ${at}max-w-[${text + 2 * room}px]`);
  }
  return { table: table.join(" "), tableScroll: tableScroll.join(" "), list: "@container", blockquote: "@container" };
}
