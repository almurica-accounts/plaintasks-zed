import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  statSync,
  chmodSync,
  mkdirSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { resolveDateKeywords } from "./dates.mjs";

export class TaskError extends Error {
  constructor(code, message, candidates = []) {
    super(message);
    this.name = "TaskError";
    this.code = code;
    this.candidates = candidates;
  }
}

const STATUS_BY_SYMBOL = {
  "☐": "pending",
  "✔": "done",
  "✘": "cancelled",
};

const TASK_RE = /^([ \t]*)([☐✔✘])[ \t]+(.+)$/;
const SECTION_RE = /^([ \t]*)([^ \t☐✔✘][^:]*?):(?:[ \t]+(@[^\n]+))?[ \t]*$/;
const TAG_RE = /(?:^|\s)(@[A-Za-z][\w-]*(?:\([^)]*\))?)/g;

function detectEol(content) {
  if (content.includes("\r\n")) return "\r\n";
  if (content.includes("\r")) return "\r";
  return "\n";
}

function splitLines(content) {
  return content.split(/\r\n|\r|\n/);
}

export function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getFullYear() % 100)}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseBoard(content) {
  const lines = splitLines(content);
  const sections = [];
  const tasks = [];
  const stack = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === "") continue;

    const taskMatch = line.match(TASK_RE);
    if (taskMatch) {
      const [, indent, symbol, text] = taskMatch;
      if (text.trim() === "") continue;
      while (stack.length && stack[stack.length - 1].indent >= indentLevel(indent)) {
        stack.pop();
      }
      const tags = [];
      for (const match of text.matchAll(TAG_RE)) tags.push(match[1]);
      tasks.push({
        line: i + 1,
        indent: indentLevel(indent),
        status: STATUS_BY_SYMBOL[symbol],
        text,
        tags,
        sectionPath: stack.map((entry) => entry.name),
      });
      continue;
    }

    const sectionMatch = line.match(SECTION_RE);
    if (sectionMatch) {
      const [, indent, name] = sectionMatch;
      while (stack.length && stack[stack.length - 1].indent >= indentLevel(indent)) {
        stack.pop();
      }
      const section = {
        line: i + 1,
        indent: indentLevel(indent),
        name: name.trim(),
        path: [...stack.map((entry) => entry.name), name.trim()],
      };
      sections.push(section);
      stack.push({ indent: indentLevel(indent), name: name.trim() });
    }
  }

  return { lines, sections, tasks };
}

function sectionMatches(taskSectionPath, query) {
  if (!query) return true;
  const wanted = query.toLowerCase().trim();
  const full = taskSectionPath.join("/").toLowerCase();
  const leaf = (taskSectionPath[taskSectionPath.length - 1] ?? "").toLowerCase();
  if (full === wanted || leaf === wanted) return true;
  const wantedSegments = wanted.split("/").map((part) => part.trim()).filter(Boolean);
  if (wantedSegments[0] === "archive") {
    if (wantedSegments.length === 1) return isArchive(taskSectionPath);
    return wantedSegments.every(
      (segment, index) =>
        (taskSectionPath[index] ?? "").toLowerCase() === segment,
    );
  }
  return false;
}

function isArchive(taskSectionPath) {
  return (taskSectionPath[0] ?? "").toLowerCase() === "archive";
}

function isArchiveQuery(query) {
  return String(query ?? "").split("/")[0].trim().toLowerCase() === "archive";
}

export function listTasks(filePath, options = {}) {
  if (!existsSync(filePath)) {
    return { exists: false, path: filePath, openCount: 0, groups: [] };
  }

  const board = parseBoard(readFileSync(filePath, "utf8"));
  const sectionQuery = options.section?.trim();
  const archiveRequested =
    sectionQuery !== undefined && isArchiveQuery(sectionQuery);
  const includeArchived = archiveRequested || Boolean(options.includeArchived);
  const tagQuery = options.tag?.replace(/^@/, "").toLowerCase();
  const groups = new Map();
  let openCount = 0;

  for (const task of board.tasks) {
    const archive = isArchive(task.sectionPath);
    if (archive && !includeArchived) continue;
    if (!archive && !options.includeCompleted && task.status !== "pending") {
      continue;
    }
    if (!sectionMatches(task.sectionPath, sectionQuery)) continue;
    if (
      tagQuery &&
      !task.tags.some((tag) => {
        const match = tag.match(/^@([A-Za-z][\w-]*)/);
        return match?.[1].toLowerCase() === tagQuery;
      })
    ) {
      continue;
    }

    const path = task.sectionPath.join("/");
    if (!groups.has(path)) {
      groups.set(path, { path, openCount: 0, tasks: [] });
    }
    const group = groups.get(path);
    group.tasks.push({
      line: task.line,
      status: task.status,
      text: task.text,
      tags: task.tags,
    });
    if (task.status === "pending") {
      group.openCount += 1;
      openCount += 1;
    }
  }

  const ordered = [...groups.values()].sort((a, b) => {
    const aArchive = (a.path.split("/")[0] ?? "").toLowerCase() === "archive";
    const bArchive = (b.path.split("/")[0] ?? "").toLowerCase() === "archive";
    if (aArchive === bArchive) return 0;
    return aArchive ? 1 : -1;
  });

  return {
    exists: true,
    path: filePath,
    openCount,
    groups: ordered,
  };
}

function readBoard(filePath) {
  if (!existsSync(filePath)) {
    return {
      exists: false,
      lines: ["Inbox:", "Archive:", ""],
      eol: "\n",
      mode: null,
      createdFile: true,
    };
  }
  const content = readFileSync(filePath, "utf8");
  const eol = detectEol(content);
  const blank = content.trim() === "";
  return {
    exists: true,
    lines: blank ? ["Inbox:", "Archive:", ""] : splitLines(content),
    eol,
    mode: statSync(filePath).mode,
    createdFile: false,
  };
}

function normalizeArchiveLast(lines, eol) {
  const board = parseBoard(lines.join(eol));
  const archive = board.sections.find(
    (section) =>
      section.indent === 0 &&
      section.path.length === 1 &&
      section.path[0].toLowerCase() === "archive",
  );
  if (!archive) return;
  const next = board.sections.find(
    (section) => section.line > archive.line && section.indent === 0,
  );
  if (!next) return;

  const start = archive.line - 1;
  const end = next.line - 1;
  const block = lines.slice(start, end);
  while (block.length > 1 && block[block.length - 1].trim() === "") {
    block.pop();
  }
  lines.splice(start, end - start);
  if (
    start > 0 &&
    start < lines.length &&
    lines[start - 1].trim() !== "" &&
    lines[start].trim() !== ""
  ) {
    lines.splice(start, 0, "");
  }

  const trailingEmpty = lines.length > 0 && lines[lines.length - 1] === "";
  const at = trailingEmpty ? lines.length - 1 : lines.length;
  const needsBlank = at > 0 && lines[at - 1].trim() !== "";
  lines.splice(at, 0, ...(needsBlank ? [""] : []), ...block);
}

function writeBoard(filePath, lines, eol, mode) {
  normalizeArchiveLast(lines, eol);
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, lines.join(eol), "utf8");
    if (mode) chmodSync(tmp, mode & 0o777);
    renameSync(tmp, filePath);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // best effort cleanup
    }
    throw error;
  }
}

function findSection(board, path) {
  const wanted = path.map((part) => part.toLowerCase());
  return (
    board.sections.find(
      (section) =>
        section.path.length === wanted.length &&
        section.path.every(
          (part, index) => part.toLowerCase() === wanted[index],
        ),
    ) ?? null
  );
}

function isSectionLine(line) {
  const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
  return SECTION_RE.test(clean);
}

function insertionIndex(lines, section) {
  const board = parseBoard(lines.join("\n"));
  const nextSection = board.sections.find(
    (candidate) =>
      candidate.line > section.line &&
      candidate.indent <= section.indent,
  );
  const nextTask = board.tasks.find(
    (candidate) =>
      candidate.line > section.line &&
      candidate.indent <= section.indent,
  );
  const boundary = Math.min(
    nextSection?.line ?? Infinity,
    nextTask?.line ?? Infinity,
  );
  const start = section.line;
  const endExclusive = Number.isFinite(boundary)
    ? boundary - 1
    : lines.length;
  let index = start;
  for (let i = endExclusive - 1; i >= start; i -= 1) {
    if (lines[i].trim() !== "") {
      index = i + 1;
      break;
    }
  }
  return index;
}

function appendTopSection(lines, name) {
  const trailingEmpty = lines.length > 0 && lines[lines.length - 1] === "";
  const at = trailingEmpty ? lines.length - 1 : lines.length;
  const needsBlank = at > 0 && lines[at - 1].trim() !== "";
  lines.splice(at, 0, ...(needsBlank ? [""] : []), `${name}:`);
}

function ensureSection(lines, path, eol) {
  for (const part of path) {
    if (!part || /[\r\n:]/.test(part) || /^[☐✔✘]/.test(part)) {
      throw new TaskError(
        "INVALID",
        `Invalid section name: ${part || "(empty)"}`,
      );
    }
  }
  let board = parseBoard(lines.join(eol));
  const existing = findSection(board, path);
  if (existing) return { section: existing, created: false };

  let prefixLength = 0;
  for (let i = path.length - 1; i >= 1; i -= 1) {
    if (findSection(board, path.slice(0, i))) {
      prefixLength = i;
      break;
    }
  }

  if (prefixLength === 0) {
    if (path.length === 1) {
      appendTopSection(lines, path[0]);
      board = parseBoard(lines.join(eol));
      const section = findSection(board, path);
      if (!section) {
        throw new TaskError(
          "NO_SECTION",
          `Could not create section "${path.join("/")}".`,
          board.sections.map((entry) => entry.path.join("/")),
        );
      }
      return { section, created: true };
    }
    throw new TaskError(
      "NO_SECTION",
      `Section "${path.join("/")}" not found and its top-level parent does not exist.`,
      board.sections.map((section) => section.path.join("/")),
    );
  }

  let parent = findSection(board, path.slice(0, prefixLength));
  if (!parent) {
    throw new TaskError(
      "NO_SECTION",
      `Could not resolve parent for section "${path.join("/")}".`,
      board.sections.map((section) => section.path.join("/")),
    );
  }
  for (let i = prefixLength; i < path.length; i += 1) {
    const index = insertionIndex(lines, parent);
    lines.splice(index, 0, `${indentText(parent.indent + 1)}${path[i]}:`);
    board = parseBoard(lines.join(eol));
    parent = findSection(board, path.slice(0, i + 1));
  }
  if (!parent) {
    throw new TaskError(
      "NO_SECTION",
      `Could not create section "${path.join("/")}".`,
      board.sections.map((section) => section.path.join("/")),
    );
  }
  return { section: parent, created: true };
}

function normalizeTags(tags) {
  if (tags == null) return [];
  if (!Array.isArray(tags)) {
    throw new TaskError("INVALID", "tags must be an array of strings.");
  }
  return tags.map((raw) => {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new TaskError("INVALID", "tags must be non-empty strings.");
    }
    const value = raw.trim().startsWith("@")
      ? raw.trim()
      : `@${raw.trim()}`;
    if (!/^@[A-Za-z][\w-]*(?:\([^)]*\))?$/.test(value)) {
      throw new TaskError("INVALID", `Invalid tag: ${raw}`);
    }
    return value;
  });
}

export function addTask(filePath, options = {}) {
  const rawTitle = String(options.title ?? "").trim();
  if (rawTitle === "") {
    throw new TaskError("INVALID", "Task title must not be empty.");
  }
  if (/[\r\n]/.test(rawTitle)) {
    throw new TaskError("INVALID", "Task title must be a single line.");
  }
  const resolved = resolveDateKeywords({
    title: rawTitle,
    tags: normalizeTags(options.tags),
    now: options.now,
  });
  const title = resolved.title.trim();
  if (title === "") {
    throw new TaskError("INVALID", "Task title must not be empty.");
  }
  if (/[\r\n]/.test(title)) {
    throw new TaskError("INVALID", "Task title must be a single line.");
  }
  const tags = normalizeTags(resolved.tags);
  const sectionArg = String(options.section ?? "Inbox").trim() || "Inbox";
  const path = sectionArg
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (path.length === 0) path.push("Inbox");
  if (path[0].toLowerCase() === "archive") {
    throw new TaskError(
      "INVALID",
      "Archive is reserved for completed or cancelled tasks.",
    );
  }

  const board = readBoard(filePath);
  const lines = [...board.lines];
  const ensured = ensureSection(lines, path, board.eol);
  const parsed = parseBoard(lines.join(board.eol));
  const section = findSection(parsed, path) ?? ensured.section;
  if (!section) {
    throw new TaskError(
      "NO_SECTION",
      `Could not resolve section "${path.join("/")}".`,
      parsed.sections.map((entry) => entry.path.join("/")),
    );
  }
  const index = insertionIndex(lines, section);
  const suffix = tags.length ? ` ${tags.join(" ")}` : "";
  lines.splice(
    index,
    0,
    `${indentText(section.indent + 1)}☐ ${title}${suffix}`,
  );
  const updated = parseBoard(lines.join(board.eol));
  const task = updated.tasks.find((candidate) => candidate.line === index + 1);
  if (
    !task ||
    task.sectionPath.join("/").toLowerCase() !== path.join("/").toLowerCase()
  ) {
    throw new TaskError(
      "INVALID",
      `Could not place task in section "${path.join("/")}".`,
    );
  }
  writeBoard(filePath, lines, board.eol, board.mode);
  return {
    task,
    createdFile: board.createdFile,
    createdSection: ensured.created,
  };
}

function indentLevel(prefix) {
  let level = 0;
  let spaces = 0;
  for (const ch of prefix) {
    if (ch === "\t") {
      level += 1;
      spaces = 0;
    } else {
      spaces += 1;
      if (spaces >= 2) {
        level += 1;
        spaces = 0;
      }
    }
  }
  if (spaces > 0) level += 1;
  return level;
}

function indentOf(line) {
  return indentLevel(line.match(/^[ \t]*/)[0]);
}

function indentText(level) {
  return "\t".repeat(Math.max(0, level));
}

function stripStatusTags(text) {
  return text
    .replace(/(^|\s)@(done|cancelled)\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTagsForMatch(text) {
  return text
    .replace(/(^|\s)@[A-Za-z][\w-]*(?:\([^)]*\))?/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function findTask(board, query) {
  const wanted = String(query ?? "").trim();
  if (wanted === "") {
    throw new TaskError("INVALID", "Task query must not be empty.");
  }
  const lower = wanted.toLowerCase();
  const fullExact = [];
  const plainExact = [];
  const partial = [];
  for (const task of board.tasks) {
    const full = task.text.replace(/\s+/g, " ").trim().toLowerCase();
    const plain = stripTagsForMatch(task.text).toLowerCase();
    if (full === lower) fullExact.push(task);
    else if (plain === lower) plainExact.push(task);
    else if (full.includes(lower) || plain.includes(lower)) partial.push(task);
  }
  const matches =
    fullExact.length > 0
      ? fullExact
      : plainExact.length > 0
        ? plainExact
        : partial;
  if (matches.length === 0) {
    throw new TaskError("NOT_FOUND", `No task matches "${wanted}".`);
  }
  if (matches.length > 1) {
    throw new TaskError(
      "AMBIGUOUS",
      `Multiple tasks match "${wanted}".`,
      matches.map((task) => ({
        line: task.line,
        status: task.status,
        text: task.text,
        sectionPath: task.sectionPath,
      })),
    );
  }
  return matches[0];
}

const META_TAGS = new Set([
  "today",
  "high",
  "medium",
  "low",
  "critical",
  "done",
  "cancelled",
  "started",
  "lasted",
  "est",
  "created",
  "blocked",
  "waiting",
  "due",
  "archive",
  "inbox",
]);

function tagParts(tag) {
  const match = String(tag).match(/^@([A-Za-z][\w-]*)(?:\(([^)]*)\))?$/);
  return match ? { name: match[1], value: match[2] } : null;
}

function normalizeName(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function titleCaseTag(name) {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function resolveDoneTarget(board, task) {
  if (
    task.sectionPath.length !== 1 ||
    task.sectionPath[0].toLowerCase() !== "inbox"
  ) {
    return null;
  }
  const parts = task.tags.map(tagParts).filter(Boolean);
  const explicit = parts.find(
    (part) =>
      (part.name.toLowerCase() === "section" ||
        part.name.toLowerCase() === "project") &&
      part.value,
  );
  const candidates = [];
  if (explicit) {
    candidates.push({ match: explicit.value, create: explicit.value });
  }
  for (const part of parts) {
    const name = part.name.toLowerCase();
    if (name === "section" || name === "project") continue;
    if (META_TAGS.has(name)) continue;
    candidates.push({ match: part.name, create: titleCaseTag(part.name) });
    if (part.value) candidates.push({ match: part.value, create: null });
  }

  for (const candidate of candidates) {
    const wanted = normalizeName(candidate.match);
    if (!wanted) continue;
    const matches = board.sections.filter((section) => {
      const first = (section.path[0] ?? "").toLowerCase();
      if (first === "archive" || first === "inbox") return false;
      return (
        normalizeName(section.name) === wanted ||
        normalizeName(section.path.join("/")) === wanted
      );
    });
    if (matches.length > 0) {
      matches.sort((a, b) => a.path.length - b.path.length || a.line - b.line);
      return matches[0].path;
    }
  }

  const creation = candidates.find((candidate) => candidate.create);
  if (!creation) return null;
  const path = creation.create
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (path.length === 0) return null;
  const first = path[0].toLowerCase();
  if (first === "archive" || first === "inbox") return null;
  return path;
}

function blockRange(lines, task) {
  const start = task.line - 1;
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (isSectionLine(line)) break;
    if (line.trim() === "") {
      let look = end + 1;
      while (look < lines.length && lines[look].trim() === "") look += 1;
      if (
        look < lines.length &&
        !isSectionLine(lines[look]) &&
        indentOf(lines[look]) > task.indent
      ) {
        end = look;
        continue;
      }
      break;
    }
    if (indentOf(line) > task.indent) {
      end += 1;
      continue;
    }
    break;
  }
  return { start, end };
}

function reindentBlock(block, fromIndent, toIndent) {
  const delta = toIndent - fromIndent;
  return block.map((line, index) => {
    if (line.trim() === "") return line;
    if (index === 0) {
      return `${indentText(toIndent)}${line.trimStart()}`;
    }
    return `${indentText(Math.max(0, indentOf(line) + delta))}${line.trimStart()}`;
  });
}

function indentedRegionEnd(lines, task) {
  let end = task.line;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === "" || indentOf(line) > task.indent) {
      end += 1;
      continue;
    }
    break;
  }
  return end;
}

function moveBlockToSection(lines, task, targetPath, eol) {
  const range = blockRange(lines, task);
  const currentBoard = parseBoard(lines.join(eol));
  const targetExisting = findSection(currentBoard, targetPath);
  const regionEnd = indentedRegionEnd(lines, task);
  if (
    targetExisting &&
    targetExisting.line - 1 >= task.line &&
    targetExisting.line - 1 < regionEnd
  ) {
    throw new TaskError(
      "INVALID",
      `Cannot move "${stripTagsForMatch(task.text)}" into a section inside its own block.`,
    );
  }
  const block = lines.slice(range.start, range.end);
  lines.splice(range.start, range.end - range.start);

  ensureSection(lines, targetPath, eol);
  const parsed = parseBoard(lines.join(eol));
  const target = findSection(parsed, targetPath);
  const index = insertionIndex(lines, target);
  const adjusted = reindentBlock(block, task.indent, target.indent + 1);
  lines.splice(index, 0, ...adjusted);
  return { movedTo: targetPath.join("/") };
}

export function setStatus(filePath, options = {}) {
  const status = options.status;
  if (!["done", "cancelled", "pending"].includes(status)) {
    throw new TaskError("INVALID", `Unknown status: ${status}`);
  }
  const board = readBoard(filePath);
  if (!board.exists) {
    throw new TaskError("NOT_FOUND", "Task file does not exist.");
  }
  const parsed = parseBoard(board.lines.join(board.eol));
  const task = findTask(parsed, options.task);
  const timestamp = formatTimestamp(
    options.now instanceof Date ? options.now : new Date(),
  );
  const lines = [...board.lines];
  let movedTo;
  let newText;

  if (status === "done") {
    if (task.status === "done") return { task, movedTo: undefined };
    newText = stripStatusTags(task.text);
    lines[task.line - 1] =
      `${indentText(task.indent)}✔ ${newText} @done(${timestamp})`;
    const target = resolveDoneTarget(parsed, task);
    if (target) {
      const updated = parseBoard(lines.join(board.eol));
      const fresh = updated.tasks.find(
        (candidate) => candidate.line === task.line,
      );
      try {
        movedTo = moveBlockToSection(lines, fresh, target, board.eol).movedTo;
      } catch (error) {
        if (!(error instanceof TaskError)) throw error;
      }
    }
  } else if (status === "cancelled") {
    if (task.status === "cancelled" && isArchive(task.sectionPath)) {
      return { task, movedTo: "Archive" };
    }
    newText = stripStatusTags(task.text);
    lines[task.line - 1] =
      `${indentText(task.indent)}✘ ${newText} @cancelled(${timestamp})`;
    if (!isArchive(task.sectionPath)) {
      const updated = parseBoard(lines.join(board.eol));
      const fresh = updated.tasks.find((candidate) => candidate.line === task.line);
      movedTo = moveBlockToSection(lines, fresh, ["Archive"], board.eol).movedTo;
    } else {
      movedTo = task.sectionPath.join("/");
    }
  } else {
    newText = stripStatusTags(task.text);
    lines[task.line - 1] = `${indentText(task.indent)}☐ ${newText}`;
    if (isArchive(task.sectionPath)) {
      const target = String(options.section ?? "Inbox").trim() || "Inbox";
      const targetPath = target.split("/").map((part) => part.trim()).filter(Boolean);
      if (targetPath[0]?.toLowerCase() === "archive") {
        throw new TaskError(
          "INVALID",
          "Archive is reserved for completed or cancelled tasks.",
        );
      }
      const updated = parseBoard(lines.join(board.eol));
      const fresh = updated.tasks.find((candidate) => candidate.line === task.line);
      movedTo = moveBlockToSection(lines, fresh, targetPath, board.eol).movedTo;
    }
  }

  writeBoard(filePath, lines, board.eol, board.mode);
  const updated = parseBoard(lines.join(board.eol));
  const updatedTask =
    updated.tasks.find(
      (candidate) => candidate.text === newText && candidate.status === status,
    ) ?? task;
  return { task: updatedTask, movedTo };
}

export function moveTask(filePath, options = {}) {
  const board = readBoard(filePath);
  if (!board.exists) {
    throw new TaskError("NOT_FOUND", "Task file does not exist.");
  }
  const parsed = parseBoard(board.lines.join(board.eol));
  const task = findTask(parsed, options.task);
  const section = String(options.section ?? "").trim();
  if (section === "") {
    throw new TaskError("INVALID", "Target section must not be empty.");
  }
  const targetPath = section
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (task.status === "pending" && targetPath[0]?.toLowerCase() === "archive") {
    throw new TaskError(
      "INVALID",
      "Archive is reserved for completed or cancelled tasks.",
    );
  }
  if (
    targetPath.join("/").toLowerCase() ===
    task.sectionPath.join("/").toLowerCase()
  ) {
    return { task, movedTo: task.sectionPath.join("/") };
  }

  const lines = [...board.lines];
  const movedTo = moveBlockToSection(lines, task, targetPath, board.eol).movedTo;
  writeBoard(filePath, lines, board.eol, board.mode);
  const updated = parseBoard(lines.join(board.eol));
  const moved =
    updated.tasks.find(
      (candidate) =>
        candidate.text === task.text && candidate.status === task.status,
    ) ?? task;
  return { task: moved, movedTo };
}

export function archiveTasks(filePath, options = {}) {
  const board = readBoard(filePath);
  if (!board.exists) return { moved: [] };
  const parsed = parseBoard(board.lines.join(board.eol));
  const lines = [...board.lines];
  const sectionQuery = options.section?.trim();
  if (sectionQuery && sectionQuery.toLowerCase() === "archive") {
    return { moved: [] };
  }

  const candidates = [];
  let lastEnd = -1;
  for (const task of parsed.tasks) {
    if (isArchive(task.sectionPath)) continue;
    if (task.status !== "done" && task.status !== "cancelled") continue;
    if (sectionQuery && !sectionMatches(task.sectionPath, sectionQuery)) continue;
    const range = blockRange(lines, task);
    if (range.start < lastEnd) continue;
    candidates.push({
      task,
      range,
      block: lines.slice(range.start, range.end),
    });
    lastEnd = range.end;
  }
  if (candidates.length === 0) return { moved: [] };

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const { range } = candidates[i];
    lines.splice(range.start, range.end - range.start);
  }

  ensureSection(lines, ["Archive"], board.eol);
  const after = parseBoard(lines.join(board.eol));
  const archive = findSection(after, ["Archive"]);
  const index = insertionIndex(lines, archive);
  const blocks = candidates.map(({ task, block }) =>
    reindentBlock(block, task.indent, archive.indent + 1),
  );
  lines.splice(index, 0, ...blocks.flat());

  writeBoard(filePath, lines, board.eol, board.mode);
  return { moved: candidates.map((candidate) => candidate.task) };
}
