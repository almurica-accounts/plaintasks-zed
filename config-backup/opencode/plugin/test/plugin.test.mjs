import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import plugin from "../index.js";

async function loadTools(worktree) {
  const tools = [];
  const ctx = {
    worktree,
    tool: {
      transform: async (cb) =>
        cb({
          namespace: () => {},
          add: (tool) => tools.push(tool),
        }),
    },
  };
  await plugin.setup(ctx);
  return Object.fromEntries(tools.map((tool) => [tool.name, tool]));
}

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "plaintasks-plugin-"));
}

test("registers the seven task tools", async () => {
  const tools = await loadTools(tmpDir());
  assert.deepEqual(Object.keys(tools), [
    "list",
    "add",
    "done",
    "cancel",
    "reopen",
    "move",
    "archive",
  ]);
  assert.ok(
    Object.values(tools).every(
      (tool) => tool.options.namespace === "tasks" && tool.options.codemode === false,
    ),
  );
});

test("tasks_list executes against the session worktree", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ Call client\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.list.execute({}, { worktree: dir });
  assert.match(result.content, /Inbox/);
  assert.match(result.content, /Call client/);
});

test("falls back to the plugin worktree when tool context omits it", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ Call client\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.list.execute({}, {});
  assert.match(result.content, /Call client/);
});

test("tasks_done reports ambiguity as text", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ One\n	☐ Two\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.done.execute({ task: "o" }, { worktree: dir });
  assert.match(result.content, /Multiple tasks match/);
  assert.match(result.content, /One/);
  assert.match(result.content, /Two/);
});

test("tasks_add creates a task in the given section", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\nClient:\nArchive:\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.add.execute(
    { title: "Collect specs", section: "Client" },
    { worktree: dir },
  );
  assert.match(result.content, /Collect specs/);
  assert.match(
    (await import("node:fs")).readFileSync(join(dir, "tasks.todo"), "utf8"),
    /Client:\n	☐ Collect specs\n/,
  );
});

test("accepts object-shaped worktree context", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ Call client\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.list.execute({}, { worktree: { directory: dir } });
  assert.match(result.content, /Call client/);
});

test("accepts object-shaped plugin worktree fallback", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ Call client\n", "utf8");
  const tools = await loadTools({ directory: dir });
  const result = await tools.list.execute({}, {});
  assert.match(result.content, /Call client/);
});

test("maps include_archived to the store option", async () => {
  const dir = tmpDir();
  writeFileSync(
    join(dir, "tasks.todo"),
    "Inbox:\nArchive:\n	✔ Done archived @done(26-11-26 10:00)\n",
    "utf8",
  );
  const tools = await loadTools(dir);
  const result = await tools.list.execute({ include_archived: true }, { worktree: dir });
  assert.match(result.content, /Archive/);
  assert.match(result.content, /Done archived/);
});

test("maps include_completed to the store option", async () => {
  const dir = tmpDir();
  writeFileSync(
    join(dir, "tasks.todo"),
    "Inbox:\n	✔ Done open @done(26-11-26 10:00)\n",
    "utf8",
  );
  const tools = await loadTools(dir);
  const result = await tools.list.execute({ include_completed: true }, { worktree: dir });
  assert.match(result.content, /Done open/);
});

test("tasks_list maps snake_case filters", async () => {
  const dir = tmpDir();
  writeFileSync(
    join(dir, "tasks.todo"),
    "Inbox:\n	☐ Open\nArchive:\n	✔ Done @done(26-11-26 10:00)\n",
    "utf8",
  );
  const tools = await loadTools(dir);
  const result = await tools.list.execute(
    { include_archived: true, include_completed: true },
    { worktree: dir },
  );
  assert.match(result.content, /Archive/);
  assert.match(result.content, /Done/);
});

test("prefers context worktree over the plugin fallback", async () => {
  const fallback = tmpDir();
  const context = tmpDir();
  writeFileSync(join(fallback, "tasks.todo"), "Inbox:\n	☐ Fallback\n", "utf8");
  writeFileSync(join(context, "tasks.todo"), "Inbox:\n	☐ Context\n", "utf8");
  const tools = await loadTools(fallback);
  const result = await tools.list.execute({}, { worktree: context });
  assert.match(result.content, /Context/);
  assert.doesNotMatch(result.content, /Fallback/);
});

test("finds the nearest .git ancestor", async () => {
  const repo = tmpDir();
  mkdirSync(join(repo, ".git"));
  const sub = join(repo, "sub");
  mkdirSync(sub);
  writeFileSync(join(repo, "tasks.todo"), "Inbox:\n	☐ Repo task\n", "utf8");
  const tools = await loadTools(sub);
  const result = await tools.list.execute({}, { directory: sub });
  assert.match(result.content, /Repo task/);
});

test("ignores empty path fields", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ Fallback\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.list.execute({}, { worktree: "" });
  assert.match(result.content, /Fallback/);
});

test("tasks_cancel auto-archives and tasks_reopen restores", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\n	☐ Call client\nArchive:\n", "utf8");
  const tools = await loadTools(dir);
  const cancel = await tools.cancel.execute({ task: "Call client" }, { worktree: dir });
  assert.match(cancel.content, /Cancelled/);
  assert.match(
    readFileSync(join(dir, "tasks.todo"), "utf8"),
    /Archive:\n	✘ Call client @cancelled\(/,
  );
  const reopen = await tools.reopen.execute(
    { task: "Call client", section: "Inbox" },
    { worktree: dir },
  );
  assert.match(reopen.content, /Reopened/);
  assert.match(
    readFileSync(join(dir, "tasks.todo"), "utf8"),
    /Inbox:\n	☐ Call client\n/,
  );
});

test("tasks_move and tasks_archive work through the tools", async () => {
  const dir = tmpDir();
  writeFileSync(
    join(dir, "tasks.todo"),
    "Inbox:\n	☐ Move me\nClient:\nArchive:\n",
    "utf8",
  );
  const tools = await loadTools(dir);
  const move = await tools.move.execute(
    { task: "Move me", section: "Client" },
    { worktree: dir },
  );
  assert.match(move.content, /Client/);
  await tools.done.execute({ task: "Move me" }, { worktree: dir });
  const archived = await tools.archive.execute({}, { worktree: dir });
  assert.match(archived.content, /Archived 1/);
  assert.match(
    readFileSync(join(dir, "tasks.todo"), "utf8"),
    /Archive:\n	✔ Move me @done\(/,
  );
});

test("nested Archive is counted in the footer and section-queryable", async () => {
  const dir = tmpDir();
  writeFileSync(
    join(dir, "tasks.todo"),
    "Inbox:\n	☐ Open\nArchive:\n	2025:\n		✔ Old @done(25-01-01 10:00)\n",
    "utf8",
  );
  const tools = await loadTools(dir);
  const hidden = await tools.list.execute({}, { worktree: dir });
  assert.match(hidden.content, /Archive: 1 tasks/);
  const shown = await tools.list.execute({ section: "Archive" }, { worktree: dir });
  assert.match(shown.content, /Archive\/2025/);
});

test("tasks_add reports available sections for a missing parent", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\nArchive:\n", "utf8");
  const tools = await loadTools(dir);
  const result = await tools.add.execute(
    { title: "X", section: "Nope/Child" },
    { worktree: dir },
  );
  assert.match(result.content, /Available sections/);
  assert.match(result.content, /Inbox/);
});

test("tasks_done routes an Inbox task by tag", async () => {
  const dir = tmpDir();
  writeFileSync(
    join(dir, "tasks.todo"),
    "Inbox:\n	☐ Fix login @frontend\nFrontend:\nArchive:\n",
    "utf8",
  );
  const tools = await loadTools(dir);
  const result = await tools.done.execute({ task: "Fix login" }, { worktree: dir });
  assert.match(result.content, /moved it to Frontend/);
  assert.match(
    readFileSync(join(dir, "tasks.todo"), "utf8"),
    /Frontend:\n	✔ Fix login @frontend @done\(/,
  );
});

test("tasks_add resolves natural-language dates to @due", async () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "tasks.todo"), "Inbox:\nArchive:\n", "utf8");
  const tools = await loadTools(dir);
  await tools.add.execute(
    { title: "Call client tomorrow" },
    { worktree: dir },
  );
  const text = readFileSync(join(dir, "tasks.todo"), "utf8");
  assert.match(text, /☐ Call client @due\(\d{4}-\d{2}-\d{2}\)/);
  assert.doesNotMatch(text, /tomorrow/);
});
