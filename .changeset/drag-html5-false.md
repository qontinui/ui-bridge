---
"ui-bridge-python": patch
---

`UIBridgeClient.drag` and `AsyncUIBridgeClient.drag` now send `html5: false` when called with `html5=False`. They used to send nothing, which the React relay reads as on, so the HTML5 drag events still fired there. `html5` now defaults to `None`, which sends nothing, as the old default did. `UIBridgeClient.drag`'s docstring now says each of its `steps` is a pointermove and mousemove pair.
