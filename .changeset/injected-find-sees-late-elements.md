---
'@qontinui/ui-bridge': patch
---

On an injected page, `find` and `discover` now list an element that appeared just before the call. The runtime registers new elements 100 ms after the page last changed, so a `waitForSelector` followed at once by `discover` could answer without the element it had waited for.
