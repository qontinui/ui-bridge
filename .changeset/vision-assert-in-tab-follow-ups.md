---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
'ui-bridge-python': minor
---

`POST /vision/assert` follow-ups.

- The tab attributes an evaluation with `UIBridgeRegistry.mintSnapshotIdentity()` (new), which reads only what the snapshot id folds, instead of taking a full snapshot. `VisionAssertSource.createSnapshot` is replaced by `mintSnapshotIdentity`.
- `contrast_meets_wcag` measures text slotted into an open shadow tree instead of answering `unknown`.
- The snapshot adapter follows vision-core: `no_clipping` walks `parent_id` past ancestors with `clips_children: false` (ids resolve first-wins), and `text_fits_container` estimates from `line_height_px` before the font size.
- `ui-bridge-server` serves `POST /vision/assert`, and its `/ai/assert` routes refuse a request that names nothing to check (`UB-VALIDATION-ERROR`), as the SDK's other transports do. `UIBridgeServerHandlers` gains `visionAssert`.

**Breaking:** `SearchCriteria` no longer declares `selector`, `xpath`, `dataAttributes` or `contentRole`; no search ever read them. `CentralTargetRegistry.resolveToSearchCriteria` now skips `css` and `xpath` selectors to the next one the search can express, and answers `null` when none can.

**Breaking (Python):** the `SearchCriteria` model drops `selector` and `data_attributes`.
