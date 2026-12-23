---
'@qontinui/ui-bridge': minor
---

An element action's `waitOptions` wait follows an element that remounts. When a React remount replaces the node under an id during the wait, both the HTTP executor and the relay go on with the new node, up to the deadline the wait started with, and act on it with the handlers registered for it. They used to poll the old node until `UB-ACTION-TIMEOUT`. While the element is off the page no condition is met (except for `unhover`), and a wait that runs out there says that the element left the page. `executor.waitFor` follows a remount too.

`executor.waitFor` now refuses malformed options at once, as an action's `waitOptions` already are: it answers `met: false`, `waitedMs: 0` and names the field. A `timeout` of `Infinity` or `NaN` and an `interval` of 0 or less used to fall back to the defaults (10000 ms and 100 ms) without saying so. A negative `timeout`, a flag that is not a boolean and a `state` that is not an object are refused as well.
