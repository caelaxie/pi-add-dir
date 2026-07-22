/**
 * pi-add-dir — Add external directories to your pi session.
 *
 * Loads AGENTS.md / CLAUDE.md and discovers skills from added directories,
 * Loads AGENTS.md / CLAUDE.md from added directories and injects them into the
 * system prompt every turn. Skill roots are delegated to pi's native recursive
 * loader. Runtime state lives only in the current session: it survives an
 * in-process /reload (reconstructed from session entries) but is not restored
 * across startup/new/resume/fork.
 *
 * Skills from external directories are registered natively via the
 * `resources_discover` event, making them available as `/skill:name` commands.
 *
 * Commands:
 *   /add-dir <path>     — add an external directory
 *   /add-dir            — interactive mode with suggestions
 *   /suggest-dirs       — show directory suggestions
 *   /remove-dir [path]  — remove a directory (interactive if no path)
 *   /dirs               — list all added directories
 *
 * Widget:
 *   Shows active external directories above the editor
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import * as fs from "node:fs";
import * as path from "node:path";
import { suggestDirectories } from "./suggestions.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface AddedDir {
  /** Absolute path to the directory */
  absolutePath: string;
  /** Display label (basename or user-provided alias) */
  label: string;
  /** Timestamp when added */
  addedAt: number;
}

interface DirContext {
  /** Path to the directory */
  dir: string;
  /** Content of AGENTS.md if found */
  agentsMd: string | null;
  /** Content of CLAUDE.md if found */
  claudeMd: string | null;
  /** Whether any supported skill-root directory exists (discovery delegated to pi) */
  hasSkillRoot: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CONTEXT_FILES = ["AGENTS.md", "CLAUDE.md"];

// Directories where skills live, relative to a project root
const SKILL_DIRS = [
  ".pi/skills",
  ".agents/skills",
  ".claude/skills",
];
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

/**
 * Scan a directory for context files (AGENTS.md, CLAUDE.md) and skills.
 */
function scanDirContext(dir: string): DirContext {
  const ctx: DirContext = {
    dir,
    agentsMd: null,
    claudeMd: null,
    hasSkillRoot: false,
  };

  // Read context files from root and .pi/ subdirectory
  for (const name of CONTEXT_FILES) {
    const content = readFileSafe(path.join(dir, name));
    if (name === "AGENTS.md") ctx.agentsMd = content;
    if (name === "CLAUDE.md") ctx.claudeMd = content;
  }

  // Also check .pi/ subdirectory for context files
  for (const name of CONTEXT_FILES) {
    const piContent = readFileSafe(path.join(dir, ".pi", name));
    if (piContent) {
      if (name === "AGENTS.md") ctx.agentsMd = (ctx.agentsMd ?? "") + "\n\n" + piContent;
      if (name === "CLAUDE.md") ctx.claudeMd = (ctx.claudeMd ?? "") + "\n\n" + piContent;
    }
  }

  // Skill roots — presence only. pi's native loader handles recursive discovery,
  // symlinks, frontmatter validation, root markdown skills, diagnostics, and
  // collisions from the directories we return via resources_discover.
  ctx.hasSkillRoot = SKILL_DIRS.some(skillDir => dirExists(path.join(dir, skillDir)));

  return ctx;
}

/**
 * Collect existing skill-root directories from a list of added directories.
 * Returned via resources_discover so pi's native recursive loader handles
 * skill discovery (symlinks, frontmatter validation, collisions, etc.).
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

// ---------------------------------------------------------------------------
// Context injection cache — avoids re-scanning the filesystem every turn
// ---------------------------------------------------------------------------

let contextCache: { dirs: string; injection: string } | null = null;

/**
 * Invalidate the context injection cache.
 * Called when dirs are added/removed so the next turn re-scans.
 */
function invalidateContextCache(): void {
  contextCache = null;
}

/**
 * Build the system prompt injection from all added directories.
 * Cached by directory list — only re-scans when dirs change.
 */
function buildContextInjection(dirs: AddedDir[]): string {
  if (dirs.length === 0) return "";

  // Cache key: sorted absolute paths
  const cacheKey = dirs.map(d => d.absolutePath).sort().join("\0");
  if (contextCache && contextCache.dirs === cacheKey) {
    return contextCache.injection;
  }

  const sections: string[] = [];
  sections.push("\n\n## External Directories (added via pi-add-dir)");
  sections.push(`\nThe following ${dirs.length} external director${dirs.length === 1 ? "y is" : "ies are"} included in this session. You can read, edit, and write files in these directories using absolute paths.\n`);

  for (const dir of dirs) {
    const ctx = scanDirContext(dir.absolutePath);
    sections.push(`### 📁 ${dir.label} — \`${dir.absolutePath}\``);

    // Context files
    if (ctx.agentsMd) {
      sections.push(`\n#### AGENTS.md (from ${dir.label})\n${ctx.agentsMd}`);
    }
    if (ctx.claudeMd) {
      sections.push(`\n#### CLAUDE.md (from ${dir.label})\n${ctx.claudeMd}`);
    }

    // Skills — discovery is delegated to pi's native loader; just note presence.
    // pi already injects registered skill descriptions into the system prompt.
    if (ctx.hasSkillRoot) {
      sections.push(`\n#### Skills from ${dir.label}: registered natively as \`/skill:name\` commands.`);
    }

    // Summary of directory contents
    try {
      const entries = fs.readdirSync(dir.absolutePath, { withFileTypes: true });
      const topLevel = entries
        .filter(e => !e.name.startsWith(".") || e.name === ".pi" || e.name === ".agents")
        .slice(0, 20)
        .map(e => `${e.isDirectory() ? "📂" : "📄"} ${e.name}`);
      if (topLevel.length > 0) {
        sections.push(`\n<details><summary>Top-level contents</summary>\n\n${topLevel.join("\n")}\n</details>`);
      }
    } catch {
      // Skip if unreadable
    }
  }

  const injection = sections.join("\n");
  contextCache = { dirs: cacheKey, injection };
  return injection;
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function addDirExtension(pi: ExtensionAPI) {
  // Per-session state
  let addedDirs: AddedDir[] = [];

  // -----------------------------------------------------------------------
  // Resources discovery — register external skills natively
  // -----------------------------------------------------------------------

  // session_start fires before resources_discover, so addedDirs is already
  // reconstructed in memory. No temp-file sync needed.
  pi.on("resources_discover", () => {
    if (addedDirs.length === 0) return;

    const skillRoots = collectSkillRoots(addedDirs);
    if (skillRoots.length === 0) return;

    return { skillPaths: skillRoots };
  });

  // -----------------------------------------------------------------------
  // State reconstruction
  // -----------------------------------------------------------------------

  function reconstructState(ctx: ExtensionContext, reason: "startup" | "reload" | "new" | "resume" | "fork") {
    addedDirs = [];

    // Only an in-process /reload reconstructs runtime state. startup/new/resume/fork
    // start with no runtime-added directories (matching the Claude Code baseline).
    if (reason === "reload") {
      // Session-wide: scan every entry (not just the active branch) and take the
      // latest add-dir:state. The directory set is shared across the whole session.
      const entries = ctx.sessionManager.getEntries();
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry.type === "custom" && entry.customType === "add-dir:state") {
          addedDirs = (entry.data as { dirs?: AddedDir[] } | undefined)?.dirs ?? [];
          break;
        }
      }
    }

    // Invalidate cache since we may have switched sessions
    invalidateContextCache();

    updateWidget(ctx);
  }

  function persistState() {
    pi.appendEntry("add-dir:state", { dirs: addedDirs });
  }

  // -----------------------------------------------------------------------
  // Widget — width-aware to prevent TUI overflow crashes
  // -----------------------------------------------------------------------

  function updateWidget(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;

    if (addedDirs.length === 0) {
      ctx.ui.setWidget("add-dir", undefined);
      return;
    }

    ctx.ui.setWidget("add-dir", (_tui, theme) => {
      return {
        dispose() {},
        invalidate() {},
        render(width: number): string[] {
          const prefix = theme.fg("accent", "📂");
          const count = theme.fg("muted", ` ${addedDirs.length} external dir${addedDirs.length === 1 ? "" : "s"}`);
          const sep = theme.fg("dim", " │ ");
          const suffix = theme.fg("dim", "  (/dirs to manage)");

          const dirLabels = addedDirs.map(d => theme.fg("text", d.label)).join(theme.fg("dim", ", "));

          const fullLine = ` ${prefix}${count}${sep}${dirLabels}${suffix}`;
          const fullWidth = visibleWidth(fullLine);

          if (fullWidth <= width) {
            return [fullLine];
          }

          // Truncate dir labels to fit — keep prefix/count/sep/suffix, shrink the middle
          const withoutLabels = ` ${prefix}${count}${sep}`;
          const overhead = visibleWidth(withoutLabels) + visibleWidth(suffix);
          const available = width - overhead;

          if (available > 5) {
            const truncatedLabels = truncateToWidth(dirLabels, available, "…");
            return [`${withoutLabels}${truncatedLabels}${suffix}`];
          }

          // Extremely narrow — just show count
          const minimal = ` ${prefix}${count}`;
          return [truncateToWidth(minimal, width, "…")];
        },
      };
    });
  }

  // -----------------------------------------------------------------------
  // Core operations
  // -----------------------------------------------------------------------

  /**
   * Resolve a user-provided input that might be a label (e.g. "xshop")
   * instead of a real path. Checks suggestions for a matching label
   * when the input doesn't resolve to an existing directory.
   */
  function resolveInputPath(input: string, cwd: string): string {
    // If it resolves to an existing dir, use it as-is
    if (dirExists(resolveDir(input, cwd))) return input;

    // If it looks like a plain name (no separators, not relative), check suggestions
    if (!path.isAbsolute(input) && !input.includes(path.sep) && !input.startsWith(".")) {
      const suggestions = suggestDirectories({
        cwd,
        alreadyAdded: addedDirs.map(d => d.absolutePath),
      });
      const match = suggestions.find(s => s.label === input);
      if (match) return match.absolutePath;
    }

    return input;
  }

  function addDir(dirPath: string, cwd: string, ctx: ExtensionContext): {
    ok: boolean;
    message: string;
    hasSkillRoot: boolean;
  } {
    const absolutePath = resolveDir(dirPath, cwd);

    if (!dirExists(absolutePath)) {
      return { ok: false, message: `Directory does not exist: ${absolutePath}`, hasSkillRoot: false };
    }

    // Check for duplicates
    if (addedDirs.some(d => d.absolutePath === absolutePath)) {
      return { ok: false, message: `Already added: ${absolutePath}`, hasSkillRoot: false };
    }

    // Check it's not the current cwd
    const resolvedCwd = resolveDir(cwd, cwd);
    if (absolutePath === resolvedCwd) {
      return { ok: false, message: `That's the current working directory — already in scope.`, hasSkillRoot: false };
    }

    const label = path.basename(absolutePath);
    addedDirs.push({ absolutePath, label, addedAt: Date.now() });
    invalidateContextCache();
    persistState();
    updateWidget(ctx);

    // Report what was found
    const dirCtx = scanDirContext(absolutePath);
    const found: string[] = [];
    if (dirCtx.agentsMd) found.push("AGENTS.md");
    if (dirCtx.claudeMd) found.push("CLAUDE.md");
    if (dirCtx.hasSkillRoot) found.push("skills");

    const hasSkillRoot = dirCtx.hasSkillRoot;

    const foundStr = found.length > 0 ? ` Found: ${found.join(", ")}.` : " No context files found.";
    let message = `Added ${label} (${absolutePath}).${foundStr}`;
    if (hasSkillRoot) {
      message += ` Reloading to register skills as /skill:name commands...`;
    }

    return { ok: true, message, hasSkillRoot };
  }

  function removeDir(absolutePath: string, ctx: ExtensionContext): {
    ok: boolean;
    message: string;
  } {
    const idx = addedDirs.findIndex(d => d.absolutePath === absolutePath);
    if (idx === -1) {
      return { ok: false, message: `Not found: ${absolutePath}` };
    }

    const removed = addedDirs.splice(idx, 1)[0];
    invalidateContextCache();
    persistState();
    updateWidget(ctx);

    // Removal always refreshes resources: the directory or its SKILL.md may
    // already be gone, and a stale filesystem check could leave skills registered.
    return { ok: true, message: `Removed ${removed.label} (${removed.absolutePath}). Reloading to refresh skills...` };
  }

  // -----------------------------------------------------------------------
  // Session events
  // -----------------------------------------------------------------------

  // session_start.reason drives reconstruction. Only an in-process /reload
  // restores runtime-added dirs (from session entries); startup/new/resume/fork
  // start empty. The directory set is session-wide, so we do NOT reconstruct on
  // session_tree — Pi does not emit resources_discover after tree navigation,
  // and branch-local state would desync the widget/context from active skills.
  pi.on("session_start", async (event, ctx) => reconstructState(ctx, event.reason));

  // -----------------------------------------------------------------------
  // System prompt injection
  // -----------------------------------------------------------------------

  pi.on("before_agent_start", async (event, _ctx) => {
    if (addedDirs.length === 0) return;

    const injection = buildContextInjection(addedDirs);
    return {
      systemPrompt: event.systemPrompt + injection,
    };
  });

  // -----------------------------------------------------------------------
  // Commands
  // -----------------------------------------------------------------------

  pi.registerCommand("add-dir", {
    description: "Add an external directory to this session (shows suggestions when called without args)",
    handler: async (args, ctx) => {
      let inputPath = args?.trim();

      if (!inputPath) {
        // Show suggestions when called without args
        const suggestions = suggestDirectories({
          cwd: ctx.cwd,
          alreadyAdded: addedDirs.map(d => d.absolutePath),
        });

        if (suggestions.length > 0) {
          const choices = suggestions.map(s => {
            const reasons = s.reasons.slice(0, 2).join(", ");
            return `${s.label} — ${s.absolutePath} (${reasons})`;
          });
          choices.push("📝 Enter a custom path...");

          const selected = await ctx.ui.select("Add directory:", choices);
          if (selected === undefined) return;

          const selectedIdx = choices.indexOf(selected);
          if (selectedIdx === choices.length - 1 || selectedIdx === -1) {
            // Custom path (last option or not found)
            const prompted = await ctx.ui.input("Directory path:", "");
            if (!prompted) return;
            inputPath = prompted;
          } else {
            inputPath = suggestions[selectedIdx].absolutePath;
          }
        } else {
          const prompted = await ctx.ui.input("Directory path (no suggestions found):", "");
          if (!prompted) return;
          inputPath = prompted;
        }
      }

      inputPath = resolveInputPath(inputPath, ctx.cwd);

      const result = addDir(inputPath, ctx.cwd, ctx);
      ctx.ui.notify(result.message, result.ok ? "info" : "error");

      // Reload (terminal) when skills may need registering.
      if (result.ok && result.hasSkillRoot) {
        await ctx.reload();
      }
    },
  });

  pi.registerCommand("suggest-dirs", {
    description: "Show directory suggestions based on project structure",
    handler: async (_args, ctx) => {
      const suggestions = suggestDirectories({
        cwd: ctx.cwd,
        alreadyAdded: addedDirs.map(d => d.absolutePath),
      });

      if (suggestions.length === 0) {
        ctx.ui.notify("No suggestions found. Try /add-dir <path> to add manually.", "info");
        return;
      }

      const choices = suggestions.map(s => {
        const score = Math.round(s.score * 100);
        const reasons = s.reasons.slice(0, 2).join(", ");
        return `${s.label} (${score}%) — ${reasons}`;
      });

      const selected = await ctx.ui.select("Suggested directories — pick to add:", choices);
      if (selected === undefined) return;

      const selectedIdx = choices.indexOf(selected);
      if (selectedIdx === -1) return;

      const picked = suggestions[selectedIdx];
      if (!picked) return;

      const result = addDir(picked.absolutePath, ctx.cwd, ctx);
      ctx.ui.notify(result.message, result.ok ? "info" : "error");

      if (result.ok && result.hasSkillRoot) {
        await ctx.reload();
      }
    },
  });

  pi.registerCommand("remove-dir", {
    description: "Remove an external directory from this session",
    getArgumentCompletions(prefix: string) {
      if (addedDirs.length === 0) return null;
      const lower = prefix.toLowerCase();
      return addedDirs
        .filter(d => d.label.toLowerCase().startsWith(lower) || d.absolutePath.toLowerCase().startsWith(lower))
        .map(d => ({ label: d.label, value: d.absolutePath, description: d.absolutePath }));
    },
    handler: async (args, ctx) => {
      if (addedDirs.length === 0) {
        ctx.ui.notify("No external directories added.", "info");
        return;
      }

      let absolutePath: string | undefined;

      if (args?.trim()) {
        // Support both labels and paths
        const input = args.trim();
        const byLabel = addedDirs.find(d => d.label === input);
        absolutePath = byLabel ? byLabel.absolutePath : resolveDir(input, ctx.cwd);
      } else {
        // Interactive: pick from list
        const choices = addedDirs.map(d => `${d.label} — ${d.absolutePath}`);
        const selected = await ctx.ui.select("Remove which directory?", choices);
        if (selected === undefined) return;
        const selectedIdx = choices.indexOf(selected);
        const selectedDir = selectedIdx >= 0 ? addedDirs[selectedIdx] : undefined;
        absolutePath = selectedDir?.absolutePath;
      }

      if (!absolutePath) return;

      const result = removeDir(absolutePath, ctx);
      ctx.ui.notify(result.message, result.ok ? "info" : "error");

      // Removal always refreshes resources (terminal).
      if (result.ok) {
        await ctx.reload();
      }
    },
  });

  pi.registerCommand("dirs", {
    description: "List all external directories in this session",
    handler: async (_args, ctx) => {
      if (addedDirs.length === 0) {
        ctx.ui.notify("No external directories added. Use /add-dir <path> to add one.", "info");
        return;
      }

      const lines: string[] = [`External directories (${addedDirs.length}):\n`];
      for (const dir of addedDirs) {
        const dirCtx = scanDirContext(dir.absolutePath);
        const badges: string[] = [];
        if (dirCtx.agentsMd) badges.push("AGENTS.md");
        if (dirCtx.claudeMd) badges.push("CLAUDE.md");
        if (dirCtx.hasSkillRoot) badges.push("skills");

        lines.push(`  📂 ${dir.label}`);
        lines.push(`     ${dir.absolutePath}`);
        if (badges.length > 0) {
          lines.push(`     Found: ${badges.join(", ")}`);
        }
        if (dirCtx.hasSkillRoot) lines.push("     Skills: registered natively (/skill:name)");
        lines.push("");
      }

      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
