<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.5.1

- `UIBridgeClient.drag` and `AsyncUIBridgeClient.drag` now send `html5: false` when called with `html5=False`. They used to send nothing, which the React relay reads as on, so the HTML5 drag events still fired there. `html5` now defaults to `None`, which sends nothing, as the old default did. `UIBridgeClient.drag`'s docstring now says each of its `steps` is a pointermove and mousemove pair. (73dc536d81c9)
- Add the `ElementPaintFacts` model and the optional `ElementState.paint` field so Python clients can read the composited-opacity, text-fill and background-clip facts the snapshot now carries. (78a4792a7a66)
- `pointer_params`' docstring now says `position` is neither hit-tested nor clamped to the element's box, names the two click-target exceptions (a `<details>` clicked through its `<summary>`, and a geometry element dispatched on its host at its pointer-target reader's point), and says `hold_duration` is capped at 10 000 ms for the whole action, so each press holds at most `10000 // n`. The README shows `position`, `click_count` and `hold_duration`, and `tests/test_pointer_params.py` pins the wire params of every click-family verb for the sync and async clients. (c9b9737aad54)
