---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-wrapper': minor
---

`waitForIdle` no longer says idle while an answer is still arriving. A `fetch` was pending only until its headers came, so a page that writes a streamed answer word by word was idle before the first word. It is now pending until its body ended, which the browser reports itself (Resource Timing), so the response is neither cloned nor wrapped for it. An error answer whose body does not end now reaches the page after 250 ms; the network tracker used to hold it back until its preview was complete. `waitAfter` `idle`, the settle of `executeWithDiff` and the pending count of the stuck-screen check change with it. The rules:

- Not waited for: a GET event stream, a WebSocket, a body the page never reads or reads only through a `clone()`, and a response the page made itself. A body is given up 25 s after the page's text last changed and after 120 s in any case.
- `aria-busy="true"` on a visible element, or on a rendered one that is still empty, keeps the page from being idle by itself. It used to lower the score only. A page that leaves one standing is never idle; `exclude: ["loading-indicators"]` is the way out. For a request that stays open it is `exclude: ["network"]` of `waitForIdle`, a list of signals for `waitAfter`, or `ignorePatterns` in an app that builds its own detector.
- A detector made over a tracker while requests are running counts them, and the injected runtime watches requests from the start instead of from the first idle command.
- A timed-out wait names the requests and busy elements it waited for. Over the relay, `waitForIdle`, `waitForSignalIdle` and `waitForTargets` have their `timeout` filled or lowered to fit the relay's command timeout, so that text arrives.
- `PendingRequest` has `phase` and `bodyOpenMs`, `NetworkSignalStatus` has `observedSince`, and `NetworkRequestTracker` has `bodies`, `observedSince` and `recordAnswered()` (for a request something above it answered, as the relay's stubs do). The idle configuration's `tracker` is typed `NetworkActivitySource`, the part of a tracker it reads. Network events and entries are unchanged, but for the `bodyPreview` of a slow error answer: it holds what came within those 250 ms.

A wait shorter than the answer now times out where it used to pass.

`ui-bridge-inject` exits 1 after a check that did not pass: `aiAssert`, `aiAssertBatch`, `assert_element`, `expectElement` and `visionAssert`. Their `result` is unchanged and gains an `error` beside it, `ASSERTION_FAILED` or, where nothing was compared, `ASSERTION_UNKNOWN`. In a capture matrix such a check makes its cell `incomplete`. A script that relied on exit 0 and read the verdict itself has to expect exit 1.

New: `ui-bridge-inject --record-har <file>` records the page's traffic to an owner-only file.
