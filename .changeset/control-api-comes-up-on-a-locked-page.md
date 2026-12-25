---
'@qontinui/ui-bridge': patch
---

The control API that a page builds with `createHandlers` now says when it cannot watch the page's requests, or when its browser capture has stopped.

- On a page whose `fetch` or `XMLHttpRequest` cannot be replaced, `createHandlers` no longer throws. Reads of the page's requests and network chains answer `CAPTURE_UNAVAILABLE`, and the idle routes answer `IDLE_DETECTOR_UNAVAILABLE`.
- A read of a browser capture that has stopped no longer answers "no errors" or "healthy". The reads of console errors, browser events, the timeline and error snapshots serve what was recorded, marked `recording: false`, and answer `CAPTURE_UNAVAILABLE` where they hold nothing of what was asked for.
- The health report and the error report answer `CAPTURE_UNAVAILABLE` wherever the health would read `healthy`, although the capture may still hold errors. Read those through the browser events.
- The control snapshot carries no `errorSummary` then, the list of error sessions leaves out one that the stop cut off, and a new error session or baseline is refused.
- An error session the capture was stopped during, even if it records again since, is not counted as complete, in the relay and the control API alike: what is served of it is marked `recording: false`, and where it shows nothing it is UNKNOWN. `BrowserEventCapture` gains `stopCount`.
