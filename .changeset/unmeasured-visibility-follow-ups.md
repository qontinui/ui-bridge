---
'@qontinui/ui-bridge': patch
---

`waitForChange` on `visible` with an `expectedValue` no longer times out when the element's visibility was not measured at the start: it is met once the element is measured at that value, shown or hidden. An action's timeline now records a hide that passed through a tick on which visibility was not measured, and a show when something else changed on that tick. A workflow whose composition check reads `Partial` names `hit_test_unmeasurable` only when an unmeasured visibility left something unread, not when one was merely permitted.
