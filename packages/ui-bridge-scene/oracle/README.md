# Scene oracle

A mismatch finder for the Scene Bridge. A case describes a world and nothing
else; the expected answers are recomputed on every run by `truth/`, which shares
no code with `src/**` or three.js, and compared with what the bridge serves at L0
(a React Three Fiber tree in jsdom).

## Run it

From `packages/ui-bridge-scene`:

```bash
node scripts/scene-oracle.mjs run --family adversarial-geometry --seeds 1000 --out report
node scripts/scene-oracle.mjs replay --seed <seed> --family <family>
node scripts/scene-oracle.mjs explain --case half-panel --svg panel.svg
node scripts/scene-oracle.mjs shrink --seed <seed> --family <family> --out small.case.json
node scripts/scene-oracle.mjs ci --mode main --out scene-oracle-report
node scripts/scene-oracle.mjs heldout --land <full sha> --cluster <fingerprint> --family <family>
node scripts/scene-oracle.mjs version
```

`selftest` runs the oracle's own tests. `selftest --certify` is not built yet and
refuses.

## Layout

| Path         | Holds                                                                     |
| ------------ | ------------------------------------------------------------------------- |
| `case/`      | the `scene-oracle/case@1` schema and canonical JSON                       |
| `truth/`     | the contract replica and the exact-area tier                              |
| `generator/` | seeds, the four families, the honesty canary                              |
| `harness/`   | the oracle's own R3F mount, the command runner                            |
| `compare/`   | comparator, report, ceiling stub, degenerate bridges, sentinels, shrinker |
| `selftest/`  | what shows the oracle can pass, fail and say UNKNOWN                      |
| `bank/`      | worlds kept for regression, listed in `bank/INDEX.json`                   |

## Reading a result

- `PASS` and `FAIL` are judged against the served contract `domain_spec/scene-bridge`.
- `UNKNOWN(contract_undefined:<item>)` means the contract leaves the answer open.
  `UNKNOWN(tie:<item>)` means the world sits on a boundary.
- A case is `FAIL` if any check fails, else `UNKNOWN` if any check is unknown or
  none passed. The exception is an unjudged `occludedBy` tie (below), which
  leaves an ordinary case to its other checks.
- One entry per clause: `families.json` maps each check to its criterion.
- Bounds are compared per edge, in the units the bridge serves (CSS px, rounded
  to 0.01). A device pixel ratio moves no bound.
- `occludedBy` is pooled by served name.

## Ties in `occludedBy`

Where several names block the same number of samples, the contract fixes the set
and not the pick. An answer outside the set is `FAIL`. An answer inside it is
`UNKNOWN(contract_undefined:tie-break)` for that check, never `PASS`, and the
other checks still judge the case. So a case can read `PASS` with `occludedBy`
unjudged: every report counts this per family as `tie_unjudged` (`count` of `of`
`occludedBy` checks whose truth names a blocker) and `casesWithTie` (cases
holding at least one unjudged tie). Read both beside the pass count. Ties are
common in `district`.
A deliberately generated tie (the honesty canary) reads `UNKNOWN` as a case.

## Generator choices that shape the numbers

A world with a grid sample within 0.01 device px of an outline, or with two
surfaces at one depth, is drawn again, except in the deliberate tie hazards.
Both are placements on a geometric boundary that decide every check of an
entity; the canary covers them on purpose. `run` prints the redraw count.

## Episodes

`harness/episode.ts` is the episode API: `reset(seed, family, lane)` builds a
world and returns its first observation; `step(action)` fixes the predicted
change before dispatching the action and returns it beside the observed one.
Only lane `L0` exists.

## Tolerances

`tolerances.json` carries the register's values; `digest` is the sha256 of the
canonical JSON of its `register` object.
