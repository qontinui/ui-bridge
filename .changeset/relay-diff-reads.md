---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

The relay computes `GET /ai/categorize-last-diff`, `POST /ai/scoped-diff`, `POST /ai/summarize-diff` and `POST /ai/structured-changes` the way the in-process `createHandlers` does, through one new module, `ai/diff-reads.ts` (exported from the `ai` entry as `categorizeLastDiffRead`, `scopedDiffRead`, `summarizeDiffRead`, `structuredChangesRead` and `registeredIdsInScope`). Each used to answer a canned "no change" over the relay, whatever the page did. With nothing to compare, the relay now answers what the in-process server does: `null` from categorize and from a scoped diff, and a refusal from a summary (internal code `NO_DIFF`) and from structured changes (`NO_SNAPSHOT`), both answered `UB-UNKNOWN-ERROR` on the wire as in-process. An unknown bookmark gives `null` from a scoped diff and `UB-ELEM-NOT-FOUND` from a summary or structured changes. The relay's `saveBookmark` stores a real `SemanticSnapshot` taken by the relay change tracker, so a bookmark diff reads it the way it reads an in-process bookmark. The relay's scoped diff scopes by DOM containment, the same rule the in-process tracker uses, and the relay's `diffFromBookmark` counts the page now the way the bookmark was counted.

A `since` that the `/ai/diff` door refuses now gets structured `data` beside the message: `{ since, oldestRetained: { snapshotId, timestamp } | null, retained }`. This applies on every door: the in-process `createHandlers` and `createAIHandlers`, both handler sets in `@qontinui/ui-bridge-server`, and the relay. `SemanticDiffBaselineUnavailableError` carries that object as `data`, and the new `semanticDiffRefusal(err)` gives a door its `{ error, code, data? }`. Over the relay, the relay client now posts a thrown error's plain-object `data` fields in the failed result, which `createRelayHandlers` answers under `data`; the data's `code`, `errorCode` and `message` are dropped, so they never replace the failure's own.

Breaking in this release:

- `SemanticDiffBaselineUnavailableError`'s constructor takes `(message, data)`. It used to take `(message)`.
- The relay's `categorizeLastDiff`, `getScopedDiff`, `summarizeDiff` and `analyzeStructuredChanges` commands no longer answer `{ category: 'unknown' }`, `{ changes: [] }`, `{ summary: 'No diff data available' }` or `{ changes: [] }`. They answer the in-process shapes (`CategorizedDiff | null`, `SemanticDiff | null`, `{ summary }` and `StructuredChangeAnalysis`), or a failed command.
- The relay's `saveBookmark` stores a `SemanticSnapshot` (its `elements` are `AIDiscoveredElement`s), so the relay's `getBookmark` returns one. It used to store a list of `{ id, type, label, actions, state }`.
