---
'@qontinui/ui-bridge': patch
---

Recovery suggestions no longer carry a command that would change the page. `attemptRecovery` runs a suggestion's command as an instruction, so `click close button` could press any control that matched those words, `check page status` and `check health` could tick an unrelated checkbox, and the React relay's `hoverClick` was read as a click on "hover". The advice stays and the command is gone, in `createErrorContext`'s visible-blocker advice, the diagnostics catalog and the relay. The low-confidence "Did you mean" suggestion still names the element but carries no command either: it offered a click on a match below the confidence threshold, and for the generated `"Name" type` description the command usually found nothing and used up a retry. Without a command, such advice ranks after retryable suggestions that have one, and runs the original instruction only if that has not run yet and the retry budget remains.
