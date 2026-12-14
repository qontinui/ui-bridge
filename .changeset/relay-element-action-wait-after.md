---
'@qontinui/ui-bridge': minor
---

The React relay's element door now honours `waitAfter`. `POST /control/element/:id/action` relayed to a tab, and an `action` step of a relayed `controlBatch`, wait after a successful action until what `waitAfter` names is idle, with the relay's own idle detector, and the answer carries `idleWaitMs`, as the HTTP executor's answer does. Before, the relay refused every `waitAfter` on an element action. A wait the relay cannot run is refused by name with `UB-VALIDATION-ERROR` before the action runs: a signal the detector does not have, an indicator that is not a CSS selector, a `waitAfterTimeout` or `waitAfterMinStable` that is not a finite number at or above 0, a `waitAfterTimeout` above 29000 ms, and a detector that failed to load, whose refusal names why. A failed action does not wait, and a wait that times out is still a success. An action that sends no `waitAfter` is never refused for the detector.
