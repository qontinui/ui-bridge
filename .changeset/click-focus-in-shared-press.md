---
'@qontinui/ui-bridge': patch
---

Click focus moves into the shared press: after an un-prevented `mousedown`, the nearest focusable inclusive ancestor takes focus, so executor, relay and combobox clicks all focus the same way (`focusForClick` is gone). A hover-leave reports `button: -1`, and the pointer sequence is more faithful: press pressure is 0.5, a cancelled `pointerdown` suppresses the mouse events, a target detached mid-sequence is not dispatched to, and `dispatchPrimaryButtonUp` sends no `mouseup` for a press that sent no `mousedown`.
