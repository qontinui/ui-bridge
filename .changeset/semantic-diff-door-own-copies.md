---
'@qontinui/ui-bridge': patch
---

The semantic-diff door's history can no longer be changed through an answer a caller holds in the same process (`createHandlers`, or `executeCommand` in the page). A `GET /ai/snapshot` answer and a `GET /ai/diff` answer's `contributionChanges[].before` / `after` were the very contribution objects the door's history kept. Editing one rewrote a retained snapshot, so a later diff reported a contribution change that never happened, or missed one that did. The door now records its own copy of the contributions it is handed, and a diff answers copies of the contributions it compares. A contributor registered as `__proto__` keeps its own key in both. Callers over HTTP or the relay, whose answers are serialized, were not affected.
