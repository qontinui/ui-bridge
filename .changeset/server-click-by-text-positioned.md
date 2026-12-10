---
'@qontinui/ui-bridge': patch
---

The standalone server's `clickByText` and `clickBySelector` now click through the shared positioned primary click (`primaryClickSyncAt` in `control/pointer-input.ts`), as the React relay's twins do. They used to call a native `el.click()`, which fires no pointer events and a `click` at clientX/clientY 0. Both now take an optional `position` (CSS px from the element's border-box top-left; the centre when unset) and send `pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click` at that point. The press focuses as every other click does: the nearest focusable inclusive ancestor of the target, right after an un-prevented `mousedown`. So a server click now moves focus, which can fire `blur` / `change` on the previously focused field; `el.click()` moved none. Adds a real-Chromium smoke test showing that a dispatched press takes no pointer capture.
