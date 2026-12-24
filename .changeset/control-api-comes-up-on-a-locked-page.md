---
'@qontinui/ui-bridge': patch
---

The control API that a page builds with `createHandlers` now says what it cannot measure, as the relay does.

- On a page whose `fetch` or `XMLHttpRequest` cannot be replaced, `createHandlers` no longer throws. Reads of the page's requests and network chains answer `CAPTURE_UNAVAILABLE`, and the idle routes answer `IDLE_DETECTOR_UNAVAILABLE`.
- A browser capture that has stopped no longer answers "no errors" or "healthy". What it recorded is still served, marked `recording: false`. Where it holds nothing of what was asked for, and for a new error session or baseline, the answer is `CAPTURE_UNAVAILABLE`.
