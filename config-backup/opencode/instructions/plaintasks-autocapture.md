# PlainTasks auto-capture

When the user asks for something to be done later — "remind me", "follow up",
"call the client tomorrow", "next week", "on Friday", "in 3 days", "don't forget
to …" — create the task automatically with `tasks_add`, even if the user never
mentions tasks, a todo list, or a task board.

- Use `section: "Inbox"` for auto-captured tasks. Do not guess a project section.
- Keep the date phrase in the title so it resolves, or pass an explicit
  `@due(YYYY-MM-DD)` tag. Resolve relative dates at capture time; never write
  "tomorrow" into the file.
- One task per distinct request. Before capturing, call `tasks_list` if you may
  have captured the same request earlier in the session, and skip duplicates.
- Confirm in one short line with the resolved date, for example:
  `Added "Call client" to Inbox, due 2026-11-27.`
- Do not capture: past events ("finished yesterday"), work you are doing now in
  this turn, hypotheticals, or sentences that merely contain a date without a
  future commitment.
- If it is unclear whether the user wants a reminder, capture it in Inbox anyway
  and say so in the confirmation; they can cancel it with `tasks_cancel`.
