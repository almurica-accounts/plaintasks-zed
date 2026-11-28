import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { parseBoard, listTasks, formatTimestamp, addTask, setStatus, moveTask, archiveTasks } from "../lib/store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "fixtures", "example.todo");

function tmpFile(content) {
  const dir = mkdtempSync(join(tmpdir(), "plaintasks-"));
  const file = join(dir, "tasks.todo");
  if (content !== null) writeFileSync(file, content, "utf8");
  return file;
}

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
  assert.equal(
    listTasks(FIXTURE, { includeArchived: true }).groups.find(
      (g) => g.path === "Archive",
    ).tasks.length,
    4,
  );
});

test("filters by section, tag, and completed state", () => {
  const frontend = listTasks(FIXTURE, { section: "Nested Projects/Frontend" });
  assert.equal(frontend.openCount, 2);
  assert.equal(
    listTasks(FIXTURE, { tag: "high" })
      .groups.flatMap((g) => g.tasks).length,
    2,
  );
  assert.equal(
    listTasks(FIXTURE, { includeCompleted: true })
      .groups.flatMap((g) => g.tasks).length,
    16,
  );
});

test("missing file returns an empty result", () => {
  const dir = mkdtempSync(join(tmpdir(), "plaintasks-missing-"));
  const result = listTasks(join(dir, "tasks.todo"));
  assert.equal(result.exists, false);
  assert.equal(result.openCount, 0);
  assert.deepEqual(result.groups, []);
});

test("formatTimestamp uses YY-MM-DD HH:MM local time", () => {
  assert.equal(formatTimestamp(new Date(2026, 10, 26, 14, 30)), "26-11-26 14:30");
});

test("creates the template and adds to Inbox", () => {
  const file = tmpFile(null);
  const result = addTask(file, { title: "Call client", tags: ["@today"] });
  assert.equal(result.createdFile, true);
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ Call client @today\nArchive:\n",
  );
});

test("adds at the end of a nested section block", () => {
  const file = tmpFile(
    [
      "Work:",
      "	Frontend:",
      "		☐ Existing",
      "",
      "	Backend:",
      "		☐ API",
      "",
    ].join("\n"),
  );
  addTask(file, { title: "New", section: "Work/Frontend" });
  assert.equal(
    readFileSync(file, "utf8"),
    [
      "Work:",
      "	Frontend:",
      "		☐ Existing",
      "		☐ New",
      "",
      "	Backend:",
      "		☐ API",
      "",
    ].join("\n"),
  );
});

test("creates a missing top-level section before Archive", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  addTask(file, { title: "Collect specs", section: "Client" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n\nClient:\n	☐ Collect specs\n\nArchive:\n",
  );
});

test("creates a missing nested section inside an existing parent", () => {
  const file = tmpFile("Work:\n	Frontend:\n		☐ Existing\n");
  addTask(file, { title: "Specs", section: "Work/Discovery" });
  assert.match(
    readFileSync(file, "utf8"),
    /\tFrontend:\n		☐ Existing\n	Discovery:\n		☐ Specs\n/,
  );
});

test("rejects a nested path whose parent is missing", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  assert.throws(
    () => addTask(file, { title: "X", section: "Nope/Child" }),
    (err) => err.code === "NO_SECTION",
  );
});

test("done appends @done and stays in place", () => {
  const file = tmpFile("Client:\n	☐ Call client @today\n");
  setStatus(file, {
    task: "call client",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Client:\n	✔ Call client @today @done(26-11-26 14:30)\n",
  );
});

test("done is idempotent", () => {
  const file = tmpFile("Client:\n	✔ Call client @done(26-11-26 14:30)\n");
  const before = readFileSync(file, "utf8");
  setStatus(file, {
    task: "Call client",
    status: "done",
    now: new Date(2027, 0, 1, 9, 0),
  });
  assert.equal(readFileSync(file, "utf8"), before);
});

test("cancel archives the task and its indented block", () => {
  const file = tmpFile(
    [
      "Client:",
      "	☐ Call client @today",
      "		Ask about launch date",
      "Archive:",
      "",
    ].join("\n"),
  );
  setStatus(file, {
    task: "Call client",
    status: "cancelled",
    now: new Date(2026, 10, 26, 15, 0),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Client:\nArchive:\n	✘ Call client @today @cancelled(26-11-26 15:00)\n		Ask about launch date\n",
  );
});

test("reopen moves an archived task to Inbox and strips status tags", () => {
  const file = tmpFile(
    "Inbox:\nArchive:\n	✘ Old @cancelled(26-11-26 15:00) @high\n",
  );
  setStatus(file, { task: "Old", status: "pending" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ Old @high\nArchive:\n",
  );
});

test("reopen accepts an explicit destination section", () => {
  const file = tmpFile(
    "Inbox:\nClient:\nArchive:\n	✘ Old @cancelled(26-11-26 15:00)\n",
  );
  setStatus(file, { task: "Old", status: "pending", section: "Client" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\nClient:\n	☐ Old\nArchive:\n",
  );
});

test("move re-indents the block for a nested target", () => {
  const file = tmpFile(
    [
      "Inbox:",
      "	☐ Fix login",
      "		Repro steps",
      "Work:",
      "	Frontend:",
      "",
    ].join("\n"),
  );
  moveTask(file, { task: "Fix login", section: "Work/Frontend" });
  assert.equal(
    readFileSync(file, "utf8"),
    [
      "Inbox:",
      "Work:",
      "	Frontend:",
      "		☐ Fix login",
      "			Repro steps",
      "",
    ].join("\n"),
  );
});

test("archive moves done tasks only and preserves order", () => {
  const file = tmpFile(
    [
      "Client:",
      "	☐ Open task",
      "	✔ Done task @done(26-11-26 10:00)",
      "	✘ Cancelled task @cancelled(26-11-26 11:00)",
      "Archive:",
      "",
    ].join("\n"),
  );
  archiveTasks(file);
  assert.equal(
    readFileSync(file, "utf8"),
    "Client:\n	☐ Open task\nArchive:\n	✔ Done task @done(26-11-26 10:00)\n	✘ Cancelled task @cancelled(26-11-26 11:00)\n",
  );
});

test("rejects multi-line task titles", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  assert.throws(
    () => addTask(file, { title: "line one\nline two" }),
    (err) => err.code === "INVALID",
  );
});

test("rejects malformed section names", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  assert.throws(
    () => addTask(file, { title: "X", section: "Bad:Section" }),
    (err) => err.code === "INVALID",
  );
  assert.throws(
    () => addTask(file, { title: "X", section: "Good/Bad\nChild" }),
    (err) => err.code === "INVALID",
  );
});

test("empty or blank file gets the full template", () => {
  for (const initial of ["", "\n"]) {
    const file = tmpFile(initial);
    addTask(file, { title: "First" });
    assert.equal(
      readFileSync(file, "utf8"),
      "Inbox:\n	☐ First\nArchive:\n",
    );
  }
});

test("insertion stops at a root-level task", () => {
  const file = tmpFile("Inbox:\n	☐ A\n☐ Loose\nArchive:\n");
  const result = addTask(file, { title: "New", section: "Inbox" });
  assert.equal(result.task.sectionPath.join("/"), "Inbox");
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ A\n	☐ New\n☐ Loose\nArchive:\n",
  );
});

test("creates a nested section before a root-level task", () => {
  const file = tmpFile("Work:\n	Frontend:\n		☐ F\n☐ Loose\n");
  addTask(file, { title: "Specs", section: "Work/Discovery" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Work:\n	Frontend:\n		☐ F\n	Discovery:\n		☐ Specs\n☐ Loose\n",
  );
});

test("whitespace-only symbol lines are notes", () => {
  const board = parseBoard("Inbox:\n	☐   \n	☐ Real\n");
  assert.equal(board.tasks.length, 1);
  assert.equal(board.tasks[0].text, "Real");
});

test("full exact match beats plain exact match", () => {
  const file = tmpFile("Inbox:\n	☐ Call client\n	☐ Call client @today\n");
  setStatus(file, {
    task: "Call client",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	✔ Call client @done(26-11-26 14:30)\n	☐ Call client @today\n",
  );
});

test("cancel does not move a nested section header", () => {
  const file = tmpFile(
    [
      "Inbox:",
      "	☐ Move me",
      "		note",
      "		Nested:",
      "			☐ Child",
      "Archive:",
      "",
    ].join("\n"),
  );
  setStatus(file, {
    task: "Move me",
    status: "cancelled",
    now: new Date(2026, 10, 26, 15, 0),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    [
      "Inbox:",
      "		Nested:",
      "			☐ Child",
      "Archive:",
      "	✘ Move me @cancelled(26-11-26 15:00)",
      "		note",
      "",
    ].join("\n"),
  );
});

test("rejects moving a task into a section inside its own block", () => {
  const file = tmpFile(
    "Inbox:\n	☐ A\n		Notes:\n			☐ Child\nArchive:\n",
  );
  const before = readFileSync(file, "utf8");
  assert.throws(
    () => moveTask(file, { task: "A", section: "Inbox/Notes" }),
    (err) => err.code === "INVALID",
  );
  assert.equal(readFileSync(file, "utf8"), before);
});

test("rejects reopening or adding a pending task in Archive", () => {
  const archived = tmpFile(
    "Inbox:\nArchive:\n	✘ Old @cancelled(26-11-26 15:00)\n",
  );
  assert.throws(
    () => setStatus(archived, { task: "Old", status: "pending", section: "Archive" }),
    (err) => err.code === "INVALID",
  );
  const empty = tmpFile("Inbox:\nArchive:\n");
  assert.throws(
    () => addTask(empty, { title: "X", section: "Archive" }),
    (err) => err.code === "INVALID",
  );
});

test("handles CR-only files", () => {
  const file = tmpFile("Inbox:\r  ☐ Old mac\rArchive:\r");
  assert.equal(listTasks(file).openCount, 1);
  addTask(file, { title: "New" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\r  ☐ Old mac\r\t☐ New\rArchive:\r",
  );
});

test("preserves CRLF", () => {
  const file = tmpFile("Inbox:\r\n	☐ A\r\nArchive:\r\n");
  addTask(file, { title: "B" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\r\n	☐ A\r\n	☐ B\r\nArchive:\r\n",
  );
});

test("does not treat mid-word @ as a tag", () => {
  const board = parseBoard("Inbox:\n	☐ Email foo@bar.com about launch\n");
  assert.deepEqual(board.tasks[0].tags, []);
  const file = tmpFile("Inbox:\n	☐ Email foo@bar.com\n");
  assert.equal(listTasks(file, { tag: "bar" }).openCount, 0);
});

test("lists nested Archive groups and section queries", () => {
  const file = tmpFile(
    "Inbox:\nArchive:\n	2025:\n		✔ Old @done(25-01-01 10:00)\n",
  );
  assert.equal(
    listTasks(file).groups.some((group) => group.path.startsWith("Archive")),
    false,
  );
  assert.ok(
    listTasks(file, { includeArchived: true }).groups.some(
      (group) => group.path === "Archive/2025",
    ),
  );
  assert.ok(
    listTasks(file, { section: "Archive" }).groups.some(
      (group) => group.path === "Archive/2025",
    ),
  );
  assert.ok(
    listTasks(file, { section: "Archive/2025" }).groups.some(
      (group) => group.path === "Archive/2025",
    ),
  );
});

test("archive moves a done parent block once", () => {
  const file = tmpFile(
    [
      "Client:",
      "	✔ Parent @done(26-11-26 10:00)",
      "		✔ Child @done(26-11-26 11:00)",
      "Archive:",
      "",
    ].join("\n"),
  );
  archiveTasks(file);
  const text = readFileSync(file, "utf8");
  assert.equal((text.match(/Parent/g) ?? []).length, 1);
  assert.match(
    text,
    /Archive:\n	✔ Parent @done\(26-11-26 10:00\)\n		✔ Child @done\(26-11-26 11:00\)\n/,
  );
});

test("add preserves blank lines between sections", () => {
  const file = tmpFile("Inbox:\n	☐ A\n\nClient:\n\nArchive:\n");
  addTask(file, { title: "B", section: "Inbox" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ A\n	☐ B\n\nClient:\n\nArchive:\n",
  );
});

test("ambiguous or missing matches leave the file unchanged", () => {
  const file = tmpFile("Inbox:\n	☐ One\n	☐ Two\n");
  const before = readFileSync(file, "utf8");
  assert.throws(
    () => setStatus(file, { task: "o", status: "done" }),
    (err) => err.code === "AMBIGUOUS",
  );
  assert.throws(
    () => setStatus(file, { task: "nope", status: "done" }),
    (err) => err.code === "NOT_FOUND",
  );
  assert.equal(readFileSync(file, "utf8"), before);
});

test("section matching is case-insensitive and leaf-addressable", () => {
  const file = tmpFile("Work:\n	Frontend:\n		☐ A\n");
  assert.equal(listTasks(file, { section: "frontend" }).openCount, 1);
  assert.equal(listTasks(file, { section: "WORK/FRONTEND" }).openCount, 1);
});

test("lists root tasks under (root)", () => {
  const file = tmpFile("☐ Loose\nInbox:\n	☐ A\n");
  const result = listTasks(file, { includeCompleted: true });
  assert.ok(
    result.groups.some(
      (group) => group.path === "" && group.tasks.some((task) => task.text === "Loose"),
    ),
  );
});

test("cancel creates Archive when missing", () => {
  const file = tmpFile("Inbox:\n	☐ A\n");
  setStatus(file, {
    task: "A",
    status: "cancelled",
    now: new Date(2026, 10, 26, 15, 0),
  });
  assert.match(
    readFileSync(file, "utf8"),
    /Archive:\n	✘ A @cancelled\(26-11-26 15:00\)\n/,
  );
});

test("archive creates Archive when missing", () => {
  const file = tmpFile("Client:\n	✔ Done @done(26-11-26 10:00)\n");
  archiveTasks(file);
  assert.equal(
    readFileSync(file, "utf8"),
    "Client:\n\nArchive:\n	✔ Done @done(26-11-26 10:00)\n",
  );
});

test("new top-level sections are inserted before Archive", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  addTask(file, { title: "X", section: "Client" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n\nClient:\n	☐ X\n\nArchive:\n",
  );
});

test("Archive is moved to the end on write", () => {
  const file = tmpFile(
    "Archive:\n	✔ Old @done(25-01-01 10:00)\nInbox:\n	☐ A\n",
  );
  addTask(file, { title: "B", section: "Inbox" });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ A\n	☐ B\n\nArchive:\n	✔ Old @done(25-01-01 10:00)\n",
  );
});

test("list orders Archive last", () => {
  const file = tmpFile(
    "Archive:\n	✔ Old @done(25-01-01 10:00)\nInbox:\n	☐ A\n",
  );
  const result = listTasks(file, { includeArchived: true });
  assert.equal(result.groups.at(-1).path, "Archive");
});

test("done in Inbox moves to a tag-matching section", () => {
  const file = tmpFile(
    "Inbox:\n	☐ Fix login @frontend\nFrontend:\nArchive:\n",
  );
  setStatus(file, {
    task: "Fix login",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\nFrontend:\n	✔ Fix login @frontend @done(26-11-26 14:30)\nArchive:\n",
  );
});

test("done in Inbox creates a section from the first project tag", () => {
  const file = tmpFile("Inbox:\n	☐ Fix login @frontend\nArchive:\n");
  setStatus(file, {
    task: "Fix login",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n\nFrontend:\n	✔ Fix login @frontend @done(26-11-26 14:30)\n\nArchive:\n",
  );
});

test("done in Inbox with only meta tags stays", () => {
  const file = tmpFile("Inbox:\n	☐ A @today @high\nArchive:\n");
  setStatus(file, {
    task: "A",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	✔ A @today @high @done(26-11-26 14:30)\nArchive:\n",
  );
});

test("done outside Inbox stays in its section", () => {
  const file = tmpFile("Client:\n	☐ A @frontend\nArchive:\n");
  setStatus(file, {
    task: "A",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Client:\n	✔ A @frontend @done(26-11-26 14:30)\nArchive:\n",
  );
});

test("done routing uses a tag value when the name has no section", () => {
  const file = tmpFile(
    "Inbox:\n	☐ A @client(Acme)\nAcme:\nArchive:\n",
  );
  setStatus(file, {
    task: "A",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\nAcme:\n	✔ A @client(Acme) @done(26-11-26 14:30)\nArchive:\n",
  );
});

test("done routing honors @section", () => {
  const file = tmpFile("Inbox:\n	☐ A @section(Client)\nArchive:\n");
  setStatus(file, {
    task: "A",
    status: "done",
    now: new Date(2026, 10, 26, 14, 30),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n\nClient:\n	✔ A @section(Client) @done(26-11-26 14:30)\n\nArchive:\n",
  );
});

test("add resolves date keywords in the title", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  addTask(file, {
    title: "Call client tomorrow",
    now: new Date(2026, 10, 26, 12, 0),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ Call client @due(2026-11-27)\nArchive:\n",
  );
});

test("add resolves date-keyword tags", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  addTask(file, {
    title: "Call client",
    tags: ["@next_week", "@high"],
    now: new Date(2026, 10, 26, 12, 0),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ Call client @high @due(2026-12-03)\nArchive:\n",
  );
});

test("add keeps an explicit due date", () => {
  const file = tmpFile("Inbox:\nArchive:\n");
  addTask(file, {
    title: "Call client tomorrow @due(2026-12-01)",
    now: new Date(2026, 10, 26, 12, 0),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n	☐ Call client @due(2026-12-01)\nArchive:\n",
  );
});

test("status changes preserve tab indentation", () => {
  const file = tmpFile("Inbox:\n\t☐ A\nArchive:\n");
  setStatus(file, {
    task: "A",
    status: "done",
    now: new Date(2026, 10, 26, 12, 0),
  });
  assert.equal(
    readFileSync(file, "utf8"),
    "Inbox:\n\t✔ A @done(26-11-26 12:00)\nArchive:\n",
  );
});
