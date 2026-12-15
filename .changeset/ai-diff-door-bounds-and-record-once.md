---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
'ui-bridge-python': minor
---

`GET /ai/diff` bounds what it keeps and what it answers, and `GET /ai/snapshot` records once, on every door (the in-process handlers, `@qontinui/ui-bridge-server` and the relay). A diff now lists at most `maxModifications` (20) entries in `changes.appeared` and `changes.disappeared`, as it already did in `changes.modified`, and says how many there were in the new `appearedTotal` / `appearedTruncated` and `disappearedTotal` / `disappearedTruncated`, beside `modifiedTotal` / `modifiedTruncated`; its `summary` names at most 20 appeared and 20 disappeared elements and counts the rest (`... and N more`), while the probable trigger, the suggested actions and the content changes still read every element. `describeDiff` and `hasSignificantChanges` read the totals. The change tracker (`waitForChange`, `executeWithDiff`, the scoped and bookmark diffs) computes its diffs uncapped, so a predicate such as `elementAppeared` still finds its target past the 20th element. A door evicts its oldest snapshots while they hold more than 50,000 elements in all or there are more than 10 of them, always keeping the newest; `createSemanticDiffDoor` takes both bounds as `maxRetainedElements` and `maxRetainedSnapshots`, and a door reports what it holds through `retention()`. `GET /ai/snapshot` converts each element once (it built every snapshot twice) through the door's new `snapshotForAnswer(control, { maxElements, maxTokens, formsResponse })`, which records the uncapped snapshot and answers a capped copy sharing no object with it. The Python `SemanticDiff` reads `appeared_total`, `appeared_truncated`, `disappeared_total`, `disappeared_truncated`, `modified_total` and `modified_truncated`.

Breaking in this release:

- `SemanticDiff.changes.appeared` and `changes.disappeared` hold at most `maxModifications` entries; read `appearedTotal` / `disappearedTotal` for the count, or call `computeDiff` with `{ maxModifications: Infinity }` for every entry. `SemanticDiff` gains four required fields, so code that builds one by hand must set them.
- `generateDiffSummary` takes a fourth argument, `maxListed` (default: all).
- `SemanticSnapshotManager` keeps no history: `getLastSnapshot`, `getSnapshot`, `getHistory` and `clearHistory` are removed. Keep the snapshots you diff against yourself.
- `SemanticDiffDoor.recordSnapshot` is replaced by `snapshotForAnswer`.
- A door that held its 10 newest snapshots now holds fewer on a page past 5,000 elements (50,000 / 10), so a `since` naming an older snapshot is refused sooner there.
