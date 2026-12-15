---
'@qontinui/ui-bridge': patch
---

Both find doors now prune by one rule, `rowFamiliesFor(criteria)` in `core/find-filter.ts`, which replaces `canMatchOnlyGeometryRows`. It reads the request exactly as the canonical filter does. The direct server's find (`POST /control/find`) now skips its DOM fallback scan for a find scoped to media (`mediaOnly`, or any media fact) or to content (`contentOnly`, `contentRole`), as it already did for a find by `entityKind`. Such a find answers the same rows; it stops paying an element-state read per DOM node for rows the filter would discard.

`srcPattern: ''` is read as absent by the executor's pruning, as the filter always read it. The executor's find (`DefaultActionExecutor.find`, `useUIBridge().find`) used to treat it as a media fact, building media rows only. It now answers what the request without it answers: `{ srcPattern: '' }` as `{}`, and `{ entityKind: 'a', srcPattern: '' }` as `{ entityKind: 'a' }`.

`executeAction` on an id an earlier `find()` discovered fails `UB-STALE-ELEMENT` with `staleReason: 'detached'` in two more cases where it used to fail `UB-ELEM-NOT-FOUND` "was never registered or discovered": the id was dropped by a later scanning `find()` that did not hand it out again (its node left the DOM, or fell outside that find's `root` / `selector`), or the id was evicted from the discovery cache. The executor remembers the most recent 1,000 such ids. An id that a later scan hands out again, possibly to another node, resolves to that node. A `find()` the filter refuses no longer scans the page first, so it leaves earlier ids resolvable. Any other unknown id's hint now says that a scanning `find()` drops the ids earlier finds discovered.
