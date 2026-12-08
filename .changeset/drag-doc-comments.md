---
"@qontinui/ui-bridge": patch
---

The drag and modifier doc comments now say what a drag dispatches. `DragAction` says a drag sends pointer and mouse event pairs, the pointer half only where `PointerEvent` exists. `DragAction.modifiers` and `ActionRequest.params.modifiers` say the modifier keys are also set on the HTML5 `dragstart`, `dragover`, `drop` and `dragend` events that `html5` adds, and they and `MouseAction.modifiers` say a key is held only when its flag is exactly `true`. `DragAction.html5` says the HTML5 events need `DragEvent`, and that the React relay defaults `html5` to true.
