#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

process.env.DISPLAY ||= ":0";
process.env.DBUS_SESSION_BUS_ADDRESS ||= "unix:path=/run/user/1000/bus";

const MODE = process.argv[2] === "opencode" ? "opencode" : "system";
const ROOT = process.env.PLAINTASKS_PROJECTS_ROOT || join(homedir(), "Projects");
const STATE = process.env.PLAINTASKS_REMINDER_STATE ||
  join(homedir(), ".local", "state", "plaintasks", `notified-${MODE}.json`);
const BOARD_CACHE = process.env.PLAINTASKS_BOARD_CACHE ||
  join(homedir(), ".local", "state", "plaintasks", "boards.json");
const LEAD_MS = 10 * 60 * 1000;
const CACHE_MAX_MS = 5 * 60 * 1000;

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".cache", "dist", "build", ".astro", ".next",
]);

function loadState() {
  try {
    return new Set(JSON.parse(readFileSync(STATE, "utf8")));
  } catch {
    return new Set();
  }
}

function saveState(state) {
  mkdirSync(dirname(STATE), { recursive: true });
  const keep = [...state].slice(-2000);
  writeFileSync(STATE, JSON.stringify(keep, null, 2));
}

function findBoards(root, found = []) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const dir = join(root, entry.name);
    try {
      if (readdirSync(dir).some((name) => name === "tasks.todo")) {
        found.push(join(dir, "tasks.todo"));
      }
    } catch {
      // unreadable directory
    }
    findBoards(dir, found);
  }
  return found;
}

function cachedBoards() {
  try {
    const cache = JSON.parse(readFileSync(BOARD_CACHE, "utf8"));
    if (Date.now() - cache.ts < CACHE_MAX_MS && Array.isArray(cache.paths)) {
      return cache.paths;
    }
  } catch {
    // no usable cache
  }
  const paths = findBoards(ROOT);
  mkdirSync(dirname(BOARD_CACHE), { recursive: true });
  writeFileSync(BOARD_CACHE, JSON.stringify({ ts: Date.now(), paths }, null, 2));
  return paths;
}

function parseDue(value) {
  const trimmed = value.trim();
  const dateTime = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(trimmed);
  if (dateTime) {
    const [, year, month, day, hour, minute] = dateTime.map(Number);
    return new Date(year, month - 1, day, hour, minute);
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (date) {
    const [, year, month, day] = date.map(Number);
    return new Date(year, month - 1, day, 9, 0); // date-only defaults to 09:00
  }
  return null;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function stamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const now = Date.now();
const notified = loadState();
const due = [];

for (const file of cachedBoards()) {
  let lines;
  try {
    lines = readFileSync(file, "utf8").split(/\r?\n/);
  } catch {
    continue;
  }
  let section = "";
  for (const line of lines) {
    const header = line.match(/^(\S[^:]*):\s*$/);
    if (header) {
      section = header[1].trim();
      continue;
    }
    if (section.toLowerCase() === "archive") continue;
    const task = line.match(/^\s*☐\s+(.*)$/);
    if (!task) continue;
    for (const match of task[1].matchAll(/@due\(([^)]+)\)/g)) {
      const dueAt = parseDue(match[1]);
      if (!dueAt || dueAt.getTime() - now > LEAD_MS) continue;
      const title = task[1].replace(/@due\([^)]*\)/g, "").trim();
      const key = `${file}|${match[1].trim()}|${title}`;
      if (notified.has(key)) continue;
      due.push({
        key,
        title,
        at: dueAt,
        overdue: dueAt.getTime() < now,
        where: dirname(file),
        file,
      });
    }
  }
}

if (due.length > 0) {
  for (const task of due) notified.add(task.key);
  saveState(notified);
  const overdue = due.filter((task) => task.overdue).length;
  const title = overdue
    ? `PlainTasks: ${due.length} task(s) due now (${overdue} overdue)`
    : `PlainTasks: ${due.length} task(s) due in 10 minutes`;
  const body = due
    .map(
      (task) =>
        `${task.overdue ? "OVERDUE" : "IN 10 MIN"}  ${task.title} (${stamp(task.at)})\n    ${task.where}`,
    )
    .join("\n");
  if (MODE === "opencode") {
    const session = process.env.OPENCODE_SESSION_ID;
    if (session) {
      const payload = JSON.stringify({
        text: `${title}\n${body}`,
        description: "Task reminder",
        resume: false,
      });
      try {
        execFileSync(
          "opencode",
          ["api", "post", `/api/session/${session}/synthetic`, "--data", payload],
          { env: process.env, stdio: "ignore" },
        );
        console.log(`${title}\n${body}\n(in-OpenCode notification sent)`);
      } catch (error) {
        console.log(`Failed to send in-OpenCode notification: ${error.message}`);
      }
    } else {
      console.log(`${title}\n${body}\n(no OPENCODE_SESSION_ID; message not sent)`);
    }
  } else {
    const urgency = overdue ? "critical" : "normal";
    // A detached waiter keeps the click action alive for 5 minutes without
    // blocking the minute-by-minute reminder check.
    const child = spawn(
      process.execPath,
      [
        join(SCRIPT_DIR, "notify-click.mjs"),
        title,
        body,
        due[0].file,
        urgency,
        "300",
      ],
      { detached: true, stdio: "ignore", env: process.env },
    );
    child.unref();
    console.log(`${title}\n${body}\n(click the notification to open the board)`);
  }
} else {
  console.log("No reminders due.");
}
