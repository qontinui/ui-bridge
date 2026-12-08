<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.85.0

- Geometry rows can take a `pointerTarget` reader: `registerElement` gains a `pointerTarget` option, a row with a reader and no declared actions advertises click, doubleClick, rightClick, middleClick, hover and hoverClick, and both the executor and the relay dispatch those verbs on the host canvas at the reader's verified point (keeping the caller's modifiers, holdDuration and clickCount). A reader refusal dispatches nothing and returns `success: false` with its `code`. Adds the `GeometryPointerVerb` and `GeometryPointerTarget` types, `RegisteredElement.pointerTarget` and `ActionResponse.pointerTarget`. (bdb0c2ba7d40)
