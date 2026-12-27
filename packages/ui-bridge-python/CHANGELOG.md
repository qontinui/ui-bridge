<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.9.2

- The docstrings of `get_action_history` and `get_metrics` say when they raise `UIBridgeError` with code `UB-OBS-PRODUCER-NOT-RUN`: no metrics collector is running. (7d8b7e8b21de)
- The docstring of `get_metrics` says that it raises `UIBridgeError` with code `UB-OBS-PRODUCER-NOT-RUN` when no metrics collector is running, in process and over the relay. Relay handlers used to answer figures that it could not parse. (62f62bb6b171)

## 0.9.1

- The diagnostics catalog's recovery suggestions no longer carry a command that would change the page: `click close button`, `check page status` and `check health` are gone, and the advice they came with stays. (4f6117c6360b)
- The diagnostics catalog and the React relay no longer put a command on recovery advice that could never run: `refresh` and `refresh page` did not parse, and `wait for element`, `wait for page to load`, `wait for loading` and `scroll to element` searched for elements of those names. Each failed and spent a retry; with `maxRetries: 1` the original instruction was never replayed. The advice stays. (8e39f36fb93a)
- The docstrings of the render log methods say that they raise `UIBridgeError` with code `UB-OBS-PRODUCER-NOT-RUN` when no render log is running in the page. (cd0b92fca5c8)
- Detectors and reports treat an element whose visibility was not measured (`state.visibilityReason: 'unmeasured'`) as unknown. (2d76a2a9694f)

  - Effect verification: a `visible` change with an unmeasured side is listed in the new, always-present `unobservable`. It satisfies no prediction and is no surprise. When it leaves a predicted fact unread, or nothing predicts, permits or scopes it out, it lowers `coverage` and the cycle reads `Partial`. A composed workflow then reads `unknown` with `hit_test_unmeasurable`.
  - `ElementModification` gains `unmeasured`. `waitForChange`, the change category and trigger detection ignore such a change; diff summaries mark it `(visibility unmeasured)`.
  - `POST /control/visibility` gains an always-present `unmeasured` list and the verdict `unknown_unmeasured`. A sweep that could not measure an element no longer reads `clear`.
  - Page health counts such elements under `dimension: 'visibility'` with `hit_test_unmeasurable`. A page with nothing visible and something unmeasured answers `unknown` with that code instead of `input_missing`. So does a page that the measured elements leave nearly empty and the unmeasured ones could fill; it used to read `CRITICAL`.
  - The state summary gains `visibilityUnmeasuredCount`, and compact elements gain `visibilityReason`. Error contexts, the inspector and the scene summary name the unmeasured elements.
  - Python: `ElementState.visibility_reason` and `ElementModification.unmeasured`.
- An element whose visibility was not measured (`state.visibilityReason: 'unmeasured'`, today a geometry-backed element whose reader returned nothing or said `unmeasured`) is read as unknown, not as hidden. `isVisibilityUnmeasured(state)` is exported for the same test. (b6e667d8cff6)

  - `find` with `include_hidden: false`, `searchElements` and the AI search keep it. `find('hidden …')` and `find('visible …')` do not claim it, and a miss names it in `reason`.
  - A `visible` or `hidden` assertion on it answers `outcome: 'unknown'` with `hit_test_unmeasurable`. A `hidden` assertion used to pass. `assert_element` results gain `outcome` and an always-present `unknown` list, and its predicate is no longer counted in `checked`.
  - A wait for it to be absent or hidden is never met. A wait for `state: { visible: true }` that runs out on it answers `UB-OBS-HIT-TEST-UNMEASURABLE` instead of `UB-ACTION-TIMEOUT`, and `wait-for-element` and `wait-for-element-condition` answer `reason: 'unmeasured'`. An element `expect` that cannot be decided for that reason carries it too, beside `passed: false`.
  - Semantic snapshots gain an always-present `visibilityUnmeasured` list of ids, and summaries say `visibility unmeasured`.
  - A geometry row's top-level `visible` is now the bounding-box hint it is documented as. Its verdict is `state.visible`.

  A natural-language action (`aiExecute`, in page) that fails inside the action executor now answers the executor's own code and that code's advice, instead of always `UB-ACTION-FAILED`. Over the relay the code is still in `failureDetails`, under `ACTION_REJECTED`. `wait for X to be hidden` (also `gone`, `disabled`, `enabled`, `focused` and similar) waits for that condition; it used to wait for visible. `wait until X is …` reads its condition too, and so do verbs such as `to appear`, `to disappear` and `to go away`. After `to be` or `is`, a condition it does not know answers `UB-PARSE-ERROR`.
- The docstrings of the AI clients' instruction methods now say what the server does with two arguments: `context` is accepted but not yet used by element matching, and a `confidence_threshold` below the server's search threshold (0.7 by default) has no effect. Behavior is unchanged. (fa7938b63340)

## 0.9.0

- Every action that was dispatched says how, and whether a user's own input could (57e0aad8ba39)
  have done the same. Element actions, component actions, `clickByText`,
  `clickBySelector` and `aiExecute` answer `actuation`:

  - `path`: `pointer-sequence`, `key-sequence`, `programmatic-state`,
    `handler-invoke` or `emulated-hover`;
  - `userEquivalent`: true only for a pointer sequence on a target measured
    reachable, or a key sequence whose target held focus. A `type`, a custom
    action, a `hoverClick` and anything sent with `dispatchMode: 'programmatic'`
    are `false`;
  - `reachability`: a measured `reachable`, `blocked`, `off-screen` or `clipped`,
    or an `unknown` naming what could not be judged. `occludedBy` names a cover.

  An action refused before it dispatched carries none. `ui-bridge-python` keeps the
  object as `actuation` on `ActionResponse`, `ComponentActionResponse` and
  `NLActionResponse`.

  A `drag` whose drop target is missing or not found is now a refusal, so it leaves
  a held hover in place.

  Breaking for a host that passes its own clicker to `clickByTextPrimitive` or
  `clickBySelectorPrimitive`: it answers `{ ok: true, actuation }` once it clicked,
  not `null`, or `{ ok: false, code, error }` for a refusal. `gatedPrimaryClick`
  answers the same.

## 0.8.1

- A click on a target another element covers is refused instead of dispatched. (c84444938938)
  `click`, `doubleClick`, `rightClick`, `middleClick`, `hoverClick`, `check`,
  `uncheck`, `toggle`, and `select` on a combobox trigger now hit-test the target
  first. When every point a user could press belongs to another element, nothing is
  dispatched and the action answers `UB-ELEM-BLOCKED`, with `occludedBy` and
  `occludedPct` in `failureDetails`. `hoverClick` is measured after its hover. A
  partly covered target, or one the page cannot measure, is still clicked. A cover
  that is animating away is waited out, and a target under a sticky header is
  scrolled clear, before the refusal, moving only what a user can scroll; a target
  still covered leaves the page's scroll position as it was. With `waitOptions` a
  target that stays covered, a sticky header included, still answers
  `UB-ACTION-TIMEOUT`: the wait does not scroll.

  Breaking for embedders: an automation that relied on clicking through an overlay
  now fails. Close the overlay first, or pass `params.dispatchMode: 'programmatic'`
  to dispatch without the check.

  `clickByText`, `clickBySelector` and `aiExecute`'s `click` and `type` meet the
  same refusals as an element action, a disabled target included. `clickByText`
  clicks the first match that is rendered.

  Breaking for a host that calls the page primitives itself: `clickByTextPrimitive`
  and `clickBySelectorPrimitive` are async and take an async clicker that answers
  `null` once it clicked, or a refusal. Pass `gatedPrimaryClick`, exported from
  `@qontinui/ui-bridge/control`.

  `UB-ELEM-NOT-INTERACTABLE` no longer covers an overlaid element, and
  `UB-ELEM-BLOCKED` no longer suggests a `click close button` command.

## 0.8.0

- `POST /vision/assert` follow-ups. (d139ebac20be)

  - The tab attributes an evaluation with `UIBridgeRegistry.mintSnapshotIdentity()` (new), which reads only what the snapshot id folds, instead of taking a full snapshot. `VisionAssertSource.createSnapshot` is replaced by `mintSnapshotIdentity`.
  - `contrast_meets_wcag` measures text slotted into an open shadow tree instead of answering `unknown`.
  - The snapshot adapter follows vision-core: `no_clipping` walks `parent_id` past ancestors with `clips_children: false` (ids resolve first-wins), and `text_fits_container` estimates from `line_height_px` before the font size.
  - `ui-bridge-server` serves `POST /vision/assert`, and its `/ai/assert` routes refuse a request that names nothing to check (`UB-VALIDATION-ERROR`), as the SDK's other transports do. `UIBridgeServerHandlers` gains `visionAssert`.

  **Breaking:** `SearchCriteria` no longer declares `selector`, `xpath`, `dataAttributes` or `contentRole`; no search ever read them. `CentralTargetRegistry.resolveToSearchCriteria` now skips `css` and `xpath` selectors to the next one the search can express, and answers `null` when none can.

  **Breaking (Python):** the `SearchCriteria` model drops `selector` and `data_attributes`.

## 0.7.0

- `GET /ai/diff` bounds what it keeps and what it answers, and `GET /ai/snapshot` records once, on every door (the in-process handlers, `@qontinui/ui-bridge-server` and the relay). A diff now lists at most `maxModifications` (20) entries in `changes.appeared` and `changes.disappeared`, as it already did in `changes.modified`, and says how many there were in the new `appearedTotal` / `appearedTruncated` and `disappearedTotal` / `disappearedTruncated`, beside `modifiedTotal` / `modifiedTruncated`; its `summary` names at most 20 appeared and 20 disappeared elements and counts the rest (`... and N more`), while the probable trigger, the suggested actions and the content changes still read every element. `describeDiff` and `hasSignificantChanges` read the totals. The change tracker (`waitForChange`, `executeWithDiff`, the scoped and bookmark diffs) matches, categorizes and attributes against uncapped diffs, so a predicate such as `elementAppeared` still finds its target past the 20th element, and caps each diff it answers (and each one its change buffer keeps) at its `diffConfig.maxModifications` (default 20) through the new exported `capDiff(diff, maxModifications)`, which slices the three lists, sets the six totals and flags, and bounds the summary. A door evicts its oldest snapshots while they hold more than 50,000 elements in all or there are more than 10 of them, always keeping the newest; `createSemanticDiffDoor` takes both bounds as `maxRetainedElements` and `maxRetainedSnapshots` (a value that is not a finite number of at least 0, or 1 for snapshots, reads as the default; both defaults are exported as `DEFAULT_MAX_RETAINED_ELEMENTS` and `DEFAULT_MAX_RETAINED_SNAPSHOTS`), and a door reports what it holds through `retention()`. `GET /ai/snapshot` converts each element once (it built every snapshot twice) through the door's new `snapshotForAnswer(control, { maxElements, maxTokens, formsResponse })`, which records the uncapped snapshot and answers a capped copy sharing no object with it. The Python `SemanticDiff` reads `appeared_total`, `appeared_truncated`, `disappeared_total`, `disappeared_truncated`, `modified_total` and `modified_truncated`. (458b7a755ece)

  Breaking in this release:

  - `SemanticDiff.changes.appeared` and `changes.disappeared` hold at most `maxModifications` entries; read `appearedTotal` / `disappearedTotal` for the count, or call `computeDiff` with `{ maxModifications: Infinity }` for every entry. `SemanticDiff` gains four required fields, so code that builds one by hand must set them.
  - `generateDiffSummary` takes a fourth argument, `maxListed` (default: all), and a fifth, `totals`, the full counts when the lists passed are already cut; its `... and N more changes` counts from the modified total.
  - The probable trigger and suggested actions of a diff are derived from every modification, not only the first `maxModifications`.
  - `computeDiff` with `maxModifications: Infinity` leaves `summary` empty (`''`); answer such a diff through `capDiff(diff, max)`, or `capDiff(diff, Infinity)` for every entry, which writes it.
  - `ChangeTracker.peekBuffer()` returns the buffer's uncapped diffs, while `drainBuffer()` answers each capped at `diffConfig.maxModifications`. `POST /ai/summarize-diff` summarizes the tracker's uncapped diff (new `ChangeTracker.summarizeLastDiff` and `summarizeDiffFromBookmark`), so its category is the one `GET /ai/categorize-last-diff` answers.
  - `SemanticSnapshotManager` keeps no history: `getLastSnapshot`, `getSnapshot`, `getHistory` and `clearHistory` are removed. Keep the snapshots you diff against yourself.
  - `SemanticDiffDoor.recordSnapshot` is replaced by `snapshotForAnswer`.
  - A door that held its 10 newest snapshots now holds fewer on a page past 5,000 elements (50,000 / 10), so a `since` naming an older snapshot is refused sooner there.
- `GET /ai/diff` computes a real diff on every door through one module, `createSemanticDiffDoor` (exported from the `ai` entry): the relay, which answered `{ changes: [] }`, now reports appeared, disappeared and modified elements, `contentChanges` and `contributionChanges` like the in-process handlers and `@qontinui/ui-bridge-server`, from the same registry snapshot they read (the relay's `GET /ai/snapshot` reads it too, so it describes a content element as they do), and no door truncates a page past 500 elements before diffing it. Every door reads `since`, passed through unchanged: a `snapshotId` (read from `GET /ai/snapshot`, which now records into the same history, or from a diff's `fromSnapshotId` / `toSnapshotId`), or a timestamp in milliseconds naming the newest of the last 10 snapshots taken at or before it. A door records its own copy of the contributions a `GET /ai/snapshot` answers, so editing an in-process answer cannot change its history. Each door keeps its 10 newest semantic snapshots, each holding every registered element, for its lifetime, so retained memory grows with the page's element count. Without `since` the diff starts from the newest snapshot, so a `GET /ai/snapshot` now moves the baseline of the next `GET /ai/diff`. A `since` naming no retained snapshot is refused `UB-VALIDATION-ERROR` (internal code `SEMANTIC_DIFF_BASELINE_UNAVAILABLE`), naming the oldest snapshot still held. Over the relay, each tab's page keeps its own `/ai/diff` history. An unpinned read goes to one tab the relay picks, normally the primary, so it need not reach the tab an earlier read reached. Two cases instead reach several tabs, each of which can record a snapshot: while every connected tab is demoted after an unanswered command, an unscoped read reaches every open SSE tab on its relay instance (a connected WebSocket tab takes it alone); and with a relay bus, an unscoped read served by an instance holding no tab reaches every tab on the other instances. A caller scoped by `X-Caller-User-Id` reaches only its own tabs. So pin `?tabId=` on a polling diff, on a diff that passes `since`, and on the `GET /ai/snapshot` whose id you pass. In process (`createHandlers`), a no-bookmark scoped diff and structured-changes read diff from that same newest snapshot, uncapped; the relay's `getScopedDiff` and `analyzeStructuredChanges` commands still answer an empty stub. The Python clients' `ai.diff(since=...)` take an `int` or a `str` and no longer drop `0`, and the scene README no longer says the relay computes no diff. (7509bfed7132)

  Breaking in this release:

  - `@qontinui/ui-bridge-server`: `UIBridgeServerHandlers.getSemanticDiff` takes `(query?: { since?: string | number })`, where it took `(since?: number)`. The Express adapter already passed it the whole `req.query`.
  - The relay's `getSemanticDiff` command answers a `SemanticDiff`, whose `changes` is `{ appeared, disappeared, modified }`, or `null` while the page's door holds no snapshot (a first `GET /ai/diff` with no `GET /ai/snapshot` before it), where it answered `{ changes: [], since, timestamp }`.
  - `GET /ai/snapshot` now moves the baseline of the next `GET /ai/diff` on every door: a diff without `since` read after a snapshot diffs from that snapshot, so a client that interleaves the two reads sees only what changed since its last snapshot. In process (`createHandlers`), it also moves the baseline of the next no-bookmark `POST /ai/scoped-diff` and `POST /ai/structured-changes`, which moved only on `GET /ai/diff` before.
  - The relay no longer re-sends an unanswered `GET /ai/snapshot` to another tab, because the read now records into the page's `/ai/diff` history. When the tab does not answer, the read gets the last cached semantic snapshot, marked `_meta.fallback: true`, or `UB-ACTION-TIMEOUT` when none is cached.
  - A `since` every door used to ignore is now honoured or refused `UB-VALIDATION-ERROR`. Each of these is refused: a millisecond timestamp older than every snapshot the door still holds, a seconds-valued timestamp, an id the door never issued or no longer holds, an empty `since`, a `since` that is neither a string nor a number (such as a repeated `?since=`, which the Express adapters pass on as an array, while the Next.js and standalone adapters read its last value; a `null` reads as absent), or any `since` sent before the door holds a snapshot. Python `ai.diff(since=0)`, which sent no `since`, now raises `UIBridgeError`.
- The Python clients send the wait after an action. `execute_action`, `execute_component_action` and `ComponentControl.action`, sync and async, take `wait_after`, `wait_after_timeout` and `wait_after_min_stable` (sent as `waitAfter`, `waitAfterTimeout`, `waitAfterMinStable`, only when given), and `ActionResponse` and `ComponentActionResponse` parse `idle_wait_ms`. With `wait_after`, the request's HTTP timeout is the action's own bound (`timeout_ms`; for an element, its wait for the target, `timeout` or the 10 s server default, counted only when `wait_visible`, `wait_enabled` or `timeout` sends `waitOptions`) plus the wait (`wait_after_timeout`, or its 10 s server default) plus 10 s of slack, never under the client's `timeout`; without it nothing changes. Through the runner, a call to an app still ends after 30 s (the runner's `HTTP_DISPATCH_TIMEOUT` / `DEFAULT_COMMAND_TIMEOUT`). (1df0870f57ca)
- Over the relay, `GET /ai/diff` and the other relayed diff reads (`GET /ai/categorize-last-diff`, `POST /ai/scoped-diff`, `POST /ai/summarize-diff`, `POST /ai/structured-changes`) name the tab whose answer they are in `_meta.answeredBy`, the field `GET /control/snapshot` already carries: on a success and on the tab's own refusal (such as a `since` its history no longer holds). Each tab's page keeps its own `/ai/diff` history, so this says whose history a diff is. The relay's `GET /ai/snapshot` names its tab the same way, live or from its cache, so the `GET /ai/diff` that passes its `snapshotId` can be pinned with `?tabId=`. `answeredBy` is absent when the relay cannot name the tab (a broadcast with no primary), which a reader holds as UNKNOWN. The Python clients' `ai.diff()` take `tab_id` and send it as `tabId` (an empty `tab_id` is no pin and is not sent); they return `data` only, so they cannot read `_meta.answeredBy`. (e17b0a855061)
- A wait after an action now says how it ended. Beside `idleWaitMs`, an element action's and a component action's answer carry `idleWaitOutcome`: `settled`, `timed_out` (the request's own `waitAfterTimeout` ran out), `target_gone` (a single-signal wait ended early because its signal went away: unregistered before the wait began, or a scene that unmounted; an `idle` or array wait drops a disposed or unregistered signal instead, and may end `settled` on what remains), `detector_disposed` (the idle detector was destroyed while it ran), or `budget_exhausted` (the request's deadline cut it short). The outcome is read off the detector and the clock, never off an error's message. It is present exactly when `idleWaitMs` is, so it is absent on a refused wait, a failed action and one an abort signal abandoned; the events allowlist carries it into `action:completed` too. `CompositeIdleDetector` gains `isDestroyed()`, and a wait pending on a destroyed detector ends at its next poll instead of reading the empty signal set as idle. (c3685526fe25)

  The wire doors now hold the wait to the request, not just to the field. The server's element and component routes, its WebSocket handler, `controlBatch` and the React relay record when a request arrives and give the executor `waitAfterDeadline` (arrival plus 29000 ms), an in-process option (`ComponentActionInvokeOptions.waitAfterDeadline`, and a new third parameter on `executeAction` and on both `ActionExecutorLike` methods) that no wire field can set. The executor caps the wait at what is left of it when the wait starts, so a slow handler leaves the wait less time, and one that spent it all answers `idleWaitMs: 0` with `budget_exhausted` inside the runner's command budget. A batch's steps share the batch's one deadline (its arrival plus the relay's 29000 ms, or the HTTP door's 60000 ms batch bound), never a fresh one per step. In-process callers pass none and keep `waitAfterTimeout` uncapped; a host executor that ignores the option keeps the per-field cap. The relay leases its idle detector to every wait (`waitAfter` on both doors, `waitForIdle`, `waitForSignalIdle`, `waitForTargets`): a network-source change parks a leased detector and destroys it on its last release, rather than ending the wait as a false success.

  The Python clients parse `idle_wait_outcome` (alias `idleWaitOutcome`, exported type `IdleWaitOutcome`) on `ActionResponse` and `ComponentActionResponse`, `None` when absent; the field is typed `IdleWaitOutcome | str`, so an outcome word a newer server adds still validates rather than failing a successful response. The scene README documents the outcome.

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
