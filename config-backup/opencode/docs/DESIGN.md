# PlainTasks × OpenCode integration — design

Date: 2026-11-26
Status: implemented and verified

## Intent

Make each repo's `tasks.todo` a shared project board: Zed's PlainTasks
extension can render and edit it, and OpenCode agents can list, create,
complete, cancel, reopen, move, and archive tasks through native tools.

Zed is optional. The plugin is loaded by OpenCode, not Zed, so the same tools
work in the terminal TUI, CLI, desktop app, or OpenCode running inside any
editor. The file itself is plain text and can be viewed or edited anywhere.

Sections are project-specific workstreams, not just code modules. They may be
`Frontend`/`Backend`, but equally `Client`, `Specs`, `Admin`, or anything else
the project needs. `Inbox` and `Archive` are the only built-in defaults.

## Approaches considered

- **A. OpenCode plugin with native tools (chosen).** Tools are always visible,
  need no shell permission, and resolve the repo root from session context.
- B. `tasks` CLI plus a skill. Portable, but relies on skill loading and shell
  calls; less discoverable.
- C. Instructions only. No code, but leaves formatting, matching, and
  timestamps to the model.

## Location and file model

- Task file: `<repo-root>/tasks.todo`.
- Repo root comes from the OpenCode tool context (`worktree`, then
  `directory`), falling back to the nearest ancestor with `.git`, then the
  current directory.
- A new file is created as:

```text
Inbox:
Archive:
```

- Section names are data from the file: arbitrary names, any nesting depth,
  no hardcoded Frontend/Backend. Matching is case-insensitive; existing casing
  is preserved.
- Section paths use `/` in tool arguments, e.g. `Nested Projects/Frontend`.
- Task lines follow the extension's grammar: indentation, one of `☐` / `✔` /
  `✘`, at least one space or tab, then non-empty content. A bare `☐` line is a
  note, not a task.
- A task belongs to the nearest preceding project header with smaller
  indentation; tasks with no such header belong to `(root)`.
- A task's indented block — notes and nested subtasks — moves with it during
  `tasks_move`, `tasks_cancel` (auto-archive), and `tasks_archive`.
- Only task blocks being operated on are modified. Other section headers,
  notes, indentation, blank lines, tags, and line endings are preserved.
- Line endings: LF, CRLF, and CR are detected and preserved per file. Mixed
  endings normalize to the file's existing style (CRLF if present, else CR,
  else LF).
- Mid-word `@` (for example an email address) is treated as task text, not a
  tag, for matching and tag filters.
- New tasks go at the end of the target section's block, indented two spaces
  deeper than the section header. Missing top-level sections are created at
  EOF; a missing nested path requires its parent to exist.
- Writes are atomic (temp file + rename). Updates are serialized per file
  within the OpenCode process.

## Tools

| Tool | Args | Behavior |
|---|---|---|
| `tasks_list` | `section?`, `tag?`, `include_completed?`, `include_archived?` | Lists open tasks grouped by section path, with line numbers and tags. Hides `Archive` unless requested. No file → empty result with hint. |
| `tasks_add` | `title`, `section?` (default `Inbox`), `tags?` | Adds `☐ <title>` at the end of the section's block. Creates the file template and/or a missing top-level section when needed. |
| `tasks_done` | `task` | Sets `✔` and appends `@done(YY-MM-DD HH:MM)`. Idempotent; task stays in its section. |
| `tasks_cancel` | `task` | Sets `✘`, appends `@cancelled(YY-MM-DD HH:MM)`, then immediately moves the task and its indented block to `Archive`. |
| `tasks_reopen` | `task`, `section?` | Restores `☐`, removes only `@done(...)` / `@cancelled(...)`, and returns an archived task to `Inbox` or the given section. |
| `tasks_move` | `task`, `section` | Moves the task and its indented block to the end of the target section's block, re-indented. |
| `tasks_archive` | `section?` | Moves completed/cancelled tasks from the selected section (default: all active sections) to `Archive`, preserving order and tags. Useful for done tasks and for cancels made in Zed. |

Matching is case-insensitive against the task text (with and without tags).
An exact full-title match wins. Multiple matches return numbered candidates
and change nothing. No match returns an error and changes nothing.

## Defaults and section behavior

- `Inbox` is the default target when `section` is omitted. It is a normal
  section, not a hardcoded taxonomy.
- `Archive` is a normal section reserved as the archive destination, kept as
  the last top-level section. New top-level sections are placed before it, and
  writes move an existing Archive to the end if other top-level sections follow.
  `tasks_cancel` archives automatically; `tasks_done` leaves the task's section
  unchanged except for Inbox routing below.
- `tasks_list` hides `Archive` by default so "what's left" stays focused;
  `include_archived: true` or `section: "Archive"` shows it.
- Reopening an archived task defaults to `Inbox`; pass `section` to restore it
  to the original workstream. The original section is not stored as metadata.
- The agent should inspect existing sections before adding when the target is
  unclear, route by project area (including non-code areas), and fall back to
  `Inbox` only when no area fits.

### Done routing from Inbox

- A task completed through `tasks_done` while in `Inbox` is moved to the
  closest matching section based on its tags.
- Tags are considered in order. Explicit `@section(Name)` / `@project(Name)`
  tags win. Other non-meta tag names, then tag values, are matched
  case-insensitively (ignoring spaces and punctuation) against existing section
  leaf names and full paths. The shallowest match wins; ties use document order.
- If no section matches, a top-level section is created from the first
  non-meta tag name: `frontend` → `Frontend`, `client_work` → `Client Work`.
- Meta tags are ignored: `today`, `high`, `medium`, `low`, `critical`, `done`,
  `cancelled`, `started`, `lasted`, `est`, `created`, `blocked`, `waiting`,
  `due`, `archive`, `inbox`.
- `Archive` and `Inbox` are never routing targets. With no eligible tag, the
  task stays in Inbox. Done tasks outside Inbox stay put.
- Routing applies to `tasks_done` tool calls only. Marking a task done manually
  in Zed leaves it in Inbox; there is no watcher.

### Date resolution

- Natural-language dates are resolved to an explicit `@due(YYYY-MM-DD)` tag at
  add time, because a text file cannot resolve them later.
- Supported phrases (case-insensitive): `today`, `tomorrow`, `tonight`,
  `yesterday`, `next week`, `next month`, `next year`, `in N days/weeks/months/
  years`, `next <weekday>`, `this <weekday>`, `on <weekday>`, `end of week`,
  `end of month`.
- `next <weekday>` always means the following occurrence (never today).
  `this <weekday>` / `on <weekday>` mean the next occurrence including today.
  `end of week` is the coming Friday.
- Month and year arithmetic clamps to the last valid day (Jan 31 + 1 month →
  Feb 28/29).
- An explicit `@due(...)` tag wins over a text phrase. Date-like tags such as
  `@tomorrow` or `@next_week` are converted; bare `@today` and non-date tags are
  left unchanged.
- A title that is only a date phrase becomes `Due YYYY-MM-DD` rather than an
  empty title. Additional date phrases in the same title are replaced inline
  with their resolved date.
- Resolution applies to `tasks_add` only. Existing text is never rewritten.

## Workflow behavior

- Tool descriptions instruct the agent to use these tools for task requests
  instead of editing `tasks.todo` by hand.
- The agent marks a task done automatically only when it was explicitly asked
  to work on that task and the result is verifiable. For non-code tasks such
  as "talk to client" or "collect specs", it marks done when the user confirms
  the work happened.
- No background hooks and no file watcher.
- Auto-capture: when the user asks for something to be done later ("remind me",
  "follow up next week", "call them tomorrow"), the agent calls `tasks_add`
  with `section: "Inbox"` even if the user never mentioned tasks. The date
  phrase is resolved to `@due(YYYY-MM-DD)` at capture time. This is an ambient
  instruction in `~/.config/opencode/instructions/plaintasks-autocapture.md`,
  listed in the global `instructions` config; it applies in every project and
  session. The agent confirms the captured task in one line and skips duplicates
  after checking `tasks_list`. Past events, current-turn work, hypotheticals, and
  dates without a future commitment are not captured.
- Auto-archive applies only to agent-initiated `tasks_cancel` calls. Manual
  cancellations in Zed or any other editor are left in place; there is no file
  watcher and no automatic archive for them.

## Editor independence

- The plugin runs inside the OpenCode server and is available in every
  OpenCode session, whether the TUI/CLI is launched from a terminal or inside
  Zed.
- Zed adds syntax highlighting, outline navigation, and LSP code actions bound
  to `Alt+D`. The patched `plaintasks-lsp` (source in
  `~/.local/share/zed/extensions/work/plaintasks/lsp`, binary in
  `~/.local/bin/plaintasks-lsp`) also offers "Resolve date keywords in file" (scans the whole document,
  not just the cursor line) and "Archive completed tasks". Complete date tags typed in a task line (`@tomorrow`,
  `@end_of_month`, `@due(tomorrow)`) are auto-resolved to `@due(YYYY-MM-DD)`
  on edit; plain-language phrases still need the code action. No CLI or Zed
  tasks are involved.
- The keymap lives in `~/.config/zed/keymap.json` and uses the context
  `Editor && extension == todo`: Zed's key context exposes the file `extension`
  attribute, not `language` (the upstream README's `language == Todo` example is
  outdated and silently matches nothing). None of this is required for the
  OpenCode tools to work.
- Reminders are not extension-side. They come from two independent jobs:
  an OpenCode automation posts a synthetic in-session message, and a systemd
  user timer sends a desktop `notify-send` popup. Both scan every `tasks.todo`
  under `~/Projects` every 5 minutes, 15 minutes before each due time.
  `@due(YYYY-MM-DD HH:MM)` is supported; date-only tags default to 09:00.
  Dedupe state is per channel: `notified-opencode.json` and `notified-system.json`
  under `~/.local/state/plaintasks/`.
- Without Zed, use any text editor, `cat tasks.todo`, or `tasks_list` to read
  the board. The plugin's output remains canonical PlainTasks syntax.
- Manual edits in other editors are just file changes; only tool calls trigger
  auto-archive.
- Other agents (Claude Code, Codex, etc.) do not get these tools. Portability
  would require a CLI or skill wrapper, which is out of scope for this change.

## Non-goals

- No global cross-project list.
- No due-date engine, reminders, recurrence, statistics, or dependency graph.
- No assignees or synthetic task IDs.
- No multiple task files per repo; sections carry the organization.
- No direct integration with the PlainTasks LSP; the file format is the
  contract.
- No cross-process file locking (Zed and OpenCode can both edit; writes are
  atomic but last-writer-wins).
- No file watcher or automatic handling of manual edits from Zed or other
  editors.

## Technical shape

- `~/.config/opencode/local-plugins/plaintasks/index.js` — plugin entry using
  the same `{ id, setup(ctx) }` local-plugin form as the existing
  `superpowers-omo-bridge`; registers tools via `ctx.tool.transform`.
- `~/.config/opencode/local-plugins/plaintasks/lib/store.mjs` — pure functions
  (`listTasks`, `addTask`, `setStatus`, `moveTask`, `archiveTasks`) taking a
  file path plus inputs.
- `~/.config/opencode/local-plugins/plaintasks/test/store.test.mjs` — Node
  test runner against temporary directories.
- `~/.config/opencode/local-plugins/plaintasks/fixtures/example.todo` — copy of
  the extension repo's example.
- Register the plugin directory in `~/.config/opencode/opencode.json`
  (`plugins` array); config reloads live.

## Repo check (2026-11-26)

Checked the extension source and its Tree-sitter grammar:

- Task patterns require a symbol followed by whitespace and non-empty content;
  bare `☐` lines in `example.todo` are deliberately notes.
- Timestamps are `chrono::Local` formatted `%y-%m-%d %H:%M` — exactly
  `YY-MM-DD HH:MM`.
- Done/cancel actions append `@done(...)` / `@cancelled(...)` to the existing
  content; revert removes only that status tag and keeps other tags.
- The grammar recognizes only `☐`, `✔`, `✘`; tags are `@name` or
  `@name(value)`.
- Any non-task line ending in `:` is a project header, and projects nest.
- The rendered example confirms 2-space indentation, nested project headers,
  emoji-style status glyphs, and mixed tags on one line; the plugin will
  produce the same syntax and preserve the example byte-for-byte.
- The LSP is an editor-facing code-action/completion server; it exposes no
  callable task API, so direct file operations remain the right integration.

## Fixtures

- `fixtures/example.todo` is a copy of the extension repo's `example.todo`.
- Tests verify it parses into the expected projects/tasks and that list or
  failed-match operations leave it byte-for-byte unchanged.
- A temp copy is used for mutation tests (done/cancel/reopen/add/move/archive)
  to confirm untouched sections, notes, blank lines, and tags survive.

## Verification

1. `node --test` covers add/list/done/cancel/reopen/move/archive, auto-archive
   on cancel, missing file, duplicate titles, idempotent done, tag
   preservation, nested sections, block moves, and untouched-line preservation.
2. OpenCode loads the plugin without errors (check the server log) and a fresh
   session can call `tasks_list`.
3. Round-trip: create a task through the tool, confirm Zed renders it and
   `Alt+D` still works; mark it done in Zed and confirm `tasks_list` sees it.

## Calls made

- `Inbox` and `Archive` are created by default; other sections are arbitrary.
- Cancelled tasks auto-archive; done tasks stay in place.
- Auto-archive is tool-only; manual cancellations in any editor stay in place.
- The integration is editor-independent; Zed is an optional viewer/editor.
- Reopening an archived task defaults to `Inbox`; origin is not stored.
- Canonical symbols `☐` / `✔` / `✘`; timestamps are local time in
  `YY-MM-DD HH:MM`.
- Text-based matching, no synthetic IDs in the file.
- No skill or global instruction file; tool descriptions carry the workflow.
- If the running OpenCode version exposes a different tool-registration shape,
  keep the same tools and adapt the registration call.
