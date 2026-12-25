<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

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
