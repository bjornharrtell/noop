// Codex loads any installed skill a `$name` names in its prompt: shared hub text must not do that, the task itself may.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATA, P } from "../src/core";
import { buildPrompt, codexSkillNames, unmentionSkills } from "../src/runner";

if (!DATA.startsWith(tmpdir())) throw new Error("refusing to touch real data");
const skills = new Set(["acme-audit", "acme-tools:lint"]);

test("only installed skill names lose their $, and only as whole tokens", () => {
  expect(unmentionSkills("run `$acme-audit`, then $acme-tools:lint.", skills)).toBe("run `acme-audit`, then acme-tools:lint.");
  expect(unmentionSkills("用$acme-audit，好", skills)).toBe("用acme-audit，好");
  expect(unmentionSkills("$$acme-audit", skills)).toBe("acme-audit");
  expect(unmentionSkills("$acme-tools:$lint", new Set(["lint", "acme-tools:lint"]))).toBe("acme-tools:lint");
  const shell = "$HOME $REPO $acme $acme-audit-extra $acme-tools $(date) $5 ${acme-audit}";
  expect(unmentionSkills(shell, skills)).toBe(shell);
});

test("hub text shared by every run drops the $, the task body keeps it", () => {
  mkdirSync(P("agents", "acme-probe"), { recursive: true });
  writeFileSync(P("agents", "acme-probe", "memory.md"), "- quoted from a session: run $acme-audit on $REPO\n");
  try {
    const p = buildPrompt({ id: "T-9", title: "audit", agent: "acme-probe" }, "Please use $acme-audit here.", {} as any, "", undefined, skills);
    expect(p).toContain("- quoted from a session: run acme-audit on $REPO");
    expect(p).toContain("Please use $acme-audit here.");
    expect(p.match(/\$acme-audit/g)).toHaveLength(1);
  } finally {
    rmSync(P("agents", "acme-probe"), { recursive: true, force: true });
  }
});

test("skill names come from Codex's skill folders, the front matter name first, plugin skills namespaced", () => {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  const skill = (dir: string, md = "---\ndescription: x\n---\nExample:\nname: not-a-skill\n") => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), md);
  };
  try {
    skill(join(root, "codex", "skills", ".system", "acme-maker"));
    skill(join(root, "home", ".agents", "skills", "folder-name"), "---\nname: acme-audit\ndescription: x\n---\n");
    skill(join(root, "repo", ".agents", "skills", "acme-repo"));
    mkdirSync(join(root, "repo", ".agents", "skills", "broken", "SKILL.md"), { recursive: true }); // unreadable as a file
    skill(join(root, "codex", "plugins", "cache", "market", "acme-tools", "1.0.0", "skills", "lint"));
    mkdirSync(join(root, "repo", "src"), { recursive: true });
    const names = codexSkillNames(join(root, "repo", "src"), join(root, "codex"), join(root, "home"));
    for (const n of ["acme-maker", "acme-audit", "acme-repo", "broken", "acme-tools:lint"]) expect(names.has(n)).toBe(true);
    expect(names.has("folder-name")).toBe(false);
    expect(names.has("not-a-skill")).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
