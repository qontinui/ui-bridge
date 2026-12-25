---
'@qontinui/ui-bridge-headless': patch
---

Changelog only: this entry changes no code. It lists the `ui-bridge-density` changes that shipped in 0.9.1 but are missing from that version's notes.

- An internal error exits 1 even when stderr is closed or cannot be written. A signal that arrives while the error is being written ends the run with that signal's code (129, 130 or 143).
- Internal-error lines, including one from a failure during startup, have their secrets redacted.
- `diff` usage reads `[--plan <file> (--applied <id>)...]`: one `--plan`, then `--applied` once per proposal.
- `plan` names its search-box generator `finder`; it was `find`. Proposal ids that began `find:` begin `finder:`.
- `plan` leaves out a `one-line` proposal whose rows cannot fit even with a label abbreviated. When the label's font size is unknown, the proposal stays listed with an unknown prediction.
- `plan` gives every proposal its own id, and a refused `--ordered-by` says what is missing.
- A predicted `remove` of a control that sits inline in a paragraph, heading or label that keeps its own text frees no height.
- Each item in a saved capture has `landmarkKey`, which identifies the element that makes its landmark, or `null` when unknown. A capture without it still reads, but 0.9.0 refuses a capture written by 0.9.1. The new field also changes a capture's hash, so `diff --plan` cannot match a plan saved by 0.9.0 to its capture; run `plan` again.
- When a cell answers unknown while its snapshot is being read, the report's provenance names the tab that answered (`source.answeringTab`), or `null`.
- Previous and next buttons and page links in one unregistered navigation landmark count as one pager, and two such landmarks count as two.
- A lone `th` that spans the columns of another row in its table is read as a section header wherever its row sits, not as a data row.
- Definition lists pair each `dd` with its own `dt` when the list is drawn with the term on the right, or flows into columns, including when all its terms were registered before all its definitions.
- Minimums and maximums over a very long list of items no longer risk a `RangeError`.
