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
node scripts/scene-oracle.mjs detect --seeds 300
node scripts/scene-oracle.mjs fidelity --seeds 1300
node scripts/scene-oracle.mjs version
```

`run`, `ci`, `selftest`, `detect` and `fidelity` build the bridge first if its
sources are newer than `dist`. `run`, `ci`, `selftest`, `replay`, `shrink` and `heldout` need
Python 3.10 or newer for the twin: `python3` or `python` on PATH, or `SCENE_ORACLE_PYTHON`.

`selftest` runs the oracle's own tests. `selftest --certify --dry-run` runs them on
fresh cases drawn from the head sha, then every mutant in `mutants.json` through
`scripts/mutation-check.mjs`, one at a time because each rewrites a file under
`src/` and restores it. It prints one line per control and exits 0 only when every
control passed for every L0 family. Nothing is recorded. A certification attempt
(`--certify` alone, `--begin`, `--lane`) is not built yet and refuses.

## Layout

| Path         | Holds                                                                     |
| ------------ | ------------------------------------------------------------------------- |
| `case/`      | the `scene-oracle/case@1` schema and canonical JSON                       |
| `truth/`     | the contract replica and the exact-area tier                              |
| `twin/`      | the contract again, in standard-library Python, by a separate author      |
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

## The twin

`twin/` was written from the served contract alone, by an author who never saw
`truth/`. Keep it that way: tell a twin author what the contract says, never how
the replica computes it. Both answer every bank case, one fresh case in ten
(`--cross-every`) and every fresh case that fails, for what is computed from
geometry: bounds, visibility, occlusion, picks, and where a framed entity landed.
Where the replica judges one of those and the twin does not say the same, the
check reads `UNKNOWN(truth_disputed)`, never `FAIL`, and the report lists it under
`cross.disputes`: a defect in the oracle, not in the bridge. One dispute leaves
its family undecided. Only a dispute or a tie takes a failure back: a case that
fails once and not again stays `FAIL`, marked `unreproduced`. An answer the twin places inside a tie margin reads that tie instead.

## What finding nothing means

`mutants.json` holds seeded bridge bugs. `detect` measures how often a fresh case
fails with each one in, and `freshSeeds` in `families.json` (cases per family per
run) is set so that a run shows each with probability at least 0.95. `run` and
`ci` print that bound for the seeds they drew. The bound uses the lower 95% limit
of each measured rate, and covers those bugs only.

Two kinds of mutant have no rate. Those in the freshness token and time control
are killed by fixed worlds (`selftest/time.bridge.oracle.ts`), because no family
steps time or reads a token yet. Those with `survives` break something the
contract leaves open, and say what. Each rate names what it was measured on
(`inputs`, a digest of the worlds drawn, the replica's answers to them, the tolerances and
the mutant's edits). When
one of those changes, the self-test refuses the rate: run `scene-oracle.mjs detect
--write` again, and do the same after changing the comparator, which it does not cover. It keeps
each mutant's own number of seeds. A bug few cases show needs more than the default
300, or its lower limit falls with one unlucky sample: `oracle-pick-offset` is
measured on 2,000 (first set with `--mutant oracle-pick-offset --seeds 2000`).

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

`vis.fidelity_median` and `vis.fidelity_p99` bound a family's |served
`occludedPct` - exact area|, in points, over a run's fresh cases. They are
statistics: no single case is held to them, and nothing gates on them yet.
