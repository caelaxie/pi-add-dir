<div align="center">

# pi-add-dir

### Add external directories to your pi session

**[Install](#install)** · **[Usage](#usage)** · **[How it works](#how-it-works)**

</div>

Add directories from outside your current working directory to a pi session. Their `AGENTS.md`, `CLAUDE.md`, and skills are automatically loaded into context every turn — so the agent understands both projects at once.

Skills from external directories are registered natively as `/skill:name` commands via pi's `resources_discover` event.

---

<p align="center">
  <img src="demo.svg" alt="pi-add-dir in action" width="820">
</p>

## Install

```bash
pi install npm:pi-add-dir
```

Or from git:

```bash
pi install https://github.com/itisbryan/pi-add-dir
```

Then `/reload` in pi.

## Usage

### Commands

| Command | Description |
|---------|-------------|
| `/add-dir <path>` | Add an external directory to this session (path-prefix completion) |
| `/add-dir` | Prompt for a directory path |
| `/remove-dir [path]` | Remove a directory (interactive picker if no path, path/label completion) |
| `/dirs` | List all added directories with their detected context |

### Examples

```
/add-dir /Users/me/other-project
/add-dir ../shared-library
/add-dir ~/Desktop/design-system
/dirs
/remove-dir /Users/me/other-project
```

### Path completion

Type a path after `/add-dir` and press `Tab` to complete it from the filesystem, just like Claude Code:

- Absolute paths — `/add-dir /Users/me/other-project`
- Relative paths (resolved against your cwd) — `/add-dir ../shared-library`
- Home directory — `~` expands, so `/add-dir ~/Desktop/design-system` works
- Directories only — files and nonexistent paths are rejected
- Symlinks are canonicalized to their real target

Directory names with spaces are handled correctly. When you run `/add-dir` with no argument, you're prompted for a path — no project scanning runs.

### Widget

When directories are added, a widget appears above the editor:

```
📂 2 external dirs │ other-project, shared-library  (/dirs to manage)
```

The widget automatically truncates to fit your terminal width.

## How It Works

```
┌─────────────────────────────────────────────────────────┐
│  pi session (cwd: /my-project)                          │
│                                                         │
│  /add-dir /other-project                                │
│     │                                                   │
│     ├─► Scans /other-project for:                       │
│     │     AGENTS.md, CLAUDE.md                          │
│     │     .pi/skills/, .agents/skills/, .claude/skills/ │
│     │                                                   │
│     ├─► Lives in the live session (survives /reload)    │
│     │                                                   │
│     ├─► Returns skill-root dirs via resources_discover  │
│     │   (pi's native loader recurses; auto-reload on    │
│     │   add-with-skills and on every /remove-dir)       │
│     │                                                   │
│     └─► Every turn: injects found context files         │
│         into the system prompt via                      │
│         before_agent_start event                        │
│                                                         │
│  Agent now knows both projects' rules & conventions     │
│  Agent can read/edit/write files in /other-project      │
│  using absolute paths (always worked — now it has       │
│  the context to do it intelligently)                    │
│                                                         │
│  Skills from /other-project work as /skill:name         │
│  commands, just like local skills                       │
└─────────────────────────────────────────────────────────┘
```

### What gets injected

For each added directory, the extension reads:

| File | Location(s) checked |
|------|---------------------|
| `AGENTS.md` | `<dir>/AGENTS.md`, `<dir>/.pi/AGENTS.md` |
| `CLAUDE.md` | `<dir>/CLAUDE.md`, `<dir>/.pi/CLAUDE.md` |
| Skills | Skill-root dirs `<dir>/.pi/skills`, `<dir>/.agents/skills`, `<dir>/.claude/skills` are returned to pi's native recursive loader |

Context files are appended to the system prompt on every turn (cached — filesystem is only re-scanned when directories change).

Skills are registered natively with pi via the `resources_discover` event, so they appear as `/skill:name` commands with full autocomplete support.

### Session lifecycle

Added directories live in the **current session only** — this matches the Claude Code `/add-dir` baseline. Specifically:

- Runtime additions are kept in memory and are **not** restored on `startup`, `/new`, `/resume`, or `/fork`.
- They **do** survive an in-process `/reload`: the set is reconstructed from the session's `add-dir:state` entries.
- The directory set is session-wide (shared across branches), so navigating the session tree never desyncs the widget/context from the active `/skill:name` commands.
- `ctx.cwd` is never changed.
- There is **no temp-file state** — `/tmp/pi-add-dir-*.json` is gone.

### Performance

Context injection is cached — the filesystem is only re-scanned when directories are added or removed, not on every turn. This keeps the `before_agent_start` hook fast.

### Auto-reload behavior

- Adding a directory that has any supported skill root triggers a reload so new skills register as `/skill:name`.
- **Every** successful `/remove-dir` triggers a reload, unconditionally — the directory or its `SKILL.md` may already be deleted, and a reload is the only way to guarantee stale skills are unregistered.
- Reloads are terminal for the command handler. They're brief and preserve your session state.

## Limitations

| Works ✅ | Platform limitation ❌ |
|---|---|
| AGENTS.md / CLAUDE.md loaded into system prompt | `@` file fuzzy search doesn't include external dirs¹ |
| Skills registered as native `/skill:name` commands | Can't change `ctx.cwd` at runtime² |
| Agent can read/edit/write any path | |
| Survives in-process `/reload` | Not restored on startup/new/resume/fork³ |

**Notes:**
1. The `@` file picker is a TUI-level feature that can't be extended from an extension. Use absolute paths to reference files in external directories — pi's built-in file tools already support them.
2. `ctx.cwd` is read-only in the pi extension API. The agent uses absolute paths for external directories, which works well in practice.
3. Pi 0.81 forks from a single branch and has no public handoff API for extension state, so runtime-added dirs cannot be carried across a fork. Re-add them (or pass them via the startup flag) after forking.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

MIT
