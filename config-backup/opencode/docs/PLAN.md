# PlainTasks × OpenCode Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose a repo's `tasks.todo` as native OpenCode tools for listing, adding, completing, cancelling, reopening, moving, and archiving PlainTasks tasks.

**Architecture:** A global local OpenCode plugin registers seven tools in the `tasks` namespace. The plugin delegates all text manipulation to a pure ESM store module that parses canonical PlainTasks syntax, preserves untouched lines, and writes atomically. Zed is an optional viewer/editor; the plugin runs entirely in OpenCode.

**Tech Stack:** Node ESM (`.mjs` for the store and tests, `index.js` for the plugin), Node's built-in `node:test`/`node:assert`, OpenCode V2 plugin API (`{ id, setup(ctx) }`, `ctx.tool.transform`). No external dependencies.

**Spec:** `~/.config/opencode/local-plugins/plaintasks/DESIGN.md`

## Global Constraints

- File: `<repo-root>/tasks.todo`. Repo root = tool context `worktree`, then `directory`, then nearest ancestor with `.git`, then cwd.
- New file content is exactly:
  ```text
  Inbox:
  Archive:
  ```
- Canonical symbols only: `☐` pending, `✔` done, `✘` cancelled.
- Timestamps: local time, `YY-MM-DD HH:MM` (the PlainTasks LSP uses `%y-%m-%d %H:%M`).
- Sections are arbitrary, case-insensitive for matching, and may nest. `Inbox` is the default add target; `Archive` is reserved and hidden from lists by default.
- `tasks_cancel` marks cancelled, timestamps, and immediately moves the task block to `Archive`. `tasks_done` leaves the task in place. No automatic handling of edits made outside the tools.
- A task's indented block (notes and nested subtasks) moves with it on move/cancel/archive.
- Preserve every line not part of an operated task block, including blank lines, notes, tags, section headers, and line endings.
- Writes are atomic: temp file + rename. Store functions are synchronous; the OpenCode process serializes them.
- No external dependencies, no CLI, no MCP server, no file watcher, no global cross-project list, no synthetic task IDs.
- Plugin directory: `~/.config/opencode/local-plugins/plaintasks`.
- Register the plugin directory in `~/.config/opencode/opencode.json` under `plugins`. Preserve all existing config.
- `~/.config/opencode` is not a git repository; skip commit steps.

## Review Focus

1. **Task text with tags or punctuation:** querying `Call client` must match `Call client @today`, and parenthesis-bearing tags must not corrupt matching or rewriting.
2. **Nested sections and block boundaries:** inserts must land at the end of the right block without swallowing the next header; blank lines between sections must survive.
3. **Cancelling a task with notes/subtasks:** the whole indented block must move to `Archive`, not leave orphans behind.
4. **Missing/empty file and first task:** creation must produce `Inbox:` + `Archive:` and place the task under `Inbox`.
5. **Missing tool-context root:** when `worktree`/`directory` are absent, resolution must still find the nearest `.git` ancestor rather than writing to the wrong directory.

Each of these has an owning test in the tasks below.

---

## File Structure

| File | Responsibility |
|---|---|
| `~/.config/opencode/local-plugins/plaintasks/lib/store.mjs` | Parse, list, add, status transitions, move, archive; atomic writes. |
| `~/.config/opencode/local-plugins/plaintasks/index.js` | Plugin entry, tool schemas/descriptions, repo-root resolution, text formatting, error presentation. |
| `~/.config/opencode/local-plugins/plaintasks/test/store.test.mjs` | Unit tests for the store. |
| `~/.config/opencode/local-plugins/plaintasks/test/plugin.test.mjs` | Wiring tests with a mocked `ctx.tool.transform`. |
| `~/.config/opencode/local-plugins/plaintasks/fixtures/example.todo` | Verbatim copy of the extension repo's example. |
| `~/.config/opencode/opencode.json` | Add the plugin path to `plugins`. |

## Interfaces

```js
// lib/store.mjs

export class TaskError extends Error {
  // code: "NOT_FOUND" | "AMBIGUOUS" | "NO_SECTION" | "INVALID"
  // candidates: Array<{ line, status, text, sectionPath }>
  constructor(code, message, candidates = [])
}

export function formatTimestamp(date = new Date()) // "YY-MM-DD HH:MM"

export function parseBoard(content)
// {
//   lines: string[],
//   sections: Array<{ line: number, indent: number, name: string, path: string[] }>,
//   tasks: Array<{
//     line: number, indent: number, status: "pending"|"done"|"cancelled",
//     text: string,            // content after the symbol, tags included
//     tags: string[],          // raw tags, e.g. "@today", "@done(26-11-26 14:30)"
//     sectionPath: string[]    // [] for root tasks
//   }>
// }

export function listTasks(filePath, options = {})
// options: { section?: string, tag?: string, includeCompleted?: boolean, includeArchived?: boolean }
// {
//   exists: boolean, path: string, openCount: number,
//   groups: Array<{
//     path: string,             // "Nested Projects/Frontend", "" for root
//     openCount: number,
//     tasks: Array<{ line: number, status: string, text: string, tags: string[] }>
//   }>
// }

export function addTask(filePath, options)
// options: { title: string, section?: string, tags?: string[] }
// { task: Task, createdFile: boolean, createdSection: boolean }

export function setStatus(filePath, options)
// options: { task: string, status: "done"|"cancelled"|"pending", section?: string, now?: Date }
// { task: Task, movedTo?: string }

export function moveTask(filePath, options)
// options: { task: string, section: string }
// { task: Task, movedTo: string }

export function archiveTasks(filePath, options = {})
// options: { section?: string }
// { moved: Task[] }
```

Matching contract for `findTask` (internal, exported for tests):
- Case-insensitive.
- Exact full text (tags included) or exact plain text (tags stripped) wins.
- Otherwise partial match on full or plain text.
- 0 matches → `TaskError("NOT_FOUND", ...)`.
- >1 → `TaskError("AMBIGUOUS", ..., candidates)` with `line`, `status`, `text`, `sectionPath`.
- No file mutation on any error.

Plugin export:

```js
export default {
  id: "plaintasks",
  async setup(ctx) { /* ctx.tool.transform(...) */ },
}
```

Effective tool names: `tasks_list`, `tasks_add`, `tasks_done`, `tasks_cancel`, `tasks_reopen`, `tasks_move`, `tasks_archive`.

---

### Task 1: Parse and list

**Files:**
- Create: `~/.config/opencode/local-plugins/plaintasks/lib/store.mjs`
- Create: `~/.config/opencode/local-plugins/plaintasks/test/store.test.mjs`
- Create: `~/.config/opencode/local-plugins/plaintasks/fixtures/example.todo`

**Interfaces:**
- Produces: `TaskError`, `formatTimestamp`, `parseBoard`, `listTasks` as defined above.

- [ ] **Step 1: Copy the fixture verbatim**

```bash
mkdir -p ~/.config/opencode/local-plugins/plaintasks/{lib,test,fixtures}
cp /tmp/opencode/plaintasks-zed/example.todo \
  ~/.config/opencode/local-plugins/plaintasks/fixtures/example.todo
```

- [ ] **Step 2: Write failing tests for parsing and listing**

In `test/store.test.mjs`, import `node:test`, `node:assert/strict`, `node:fs`, `node:os`, `node:path`, and the store functions. Use `mkdtempSync(join(tmpdir(), "plaintasks-"))` and write files inside.

Tests and assertions:

```js
test("parses the example fixture", () => {
  const board = parseBoard(readFileSync(FIXTURE, "utf8"));
  assert.equal(board.tasks.length, 20);
  const paths = board.sections.map((s) => s.path.join("/"));
  assert.ok(paths.includes("Nested Projects/Frontend"));
  assert.ok(paths.includes("Archive"));
  assert.deepEqual(
    board.tasks.filter((t) => t.line === 24).map((t) => t.sectionPath.join("/")),
    ["Nested Projects/Frontend"],
  );
  assert.equal(board.tasks.find((t) => t.line === 8), undefined); // bare ☐ note
});

test("lists open tasks and hides Archive by default", () => {
  const result = listTasks(FIXTURE);
  assert.equal(result.openCount, 12);
  assert.equal(result.groups.some((g) => g.path === "Archive"), false);
  assert.equal(listTasks(FIXTURE, { includeArchived: true }).groups
    .find((g) => g.path === "Archive").tasks.length, 4);
});

test("filters by section, tag, and completed state", () => {
  const frontend = listTasks(FIXTURE, { section: "Nested Projects/Frontend" });
  assert.equal(frontend.openCount, 2);
  assert.equal(listTasks(FIXTURE, { tag: "high" }).groups
    .flatMap((g) => g.tasks).length, 2);
  assert.equal(listTasks(FIXTURE, { includeCompleted: true }).groups
    .flatMap((g) => g.tasks).length, 16); // 12 open + 3 done + 1 cancelled, archive hidden
});

test("missing file returns an empty result", () => {
  const result = listTasks(join(tmpdir(), "does-not-exist.todo"));
  assert.equal(result.exists, false);
  assert.equal(result.openCount, 0);
  assert.deepEqual(result.groups, []);
});

test("formatTimestamp uses YY-MM-DD HH:MM local time", () => {
  assert.equal(formatTimestamp(new Date(2026, 10, 26, 14, 30)), "26-11-26 14:30");
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test ~/.config/opencode/local-plugins/plaintasks/test/store.test.mjs`
Expected: FAIL — `parseBoard`/`listTasks` not exported.

- [ ] **Step 4: Implement parsing and listing**

Implement in `lib/store.mjs`:
- `TaskError` with `code`, `candidates`.
- `formatTimestamp` using local date parts and zero-padding.
- `parseBoard`: split on `\n`, strip a trailing `\r` per line for parsing, retain the original lines only for writing (write module uses the source content directly, so parsing may normalize in-memory copies).
  - Task regex: `^([ \t]*)([☐✔✘])[ \t]+(.+)$`.
  - Section regex: `^([ \t]*)([^ \t☐✔✘][^:]*?):(?:[ \t]+(@[^\n]+))?[ \t]*$`; skip task lines.
  - Maintain a section stack; on a section, pop while top.indent >= indent, then path = parent path + name. On a task, pop while top.indent >= task indent; `sectionPath` = stack names.
  - Tags via `/@([A-Za-z][\w-]*)(?:\(([^)]*)\))?/g`; keep raw matched strings.
- `listTasks`: read file if present; `parseBoard`; filter Archive unless requested; section match (full path, case-insensitive; a bare leaf name matches that leaf); tag match ignoring a leading `@`; status filter (default pending only; `includeCompleted` adds done/cancelled; explicitly requested Archive shows all its tasks); group in document order; compute `openCount`.
- Write the empty-result object with `exists: false`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test ~/.config/opencode/local-plugins/plaintasks/test/store.test.mjs`
Expected: PASS for Task 1 tests.

- [ ] **Step 6: Verify the fixture is untouched**

Run: `cmp /tmp/opencode/plaintasks-zed/example.todo ~/.config/opencode/local-plugins/plaintasks/fixtures/example.todo`
Expected: no output, exit 0.

---

### Task 2: Add tasks and sections

**Files:**
- Modify: `~/.config/opencode/local-plugins/plaintasks/lib/store.mjs`
- Modify: `~/.config/opencode/local-plugins/plaintasks/test/store.test.mjs`

**Interfaces:**
- Consumes: `parseBoard`, `TaskError` from Task 1.
- Produces: `addTask(filePath, { title, section?, tags? })`.

- [ ] **Step 1: Write failing tests for add**

```js
test("creates the template and adds to Inbox", () => {
  const file = tmpFile(null); // path in a temp dir, file absent
  const result = addTask(file, { title: "Call client", tags: ["@today"] });
  assert.equal(result.createdFile, true);
  assert.equal(readFileSync(file, "utf8"),
    "Inbox:\n  ☐ Call client @today\nArchive:\n");
});

test("adds at the end of a nested section block", () => {
  const file = tmpFile([
    "Work:",
    "  Frontend:",
    "    ☐ Existing",
    "",
    "  Backend:",
    "    ☐ API",
    "",
  ].join("\n"));
  addTask(file, { title: "New", section: "Work/Frontend" });
  assert.equal(readFileSync(file, "utf8"), [
    "Work:",
    "  Frontend:",
    "    ☐ Existing",
    "    ☐ New",
    "",
    "  Backend:",
    "    ☐ API",
    "",
  ].join("\n"));
});

test("creates a missing top-level section at EOF", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  addTask(file, { title: "Collect specs", section: "Client" });
  assert.equal(readFileSync(file, "utf8"),
    "Inbox:\nArchive:\n\nClient:\n  ☐ Collect specs\n");
});

test("creates a missing nested section inside an existing parent", () => {
  const file = tmpFile("Work:\n  Frontend:\n    ☐ Existing\n");
  addTask(file, { title: "Specs", section: "Work/Discovery" });
  assert.match(readFileSync(file, "utf8"),
    /  Frontend:\n    ☐ Existing\n  Discovery:\n    ☐ Specs\n/);
});

test("rejects a nested path whose parent is missing", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  assert.throws(() => addTask(file, { title: "X", section: "Nope/Child" }),
    (err) => err.code === "NO_SECTION");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test .../test/store.test.mjs`
Expected: FAIL — `addTask` not exported.

- [ ] **Step 3: Implement `addTask`**

- Validate `title.trim()` non-empty; `TaskError("INVALID")` otherwise.
- Normalize tags: each must match `/^@?[A-Za-z][\w-]*(?:\([^)]*\))?$/`; prepend `@` if missing; reject invalid.
- Missing file: create the exact template, then add.
- Resolve `section` (default `"Inbox"`):
  - Exact full-path match, case-insensitive.
  - Missing top-level name → append `\n<Name>:` at EOF (blank line separator unless file ends with two newlines).
  - Missing nested path: if the top-level ancestor exists, create missing descendant sections at the end of their parent blocks; if the top-level ancestor is missing, throw `TaskError("NO_SECTION")` with the available section paths.
- Insert after the last non-blank line of the target section's block, before trailing blanks and before the next header with indent <= target indent.
- Task line: `" ".repeat(sectionIndent + 2) + "☐ " + title + (tags.length ? " " + tags.join(" ") : "")`.
- Atomic write; return the parsed task and creation flags.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test .../test/store.test.mjs`
Expected: PASS.

---

### Task 3: Status transitions with auto-archive

**Files:**
- Modify: `lib/store.mjs`
- Modify: `test/store.test.mjs`

**Interfaces:**
- Consumes: `parseBoard`, `TaskError`, `formatTimestamp`, block helpers.
- Produces: `setStatus(filePath, { task, status, section?, now? })`.

- [ ] **Step 1: Write failing tests**

```js
test("done appends @done and stays in place", () => {
  const file = tmpFile("Client:\n  ☐ Call client @today\n");
  setStatus(file, { task: "call client", status: "done",
    now: new Date(2026, 10, 26, 14, 30) });
  assert.equal(readFileSync(file, "utf8"),
    "Client:\n  ✔ Call client @today @done(26-11-26 14:30)\n");
});

test("done is idempotent", () => {
  const file = tmpFile("Client:\n  ✔ Call client @done(26-11-26 14:30)\n");
  const before = readFileSync(file, "utf8");
  setStatus(file, { task: "Call client", status: "done",
    now: new Date(2027, 0, 1, 9, 0) });
  assert.equal(readFileSync(file, "utf8"), before);
});

test("cancel archives the task and its indented block", () => {
  const file = tmpFile([
    "Client:",
    "  ☐ Call client @today",
    "    Ask about launch date",
    "Archive:",
    "",
  ].join("\n"));
  setStatus(file, { task: "Call client", status: "cancelled",
    now: new Date(2026, 10, 26, 15, 0) });
  const text = readFileSync(file, "utf8");
  assert.doesNotMatch(text, /Client:\n  ☐ Call client/);
  assert.match(text,
    /Archive:\n  ✘ Call client @today @cancelled\(26-11-26 15:00\)\n    Ask about launch date\n/);
});

test("reopen moves an archived task to Inbox and strips status tags", () => {
  const file = tmpFile("Inbox:\nArchive:\n  ✘ Old @cancelled(26-11-26 15:00) @high\n");
  setStatus(file, { task: "Old", status: "pending" });
  assert.equal(readFileSync(file, "utf8"),
    "Inbox:\n  ☐ Old @high\nArchive:\n");
});

test("reopen accepts an explicit destination section", () => {
  const file = tmpFile("Inbox:\nClient:\nArchive:\n  ✘ Old @cancelled(26-11-26 15:00)\n");
  setStatus(file, { task: "Old", status: "pending", section: "Client" });
  assert.equal(readFileSync(file, "utf8"),
    "Inbox:\nClient:\n  ☐ Old\nArchive:\n");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test .../test/store.test.mjs`
Expected: FAIL — `setStatus` not exported.

- [ ] **Step 3: Implement `setStatus`**

- Find the task with the matching contract. For `pending`, archived tasks are eligible.
- `done`: if already done, return unchanged. Set `✔`, strip `@done(...)`/`@cancelled(...)`, append ` @done(<now>)`.
- `cancelled`: set `✘`, strip status tags, append ` @cancelled(<now>)`, then move the task block to the end of `Archive` (create `Archive:` at top level if absent).
- `pending`: set `☐`, strip status tags; if the task was in `Archive`, move the block to `section` (default `Inbox`) — create a missing top-level target; otherwise leave in place.
- Preserve other tags and all untouched lines. Atomic write.
- Block move helper: include following blank lines only when the next non-blank line is more indented than the task; include all following non-blank lines with indent > task indent.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test .../test/store.test.mjs`
Expected: PASS.

---

### Task 4: Move and archive

**Files:**
- Modify: `lib/store.mjs`
- Modify: `test/store.test.mjs`

**Interfaces:**
- Consumes: block helpers, `parseBoard`, `TaskError`.
- Produces: `moveTask`, `archiveTasks`.

- [ ] **Step 1: Write failing tests**

```js
test("move re-indents the block for a nested target", () => {
  const file = tmpFile([
    "Inbox:",
    "  ☐ Fix login",
    "    Repro steps",
    "Work:",
    "  Frontend:",
    "",
  ].join("\n"));
  moveTask(file, { task: "Fix login", section: "Work/Frontend" });
  assert.equal(readFileSync(file, "utf8"), [
    "Inbox:",
    "Work:",
    "  Frontend:",
    "    ☐ Fix login",
    "      Repro steps",
    "",
  ].join("\n"));
});

test("archive moves done tasks only and preserves order", () => {
  const file = tmpFile([
    "Client:",
    "  ☐ Open task",
    "  ✔ Done task @done(26-11-26 10:00)",
    "  ✘ Cancelled task @cancelled(26-11-26 11:00)",
    "Archive:",
    "",
  ].join("\n"));
  archiveTasks(file);
  const text = readFileSync(file, "utf8");
  assert.match(text, /Client:\n  ☐ Open task\n/);
  assert.match(text,
    /Archive:\n  ✔ Done task @done\(26-11-26 10:00\)\n  ✘ Cancelled task @cancelled\(26-11-26 11:00\)\n/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test .../test/store.test.mjs`
Expected: FAIL — `moveTask`/`archiveTasks` not exported.

- [ ] **Step 3: Implement `moveTask` and `archiveTasks`**

- `moveTask`: find task and target section (create missing top-level target, nested rules as in add); extract the block; remove it; recompute target position; re-indent every non-blank block line by `targetIndent + 2 - task.indent` (clamp at 0); insert at the end of the target block; write.
- `archiveTasks`: parse; determine source tasks (selected section or all sections except Archive); keep only `done`/`cancelled`; merge ranges that contain one another (a parent block already moves its children); remove ranges bottom-up; insert blocks at the end of `Archive` in document order; write.
- Atomic writes throughout.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test .../test/store.test.mjs`
Expected: PASS.

---

### Task 5: Plugin wiring and registration

**Files:**
- Create: `~/.config/opencode/local-plugins/plaintasks/index.js`
- Create: `~/.config/opencode/local-plugins/plaintasks/test/plugin.test.mjs`
- Modify: `~/.config/opencode/opencode.json`

**Interfaces:**
- Consumes all store exports.
- Produces: seven tools as defined above; default plugin export.

- [ ] **Step 1: Write failing plugin wiring tests**

Mock the V2 tool editor and call `setup`:

```js
test("registers the seven task tools", async () => {
  const tools = [];
  const ctx = {
    worktree: tmp,
    tool: {
      transform: async (cb) => cb({
        namespace: () => {},
        add: (tool) => tools.push(tool),
      }),
    },
  };
  await plugin.setup(ctx);
  assert.deepEqual(tools.map((t) => t.name),
    ["list", "add", "done", "cancel", "reopen", "move", "archive"]);
  assert.ok(tools.every((t) => t.options.namespace === "tasks"));
});

test("tasks_list executes against the session worktree", async () => {
  const tools = await loadTools(tmp);
  writeFileSync(join(tmp, "tasks.todo"), "Inbox:\n  ☐ Call client\n");
  const result = await tools.list.execute({}, { worktree: tmp });
  assert.match(result.content, /Inbox/);
  assert.match(result.content, /Call client/);
});

test("tasks_add reports errors as text", async () => {
  const tools = await loadTools(tmp);
  writeFileSync(join(tmp, "tasks.todo"), "Inbox:\n  ☐ One\n  ☐ Two\n");
  const result = await tools.done.execute({ task: "o" }, { worktree: tmp });
  assert.match(result.content, /Multiple tasks match/);
  assert.match(result.content, /One/);
  assert.match(result.content, /Two/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test .../test/plugin.test.mjs`
Expected: FAIL — `index.js` missing.

- [ ] **Step 3: Implement the plugin**

- Define `resolveRoot(context, fallback)`:
  - Use `context?.worktree`, then `context?.directory`, then `fallback`, then `process.cwd()`.
  - If the chosen path is a file, use its dirname.
  - Walk up for `.git`; stop at filesystem root. If found, return that ancestor; otherwise return the chosen path.
- In `setup(ctx)`, call `await ctx.tool.transform((editor) => { editor.namespace({ name: "tasks", description: "PlainTasks task board" }); editor.add({...}); ... })`.
- Each tool: `name`, `description`, JSON-schema `input`, `options: { namespace: "tasks", codemode: true }`, `execute`.
- `execute(input, context)` builds `<root>/tasks.todo`, calls the store, returns `{ content: text }`.
- Descriptions must include:
  - Sections are project areas, not just code.
  - Use `Inbox` only when no existing area fits.
  - Mark done after finishing and verifying an explicitly assigned task; for non-code tasks, after the user confirms.
  - Cancel auto-archives.
- Format list output as:
  ```text
  tasks.todo — 12 open
  Client (2 open)
    L7 ☐ Call client @today
  ```
  Append `Archive: N tasks (hidden; use include_archived)` when present but hidden.
- Error presentation: `TaskError` with `AMBIGUOUS` → "Multiple tasks match ..." plus numbered candidates; others → `Error: <message>`. Never throw out of `execute`.
- Register the plugin path in `plugins` (`/home/willalmur/.config/opencode/local-plugins/plaintasks`). Preserve JSON formatting as much as practical; validate with `python3 -m json.tool`.

- [ ] **Step 4: Run plugin tests to verify they pass**

Run: `node --test .../test/plugin.test.mjs`
Expected: PASS.

- [ ] **Step 5: Validate config JSON**

Run: `python3 -m json.tool ~/.config/opencode/opencode.json > /dev/null`
Expected: exit 0.

---

### Task 6: End-to-end verification

**Files:** none.

- [ ] **Step 1: Run the full test suite**

Run: `node --test ~/.config/opencode/local-plugins/plaintasks/test/*.test.mjs`
Expected: all tests pass, 0 failures.

- [ ] **Step 2: Verify OpenCode sees the plugin**

Run: `opencode plugin list`
Expected: the `plaintasks` plugin (or its path) is listed.

- [ ] **Step 3: Load-check via a fresh session**

Create a temporary git repo with a task file, then run a scripted session:

```bash
tmp=$(mktemp -d)
git -C "$tmp" init -q
printf 'Inbox:\n  ☐ Call client\nArchive:\n' > "$tmp/tasks.todo"
opencode run --agent ask --auto --format json \
  "Use tasks_list to show the task board." 2>&1 | tee /tmp/plaintasks-e2e.json
```

Expected: the output references `Call client` and no plugin/tool error. If the plugin is not picked up, run `opencode service restart` and retry once.

- [ ] **Step 4: Check the server log for plugin errors**

Run: `grep -i "plaintasks" ~/.local/share/opencode/log/opencode.log | tail -20`
Expected: no `error`/`failed` lines for the plugin.

- [ ] **Step 5: Zed round-trip (optional but recommended)**

Create a task through the tool in a real repo, open `tasks.todo` in Zed, confirm the PlainTasks syntax highlighting and `Alt+D` still work. Mark a task done in Zed, then call `tasks_list` and confirm it appears as done.

- [ ] **Step 6: Record evidence**

Capture the test output, `opencode plugin list` line, and e2e output. Do not claim completion without them.

---

## Self-Review Notes

- Spec coverage: all seven tools, Inbox/Archive defaults, auto-archive on cancel, arbitrary sections, non-code tasks, editor independence, atomic writes, fixture preservation, and the no-watcher decision are covered.
- Type consistency: `TaskError.code`, `Task`, `sectionPath`, `now`, and return shapes are used consistently across tasks.
- Review Focus items map to tests in Tasks 1–2 (tags/nested inserts), Task 3 (block moves/cancel), Task 2 (missing file), and Task 5 (root resolution).
