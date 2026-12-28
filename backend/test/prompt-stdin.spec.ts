import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promptStdin } from "../src/core";

// A Blob stdin is written from the event loop: a daemon busy in synchronous work left Claude's pipe empty past its
// 3s wait ("Input must be provided either through stdin ..."). The prompt file is readable however busy we are.
// The child is Bun itself, so the test needs no sh or perl (Windows has neither). The loop stays blocked until the
// child has read everything (not for a fixed time: a busy machine can take seconds to start Bun).
test("the prompt reaches the child while the event loop is blocked, and leaves no file behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prompt-stdin-"));
  try {
    const marker = join(dir, "read");
    const text = "x".repeat(200_000);
    const input = promptStdin(text);
    const child = 'require("fs").writeFileSync(process.argv[1], String(require("fs").readFileSync(0).length))';
    const p = Bun.spawn([process.execPath, "-e", child, marker], { stdin: input.stdin });
    input.done();
    const t = Date.now(); while (!existsSync(marker) && Date.now() - t < 30_000) {} // the event loop does nothing meanwhile
    const readWhileBlocked = existsSync(marker);
    await p.exited;
    expect(readWhileBlocked).toBe(true);
    expect(Number(readFileSync(marker, "utf8"))).toBe(200_000);
    expect(existsSync((input.stdin as any).name)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
