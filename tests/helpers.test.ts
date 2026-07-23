import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

// ---------------------------------------------------------------------------
// Re-implement helpers here for unit testing (they're not exported from the
// extension). This also serves as a spec for the expected behavior after the
// session-scoped lifecycle refactor (issue #5): no temp-file state, skill
// discovery delegated to pi's native recursive loader via skill-root dirs.
// ---------------------------------------------------------------------------

const SKILL_DIRS = [".pi/skills", ".agents/skills", ".claude/skills"];

function resolveDir(input: string, cwd: string): string {
  const resolved = path.isAbsolute(input) ? input : path.resolve(cwd, input);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return path.resolve(resolved);
  }
}

function dirExists(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function readFileSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

interface AddedDir {
  absolutePath: string;
  label: string;
  addedAt: number;
}

interface DirContext {
  dir: string;
  agentsMd: string | null;
  claudeMd: string | null;
  /** Whether any supported skill-root directory exists (discovery delegated to pi) */
  hasSkillRoot: boolean;
}

function scanDirContext(dir: string): DirContext {
  const ctx: DirContext = {
    dir,
    agentsMd: null,
    claudeMd: null,
    hasSkillRoot: false,
  };

  ctx.agentsMd = readFileSafe(path.join(dir, "AGENTS.md"));
  ctx.claudeMd = readFileSafe(path.join(dir, "CLAUDE.md"));

  const piAgents = readFileSafe(path.join(dir, ".pi", "AGENTS.md"));
  if (piAgents) ctx.agentsMd = (ctx.agentsMd ?? "") + "\n\n" + piAgents;

  const piClaude = readFileSafe(path.join(dir, ".pi", "CLAUDE.md"));
  if (piClaude) ctx.claudeMd = (ctx.claudeMd ?? "") + "\n\n" + piClaude;

  // Skill roots — presence only. pi's native loader handles the rest.
  ctx.hasSkillRoot = SKILL_DIRS.some(skillDir => dirExists(path.join(dir, skillDir)));

  return ctx;
}

/**
 * Collect existing skill-root directories from a list of added directories.
 * Returned via resources_discover so pi's native recursive loader discovers
 * skills (including nested, symlinked, and root markdown skills).
 */
function collectSkillRoots(dirs: AddedDir[]): string[] {
  const skillRoots: string[] = [];
  for (const dir of dirs) {
    for (const skillDir of SKILL_DIRS) {
      const fullSkillDir = path.join(dir.absolutePath, skillDir);
      if (dirExists(fullSkillDir)) {
        skillRoots.push(fullSkillDir);
      }
    }
  }
  return skillRoots;
}

/**
 * Mirror of reconstructState's reload branch: scan ALL session entries (not
 * just the active branch) and take the latest add-dir:state. The directory set
 * is session-wide, shared across branches.
 */
type FakeEntry = { type: "custom"; customType: string; data?: { dirs?: AddedDir[] } };

function selectReloadDirs(entries: FakeEntry[]): AddedDir[] {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "custom" && entry.customType === "add-dir:state") {
      return entry.data?.dirs ?? [];
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

let tmpDir: string;

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pi-add-dir-test-"));
}

function writeFile(base: string, relPath: string, content: string): void {
  const full = path.join(base, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf-8");
}

function listTempStateFiles(): string[] {
  try {
    return fs.readdirSync(os.tmpdir()).filter(f => f.startsWith("pi-add-dir-") && f.endsWith(".json"));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("resolveDir", () => {
  it("resolves absolute paths as-is", () => {
    const result = resolveDir("/tmp/some-dir", "/other");
    expect(result).toBe("/tmp/some-dir");
  });

  it("resolves relative paths against cwd", () => {
    const result = resolveDir("./sub", "/tmp");
    // /tmp may be a symlink to /private/tmp on macOS; non-existent paths aren't resolved
    expect(result).toMatch(/\/tmp\/sub$/);
  });

  it("resolves .. paths", () => {
    const result = resolveDir("../sibling", "/tmp/project");
    expect(result).toMatch(/sibling$/);
  });
});

describe("dirExists", () => {
  beforeEach(() => {
    tmpDir = makeTmpDir();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns true for existing directory", () => {
    expect(dirExists(tmpDir)).toBe(true);
  });

  it("returns false for non-existent path", () => {
    expect(dirExists(path.join(tmpDir, "nope"))).toBe(false);
  });

  it("returns false for a file", () => {
    const filePath = path.join(tmpDir, "file.txt");
    fs.writeFileSync(filePath, "hello");
    expect(dirExists(filePath)).toBe(false);
  });
});

describe("readFileSafe", () => {
  beforeEach(() => {
    tmpDir = makeTmpDir();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads existing file", () => {
    const filePath = path.join(tmpDir, "test.md");
    fs.writeFileSync(filePath, "hello world");
    expect(readFileSafe(filePath)).toBe("hello world");
  });

  it("returns null for missing file", () => {
    expect(readFileSafe(path.join(tmpDir, "missing.md"))).toBeNull();
  });
});

describe("scanDirContext", () => {
  beforeEach(() => {
    tmpDir = makeTmpDir();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty context for empty directory", () => {
    const ctx = scanDirContext(tmpDir);
    expect(ctx.agentsMd).toBeNull();
    expect(ctx.claudeMd).toBeNull();
    expect(ctx.hasSkillRoot).toBe(false);
  });

  it("finds root AGENTS.md", () => {
    writeFile(tmpDir, "AGENTS.md", "# Rules");
    const ctx = scanDirContext(tmpDir);
    expect(ctx.agentsMd).toBe("# Rules");
  });

  it("finds root CLAUDE.md", () => {
    writeFile(tmpDir, "CLAUDE.md", "# Claude rules");
    const ctx = scanDirContext(tmpDir);
    expect(ctx.claudeMd).toBe("# Claude rules");
  });

  it("merges root and .pi/ AGENTS.md", () => {
    writeFile(tmpDir, "AGENTS.md", "root");
    writeFile(tmpDir, ".pi/AGENTS.md", "pi-dir");
    const ctx = scanDirContext(tmpDir);
    expect(ctx.agentsMd).toContain("root");
    expect(ctx.agentsMd).toContain("pi-dir");
  });

  it("finds .pi/ AGENTS.md when no root file", () => {
    writeFile(tmpDir, ".pi/AGENTS.md", "pi-only");
    const ctx = scanDirContext(tmpDir);
    expect(ctx.agentsMd).toContain("pi-only");
  });

  it("reports a skill root for .pi/skills/", () => {
    // A bare skill-root directory (even with no SKILL.md) is enough — pi's
    // native loader does the actual discovery.
    fs.mkdirSync(path.join(tmpDir, ".pi/skills"), { recursive: true });
    const ctx = scanDirContext(tmpDir);
    expect(ctx.hasSkillRoot).toBe(true);
  });

  it("reports a skill root for .agents/skills/", () => {
    fs.mkdirSync(path.join(tmpDir, ".agents/skills"), { recursive: true });
    expect(scanDirContext(tmpDir).hasSkillRoot).toBe(true);
  });

  it("reports a skill root for .claude/skills/", () => {
    fs.mkdirSync(path.join(tmpDir, ".claude/skills"), { recursive: true });
    expect(scanDirContext(tmpDir).hasSkillRoot).toBe(true);
  });

  it("does not report a skill root when none of the dirs exist", () => {
    writeFile(tmpDir, "AGENTS.md", "# Rules");
    expect(scanDirContext(tmpDir).hasSkillRoot).toBe(false);
  });

  it("detects nested skills under a skill root (root presence is the signal)", () => {
    // Even nested/categorized skills are covered: we return the skill-root dir
    // and pi recurses. We only check the root exists.
    writeFile(tmpDir, ".pi/skills/category/my-skill/SKILL.md", "# Nested");
    expect(scanDirContext(tmpDir).hasSkillRoot).toBe(true);
  });

  it("handles complex project with everything", () => {
    writeFile(tmpDir, "AGENTS.md", "# Root agents");
    writeFile(tmpDir, "CLAUDE.md", "# Claude");
    writeFile(tmpDir, ".pi/AGENTS.md", "# Pi agents");
    writeFile(tmpDir, ".pi/skills/skill-a/SKILL.md", "# Skill A");
    writeFile(tmpDir, ".agents/skills/skill-b/SKILL.md", "# Skill B");

    const ctx = scanDirContext(tmpDir);
    expect(ctx.agentsMd).toContain("Root agents");
    expect(ctx.agentsMd).toContain("Pi agents");
    expect(ctx.claudeMd).toBe("# Claude");
    expect(ctx.hasSkillRoot).toBe(true);
  });
});

describe("collectSkillRoots", () => {
  beforeEach(() => {
    tmpDir = makeTmpDir();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function dir(abs: string, label: string): AddedDir {
    return { absolutePath: abs, label, addedAt: 1 };
  }

  it("returns empty for directories without skill roots", () => {
    writeFile(tmpDir, "project-a/AGENTS.md", "# A");
    const a = path.join(tmpDir, "project-a");
    expect(collectSkillRoots([dir(a, "a")])).toEqual([]);
  });

  it("returns existing skill-root directories, not individual SKILL.md paths", () => {
    writeFile(tmpDir, "project/.pi/skills/alpha/SKILL.md", "# Alpha");
    writeFile(tmpDir, "project/.agents/skills/beta/SKILL.md", "# Beta");
    const project = path.join(tmpDir, "project");
    const roots = collectSkillRoots([dir(project, "project")]);

    // Roots are directories — pi recurses into them. No SKILL.md in the output.
    expect(roots).toContain(path.join(project, ".pi/skills"));
    expect(roots).toContain(path.join(project, ".agents/skills"));
    expect(roots.every(r => !r.endsWith("SKILL.md"))).toBe(true);
  });

  it("deduplicates across the three supported roots per dir", () => {
    fs.mkdirSync(path.join(tmpDir, "p/.pi/skills"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "p/.agents/skills"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "p/.claude/skills"), { recursive: true });
    const p = path.join(tmpDir, "p");
    const roots = collectSkillRoots([dir(p, "p")]);
    expect(roots).toHaveLength(3);
  });

  it("skips missing skill roots but keeps existing ones across multiple dirs", () => {
    fs.mkdirSync(path.join(tmpDir, "a/.pi/skills"), { recursive: true });
    // 'b' has no skill root
    const a = path.join(tmpDir, "a");
    const b = path.join(tmpDir, "b");
    fs.mkdirSync(b, { recursive: true });
    const roots = collectSkillRoots([dir(a, "a"), dir(b, "b")]);
    expect(roots).toEqual([path.join(a, ".pi/skills")]);
  });
});

describe("reload state selection (session-wide)", () => {
  function state(dirs: AddedDir[]): FakeEntry {
    return { type: "custom", customType: "add-dir:state", data: { dirs } };
  }
  function other(): FakeEntry {
    return { type: "custom", customType: "some-other-extension", data: {} };
  }
  const d1: AddedDir = { absolutePath: "/a", label: "a", addedAt: 1 };
  const d2: AddedDir = { absolutePath: "/b", label: "b", addedAt: 2 };

  it("returns empty when no add-dir:state entry exists", () => {
    expect(selectReloadDirs([other()])).toEqual([]);
    expect(selectReloadDirs([])).toEqual([]);
  });

  it("takes the latest add-dir:state, ignoring the active branch", () => {
    // getEntries() returns the whole session; the latest state wins even if an
    // older state sits later on the active leaf path.
    const entries: FakeEntry[] = [state([d1]), other(), state([d2])];
    expect(selectReloadDirs(entries)).toEqual([d2]);
  });

  it("reflects removal: a later state with fewer dirs supersedes an earlier one", () => {
    const entries: FakeEntry[] = [state([d1, d2]), state([d1])];
    expect(selectReloadDirs(entries)).toEqual([d1]);
  });

  it("reflects full removal: latest state is empty", () => {
    const entries: FakeEntry[] = [state([d1, d2]), state([])];
    expect(selectReloadDirs(entries)).toEqual([]);
  });
});

describe("no temp-file state", () => {
  // After the lifecycle refactor there is no /tmp/pi-add-dir-<hash>.json.
  // Helpers must not write any such file while scanning.
  beforeEach(() => {
    tmpDir = makeTmpDir();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("creates no pi-add-dir-*.json in the os tmpdir while scanning", () => {
    writeFile(tmpDir, ".pi/skills/x/SKILL.md", "# X");
    writeFile(tmpDir, "AGENTS.md", "# rules");

    const before = listTempStateFiles();
    scanDirContext(tmpDir);
    collectSkillRoots([{ absolutePath: tmpDir, label: "t", addedAt: 1 }]);
    selectReloadDirs([{ type: "custom", customType: "add-dir:state", data: { dirs: [] } }]);
    const after = listTempStateFiles();

    expect(after).toEqual(before);
  });
});
