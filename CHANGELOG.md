# Changelog

## 2.1.0

### Claude-style path completion for `/add-dir` (#6)

- **breaking:** Removed the suggestion engine and the `/suggest-dirs` command. There is no more sibling/workspace/dependency/Docker/submodule/Gradle/Maven/etc. heuristic discovery.
- **breaking:** Removed label-based resolution for `/add-dir`. A bare name is now treated as a path, not matched against project suggestions.
- **feat:** `/add-dir` now has filesystem-path completion (`Tab`): `~` is expanded, relative paths resolve against the session cwd, results are directories only, and symlinks canonicalize to their real target. Spaces are handled deterministically.
- **feat:** `/add-dir` with no argument prompts for a path (no ecosystem scan).
- **feat:** `/remove-dir` rejects an ambiguous basename and lists the candidate absolute paths; an exact stored path remains authoritative.
- **test:** Replaced the suggestion unit/benchmark suites with `tests/completion.test.ts` covering absolute/relative/`~` completion, spaces, symlink canonicalization, and ambiguous-basename removal.

### Session-scoped lifecycle & native skill discovery (#5)

- **breaking (behavior):** Runtime-added directories are no longer restored on `startup`, `/new`, `/resume`, or `/fork` — they live in the current session only, matching the Claude Code `/add-dir` baseline. They still survive an in-process `/reload`.
- **breaking (behavior):** Removed the `/tmp/pi-add-dir-<hash>.json` temp-file state entirely, along with `cwdHash`, the temp read/write/remove helpers, `currentCwd`, the `crypto`/`os` imports, and the `session_shutdown` cleanup.
- State reconstruction now keys off `session_start.reason`: only `"reload"` rebuilds from session entries. `startup`/`new`/`resume`/`fork` start empty.
- Reconstruction scans `sessionManager.getEntries()` (session-wide, latest `add-dir:state` wins), not just the active branch.
- Removed the `session_tree` reconstruction: Pi does not emit `resources_discover` after tree navigation, so branch-local state would desync the widget/context from active `/skill:name` commands. The directory set is session-wide.
- `resources_discover` now returns **skill-root directories** (`<dir>/.pi/skills`, `<dir>/.agents/skills`, `<dir>/.claude/skills`) instead of enumerating `SKILL.md` children. Pi's native recursive loader handles symlinks, frontmatter validation, root markdown skills, diagnostics, and collisions.
- `/remove-dir` now reloads **unconditionally** on success (a stale filesystem check could otherwise leave deleted skills registered); `/add-dir` reloads when the added dir has any supported skill root. Both treat `ctx.reload()` as terminal.
- `ctx.cwd` is never changed.
- Tests updated: removed temp-state and skill-enumeration specs; added specs for skill-root detection, `collectSkillRoots`, session-wide reload-state selection, and a guard that no temp file is created.

Public commands are now `/add-dir`, `/remove-dir`, and `/dirs`.

## 2.0.0

### Align with Claude Code `/add-dir` baseline (#2, #4)

- **breaking:** Removed the `add_directory` and `search_external_files` LLM tools. Pi's built-in file tools already operate on absolute paths, so dedicated model tools were redundant and only added schema/prompt cost.
- **breaking:** Removed `.pi/extensions` detection, scanning, scoring bonus, setup hints, and the `extensionPaths` field. Adding a directory no longer recommends enabling executable code from it — this plugin intentionally does not load extensions, package settings, hooks, MCP config, prompts, themes, chains, or arbitrary project settings from added directories.
- **breaking:** Dropped the `typebox` runtime/dev dependency (no remaining code uses it).
- Docs, demo, and limitations updated to describe only command-driven directory registration.

What remains: `/add-dir`, `/suggest-dirs`, `/remove-dir`, `/dirs`, AGENTS.md/CLAUDE.md system-prompt injection, native skill discovery via `resources_discover`, and the active-dirs widget.

## 1.4.0

### Compatibility with pi 0.81+ (`@earendil-works`)

- **breaking (runtime):** peer/dev dependencies moved from `@mariozechner/pi-*` + `@sinclair/typebox` to `@earendil-works/pi-*` + `typebox` (pi 0.81.x)
- **fix:** drop obsolete `session_switch` / `session_fork` handlers — switch/fork now rebind via `session_shutdown` + `session_start`
- **fix:** `resources_discover` prefers in-memory dir state (event now fires after `session_start`)
- **fix:** tool-triggered skill reload uses `sendUserMessage("/reload", { deliverAs: "followUp" })` without the dummy message + `setTimeout` race

## 1.3.1

- **fix:** `ctx.ui.select` returns the selected string, not an index — all select handlers (`/add-dir`, `/suggest-dirs`, `/remove-dir`) now use `indexOf` to find the match

## 1.3.0

### Label-Based Directory Resolution & Interactive Suggestions

- **feat:** `/add-dir xshop` now resolves labels from suggestions — no need to type full paths after seeing `/suggest-dirs`
- **feat:** `/suggest-dirs` is now interactive — pick a directory and it's added immediately
- **feat:** `add_directory` LLM tool supports label resolution — subagents can pass `{path: "xshop"}` instead of absolute paths
- **refactor:** Extracted `resolveInputPath` helper shared across commands and tools
- **fix:** Release workflow — `generate_release_notes` was overriding `body_path`, changelog now appears in GitHub releases

## 1.2.1

- **fix:** Ship `.npmrc` with `omit=dev` — prevents 259 devDependency packages from being installed alongside the extension. Zero runtime dependencies.

## 1.2.0

### Smart Directory Suggestions

- **feat:** `/add-dir` without arguments now shows an interactive picker with smart suggestions
- **feat:** New `/suggest-dirs` command to list all suggestions with relevance scores
- **feat:** Suggestion engine with 18 heuristic sources across 16 ecosystems:
  - **Workspaces:** npm, pnpm (`pnpm-workspace.yaml`), Cargo, Go (`go.work`), uv Python (`[tool.uv.workspace]`)
  - **Local deps:** npm `file:`/`link:`/`portal:`, Gemfile `path:`, Cargo `path =`, Python `file:`, Composer `path`, pubspec.yaml `path:`, Swift PM `.package(path:)`, Elixir `{:dep, path:}`
  - **Build tools:** Gradle `include()`, Maven `<modules>`, TypeScript project references, Docker Compose `build.context`
  - **SCM:** Git submodules (`.gitmodules`)
  - **Project detection:** Sibling projects with smart filtering (git root sharing, context file boost, >3 threshold)
- **feat:** Context file boost — directories with `AGENTS.md`/`CLAUDE.md`/skills get higher scores
- **feat:** Ancestor exclusion — won't suggest a directory you're already inside
- **perf:** Pre-scan optimization — single `readdirSync` per directory level instead of per-file stat calls
- **perf:** Git root caching — avoids redundant upward walks for sibling checks
- **feat:** Improved Ruby support — `Rakefile` project marker, `path:` matched anywhere in gem options, `gemspec path:` directive parsing
- **test:** 62 unit tests + 43 benchmark scenarios, F1=1.0 precision/recall

## 1.1.0

### Hardening & Polish

- **fix:** Widget now truncates to terminal width — prevents TUI crash when dir labels exceed available space
- **fix:** Removed `_add-dir-reload` internal command from autocomplete — reload now uses `sendMessage` + `sendUserMessage`
- **fix:** Temp state files (`/tmp/pi-add-dir-*.json`) are cleaned up on `session_shutdown`
- **fix:** Removed emoji from extension hint text to avoid pi-powerline-footer width overflow
- **feat:** Context injection is cached — filesystem is only re-scanned when directories change, not every turn
- **feat:** `/remove-dir` now supports tab-completion for added directory labels/paths
- **chore:** Added LICENSE file (MIT)
- **chore:** Fixed README install URL (was hardcoded local path)
- **chore:** Updated `.gitignore` to include `node_modules` and `dist`

## 1.0.1

### Fix Limitations (#1)

- **feat:** External skills now register as native `/skill:name` commands via `resources_discover`
- **feat:** New `search_external_files` LLM tool — search files across all external directories
- **feat:** Extension detection — scans `.pi/extensions/` and shows setup instructions
- **fix:** Auto-reload when adding/removing dirs with skills

## 1.0.0

### Initial Release

- `/add-dir`, `/remove-dir`, `/dirs` commands
- `add_directory` LLM tool
- System prompt injection for AGENTS.md, CLAUDE.md, and skills
- Widget showing active external directories
- Session persistence via `appendEntry`
