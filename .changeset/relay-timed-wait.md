---
'@qontinui/ui-bridge': patch
---

The React relay's `aiExecute` runs a timed wait ("wait 2 seconds"), with and without `withDiff`, instead of searching for an element of that name. A wait longer than the action timeout is refused. The refusal of other waits and of assertions no longer says to send `withDiff: true`, which the relay could not run either.
