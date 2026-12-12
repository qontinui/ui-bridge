---
'@qontinui/ui-bridge': minor
---

Contracts and spec runs are three-state: a skipped assertion or an empty verification is never a pass (breaking).

- `ConditionResult`: `passed` is deleted; it carries `outcome: AssertionOutcome`, `code?: UnknownCode` (present iff unknown, `not_reported` when the assertion gave none) and `unknownDetail?`. A condition whose assertion was skipped is `unknown(not_attempted_by_policy)`; an `api` check whose request throws is `unknown(producer_failed)` (a wrong status stays `failed`), and one whose endpoint is not an http(s) URL is `unknown(no_expectation)` (it used to be `failed`).
- `ContractExecutionResult`: `passed`, `preconditionsPassed`, `verificationPassed` and `postconditionsPassed` are deleted; it carries `outcome`, `outcomeCounts`, `unknownCodes` and `skippedCount`. An empty or all-skipped verification is `unknown(no_results)`. `outcomeCounts` are the verification's plus the verdict that decided the contract, so `outcome` is always what they fold to.
- `specGroupRef` to an unloaded spec answers `unknown(producer_not_run)`, and to a group absent from a loaded spec `unknown(no_expectation)`, instead of throwing.
- `SpecGroupResult` / `SpecExecutionResult`: `passed`, `passedCount` and `failedCount` are deleted; they carry `outcome`, `outcomeCounts` and `unknownCodes` over the assertions that ran, and keep `skippedCount`. An empty or all-skipped group or run is `unknown(no_results)`; an `unknown` assertion is never counted as a failure; `stopOnFailure` stops only on `failed`, and the assertions it did not run are recorded `unknown(not_attempted_by_policy)` — so a group after the stop now appears in `groupResults` (and saves its artifact) instead of being left out. Skipped results carry `skipReason` (`'disabled'` | `'filtered'` | `'condition_not_met'`).
- A spec condition over an empty element registry is `unknown(producer_not_run)` and folded; a condition of an unknown `type` is `unknown(no_expectation)`.
- `ArtifactQuery`: `passedOnly` / `failedOnly` are replaced by `outcome?: AssertionOutcome`; the IPC store (the runner filters only by spec and date) pages through the runner's rows, applies the whole query, then `limit` / `offset`.
- `IpcArtifactStore` now speaks the runner's row shape: `save` sends the payloads as `sourceJson` / `resultJson` / `environmentJson` with `passed` true, false or null (the runner refused the old shape, so no IPC save had landed), and `get` / `query` parse rows back into `ResultArtifact`s.
