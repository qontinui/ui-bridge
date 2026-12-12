---
"@qontinui/ui-bridge": minor
"@qontinui/ui-bridge-native": minor
---

A style rule's verdict is three-state, and no rule reads nothing as passed. `StyleConstraintResult` and `StyleValidationResult` carry `outcome` (`'passed' | 'failed' | 'unknown'`) with `code` (an `UnknownCode`) beside an `unknown` one; a `StyleAuditReport` and the `/design/audit` style-guide report carry the fold of their results (`foldOutcomes`) as `outcome`, `outcomeCounts` and `unknownCodes`.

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
