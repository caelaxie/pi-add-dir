/**
 * Filesystem path completion for `/add-dir`.
 *
 * Mirrors Claude Code's path-first `/add-dir [path]` UX: partial directory-path
 * suggestions with `Tab` acceptance. No sibling/project scoring, no ecosystem
 * manifest parsing — just the directories that exist under the typed prefix.
 *
 * - `~` and `~/...` are expanded to the home directory before canonicalization.
 * - Relative prefixes resolve against `cwd`.
 * - Results are directories only; the absolute canonical path is used as the
 *   description and inserted value, so spaces and symlinks behave deterministically.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Completion result shape (matches pi-tui's AutocompleteItem). */
export interface DirCompletionItem {
  /** Text inserted in place of the typed prefix when the completion is accepted */
  value: string;
  /** Short label shown in the suggestion list (directory entry name) */
  label: string;
  /** Full absolute path shown alongside the label */
  description: string;
}

function dirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Canonical real path, falling back to the resolved path if the target is gone. */
function canonicalize(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Expand a leading `~` or `~/...` to the home directory. Leaves everything else
 * (including `~otheruser`, which has no portable meaning here) untouched.
 */
function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2));
  return input;
}

/**
 * Split a typed prefix into the directory to search and the entry-name filter.
 *
 * A trailing slash (or an empty/whole-directory prefix) means "list this
 * directory's children". Anything else is split into dirname + basename so the
 * user can type `foo` to filter among the parent's children.
 */
function splitPrefix(prefix: string, cwd: string): { searchDir: string; filter: string } {
  const expanded = expandHome(prefix);
  const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded);

  // Whole-directory prefixes (empty, home, cwd, or anything trailing a slash)
  // list the directory's own children rather than filtering its parent.
  if (
    prefix === "" ||
    prefix === "~" ||
    prefix === "~/" ||
    prefix === "." ||
    prefix === "./" ||
    prefix.endsWith("/")
  ) {
    return { searchDir: resolved, filter: "" };
  }
  return { searchDir: path.dirname(resolved), filter: path.basename(resolved) };
}

/**
 * Generate directory completions for a `/add-dir` argument prefix.
 *
 * Deterministic: for a given `(prefix, cwd, fs state)` the same entries come
 * back in the same order. Hidden directories are excluded unless the filter
 * itself starts with `.`. Symlinked directories canonicalize to their real
 * target path so the inserted value matches what gets stored on add.
 */
export function completeDirectoryPath(prefix: string, cwd: string): DirCompletionItem[] {
  if (!dirExists(cwd)) return [];

  const { searchDir, filter } = splitPrefix(prefix ?? "", cwd);
  if (!dirExists(searchDir)) return [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(searchDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const lower = filter.toLowerCase();
  const showHidden = filter.startsWith(".");

  const items: DirCompletionItem[] = [];
  for (const entry of entries) {
    // withFileTypes + isDirectory() follows the entry type; a symlink to a
    // directory reports as a directory here, and canonicalize() resolves it.
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (!showHidden && entry.name.startsWith(".")) continue;
    if (!entry.name.toLowerCase().startsWith(lower)) continue;

    const entryPath = path.join(searchDir, entry.name);
    // Skip broken symlinks / unreadable entries.
    if (!dirExists(entryPath)) continue;

    const canonical = canonicalize(entryPath);
    items.push({
      value: canonical,
      label: entry.name,
      description: canonical,
    });
  }

  // Deterministic order: case-insensitive by label, then by canonical path.
  items.sort(
    (a, b) =>
      a.label.toLowerCase().localeCompare(b.label.toLowerCase()) ||
      a.description.localeCompare(b.description),
  );

  return items;
}

export interface ResolveAddedDirResult {
  ok: boolean;
  absolutePath?: string;
  /** Ambiguous basename candidates (absolute paths) when ok === false and reason === "ambiguous" */
  candidates?: string[];
  reason?: "notfound" | "ambiguous";
}

/**
 * Resolve a `/remove-dir` argument against the already-added directories.
 *
 * An exact stored path is authoritative. Otherwise a single basename match
 * resolves; if two or more stored directories share the basename, the label is
 * rejected as ambiguous and their absolute paths are surfaced. Relative inputs
 * are resolved against `cwd` before matching.
 */
export function resolveAddedDir(
  input: string,
  addedDirs: { absolutePath: string; label: string }[],
  cwd: string,
): ResolveAddedDirResult {
  const trimmed = input.trim();

  // 1. Exact stored-path match (authoritative).
  const exact = addedDirs.find(d => d.absolutePath === trimmed);
  if (exact) return { ok: true, absolutePath: exact.absolutePath };

  // 2. Resolve as a path (relative against cwd, canonicalized) and match.
  const resolved = canonicalize(
    path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed),
  );
  const byPath = addedDirs.find(d => d.absolutePath === resolved);
  if (byPath) return { ok: true, absolutePath: byPath.absolutePath };

  // 3. Basename/label match — ambiguous if two or more share it.
  const byLabel = addedDirs.filter(d => d.label === trimmed);
  if (byLabel.length === 1) return { ok: true, absolutePath: byLabel[0].absolutePath };
  if (byLabel.length > 1) {
    return { ok: false, reason: "ambiguous", candidates: byLabel.map(d => d.absolutePath) };
  }

  return { ok: false, reason: "notfound" };
}
