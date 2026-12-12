# Vendored outcome-fold vectors

Copied byte-for-byte from `qontinui/qontinui-schemas`
`rust-vision-core/tests/vectors/outcome-fold/` at commit
`68c0eec638c7a584a05c632d49c53d7321a070b2` (schemas `main` carrying #380, the
land of plan `2026-11-06-no-verification-instrument-reads-an-absence-as-a-pass`
Phase 1b; the vectors themselves were authored in `aa83241e`).

Each file is `{description, input, expected}`: `input` is a list of verdicts
(`{outcome, code?}`), `expected` is the fold's answer in `FoldedOutcome`'s
camelCase wire form. `../outcome.test.ts` runs every `*.json` here against
`foldOutcomes` and compares the result with `expected` directly, so the SDK's
fold and both Rust copies answer one vector set.

Do not edit these files here. A change to the fold's contract is made in the
schemas repo first and re-vendored, with this sha updated.

The sibling directory `../outcome-fold-any/` is NOT vendored: it holds this
SDK's own vectors for `foldOutcomesAny`, the dual a `mode: 'any'` batch folds
with, which has no Rust twin.
