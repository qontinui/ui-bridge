---
'@qontinui/ui-bridge': minor
---

The React relay's `executeElementAction` now honours `request.waitOptions`, as the HTTP executor does: it waits for the element before acting, and a wait that runs out answers `UB-ACTION-TIMEOUT` with nothing dispatched. Both doors share one wait (`control/action-wait.ts`).

In an element action's wait, `visible` and `enabled` mean "this door's own pre-dispatch gate would accept it", not the strict `ElementState` fields. A target scrolled out of view, an `opacity: 0` target, and a `hoverClick` on a target whose own `pointer-events` is `none` no longer time the wait out. A covering overlay or modal is still waited out, except for `unhover`, and for a target that declares `pointer-events: none` itself under an action that does not refuse `pointer-events: none` (every verb but the click-like ones, plus `hoverClick`). A `state: { visible | enabled }` condition and `waitFor` keep the strict reading.

`waitOptions: null` reads as no wait on every door. A relay answer carries `waitDurationMs` when a wait ran, and `UB-ACTION-TIMEOUT`'s `waitCondition` and `timeoutMs` now name the defaulted conditions and timeout (`timeoutMs` used to be absent when the timeout was defaulted).

Breaking in:

- `ActionRequest.waitOptions` and the WebSocket `executeAction` payload's `waitOptions` now admit `null`, so a TypeScript reader that narrows with `!== undefined` before reading a property must also exclude `null`.
- The relay and `DefaultActionExecutor.executeAction` (so the HTTP door and every in-process caller) now refuse a malformed `waitOptions` (not an object, a non-finite or negative `timeout`, an `interval` at or below 0, a non-boolean flag, a non-object `state`) with `UB-VALIDATION-ERROR` (the relay answers its internal `INVALID_REQUEST`); the last release's relay ignored `waitOptions` entirely.
- At the relay and HTTP doors a `timeout` above 29000 ms, an `interval` below 10 ms and an unknown key are also refused.
- On the HTTP door the wait now accepts what each verb's own gate accepts. A verb that is not click-like (`type`, `setValue`, `select`, `focus`, a custom action) waits only for native `disabled` to clear, not `aria-disabled` or `pointer-events: none`; `hover`, `scroll`, `scrollIntoView`, `blur` and `unhover` wait for no enabled signal at all, and `unhover` for no visibility either. Its `visible` passes a measured zero-size target and one under an `opacity: 0` ancestor unless the action's gate refuses them. Each such action now dispatches where it used to time out.
- `timeout: 0` now checks once and can pass (it always timed out), and an explicit `null` or `undefined` `visible`, `enabled`, `timeout` or `interval` now takes its default (it used to switch the condition off, time out at once, or poll with no delay). Both apply to `executor.waitFor` too.
- An action that resolves to a page sentinel (a `document` / `body` scroll) no longer runs its wait on the HTTP door, matching the relay.
- `controlBatch` now counts each action step's `waitOptions.timeout` (10000 ms for a bare `{}`) toward the batch's planned wait on both doors, and a relayed batch may plan at most 29000 ms in total, `wait` steps included (it was 60000 ms). Batches the last release accepted can now be refused.
- A relay action on a registered element whose node has left the document now answers `UB-STALE-ELEMENT` instead of `ELEMENT_NOT_VISIBLE`, with or without `waitOptions` (`unhover` excepted).
