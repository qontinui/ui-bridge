<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.19.0

- A style rule's verdict is three-state, and no rule reads nothing as passed. `StyleConstraintResult` and `StyleValidationResult` carry `outcome` (`'passed' | 'failed' | 'unknown'`) with `code` (an `UnknownCode`) beside an `unknown` one; a `StyleAuditReport` and the `/design/audit` style-guide report carry the fold of their results (`foldOutcomes`) as `outcome`, `outcomeCounts` and `unknownCodes`. (300817457253)

  New `unknown` answers that used to be verdicts:

  - A rule with no constraints is `unknown(no_expectation)`; it used to pass.
  - A `tokenRef` constraint whose token does not resolve is `unknown(no_expectation)`, and so is a `responsive` constraint with no breakpoint; the token case used to be a violation and the breakpoint case threw.
  - A constraint on a property the element does not carry (absent from its computed styles or `customProperties`, or computed as `''`) is `unknown(input_missing)`; the value used to be read as `''` and compared, so it was a violation — or a pass when `''` was the expected value.
  - An audit with no result (no elements, or no rule matched) is `unknown(no_results)`; it used to report `passedCount: 0, failedCount: 0`, which read as clean.

  The `/design/audit` style-guide report lists every result that did not pass as a finding, `unknown` ones beside `failed` ones, and its `summary` counts both; `outcomeCounts` keeps them apart. The React Native mirror (`NativeStyleConstraintResult`, `NativeStyleValidationResult`, `NativeStyleGuideDesignAuditReport`, and the new `NativeAssertionOutcome` and `NativeOutcomeCounts`) follows, still pinned to the SDK's types.

  Breaking in this release:

  - `StyleConstraintResult.passed` and `StyleValidationResult.passed` are deleted; read `outcome === 'passed'`.
  - `StyleAuditReport.passedCount` and `failedCount` are deleted, and so are the `/design/audit` style-guide report's (web and React Native); read `outcome`, `outcomeCounts` and `unknownCodes`.
  - `StyleAuditReport.summary` lists the results that did not pass, `unknown` included; it listed failures only.
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.88.0 <1` (co-release).

## 0.18.0

- Add `POST /design/compare` (`compareDesigns`) and `POST /design/style-fingerprint` (`styleFingerprint`), served by the server handlers, the browser relay and `@qontinui/ui-bridge-native`. Compare answers per-dimension differences between a target page and a reference (layout bands, geometry of matched elements, type scale, palette, spacing, surface, components), each side a stored `ui-bridge/design-snapshot@1` envelope, a bare `ElementDesignData[]` or a live capture of the open page; `options.matching: 'structure-only'` pairs elements without reading labels. The fingerprint is a per-component style vector (`ui-bridge/style-fingerprint@1`) with a per-component distance. Neither returns a score, total, grade or similarity: every number is one named quantity. New pure exports from `@qontinui/ui-bridge/specs`: `normalizeCompareSnapshot`, `toCompareSnapshot`, `segmentBands`, `matchElements`, `compareDesignSnapshots`, `computeStyleFingerprint`, `fingerprintDistance`, `parseCompareBody`, `parseFingerprintBody`, `answerDesignCompare`, `answerStyleFingerprint`; from the root entry, the DOM capture `captureCompareSnapshot` and the request functions `compareRegisteredDesigns` / `fingerprintRegistered`. Native answers `COMPARE_NOT_AVAILABLE` when its `@qontinui/ui-bridge/specs` peer predates them. A label carrying the redaction sentinel no longer enters matching, and echoed snapshots carry no `label` key. (48ec55886dc8)
- An adapter handed to `UIBridgeNativeProvider` as `serverAdapter` can refuse an unpaired LAN caller on its headers: `start()` sets `adapter.onNetworkRequestHead` to the server's header preflight before it starts the adapter, and takes it off again at `stop()` and on a failed start. (e8732afafd34)
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.87.0 <1` (co-release).
