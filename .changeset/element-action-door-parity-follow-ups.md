---
'@qontinui/ui-bridge': minor
---

The HTTP executor (`DefaultActionExecutor.executeAction`) and the React relay (`executeElementAction`) answer eight more element-action requests alike.

- `type` reads `delay` on both doors: above 0, a text field is written one character at a time, each character with its own focus, `input`, React `onChange` and `change`, with `delay` ms between them. A date, time or colour input is written whole and ignores it. Both doors accepted `delay` and ignored it.
- A relay `drag` whose source does not look draggable answers the sequence's warning as `result: { warning }`, as the executor does. The relay dropped it.
- A relay `aiExecute` "select X from Y" runs the element action's `select` arm, so it sets a native or a custom select and refuses anything else, as `NLActionExecutor` does. It used to set a native `<select>` only, and answer success having written nothing on any other element.
- `scroll` moves one element on both doors: the nearest scroll container, the element itself included, else the page's own scroll container. On an element with no scrollable ancestor in a page that does not overflow, the relay used to scroll the element itself. The executor now waits for the scroll to settle on timers, as the relay does, instead of animation frames, so a scroll in a backgrounded tab answers instead of hanging.
- The relay echoes a string `requestId` on every answer, as the executor does.
- The server relay's `type` pre-check answers `MISSING_PARAM` and `WRONG_TYPE_PARAM` with the message both SDK doors refuse a `type` without `text` with (`Type action requires a 'text' string parameter …`, with a hint when a string `value` was sent). The codes and the HTTP 400 are unchanged.
- An `executeWithDiff` element action that cites `params.fromSnapshotId` no longer carries it in `params`: `ChangeTracker` moves it to the request root. A custom action with a strict `paramSchema` under `enforce` refused such a request for a key it never declared.
- A `null` `params` is read as no `params` on both doors, as on the runner's control route.

Breaking in this release:

- `TypeAction.triggerEvents` is removed. It was declared and never read: every `type` fires the full focus → `input` → `onChange` → `change` sequence, and no switch turns it off, because a page whose state missed those events would drift from its DOM. Drop the field.
- A `params` that is an array, a string, a number or a boolean, sent beside a root key the doors fold into `params`, is refused on both doors before anything runs: `success: false`, `code` `INVALID_PARAMS`, `failureDetails.errorCode` `UB-VALIDATION-ERROR`, message `params must be an object when root fields are folded into it (found <kind>)`. The server relay answers it HTTP 400 `INVALID_PARAMS` without relaying. Both doors used to drop such a `params` and run with the root keys alone. A non-object `params` with nothing folded beside it is still passed through as sent.
- The React relay refuses an element action that asks for a request field it cannot honour, naming each one, with `failureDetails.errorCode` `UB-VALIDATION-ERROR` and the fields in `failureDetails.context.fields`: `windowLabel`, `captureAfter`, `retryOptions`, `waitAfter`, `waitAfterTimeout`, `waitAfterMinStable`, `verifyEffect` and `includeResolutionAlternates`, each when it carries a value other than `null` or `false`. The relay used to run the action without them and answer success. Send them to the HTTP route, or leave them out.
- The server relay's `WRONG_TYPE_PARAM` message is the shared one: a caller that matched `"type action takes 'text' parameter; got 'value'. Did you mean setValue?"` reads `code` instead, or matches `Type action requires a 'text' string parameter`. `MISSING_PARAM`'s message changes the same way, from `"type action requires 'text' string parameter"`.
