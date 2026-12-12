<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.6.0

- An assertion's verdict is three-state, and no absence of evidence reads as a pass. `AssertionResult.outcome` is `'passed' | 'failed' | 'unknown'`, with `code` (an `UnknownCode`) and `unknownDetail` beside an `unknown` one, saying why the check could not look. `failed` means the check read what it judges and it was wrong; `unknown` means it could not read it. A batch's verdict is the fold of its results (`foldOutcomes` for `'all'`, `foldOutcomesAny` for `'any'`, both exported from `@qontinui/ui-bridge/ai` and the observation module), reported as `outcome`, `outcomeCounts` and `unknownCodes`. The fold answers the same golden vectors as qontinui-types and qontinui-vision-core (`rust-vision-core/tests/vectors/outcome-fold/`, vendored at schemas `68c0eec6`). One `AssertionOutcome` type now serves the AI assertions and the vision wire. (6ef62c02be61)

  New `unknown` answers that used to be verdicts:

  - An empty assertion batch is `unknown` with `unknownCodes: ['no_results']`, in either mode; it used to pass an `'all'` batch.
  - An assertion run while nothing is registered is `unknown(producer_not_run)`, for every type: a `notExists` used to pass and a `count` of 0 used to match. A `document` page-sentinel read still runs, since it needs no registry.
  - The assertions `stopOnFailure` skips are recorded as `unknown(not_attempted_by_policy)`; they used to be dropped, so a batch answered fewer results than it was asked.
  - An `'any'` batch with no pass and at least one `unknown` is `unknown`, not `failed`.
  - `stopOnFailure` on an `'any'` batch now runs past a non-pass and stops at the first pass, which decides the verdict. It used to stop at the first non-pass, so an `'any'` batch whose first assertion failed could never pass.

  Python: `verify_page_state` returns `True` only when the batch's outcome is `"passed"`. An empty check list used to return `True` and now returns `False`. A `code` or `unknown_codes` entry this build does not know (one a newer SDK added) passes through as a `str` instead of failing validation.

  Breaking in this release:

  - `AssertionResult.passed` is deleted; read `outcome === 'passed'`. The `'unmeasured'` outcome is renamed `'unknown'`, and `unmeasured: { code, detail }` moves to top-level `code` and `unknownDetail`.
  - `BatchAssertionResult.passed`, `passedCount`, `failedCount` and `unmeasuredCount` are deleted; read `outcome`, `outcomeCounts` and `unknownCodes`. `failedCount` counted an `unknown` as a failure; `outcomeCounts.failed` counts only real failures.
  - Python: `AssertionResult.passed`, `AssertionResult.unmeasured` and the `AssertionUnmeasured` model are deleted, and so are `BatchAssertionResult.passed`, `passed_count`, `failed_count` and `unmeasured_count`. Use `outcome`, `code`, `unknown_detail`, `outcome_counts` (`OutcomeCounts`) and `unknown_codes`.

## 0.5.1

- `UIBridgeClient.drag` and `AsyncUIBridgeClient.drag` now send `html5: false` when called with `html5=False`. They used to send nothing, which the React relay reads as on, so the HTML5 drag events still fired there. `html5` now defaults to `None`, which sends nothing, as the old default did. `UIBridgeClient.drag`'s docstring now says each of its `steps` is a pointermove and mousemove pair. (73dc536d81c9)
- Add the `ElementPaintFacts` model and the optional `ElementState.paint` field so Python clients can read the composited-opacity, text-fill and background-clip facts the snapshot now carries. (78a4792a7a66)
- `pointer_params`' docstring now says `position` is neither hit-tested nor clamped to the element's box, names the two click-target exceptions (a `<details>` clicked through its `<summary>`, and a geometry element dispatched on its host at its pointer-target reader's point), and says `hold_duration` is capped at 10 000 ms for the whole action, so each press holds at most `10000 // n`. The README shows `position`, `click_count` and `hold_duration`, and `tests/test_pointer_params.py` pins the wire params of every click-family verb for the sync and async clients. (c9b9737aad54)
