import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// On macOS 26 the system AutoFill (Passwords app, verification codes) offers itself on any focused text field in Chrome
// unless the page says what the field holds. Without `autoComplete` nsh's web runtime writes no `autocomplete`
// attribute, so every Noop field (the composer, a channel name, a task title) showed "Open Passwords App". Each text
// field states its kind: `"off"` for ordinary text, `"email"` / `"one-time-code"` / `"url"` where autofill helps.

const APP = join(import.meta.dir, "../..");
const FILES = ["App.tsx", "src/ui/controls.tsx"];
// `TextField` in App.tsx is src/ui/controls.tsx's `Input`, which sets it on its `BaseInput`.
const TAGS = /<(Input|BaseInput)\b/g;

/** The text of the JSX opening tag that starts at `from`, braces counted so `=>` inside a prop does not end it. */
function openingTag(src: string, from: number): string {
  let depth = 0;
  for (let i = from + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return src.slice(from, i + 1);
  }
  return src.slice(from);
}

describe("text fields declare their autofill kind", () => {
  for (const file of FILES) {
    test(file, () => {
      const src = readFileSync(join(APP, file), "utf8");
      const missing: string[] = [];
      for (const m of src.matchAll(TAGS)) {
        const tag = openingTag(src, m.index!);
        if (!/\bautoComplete=/.test(tag)) missing.push(`${file}:${src.slice(0, m.index).split("\n").length} ${tag.slice(0, 80)}`);
      }
      expect(missing).toEqual([]);
    });
  }

  test("Field falls back to off", () => {
    const src = readFileSync(join(APP, "App.tsx"), "utf8");
    expect(src.includes('autoComplete={props.autoComplete ?? "off"}')).toBe(true);
  });
});
