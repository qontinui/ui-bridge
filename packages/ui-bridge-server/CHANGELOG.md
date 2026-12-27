<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.15.0

- The action history and metrics routes say when no metrics collector runs. `GET /debug/action-history` used to answer an empty list when the page collects no metrics (the `debug` feature is off, or the registry given to `createHandlers` supplies none). It now answers `success: false` with `code: UB-OBS-PRODUCER-NOT-RUN` and `data.failureDetails.errorCode: METRICS_UNAVAILABLE`, in process and over the relay. A client that read the empty list as "no actions" gets a refusal instead. (7d8b7e8b21de)

  `GET /debug/metrics` on handlers built with `createHandlers` refuses the same way. It used to answer `{ elementCount, componentCount }`; those counts are gone. The page's `getMetrics` command refuses instead of answering a bare `{ timestamp }`.

  `createHandlers` takes a `metrics` option: a `MetricsCollector` that both routes then serve. `UIBridgeRegistry` supplies no metrics, so an in-process server had none to serve. `createHandlers` does not subscribe the collector to the registry's events.

  A relayed `GET /debug/action-history` now honours `limit`, and keeps the newest entries.

  The `action:failed` event of an action that threw now carries `durationMs`. Without it one such action turned the duration metrics into `NaN`.
- The action history and metrics count component actions, and a relayed metrics read asks the page. (62f62bb6b171)

  A component action emits `action:started` and `action:completed` or `action:failed`, as an element action does, with a `componentId` instead of an `elementId`. The provider's executor, `createHandlers` and the page's relay commands all emit them, so `GET /debug/action-history` lists the action with `type: component`. The event holds no params, result or error text, and names an action that the component does not declare `unknown`.

  The `response` of `action:completed` and `action:failed` always has `success`, `durationMs` and `timestamp`. An action whose answer carried no duration used to turn the duration metrics into `NaN`.

  Relay handlers answer `GET /debug/metrics` (and `/control/metrics`, `/control/interaction-metrics`) from the page's metrics collector. They refuse with `METRICS_UNAVAILABLE` when the page runs none, and fail when there is no page to ask.

  An error snapshot's `recentActions` tells "none" from "unknown". It lists the last five actions as objects, or is `null` with the reason in `recentActionsUnavailable` when no metrics collector runs. It used to be an empty list then, and a list of `unknown action` otherwise. The new type `ErrorSnapshotAction` describes an entry.

  Breaking in this release:

  - `ErrorSnapshot.recentActions` is `ErrorSnapshotAction[] | null`, no longer `string[]`.
  - `ErrorSnapshotConfig.getRecentActions` answers `ErrorSnapshotAction[] | undefined`, no longer `string[]`.
  - `RegistryLike.getActionHistory` answers `ActionHistoryEntry[] | undefined`, no longer `unknown[] | undefined`.
  - Relay handlers no longer answer `GET /debug/metrics` with the server's `uptime`, `memory` and `pendingCommands`. `relay.getTransportDiagnostics()` has the pending count as `pendingCommandCount`, and so does the Next.js adapter's `GET /health` when you give it the relay; nothing replaces the other two.
  - An `action:*` event can carry `componentId` and no `elementId`. If your app feeds a collector from these events and also calls `recordComponentAction` for the same action, drop the call, or the action counts twice.
  - A WebSocket client that set only `componentIds` no longer receives element events. A WebSocket or SSE client that named only elements receives no component events. A WebSocket client's ids now also narrow the `element:registered`, `element:unregistered`, `component:registered` and `component:unregistered` events.
- `dependencies` `@qontinui/ui-bridge` is now `>=0.94.0 <1` (co-release).

## 0.14.0

- `createHandlers` takes a `renderLog` option: a `RenderLogManager` that `GET /render-log`, `DELETE /render-log` and `POST /render-log/snapshot` then serve. `UIBridgeRegistry` supplies no render log, so an in-process server had none to serve. Without the option nothing changes. (706b090a29df)

  Element actions run through `UIBridgeProvider`'s executor (`useUIBridge().executeAction`, `useUIElement().trigger`, a workflow's element action steps) now emit `action:started` and `action:completed` or `action:failed`. They used to emit nothing, so `getActionHistory()` and `getMetrics()` (the `debug` feature) missed them. `getElementHistory()` holds them too when `config.elementLog` is enabled at level `info`; at its default level it holds only the failures. If you emit these events yourself around such a call, remove that, or each action is counted twice. If you call `createHandlers` with an executor of your own that calls the provider's, build it on `createActionExecutor` instead, for the same reason.
- The render log routes say when there is no render log. `GET /render-log`, `DELETE /render-log` and `POST /render-log/snapshot` used to answer an empty list or a success when the page runs none (the `renderLog` feature is off, or the registry given to `createHandlers` supplies no render log). They now answer `success: false` with `code: UB-OBS-PRODUCER-NOT-RUN` and `data.failureDetails.errorCode: RENDER_LOG_UNAVAILABLE`, in process and over the relay. A client that read the empty list as "no entries" gets a refusal instead. (cd0b92fca5c8)

  A read over the relay now honours `until`, and an in-process read with `limit` keeps the newest entries instead of the oldest. `@qontinui/ui-bridge/render-log` exports the selection both use, `selectRenderLogEntries`.

  `GET /render-log` refuses a `limit`, `since` or `until` that is not a number (or a `limit` below 1) with HTTP 400, naming the parameter. It used to ignore the value or answer the wrong entries.

  A render log that is switched on but could not start refuses too, instead of answering an empty list. Entries it recorded before it stopped are still answered. `RenderLogManager` has a read-only `isRunning`.
- `@qontinui/ui-bridge-server` is now a re-export of `@qontinui/ui-bridge/server`. (dcc64b0bfbe5)
  It carried its own copy of the handlers and adapters, which had drifted: its
  element-action route forwarded `waitOptions` unread, so a `timeout` past 29000 ms
  was not refused. It now answers `UB-VALIDATION-ERROR` like every other door.

  New in `@qontinui/ui-bridge/server`, moved from that package: `GET /ai/analyze`
  (`getScreenAnalysis`), `GET /diagnostics/catalog`, `GET /diagnostics/:code`, and
  `GET /_routes` on all three adapters. The Next.js adapter answers `GET /health`
  and `GET /status` without a relay. The workflow handlers call the runner on
  `QONTINUI_PORT` when it is set and pass on `overrides` and `arguments`, which
  they dropped. A runner they cannot reach answers `UB-OBS-APP-UNREACHABLE`, one
  that answers an error `UB-OBS-PRODUCER-FAILED`, and an id it does not hold
  `UB-ELEM-NOT-FOUND`.

  **Breaking in this release** of `@qontinui/ui-bridge-server`:

  - `POST /control/page-health` answers the `@qontinui/ui-bridge` report: `value`
    holds `summary` (`OK` / `WARNING` / `CRITICAL`) and one finding per check. The
    `healthy` / `degraded` / `unhealthy` roll-up and its triggered-only findings
    are gone. `provenance.producer.id` is `sdk/page-health`, and the
    `SERVER_PAGE_HEALTH_PRODUCER_ID` export is removed.
  - `GET /control/components` answers `{ components: [...] }` under `data`, not the
    bare array.
  - `ActionExecutorLike` has no `find`. A host whose executor resolved elements
    itself must serve them from the registry: `findElements` or `getAllElements`
    for `/control/find` and `/control/discover`, `createSnapshot` for
    `/control/page-health`.
  - Without a source to read, `GET /control/browser-events` answers
    `UB-OBS-PRODUCER-NOT-RUN`, and `GET /debug/element-history/:id` and
    `GET /control/page/routes` answer `UB-CAPABILITY-UNAVAILABLE`. All three
    answered an empty success.
  - `createAIHandlers` no longer returns `getPerformanceEntries`,
    `clearPerformanceEntries` or `getBrowserEvents`. Take them from
    `createHandlers`.
  - `POST /control/query` and `POST /control/waitForElement` are removed. Use
    `POST /control/find` and `POST /ai/wait-for-element-condition`.
  - Responses no longer carry an `X-Response-Time` header or a top-level
    `durationMs`.
  - `runWorkflow` answers a run as `{ runId, workflowId, status, outcome, ... }`,
    not the runner's own payload with `task_run_id`. A start the runner answers
    with `success: false` is an error, not a run whose `outcome` is `failed`. The
    runner is called at `/unified-workflows/:id/run` and `/task-runs/:id`, without
    the `/api` prefix. `getWorkflowStatus` answers the same fixed fields, not every
    field of the runner's run.
  - `getActionHistory` takes `{ limit }`, not a number.
  - An adapter passes a handler the body or query only when its route declares
    one, and always passes a `HandlerContext` last. A custom handler that read a
    body or query from an undeclared position must follow the route table in
    `UI_BRIDGE_ROUTES`.
- Detectors and reports treat an element whose visibility was not measured (`state.visibilityReason: 'unmeasured'`) as unknown. (2d76a2a9694f)

  - Effect verification: a `visible` change with an unmeasured side is listed in the new, always-present `unobservable`. It satisfies no prediction and is no surprise. When it leaves a predicted fact unread, or nothing predicts, permits or scopes it out, it lowers `coverage` and the cycle reads `Partial`. A composed workflow then reads `unknown` with `hit_test_unmeasurable`.
  - `ElementModification` gains `unmeasured`. `waitForChange`, the change category and trigger detection ignore such a change; diff summaries mark it `(visibility unmeasured)`.
  - `POST /control/visibility` gains an always-present `unmeasured` list and the verdict `unknown_unmeasured`. A sweep that could not measure an element no longer reads `clear`.
  - Page health counts such elements under `dimension: 'visibility'` with `hit_test_unmeasurable`. A page with nothing visible and something unmeasured answers `unknown` with that code instead of `input_missing`. So does a page that the measured elements leave nearly empty and the unmeasured ones could fill; it used to read `CRITICAL`.
  - The state summary gains `visibilityUnmeasuredCount`, and compact elements gain `visibilityReason`. Error contexts, the inspector and the scene summary name the unmeasured elements.
  - Python: `ElementState.visibility_reason` and `ElementModification.unmeasured`.
- `dependencies` `@qontinui/ui-bridge` is now `>=0.93.0 <1` (co-release).

## 0.13.1

- The Next.js adapter serves ids that contain a `/`. Next decodes each catch-all segment before the handler sees it, so an element id such as `nav-/admin/coord/ci` was split into several path segments and `/control/element/:id` (and every other `:id` route) answered 404 or matched a different route. Each segment now stays one path segment, and the id reaches the handler exactly as registered. The `/tabs/:tabId/*` routes no longer decode an id twice, so a tab id holding a `%` is served too. (ff0b8d8e22b3)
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
- `dependencies` `@qontinui/ui-bridge` is now `>=0.91.0 <1` (co-release).

## 0.13.0

- `POST /vision/assert` follow-ups. (d139ebac20be)

  - The tab attributes an evaluation with `UIBridgeRegistry.mintSnapshotIdentity()` (new), which reads only what the snapshot id folds, instead of taking a full snapshot. `VisionAssertSource.createSnapshot` is replaced by `mintSnapshotIdentity`.
  - `contrast_meets_wcag` measures text slotted into an open shadow tree instead of answering `unknown`.
  - The snapshot adapter follows vision-core: `no_clipping` walks `parent_id` past ancestors with `clips_children: false` (ids resolve first-wins), and `text_fits_container` estimates from `line_height_px` before the font size.
  - `ui-bridge-server` serves `POST /vision/assert`, and its `/ai/assert` routes refuse a request that names nothing to check (`UB-VALIDATION-ERROR`), as the SDK's other transports do. `UIBridgeServerHandlers` gains `visionAssert`.

  **Breaking:** `SearchCriteria` no longer declares `selector`, `xpath`, `dataAttributes` or `contentRole`; no search ever read them. `CentralTargetRegistry.resolveToSearchCriteria` now skips `css` and `xpath` selectors to the next one the search can express, and answers `null` when none can.

  **Breaking (Python):** the `SearchCriteria` model drops `selector` and `data_attributes`.
- `dependencies` `@qontinui/ui-bridge` is now `>=0.90.0 <1` (co-release).

## 0.12.0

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
- A component action now takes `waitAfter`, `waitAfterTimeout` and `waitAfterMinStable`, as an element action does, and its answer carries `idleWaitMs`. Send `{"waitAfter": "scene:<sceneId>"}` with a scene's `camera.set` or `time.resume`, and it answers once the frame it asked for has rendered and the scene has then stayed idle for `waitAfterMinStable` (300 ms by default), or once `waitAfterTimeout` (10 s by default) runs out, with no second request. Both answers are the same success, and so is the answer of a wait cut short because the scene unmounted: `idleWaitMs` says how long the wait took, not why it ended. Compare it with the timeout to spot a timeout, and read `GET /control/idle-status/scene:<sceneId>` when it matters that the scene is idle now. Every core door reads the three fields through one module (`control/wait-after.ts`): the executor, the server's component routes and WebSocket handler, the relay, and a `componentAction` batch step. The relay gives its executor its own idle detector, which follows registered signals, and resolves it only for a request that asks for a wait. An in-process caller's abort signal abandons the wait as it abandons the handler: the answer comes at once, and the wait's poll runs on until the scene settles or `waitAfterTimeout` runs out. (ab9795e902cd)

  A wait a door cannot run is refused by name with `UB-VALIDATION-ERROR` before the action runs. That covers a `waitAfter` of a shape no wait reads, a door with no idle detector, a signal the detector does not have, and an indicator that is not a CSS selector. It also covers a `waitAfterTimeout` or `waitAfterMinStable` that is not a finite number at or above 0, which the element path now refuses as well. On the wire doors (the server's routes and the relay) it covers a `waitAfterTimeout` above 29000 ms, too. That bound is per wait, not per request: a slow action, or an element action that also spends its `waitOptions` wait, can still outlast the runner's 30 s command. A batch counts each `action` and `componentAction` step's `waitAfterTimeout` toward its planned wait.

  `@qontinui/ui-bridge-server` hoists the three fields out of the component route's body rather than merging them into `params`. Its routes hand them to the host's executor unbounded, as they do `waitOptions`. `@qontinui/ui-bridge-native` has no idle detector, so its element and component routes refuse a `waitAfter` with `NOT_SUPPORTED`, naming the fields sent. The scene README documents the wait.
- GET query parameters reach their handlers typed. `GET /control/console-errors?limit=5` answered `errors.slice is not a function` (`UB-UNKNOWN-ERROR`) over the relay, because the page handed the string `"5"` to `getConsoleRecent`, which then took its options-object overload; `?group=false` read as grouped, `GET /control/error-snapshots?limit=5` answered an object for `snapshots`, `GET /control/network-requests?status=404` matched no row and `?failuresOnly=false` filtered to failures. A route now declares the query keys it reads as numbers or booleans (`RouteDefinition.queryTypes`: `positive`, `count`, `int`, `number`, `boolean`; every `limit` is `positive`, an integer of at least 1, and `sinceId` is `count`, a non-negative integer), and every adapter — `@qontinui/ui-bridge`'s Next.js, Express and standalone servers, and `@qontinui/ui-bridge-server`'s three — reads them typed through one exported function, `typedRouteQuery` (from `@qontinui/ui-bridge/server`), before the handler runs. Declared on `/control/console-errors` (`limit`, `since`, `sinceId`, `group`), `/control/error-snapshots` (`limit`), `/control/network-requests` and `/control/network-chains` (`limit`, `since`, `failuresOnly`), `/control/browser-events` (`limit`, `since`, `deduplicate`) and `/control/timeline` (`limit`, `since`). The in-page command handlers and the direct transport's `getConsoleErrors` and `getErrorSnapshots` read the same keys typed, so a caller that passes the wire's strings reads as one passing numbers; the relay's `getConsoleErrors` reads `group: 'true'` as grouped. (8593d9c1eb43)

  Breaking in this release:

  - A declared key whose value does not parse — `?limit=abc`, `?limit=0`, `?limit=-1`, `?limit=2.5`, `?group=yes`, an empty `?since=` — is refused 400 `UB-VALIDATION-ERROR` (`INVALID_REQUEST`), naming the key, where it used to be passed on as a string. In the page, the same values are refused `INVALID_REQUEST`; there `getNetworkRequests` reads `status` as an HTTP status code, so a non-integer `status` is refused too (the direct transport still reads it as a lifecycle name, so its route leaves `status` undeclared).
  - The two refusals differ in HTTP status. A value an adapter refuses (a key the route declares) answers HTTP 400 `UB-VALIDATION-ERROR`. A value only the page types and refuses — over the relay, a non-integer `status` on `GET /control/network-requests`, which that route leaves undeclared — answers HTTP 200 with `success: false` and `UB-VALIDATION-ERROR`, as every failure the page reports over the relay does; the relay's HTTP status mapping is unchanged.
- The relay computes `GET /ai/categorize-last-diff`, `POST /ai/scoped-diff`, `POST /ai/summarize-diff` and `POST /ai/structured-changes` the way the in-process `createHandlers` does, through one new module, `ai/diff-reads.ts` (exported from the `ai` entry as `categorizeLastDiffRead`, `scopedDiffRead`, `summarizeDiffRead`, `structuredChangesRead` and `registeredIdsInScope`). Each used to answer a canned "no change" over the relay, whatever the page did. With nothing to compare, the relay now answers what the in-process server does: `null` from categorize and from a scoped diff, and a refusal from a summary (internal code `NO_DIFF`) and from structured changes (`NO_SNAPSHOT`), both answered `UB-UNKNOWN-ERROR` on the wire as in-process. An unknown bookmark gives `null` from a scoped diff and `UB-ELEM-NOT-FOUND` from a summary or structured changes. The relay's `saveBookmark` stores a real `SemanticSnapshot` taken by the relay change tracker, so a bookmark diff reads it the way it reads an in-process bookmark. The relay's scoped diff scopes by DOM containment, the same rule the in-process tracker uses, and the relay's `diffFromBookmark` counts the page now the way the bookmark was counted. (00c4ea124808)

  A `since` that the `/ai/diff` door refuses now gets structured `data` beside the message: `{ since, oldestRetained: { snapshotId, timestamp } | null, retained }`. This applies on every door: the in-process `createHandlers` and `createAIHandlers`, both handler sets in `@qontinui/ui-bridge-server`, and the relay. `SemanticDiffBaselineUnavailableError` carries that object as `data`, and the new `semanticDiffRefusal(err)` gives a door its `{ error, code, data? }`. Over the relay, the relay client now posts a thrown error's plain-object `data` fields in the failed result, which `createRelayHandlers` answers under `data`; the data's `code`, `errorCode` and `message` are dropped, so they never replace the failure's own.

  Breaking in this release:

  - `SemanticDiffBaselineUnavailableError`'s constructor takes `(message, data)`. It used to take `(message)`.
  - The relay's `categorizeLastDiff`, `getScopedDiff`, `summarizeDiff` and `analyzeStructuredChanges` commands no longer answer `{ category: 'unknown' }`, `{ changes: [] }`, `{ summary: 'No diff data available' }` or `{ changes: [] }`. They answer the in-process shapes (`CategorizedDiff | null`, `SemanticDiff | null`, `{ summary }` and `StructuredChangeAnalysis`), or a failed command.
  - The relay's `saveBookmark` stores a `SemanticSnapshot` (its `elements` are `AIDiscoveredElement`s), so the relay's `getBookmark` returns one. It used to store a list of `{ id, type, label, actions, state }`.
- A repeated query key reads one way on every HTTP adapter. Each adapter of both packages (Express, the Next.js catch-all and named helpers, the standalone server) reads a request's query once, through one reader, `readRouteQuery` (exported from `@qontinui/ui-bridge/server`), before anything uses it, the tab pin included. A key given once is its string. A key given more than once is refused with HTTP 400 `UB-VALIDATION-ERROR`, the same answer as a malformed body, and the message names the key, unless it is a list-valued key (`properties`, `attributes` on `GET /control/element/:id/state`), which keeps every value in order. Before, a repeated key read three ways: the Next.js and standalone adapters took its last value (`?since=<id1>&since=<id2>` diffed from `<id2>`), the Express adapters passed it on as an array, and the tab-pin sniff took the first value on Next.js and standalone and none on Express. A request-supplied `__callerUserId` is dropped by name before the reader looks for repeats, so repeating it is never refused. Only the WebSocket upgrade's `?tabId=` is still read directly, as no HTTP refusal can answer there. (b815dae953f5)

  Breaking in this release:

  - A repeated scalar query key, `tabId` included, is refused `UB-VALIDATION-ERROR` (HTTP 400) on every adapter of `@qontinui/ui-bridge` and `@qontinui/ui-bridge-server`.
  - The Express adapters no longer apply the host app's query parser: they read the query from the request URL rather than `req.query`, so `?a[b]=1` and `?k[]=1` stay literal keys (`a[b]`, `k[]`) whatever `query parser` the app sets. A qs-style array (`?k[]=a&k[]=b`), which Express used to read as a list, is therefore the key `k[]` given twice, and is refused.
- `dependencies` `@qontinui/ui-bridge` is now `>=0.89.0 <1` (co-release).

## 0.11.0

- A workflow run and its steps are three-state, and a run or an assert that checked nothing is `unknown`, never a success. A step's verdict is `outcome: 'passed' | 'failed' | 'unknown'`, with `code` (an `UnknownCode`) and `unknownDetail` beside an `unknown` one. A run's verdict is the fold of its steps (`foldOutcomes`), reported as `outcome`, `outcomeCounts` and `unknownCodes`. Every `WorkflowRunResponse` carries `outcome`. (8bf9e905cfb9)

  New `unknown` answers that used to be successes:

  - A run with no steps is `unknown` with `unknownCodes: ['no_results']`; it used to read `success: true`.
  - An `assert` step with an EMPTY `expectedState` (`{}`) is `unknown(no_expectation)`; it used to pass. An absent `expectedState` is still a malformed step: it throws, the step fails and the run stops, as before.
  - An `assert` step run while nothing is registered is `unknown(producer_not_run)`. A target missing from a populated registry still fails.
  - A cancelled run keeps `status: 'cancelled'`; it used to be overwritten to `'completed'` and read as a success. Its verdict is capped at `unknown` with `not_attempted_by_policy` in `unknownCodes` (`failed` if a step failed), even when every step it ran passed: a run the user stopped did not establish the workflow.
  - A `custom` step's handler that resolves `{ success: false }` is a failed step (as it already was on native), and one that resolves a three-state `outcome` is taken at its word — in the SDK engine and on native alike (`unknown` with its `code`, `not_reported` when that is not an `UnknownCode`); an `outcome` it cannot read (`'skipped'`, `'Unknown'`, …) is `unknown(not_reported)`, naming the value. All of these used to read as a pass.
  - A failed step still stops the run, and every step it, or a cancellation, left unrun is now recorded as `unknown(not_attempted_by_policy)`; they used to be dropped. An `unknown` step does not stop the run.
  - With workflow-level effect composition enabled, the composition check caps the run: a `Failure`, `Contradiction` or `Surprise` composition makes it `failed` (every step may have passed while the whole run drifted), a `Partial` one `unknown(input_missing)`. A run failed by its composition says so in `error` (`the workflow's composed effect verification read <outcome>`, appended to any earlier error). A run's `status` turns `completed` only once that check is done, so a poll during it reads `running`, not a terminal status beside an `unknown(not_reported)` verdict.
  - A run whose engine threw outside any step is `unknown(producer_failed)` (failed if a step failed), its unrun steps recorded `unknown(not_attempted_by_policy)`; a run cancelled first stays `cancelled`.
  - A missing workflow id, and `useUIBridge().runWorkflow` with no bridge, answer `status: 'failed'`, `outcome: 'unknown'`, `unknownCodes: ['producer_not_run']`, with `error` set.
  - A run polled before it has finished (`getRunStatus`, `listActiveRuns`, which now lists every run that has not finished — a run cancelled while a step is in flight included) is `unknown` with `not_reported` in `unknownCodes`, whatever its `status` — including a run `cancel()` has just marked `cancelled` while a step is still running (a failed step still reads `failed`, and its error is appended to the cancellation's: `Workflow cancelled by user; step <id> then failed: <error>`); `outcomeCounts` count only the steps reported so far, and a run with no step verdicts yet keeps `no_results` in `unknownCodes` beside `not_reported` (and beside any other run-level code). An engine throw likewise adds `producer_failed` to `unknownCodes` without adding a step, and keeps a failed step's `error` first, the engine's message appended.
  - The `runWorkflow` / `getWorkflowStatus` relay/IPC commands map the run's verdict onto the command envelope: only a `passed` run is `success: true`; a failed, never-run or `unknown` run is `success: false`, with the run's `error` or one naming the outcome and its codes. Without this every run, failed or not, was posted to the runner as a successful command. So `success` on a `getWorkflowStatus` answer is the VERDICT, not liveness: a run still in flight is `success: false` too, so a poller reads the run's `data.status` (`running`, `completed`, …) to tell a live run from a finished one, and `data.outcome` for its verdict.
  - The SDK server's (and `@qontinui/ui-bridge-server`'s) `runWorkflow` / `getWorkflowStatus` handlers, which proxy to the runner's unified engine, lay the run verdict over the runner's run through the new `runnerRunVerdict` (exported from `@qontinui/ui-bridge/control`), which settles a contradiction before believing the runner's own `outcome`: `failed` for a `failed` / `error` status or a boolean `success: false`; `unknown(not_reported)` for a run still `running` / `pending` / `in_progress`; `failed` for a `cancelled` / `canceled` / `stopped` run whose own `outcome` is `failed`, else `unknown(not_attempted_by_policy)`; then the runner's own `outcome` — `failed` always, `passed` only from a run whose status maps to `completed` (a pass reported by a `queued`, `paused` or status-less run is `unknown(not_reported)`); otherwise `unknown(not_reported)`. A start answer is read as a running run's, so it is only ever `failed` or `unknown(not_reported)`, and its `status` is `running` unless it failed, with no steps yet (`steps: []`, `totalSteps: 0`) — on both servers, whatever the runner's start answer says. The SDK server no longer invents a `run-<time>` id when the runner sends none: `runId` is then empty. `outcomeCounts` on a runner-proxied run count that ONE run-level verdict. A `completed` status alone no longer reads as a success. Both servers map the runner's status through `runnerRunStatus` (exported), which now knows the runner's `complete` (as `completed`), `queued` (`pending`) and `canceled` (`cancelled`); `@qontinui/ui-bridge-server` also sets the run's `runId` from the runner's `task_run_id` / `execution_id` / `id` when the runner sends none; a finished run with no explicit `outcome` is still `unknown(not_reported)`. Both servers' `runWorkflow` start routes read the start answer with `startedRunVerdict` (exported); `getWorkflowStatus` uses `runnerRunVerdict`. On `@qontinui/ui-bridge-server`'s `getWorkflowStatus` a runner envelope reading `success: false` is a failed status READ (an error, `WORKFLOW_STATUS_ERROR`, as on the SDK server — so a WebSocket wait treats it as an unanswered poll), not a failed run; only the start route reads such an envelope as a failed run. `@qontinui/ui-bridge-server` now answers the run itself (unwrapped from the runner's `{success, data}` envelope, as the SDK server already did) with no boolean `success` beside the verdict.

  Native: the `runWorkflow` handler gets the same rules. An empty run is `unknown(no_results)`, an `assert` with empty `params` (`{}`) is `unknown(no_expectation)` (one with no `params` at all is a malformed step and fails, as in the SDK engine), one over an empty registry `unknown(producer_not_run)`, and a step type this build does not execute (`navigate`, `branch`, `loop`, `extract`) is `unknown(capability_unavailable_in_build)` and folded into the run, so the run is not a pass. A `log` step checks nothing, so it is left out of the fold and of `outcomeCounts`: a run of only `log` steps is `unknown(no_results)`, and a `log` step records no `outcome` at all — its step record (in `steps` and in its `workflow:stepCompleted` event) says `inVerdict: false` instead, so the run's `steps[].outcome` is optional on native. (The SDK engine has no such step: its `wait` checks its condition, and its `custom` step now reads the handler's verdict, above.) A failed step stops the run as before, but the steps it leaves unrun are now recorded as `unknown(not_attempted_by_policy)`, so `steps.length` counts every step in the run, not only the executed ones. The `workflow:stepCompleted` event carries the step's `outcome` (and `code`), and `workflow:completed` the run's `outcome`, `outcomeCounts` and `unknownCodes`. The verdict fold is vendored into native from the SDK (`npm run observation:sync` now vendors `observation/outcome.ts` beside `observation.ts`), and native's observation module exports `foldOutcomes`, `foldOutcomesAny` and their types.

  Breaking in this release:

  - An SDK `assert` step's `result` is now `{ checked: string[] }` (the expectation keys it compared); it used to be `{ passed, differences }`. A mismatch still throws, so the old result was always `{ passed: true, differences: [] }`.
  - `WorkflowStepResult.success` is deleted; read `outcome === 'passed'`. `WorkflowRunResponse.success` is deleted; read `outcome`, `outcomeCounts` and `unknownCodes`. `ActionHistoryEntry` for a `workflow-step` gains `outcome`, and its `success` is true only for a `passed` step.
  - Native: a run step's `status: 'completed' | 'failed' | 'skipped'` is replaced by `outcome` (+ `code`, `unknownDetail`); the run's `completedSteps`, `failedSteps` and `skippedSteps` are deleted in favour of `outcomeCounts`.
  - `@qontinui/ui-bridge-server`'s `runWorkflow` / `getWorkflowStatus` answer `data` is now the runner's run itself, unwrapped from the runner's `{success, data}` envelope, with no boolean `success` at either level; read `data.outcome` (it used to be the runner's payload verbatim, so a wrapped run sat at `data.data`).
  - The WebSocket `executeWorkflow` (both servers) now waits for the run's FINAL verdict: `runWorkflow` only starts the run on the runner, so the server polls `getWorkflowStatus` until the run's `status` is terminal (`completed` / `failed` / `cancelled`) or the wait times out (`awaitWorkflowVerdict`, exported from `@qontinui/ui-bridge/control`). The wait is the message's `timeoutMs` — read only when a finite number `>= 0`, clamped to the handler's `workflowVerdict.maxTimeoutMs` (`DEFAULT_WORKFLOW_VERDICT_MAX_TIMEOUT_MS`, 10 min) by `resolveWorkflowVerdictWait` — else the handler's `workflowVerdict.timeoutMs`, else `DEFAULT_WORKFLOW_VERDICT_TIMEOUT_MS` (25 s, polling every `DEFAULT_WORKFLOW_VERDICT_POLL_MS`, 500 ms). The wait is counted from before the run is started, so the start's latency is inside it, and each poll is raced against the time left; a client that disconnects abandons the wait (polling stops; `awaitWorkflowVerdict` takes an `AbortSignal` as `signal`, and the time the wait began as `startedAt`). A start answer that already failed is answered at once; any other is polled at least once — the first poll gets at least `workflowVerdict.firstPollTimeoutMs` (`DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS`, 4 s, below the bundled client's 5 s answer grace) to answer even when the start used up the wait — and a poll that reads `failed` settles at once. A status reader that throws, or answers `null` / `undefined`, counts as a poll that did not answer (the wait goes on, then answers `unknown(not_reported)`), and a handlers object's `getWorkflowStatus` is called with its `this`. A start answer that already reads a terminal status (an in-page run the relay handlers ran to completion) is the fallback verdict when the run cannot be followed (no `getWorkflowStatus`), when no poll answers in time or when every poll errors, rather than `unknown(not_reported)`. A run with no `runId` is not polled: it is answered `unknown(not_reported)`, its error naming no id. Before it waits, the server sends a new `workflowStarted` message (`requestId`, `payload: { workflowId, runId }`). The response is a success only when the final `outcome` is `passed`; a failed, unknown or timed-out run (`unknown(not_reported)`) is `success: false` with an `error` naming the outcome, its codes and the run (`[run <runId>]`), and `data` is the run either way, so the caller keeps its `runId`. `UIBridgeWSClient.executeWorkflow` resolves with that run (its return type is now `WorkflowRunResponse`), takes `options.timeoutMs` and waits for the answer that long plus 5 s (30 s by default), and rejects with the new `UIBridgeRequestError` — whose `data` is the run and `runId` its id — any answer whose `outcome` is not `passed`, a `success: true` one from a server that predates this wait included (every failed request's `data` now rides on that error too). If it gives up before the server answers, or the server answers with an error frame, it rejects with a `UIBridgeRequestError` naming the run the server announced in `workflowStarted` (an announcement for a request no longer pending, or with no string `runId`, is ignored). A server configured to wait longer than its 25 s default needs callers to pass a matching `timeoutMs`; the client clamps its own wait to `setTimeout`'s limit (2^31-1 ms).
  - The native JSON-RPC `sequence` reads a workflow run's verdict: a `sequence` step that runs a workflow (`control/workflow/:id/run`) is a success only when the run's `outcome` is `passed` — an unreadable or missing outcome is not.
  - Fail-closed until the runner reports a verdict: the runner's run status (`GET /task-runs/{id}`) carries no `outcome` today, so EVERY runner-proxied run — through either server's `getWorkflowStatus`, and so every WebSocket `executeWorkflow` — reads `unknown(not_reported)`, and `executeWorkflow` rejects with a `UIBridgeRequestError` carrying the run even when the run passed. This is deliberate: a run that reports no verdict is not a pass. It lifts when the runner reports `outcome` (plan `2026-11-07-no-runner-verdict-surface-reads-nothing-as-passed`).
  - A runner that reads an SDK workflow run's `success` (its journey reader keys an edge failed on `success == false`) must read `outcome` instead.
- `dependencies` `@qontinui/ui-bridge` is now `>=0.88.0 <1` (co-release).

## 0.10.1

- `UIBridgeWSHandler` accepts partial handlers (`Partial<UIBridgeServerHandlers>`), as `@qontinui/ui-bridge`'s own WebSocket handler does. A message whose handler is absent now answers a failed `response` frame naming it (`find handler not available`), where it used to throw `this.handlers.find is not a function` and surface as a generic `HANDLER_ERROR`. (4ed2525e5b47)
- `dependencies` `@qontinui/ui-bridge` is now `>=0.87.0 <1` (co-release).
