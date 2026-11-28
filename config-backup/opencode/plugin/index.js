import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  addTask,
  archiveTasks,
  listTasks,
  moveTask,
  setStatus,
} from "./lib/store.mjs";

const SYMBOLS = { pending: "☐", done: "✔", cancelled: "✘" };

function asPath(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  if (value && typeof value === "object") {
    for (const key of ["directory", "worktree", "path", "root", "cwd"]) {
      if (typeof value[key] === "string" && value[key].trim() !== "") {
        return value[key].trim();
      }
    }
  }
  return undefined;
}

function resolveRoot(context, fallback) {
  let candidate = resolve(
    asPath(context?.worktree) ??
      asPath(context?.directory) ??
      asPath(fallback) ??
      process.cwd(),
  );
  try {
    if (statSync(candidate).isFile()) candidate = dirname(candidate);
  } catch {
    // Treat missing paths as directories.
  }
  let current = candidate;
  while (true) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return candidate;
}

function taskFile(context, fallback) {
  return join(resolveRoot(context, fallback), "tasks.todo");
}

function isArchiveQuery(query) {
  return String(query ?? "").split("/")[0].trim().toLowerCase() === "archive";
}

function errorText(error) {
  if (error?.code === "AMBIGUOUS") {
    const candidates = (error.candidates ?? []).map((candidate, index) => {
      const section = candidate.sectionPath?.join("/") || "(root)";
      return `${index + 1}. L${candidate.line} ${candidate.status} ${candidate.text} (${section})`;
    });
    return ["Multiple tasks match. Use a more specific title:", ...candidates].join(
      "\n",
    );
  }
  if (
    error?.code === "NO_SECTION" &&
    Array.isArray(error.candidates) &&
    error.candidates.length > 0
  ) {
    return `Error: ${error.message}\nAvailable sections: ${error.candidates.join(
      ", ",
    )}`;
  }
  return `Error: ${error?.message ?? String(error)}`;
}

function formatList(result, options) {
  if (!result.exists) {
    return `No tasks.todo found at ${result.path}. Use tasks_add to create it.`;
  }
  const lines = [`${result.path} — ${result.openCount} open`];
  if (result.groups.length === 0) {
    lines.push(
      options.section || options.tag
        ? "No tasks match the requested filter."
        : "No open tasks.",
    );
  }
  for (const group of result.groups) {
    lines.push(`${group.path || "(root)"} (${group.openCount} open)`);
    for (const task of group.tasks) {
      lines.push(`  L${task.line} ${SYMBOLS[task.status]} ${task.text}`);
    }
  }

  const archiveExplicit =
    isArchiveQuery(options.section) || options.includeArchived;
  if (!archiveExplicit) {
    const archivedGroups = listTasks(result.path, {
      includeArchived: true,
      includeCompleted: true,
    }).groups.filter(
      (group) => group.path.split("/")[0].toLowerCase() === "archive",
    );
    const archivedCount = archivedGroups.reduce(
      (total, group) => total + group.tasks.length,
      0,
    );
    if (archivedCount > 0) {
      lines.push(
        `Archive: ${archivedCount} tasks (hidden; use include_archived)`,
      );
    }
  }
  return lines.join("\n");
}

function register(editor, name, description, input, fn, fallback) {
  editor.add({
    name,
    description,
    input,
    options: { namespace: "tasks", codemode: false },
    execute: async (args, context) => {
      try {
        const file = taskFile(context, fallback);
        return { content: await fn(args ?? {}, file) };
      } catch (error) {
        return { content: errorText(error) };
      }
    },
  });
}

export default {
  id: "plaintasks",
  async setup(ctx) {
    const fallback =
      asPath(ctx.worktree) ?? asPath(ctx.directory) ?? process.cwd();

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "tasks",
        description: "PlainTasks project task board",
      });

      register(
        editor,
        "list",
        "List tasks in the project's tasks.todo. Sections are project areas, not just code modules. Use when the user asks what is on their plate, what is left, or before choosing a section for a new task. Archive is hidden unless requested.",
        {
          type: "object",
          properties: {
            section: {
              type: "string",
              description: "Section path to filter by, e.g. Client or Work/Frontend.",
            },
            tag: {
              type: "string",
              description: "Tag to filter by, with or without @, e.g. today or high.",
            },
            include_completed: {
              type: "boolean",
              description: "Include done and cancelled tasks outside Archive.",
            },
            include_archived: {
              type: "boolean",
              description: "Include the Archive section.",
            },
          },
          additionalProperties: false,
        },
        async (args, file) => {
          const options = {
            section: args.section,
            tag: args.tag,
            includeCompleted: args.include_completed,
            includeArchived: args.include_archived,
          };
          return formatList(listTasks(file, options), options);
        },
        fallback,
      );

      register(
        editor,
        "add",
        "Add a task to the project's PlainTasks board. Use for code and non-code work such as client calls, collecting specs, or admin. Choose the most relevant existing section; use Inbox only when no existing area fits. Also use this proactively when the user asks for something to be done later (\"remind me\", \"follow up next week\", \"call them tomorrow\"), even if they never mention tasks: capture it in Inbox with the date phrase so it resolves to @due. Natural-language dates in the title or tags (for example \"tomorrow\", \"next week\", \"next Monday\", \"in 3 days\") are resolved to an explicit @due(YYYY-MM-DD) tag, because a text file cannot resolve them later.",
        {
          type: "object",
          properties: {
            title: { type: "string", description: "Task title." },
            section: {
              type: "string",
              description: "Target section path. Defaults to Inbox.",
            },
            tags: {
              type: "array",
              items: { type: "string" },
              description: "Optional tags such as @today, @high, @client(Acme).",
            },
          },
          required: ["title"],
          additionalProperties: false,
        },
        async (args, file) => {
          const result = addTask(file, args);
          const section = result.task?.sectionPath?.join("/") || "Inbox";
          return `Added "${args.title}" to ${section}.`;
        },
        fallback,
      );

      register(
        editor,
        "done",
        "Mark a task done with a timestamp. Use when the user says it is done, or after you finish and verify a task you were explicitly asked to work on. For non-code tasks, use when the user confirms it happened. If the task is in Inbox, it is moved to a section matching its tags; a section is created from the first project tag when none matches.",
        {
          type: "object",
          properties: {
            task: {
              type: "string",
              description: "Task title or a unique part of it.",
            },
          },
          required: ["task"],
          additionalProperties: false,
        },
        async (args, file) => {
          const result = setStatus(file, { task: args.task, status: "done" });
          const where = result.movedTo ? ` and moved it to ${result.movedTo}` : "";
          return `Marked "${args.task}" done${where}.`;
        },
        fallback,
      );

      register(
        editor,
        "cancel",
        "Cancel a task: mark it cancelled with a timestamp and move it and its notes/subtasks to Archive.",
        {
          type: "object",
          properties: {
            task: {
              type: "string",
              description: "Task title or a unique part of it.",
            },
          },
          required: ["task"],
          additionalProperties: false,
        },
        async (args, file) => {
          setStatus(file, { task: args.task, status: "cancelled" });
          return `Cancelled "${args.task}" and moved it to Archive.`;
        },
        fallback,
      );

      register(
        editor,
        "reopen",
        "Reopen a done or cancelled task. Archived tasks return to Inbox unless a section is specified.",
        {
          type: "object",
          properties: {
            task: {
              type: "string",
              description: "Task title or a unique part of it.",
            },
            section: {
              type: "string",
              description: "Destination section for an archived task.",
            },
          },
          required: ["task"],
          additionalProperties: false,
        },
        async (args, file) => {
          const result = setStatus(file, {
            task: args.task,
            status: "pending",
            section: args.section,
          });
          const where = result.movedTo ? ` in ${result.movedTo}` : "";
          return `Reopened "${args.task}"${where}.`;
        },
        fallback,
      );

      register(
        editor,
        "move",
        "Move a task and its notes/subtasks to another section.",
        {
          type: "object",
          properties: {
            task: {
              type: "string",
              description: "Task title or a unique part of it.",
            },
            section: {
              type: "string",
              description: "Target section path.",
            },
          },
          required: ["task", "section"],
          additionalProperties: false,
        },
        async (args, file) => {
          const result = moveTask(file, args);
          return `Moved "${args.task}" to ${result.movedTo}.`;
        },
        fallback,
      );

      register(
        editor,
        "archive",
        "Move completed or cancelled tasks from active sections to Archive. Use for done tasks or for cancellations made outside the tools.",
        {
          type: "object",
          properties: {
            section: {
              type: "string",
              description: "Only archive tasks from this section.",
            },
          },
          additionalProperties: false,
        },
        async (args, file) => {
          const result = archiveTasks(file, args);
          return result.moved.length === 0
            ? "No completed or cancelled tasks to archive."
            : `Archived ${result.moved.length} task(s).`;
        },
        fallback,
      );
    });
  },
};
