---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': patch
'@qontinui/ui-bridge-scene': patch
'ui-bridge-python': patch
---

Detectors and reports treat an element whose visibility was not measured (`state.visibilityReason: 'unmeasured'`) as unknown.

- Effect verification: a `visible` change with an unmeasured side is listed in the new, always-present `unobservable`. It satisfies no prediction and is no surprise. When it leaves a predicted fact unread, or nothing predicts, permits or scopes it out, it lowers `coverage` and the cycle reads `Partial`. A composed workflow then reads `unknown` with `hit_test_unmeasurable`.
- `ElementModification` gains `unmeasured`. `waitForChange`, the change category and trigger detection ignore such a change; diff summaries mark it `(visibility unmeasured)`.
- `POST /control/visibility` gains an always-present `unmeasured` list and the verdict `unknown_unmeasured`. A sweep that could not measure an element no longer reads `clear`.
- Page health counts such elements under `dimension: 'visibility'` with `hit_test_unmeasurable`. A page with nothing visible and something unmeasured answers `unknown` with that code instead of `input_missing`. So does a page that the measured elements leave nearly empty and the unmeasured ones could fill; it used to read `CRITICAL`.
- The state summary gains `visibilityUnmeasuredCount`, and compact elements gain `visibilityReason`. Error contexts, the inspector and the scene summary name the unmeasured elements.
- Python: `ElementState.visibility_reason` and `ElementModification.unmeasured`.
