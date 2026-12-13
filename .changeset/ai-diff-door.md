---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
'ui-bridge-python': minor
'@qontinui/ui-bridge-scene': patch
---

`GET /ai/diff` computes a real diff on every door through one module, `createSemanticDiffDoor` (exported from the `ai` entry): the relay, which answered `{ changes: [] }`, now reports appeared, disappeared and modified elements and `contributionChanges` like the in-process handlers and `@qontinui/ui-bridge-server`, and no door truncates a page past 500 elements before diffing it. Every door reads `since`, passed through unchanged: a `snapshotId` (read from `GET /ai/snapshot`, which now records into the same history, or from a diff's `fromSnapshotId` / `toSnapshotId`), or a timestamp in milliseconds naming the newest of the last 10 snapshots taken at or before it. Without `since` the diff starts from the newest snapshot, so a `GET /ai/snapshot` now moves the baseline of the next `GET /ai/diff`. A `since` naming no retained snapshot is refused `UB-VALIDATION-ERROR` (internal code `SEMANTIC_DIFF_BASELINE_UNAVAILABLE`), naming the oldest snapshot still held. A no-bookmark scoped diff and structured-changes read diff from that same newest snapshot, uncapped. The Python clients' `ai.diff(since=...)` take an `int` or a `str` and no longer drop `0`, and the scene README no longer says the relay computes no diff.
