---
'@qontinui/ui-bridge': patch
---

`withDiff` and `/ai/execute-with-diff` now apply the request's `confidenceThreshold` to the instruction, on the relay and on the server. It was dropped, so a match below the caller's threshold could still be acted on at the default. `ActionWithDiffRequest` now declares the field. The threshold can only make matching stricter: matches below the search's own threshold (0.7 by default) are already dropped.
