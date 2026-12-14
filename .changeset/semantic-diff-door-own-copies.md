---
'@qontinui/ui-bridge': patch
---

`computeDiff`'s `contributionChanges[].before` / `after`, as `GET /ai/diff`, `SemanticDiffManager` and the change tracker answer them, were the compared snapshots' own contribution objects, so a caller in the same process that edited an answer could rewrite a retained snapshot, such as the baseline of the next diff. They are now copies, each contribution and its facts, with a `__proto__` fact kept as an own key. A caller that reads the answer over HTTP or the relay, where it is serialized, was not affected.
