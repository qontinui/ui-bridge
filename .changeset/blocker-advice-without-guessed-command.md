---
'@qontinui/ui-bridge': patch
---

Recovery suggestions no longer carry the guessed command `click close button`. `attemptRecovery` runs a suggestion's command as an instruction, so it could press any control that matched those words. Two pieces of advice lose it: the one `createErrorContext` adds for a visible blocking element, and "Close any blocking modals or popups" for an element that is not visible (in the diagnostics catalog and the React relay). Without a command, such advice ranks after retryable suggestions that have one, and runs the original instruction only if that has not run yet and the retry budget remains.
