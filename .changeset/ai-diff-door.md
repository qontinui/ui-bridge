---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
'ui-bridge-python': minor
'@qontinui/ui-bridge-scene': patch
---

`GET /ai/diff` computes a real diff on every door through one module, `createSemanticDiffDoor` (exported from the `ai` entry): the relay, which answered `{ changes: [] }`, now reports appeared, disappeared and modified elements, `contentChanges` and `contributionChanges` like the in-process handlers and `@qontinui/ui-bridge-server`, from the same registry snapshot they read (the relay's `GET /ai/snapshot` reads it too, so it describes a content element as they do), and no door truncates a page past 500 elements before diffing it. Every door reads `since`, passed through unchanged: a `snapshotId` (read from `GET /ai/snapshot`, which now records into the same history, or from a diff's `fromSnapshotId` / `toSnapshotId`), or a timestamp in milliseconds naming the newest of the last 10 snapshots taken at or before it. Without `since` the diff starts from the newest snapshot, so a `GET /ai/snapshot` now moves the baseline of the next `GET /ai/diff`. A `since` naming no retained snapshot is refused `UB-VALIDATION-ERROR` (internal code `SEMANTIC_DIFF_BASELINE_UNAVAILABLE`), naming the oldest snapshot still held. In process (`createHandlers`), a no-bookmark scoped diff and structured-changes read diff from that same newest snapshot, uncapped; the relay's `getScopedDiff` and `analyzeStructuredChanges` commands still answer an empty stub. The Python clients' `ai.diff(since=...)` take an `int` or a `str` and no longer drop `0`, and the scene README no longer says the relay computes no diff.

Breaking in this release:

- `@qontinui/ui-bridge-server`: `UIBridgeServerHandlers.getSemanticDiff` takes `(query?: { since?: string | number })`, where it took `(since?: number)`. The Express adapter already passed it the whole `req.query`.
- The relay's `getSemanticDiff` command answers a `SemanticDiff`, whose `changes` is `{ appeared, disappeared, modified }`, or `null` while the page's door holds no snapshot (a first `GET /ai/diff` with no `GET /ai/snapshot` before it), where it answered `{ changes: [], since, timestamp }`.
- `GET /ai/snapshot` now moves the baseline of the next `GET /ai/diff` on every door: a diff without `since` read after a snapshot diffs from that snapshot, so a client that interleaves the two reads sees only what changed since its last snapshot. In process (`createHandlers`), it also moves the baseline of the next no-bookmark `POST /ai/scoped-diff` and `POST /ai/structured-changes`, which moved only on `GET /ai/diff` before.
- The relay no longer re-sends an unanswered `GET /ai/snapshot` to another tab, because the read now records into the page's `/ai/diff` history. When the tab does not answer, the read gets the last cached semantic snapshot, marked `_meta.fallback: true`, or `UB-ACTION-TIMEOUT` when none is cached.
- A `since` every door used to ignore is now honoured or refused `UB-VALIDATION-ERROR`: a seconds-valued timestamp, or an id the door never issued or no longer holds, is refused, and Python `ai.diff(since=0)`, which sent no `since`, now raises `UIBridgeError`.
