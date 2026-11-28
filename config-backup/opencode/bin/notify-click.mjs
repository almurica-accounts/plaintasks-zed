#!/usr/bin/env node
// Detached notification waiter: on an "Open tasks.todo" click, open the board
// with a project context so Zed starts the PlainTasks language server.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const [title, body, board, urgency = "normal", seconds = "300"] = process.argv.slice(2);
if (!title || !body || !board) process.exit(0);

let action = "";
try {
  action = execFileSync(
    "notify-send",
    [
      title,
      body,
      "-u",
      urgency,
      "-A",
      "open=Open tasks.todo",
      "--expire-time",
      String(Number(seconds) * 1000),
      "--wait",
    ],
    {
      env: process.env,
      encoding: "utf8",
      timeout: Number(seconds) * 1000 + 5000,
    },
  ).trim();
} catch {
  process.exit(0);
}

if (action !== "open") process.exit(0);

const zedPath =
  spawnSync("which", ["zed"], { encoding: "utf8" }).status === 0
    ? "zed"
    : join(homedir(), ".local", "bin", "zed");
const hasZed = zedPath === "zed" || existsSync(zedPath);
// Reuse the existing window so the trusted project worktree and its
// extensions stay active; a new window gets its own trust context.
const args = hasZed ? ["--existing", dirname(board), board] : [board];
const child = spawn(hasZed ? zedPath : "xdg-open", args, {
  detached: true,
  stdio: "ignore",
});
child.unref();
