# PlainTasks configuration backup

This is a backup of the OpenCode-side PlainTasks setup and the related Zed
configuration. It is documentation/source, not an installer. Paths contain the
original home directory (`/home/willalmur`); adjust them if restoring elsewhere.

## Contents

```
opencode/
  plugin/                OpenCode plugin source (index.js, lib/, test/, fixtures/)
  docs/                  DESIGN.md, PLAN.md, PROGRESS.md
  instructions/          ambient auto-capture instruction
  bin/                   reminder scripts (detached click waiter + scanner)
  opencode.snippet.json  plugin + instructions entries for opencode.json
  automation.json        daily/minute reminder automation definition
zed/
  keymap.json            full Zed keymap for Todo files
  settings.snippet.jsonc Todo language settings (tabs + indentation)
```

## Restore: OpenCode

1. Copy `opencode/plugin/` to `~/.config/opencode/local-plugins/plaintasks/`.
2. Copy `opencode/instructions/plaintasks-autocapture.md` to
   `~/.config/opencode/instructions/`.
3. Merge `opencode.snippet.json` into `~/.config/opencode/opencode.json`
   (append to the existing `plugins` and `instructions` arrays; do not replace).
4. Copy `opencode/bin/*.mjs` into the plugin's `bin/` directory and make them
   executable.
5. Recreate the automation from `opencode/automation.json` with the OpenCode
   automation tool (cron `* * * * *`, timezone `Asia/Dubai`, shell action).
6. Run tests from the plugin directory: `node --test test/*.test.mjs`.

Runtime dedupe/cache files live in `~/.local/state/plaintasks/` and are
intentionally not backed up.

## Restore: Zed

1. Keep this fork's `plaintasks-lsp` binary installed at
   `~/.local/bin/plaintasks-lsp`, and the PlainTasks extension installed in Zed.
2. Merge the bindings from `zed/keymap.json` into `~/.config/zed/keymap.json`.
3. Merge `zed/settings.snippet.jsonc` into the `languages.Todo` block of
   `~/.config/zed/settings.json`.

No credentials, API keys, or customer data are included in this backup.
