---
'@qontinui/ui-bridge': minor
---

The React relay's `executeElementAction` now honours `request.waitOptions`, as the HTTP executor does: it waits for the element before acting, and a wait that runs out answers `UB-ACTION-TIMEOUT` with nothing dispatched. Both doors share one wait (`control/action-wait.ts`).

In an element action's wait, `visible` and `enabled` mean "this door's own pre-dispatch gate would accept it", not the strict `ElementState` fields. An off-screen or `opacity: 0` target, and a `hoverClick` on a `pointer-events: none` target, no longer time the wait out. A covering overlay or modal is still waited out, except for `unhover` and for a target that declares `pointer-events: none` itself. A `state: { visible | enabled }` condition and `waitFor` keep the strict reading.

`waitOptions: null` reads as no wait on every door. At the relay and HTTP doors `waitOptions` is validated: `timeout` 0 to 29000 ms, `interval` at least 10 ms, known keys only. A relayed `controlBatch` may plan at most 29000 ms of waiting in total. A relay action on a registered element whose node has left the document answers `UB-STALE-ELEMENT` (`unhover` excepted). A relay answer carries `waitDurationMs` when a wait ran, and `UB-ACTION-TIMEOUT`'s `waitCondition` now names the defaulted conditions.

Breaking in: `ActionRequest.waitOptions` and the WebSocket `executeAction` payload's `waitOptions` now admit `null`, so a TypeScript reader that narrows with `!== undefined` before reading a property must also exclude `null`. The HTTP and relay doors now refuse a malformed `waitOptions`, a `timeout` above 29000 ms, an `interval` below 10 ms and an unknown key, which they used to pass through. Under a default wait, a verb dispatched on the node itself (`type`, `setValue`, `select`, `focus`) now waits out an element that fully covers it.
