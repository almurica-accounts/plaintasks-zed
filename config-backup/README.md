# PlainTasks configuration backup

Backup of the PlainTasks setup: OpenCode plugin/config, in-OpenCode reminders,
system desktop reminders, and related Zed configuration. Documentation/source,
not an installer. Paths contain the original home (`/home/willalmur`); adjust them.

## Contents

```
opencode/
  plugin/                OpenCode plugin source (index.js, lib/, test/, fixtures/)
  docs/                  DESIGN.md, PLAN.md, PROGRESS.md
  instructions/          ambient auto-capture instruction
  bin/                   reminder scanner + detached click waiter
  opencode.snippet.json  plugin + instructions entries for opencode.json
  automation.json        in-OpenCode reminder automation
systemd/
  plaintasks-reminders.service   oneshot desktop notification job
  plaintasks-reminders.timer     triggers the service every minute
zed/
  keymap.json            global keymap for Todo files
  settings.snippet.jsonc Todo language settings (tabs + indentation)
```

## Reminder channels

- **In OpenCode:** the automation runs the scanner with the `opencode` argument
  and posts a synthetic message to the active session via
  `opencode api post /api/session/$OPENCODE_SESSION_ID/synthetic`
  (`resume: false`, so it doesn't start an agent turn).
- **Desktop:** a systemd user timer runs the scanner with the `system`
  argument once a minute and uses `notify-send`. This is independent of
  OpenCode and Zed; linger is enabled so it also runs after logout.

Dedupe state is split per channel: `~/.local/state/plaintasks/notified-opencode.json`
and `notified-system.json`. Runtime board cache: `boards.json` (5-minute refresh).

## Restore: OpenCode

1. Copy `opencode/plugin/` to `~/.config/opencode/local-plugins/plaintasks/`.
2. Copy `opencode/instructions/plaintasks-autocapture.md` to
   `~/.config/opencode/instructions/`.
3. Merge `opencode.snippet.json` into `~/.config/opencode/opencode.json`.
4. Copy `opencode/bin/*.mjs` into the plugin's `bin/` directory.
5. Recreate the automation from `opencode/automation.json`.
6. Run tests: `node --test test/*.test.mjs` from the plugin directory.

## Restore: desktop reminders

1. Copy `opencode/bin/*.mjs` to `~/.local/share/plaintasks/`.
2. Copy `systemd/*.service` and `*.timer` to `~/.config/systemd/user/`.
3. `systemctl --user daemon-reload && systemctl --user enable --now plaintasks-reminders.timer`
4. Optional: `loginctl enable-linger "$USER"` to keep it running after logout.

## Restore: Zed

1. Keep this fork's `plaintasks-lsp` at `~/.local/bin/plaintasks-lsp` and the
   PlainTasks extension installed in Zed.
2. Merge `zed/keymap.json` into `~/.config/zed/keymap.json`.
3. Merge `zed/settings.snippet.jsonc` into the `languages.Todo` block of
   `~/.config/zed/settings.json`.

No credentials, API keys, or customer data are included.
