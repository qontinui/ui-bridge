---
'@qontinui/ui-bridge': patch
---

The standalone server's `clickByText` and `clickBySelector` now click through the shared positioned primary click (`primaryClickSyncAt` in `control/pointer-input.ts`), as the React relay's twins do. They used to call a native `el.click()`, which fires no pointer events and a `click` at clientX/clientY 0. Both now take an optional `position` (CSS px from the element's border-box top-left; the centre when unset) and send `pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click` at that point. The press focuses the target as every other click does. Adds a real-Chromium smoke test showing that a dispatched press takes no pointer capture.
