---
'@qontinui/ui-bridge-wrapper': minor
---

`ui-bridge-inject` exits 1 after a wait that ended without what it waited for. `waitForChange`, `waitForElementByCondition`, `waitForElementRegistered`, `waitForNetworkRequest` and `waitForRouteChange` answer a timeout as an ordinary result, so a script that read only the exit code took it for a met wait. The `result` is unchanged and gains an `error` with the code `WAIT_NOT_MET` beside it, or `WAIT_UNKNOWN` when visibility could not be measured. In a capture matrix the cell is `incomplete`. The `during` action of `captureTimeline` is now read the same way, so a check that did not pass or a wait that was not met fails the step there too. A script that used such a wait to learn that something does not happen now has to expect 1.
