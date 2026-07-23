import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { completeDirectoryPath, resolveAddedDir } from "../extensions/pi-add-dir/completion.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let root: string;
let cwd: string;

/**
 * Create a directory relative to `root`. Returns the real (canonical) path so
 * comparisons against completion output match on platforms that symlink tmp
 * (macOS /tmp → /private/tmp).
 */
function mkdir(rel: string): string {
  const full = path.join(root, rel);
  fs.mkdirSync(full, { recursive: true });
  return fs.realpathSync(full);
}

/** Create a directory inside the session cwd. */
function inCwd(rel: string): string {
  return mkdir(path.join("project", rel));
}

function mkfile(rel: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, "x");
}

/** Realpath a path under root. */
function rp(rel: string): string {
  return fs.realpathSync(path.join(root, rel));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-completion-"));
  cwd = mkdir("project");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// completeDirectoryPath — absolute paths
// ---------------------------------------------------------------------------

describe("completeDirectoryPath — absolute paths", () => {
  beforeEach(() => {
    mkdir("abs/a-dir");
    mkdir("abs/b-dir");
    mkfile("abs/a-file.txt");
  });

  it("lists directories under an absolute prefix, excluding files", () => {
    const items = completeDirectoryPath(`${root}/abs/`, root);
    const labels = items.map(i => i.label);
    expect(labels).toContain("a-dir");
    expect(labels).toContain("b-dir");
    expect(labels).not.toContain("a-file.txt");
  });

  it("filters by the typed final segment", () => {
    const items = completeDirectoryPath(`${root}/abs/a`, root);
    expect(items.map(i => i.label)).toEqual(["a-dir"]);
  });

  it("returns absolute canonical paths as value and description", () => {
    const items = completeDirectoryPath(`${root}/abs/a`, root);
    expect(items[0].value).toBe(rp("abs/a-dir"));
    expect(items[0].description).toBe(rp("abs/a-dir"));
  });

  it("returns empty for a nonexistent parent directory", () => {
    expect(completeDirectoryPath(`${root}/nope/`, root)).toEqual([]);
  });
});

describe("completeDirectoryPath — relative paths resolve against cwd", () => {
  beforeEach(() => {
    inCwd("sub/inner");
    mkdir("sibling/shared");
    mkdir("sibling/other");
  });

  it("completes children of a relative prefix", () => {
    const items = completeDirectoryPath("sub/", cwd);
    expect(items.map(i => i.label)).toEqual(["inner"]);
    expect(items[0].value).toBe(rp("project/sub/inner"));
  });

  it("completes siblings via ../", () => {
    const items = completeDirectoryPath("../sibling/sh", cwd);
    expect(items.map(i => i.label)).toEqual(["shared"]);
    expect(items[0].value).toBe(rp("sibling/shared"));
  });

  it("an empty prefix lists the cwd's children", () => {
    const items = completeDirectoryPath("", cwd);
    const labels = items.map(i => i.label);
    expect(labels).toContain("sub");
  });
});

describe("completeDirectoryPath — ~ and home expansion", () => {
  const homeFixture = path.join(os.homedir(), "pi-completion-home-fixture");

  beforeEach(() => {
    fs.mkdirSync(path.join(homeFixture, "a"), { recursive: true });
    fs.mkdirSync(path.join(homeFixture, "apple"), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(homeFixture, { recursive: true, force: true });
  });

  it("expands ~ to home and completes its children", () => {
    const items = completeDirectoryPath("~/pi-completion-home-fixture/a", cwd);
    const labels = items.map(i => i.label);
    expect(labels).toContain("a");
    expect(labels).toContain("apple");
  });

  it("a lone ~ lists the home directory", () => {
    const items = completeDirectoryPath("~", cwd);
    const labels = items.map(i => i.label);
    expect(labels).toContain("pi-completion-home-fixture");
  });
});

describe("completeDirectoryPath — spaces and symlinks", () => {
  beforeEach(() => {
    inCwd("My Folder");
    inCwd("Other Folder");
  });

  it("handles directory names containing spaces", () => {
    const items = completeDirectoryPath("", cwd);
    const labels = items.map(i => i.label);
    expect(labels).toContain("My Folder");
    expect(labels).toContain("Other Folder");
    // The inserted value preserves the space (the handler keeps args intact).
    const mine = items.find(i => i.label === "My Folder")!;
    expect(mine.value).toBe(rp("project/My Folder"));
    expect(mine.value).toContain("My Folder");
  });

  it("canonicalizes symlinked directories to their real target", () => {
    const target = mkdir("real-target");
    fs.symlinkSync(target, path.join(cwd, "alias"));
    const items = completeDirectoryPath("ali", cwd);
    expect(items.length).toBe(1);
    // value/description is the real target path, label is the link name.
    expect(items[0].label).toBe("alias");
    expect(items[0].value).toBe(target);
    expect(items[0].description).toBe(target);
  });
});

describe("completeDirectoryPath — determinism", () => {
  beforeEach(() => {
    inCwd("zebra");
    inCwd("Apple");
    inCwd("banana");
  });

  it("returns a stable, case-insensitive sorted order", () => {
    const a = completeDirectoryPath("", cwd);
    const b = completeDirectoryPath("", cwd);
    expect(a).toEqual(b);
    expect(a.map(i => i.label)).toEqual(["Apple", "banana", "zebra"]);
  });
});

// ---------------------------------------------------------------------------
// resolveAddedDir — /remove-dir ambiguity rules
// ---------------------------------------------------------------------------

describe("resolveAddedDir", () => {
  const makeAdded = (p: string) => ({ absolutePath: p, label: path.basename(p) });

  beforeEach(() => {
    mkdir("a/foo");
    mkdir("b/foo");
  });

  it("an exact stored path is authoritative", () => {
    const dirs = [makeAdded(rp("a/foo"))];
    const res = resolveAddedDir(rp("a/foo"), dirs, cwd);
    expect(res.ok).toBe(true);
    expect(res.absolutePath).toBe(rp("a/foo"));
  });

  it("a single basename match resolves", () => {
    const dirs = [makeAdded(rp("a/foo"))];
    const res = resolveAddedDir("foo", dirs, cwd);
    expect(res.ok).toBe(true);
    expect(res.absolutePath).toBe(rp("a/foo"));
  });

  it("rejects an ambiguous basename and lists the candidates", () => {
    const dirs = [makeAdded(rp("a/foo")), makeAdded(rp("b/foo"))];
    const res = resolveAddedDir("foo", dirs, cwd);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("ambiguous");
    expect(res.candidates).toContain(rp("a/foo"));
    expect(res.candidates).toContain(rp("b/foo"));
  });

  it("an exact path wins even when the basename is ambiguous", () => {
    const dirs = [makeAdded(rp("a/foo")), makeAdded(rp("b/foo"))];
    const res = resolveAddedDir(rp("a/foo"), dirs, cwd);
    expect(res.ok).toBe(true);
    expect(res.absolutePath).toBe(rp("a/foo"));
  });

  it("returns notfound for an unknown label", () => {
    const dirs = [makeAdded(rp("a/foo"))];
    const res = resolveAddedDir("nope", dirs, cwd);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("notfound");
  });
});
