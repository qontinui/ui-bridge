---
'@qontinui/ui-bridge': patch
---

The React relay's `aiExecute` runs a timed wait ("wait 2 seconds"), with and without `withDiff`, instead of searching for an element of that name. A wait longer than the action timeout is refused; on the relay a `timeout` can shorten that limit but not raise it past 5 seconds, so the wait itself fits inside the relay command and with `withDiff` the default settle after a long wait is shortened to match (a `settleTimeout` you name is used as is). `withDiff` now passes the request's `timeout` to the instruction, on the relay and on the server. The refusal of other waits and of assertions no longer says to send `withDiff: true`, which the relay could not run either.
