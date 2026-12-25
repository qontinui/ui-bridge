---
'@qontinui/ui-bridge': patch
---

The control API that a page builds with `createHandlers` now says when it cannot watch the page's requests, or when its browser capture has stopped.

- On a page whose `fetch` or `XMLHttpRequest` cannot be replaced, `createHandlers` no longer throws. Reads of the page's requests and network chains answer `CAPTURE_UNAVAILABLE`, and the idle routes answer `IDLE_DETECTOR_UNAVAILABLE`.
- A read of a browser capture that has stopped no longer answers "no errors" or "healthy". What it recorded is still served, marked `recording: false`. Where it holds nothing of what was asked for, where the health would read `healthy`, and for a new error session or baseline, the answer is `CAPTURE_UNAVAILABLE`. The control snapshot carries no `errorSummary` then.
