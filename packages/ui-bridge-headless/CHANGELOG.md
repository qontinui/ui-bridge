<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.9.3

- A launch with `waitForUiBridgeMs` no longer outlasts that wait when the relay accepts the registration poll and never answers it, or never finishes its answer. The request is aborted when the wait runs out, and the launch reports `uiBridgeRegistered: false` as it does for a tab that never registered. (e65eb4569d8e)

## 0.9.2

- Changelog only: this entry changes no code. It lists the `ui-bridge-density` changes that shipped in 0.9.1 but are missing from that version's notes. (360b24b0bd83)

  - An internal error exits 1 even when stderr is closed or cannot be written. A signal that arrives while the error is being written ends the run with that signal's code (129, 130 or 143).
  - Internal-error lines, including one from a failure during startup, have their secrets redacted.
  - `diff` usage reads `[--plan <file> (--applied <id>)...]`: one `--plan`, then `--applied` once per proposal.
  - `plan` names its search-box generator `finder`; it was `find`. Proposal ids that began `find:` begin `finder:`.
  - `plan` leaves out a `one-line` proposal whose rows cannot fit even with a label abbreviated. When the label's font size is unknown, the proposal stays listed with an unknown prediction.
  - `plan` gives every proposal its own id, and a refused `--ordered-by` says what is missing.
  - A predicted `remove` of a control that sits inline in a paragraph, heading or label that keeps its own text frees no height.
  - Each item in a saved capture has `landmarkKey`, which identifies the element that makes its landmark, or `null` when unknown. A capture without it still reads, but 0.9.0 refuses a capture written by 0.9.1. The new field also changes a capture's hash, so `diff --plan` cannot match a plan saved by 0.9.0 to its capture; run `plan` again.
  - When a cell answers unknown while its snapshot is being read, the report's provenance names the tab that answered (`source.answeringTab`), or `null`.
  - Previous and next buttons and page links in one unregistered navigation landmark count as one pager, and two such landmarks count as two.
  - A lone `th` that spans the columns of another row in its table is read as a section header wherever its row sits, not as a data row.
  - Definition lists pair each `dd` with its own `dt` when the list is drawn with the term on the right, or flows into columns, including when all its terms were registered before all its definitions.
  - Minimums and maximums over a very long list of items no longer risk a `RangeError`.

## 0.9.1

- An element id, `data-testid` or field name containing a quote or backslash no longer makes a lookup throw or miss, or a generated selector or XPath invalid. Density analysis reads the single-quoted XPath form. (0b406e2b51dd)

  `generateXPath` now writes paths that resolve: an attribute anchor is written as `//tag[@...]` and only when one element carries that value; otherwise the path is positional.
  SVG steps are written as `*[local-name(.)="..."]`, a shadow-root element never gets a `//` path, and element serialization loops share one sibling-index pass.
- An element whose visibility was not measured (`state.visibilityReason: 'unmeasured'`, today a geometry-backed element whose reader returned nothing or said `unmeasured`) is read as unknown, not as hidden. `isVisibilityUnmeasured(state)` is exported for the same test. (b6e667d8cff6)

  - `find` with `include_hidden: false`, `searchElements` and the AI search keep it. `find('hidden …')` and `find('visible …')` do not claim it, and a miss names it in `reason`.
  - A `visible` or `hidden` assertion on it answers `outcome: 'unknown'` with `hit_test_unmeasurable`. A `hidden` assertion used to pass. `assert_element` results gain `outcome` and an always-present `unknown` list, and its predicate is no longer counted in `checked`.
  - A wait for it to be absent or hidden is never met. A wait for `state: { visible: true }` that runs out on it answers `UB-OBS-HIT-TEST-UNMEASURABLE` instead of `UB-ACTION-TIMEOUT`, and `wait-for-element` and `wait-for-element-condition` answer `reason: 'unmeasured'`. An element `expect` that cannot be decided for that reason carries it too, beside `passed: false`.
  - Semantic snapshots gain an always-present `visibilityUnmeasured` list of ids, and summaries say `visibility unmeasured`.
  - A geometry row's top-level `visible` is now the bounding-box hint it is documented as. Its verdict is `state.visible`.

  A natural-language action (`aiExecute`, in page) that fails inside the action executor now answers the executor's own code and that code's advice, instead of always `UB-ACTION-FAILED`. Over the relay the code is still in `failureDetails`, under `ACTION_REJECTED`. `wait for X to be hidden` (also `gone`, `disabled`, `enabled`, `focused` and similar) waits for that condition; it used to wait for visible. `wait until X is …` reads its condition too, and so do verbs such as `to appear`, `to disappear` and `to go away`. After `to be` or `is`, a condition it does not know answers `UB-PARSE-ERROR`.
