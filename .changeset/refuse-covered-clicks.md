---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': patch
'ui-bridge-python': patch
---

A click on a target another element covers is refused instead of dispatched.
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
