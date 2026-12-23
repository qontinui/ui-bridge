---
'@qontinui/ui-bridge': minor
'ui-bridge-python': minor
---

Every action that was dispatched says how, and whether a user's own input could
have done the same. Element actions, component actions, `clickByText`,
`clickBySelector` and `aiExecute` answer `actuation`:

- `path`: `pointer-sequence`, `key-sequence`, `programmatic-state`,
  `handler-invoke` or `emulated-hover`;
- `userEquivalent`: true only for a pointer sequence on a target measured
  reachable, or a key sequence whose target held focus. A `type`, a custom
  action, a `hoverClick` and anything sent with `dispatchMode: 'programmatic'`
  are `false`;
- `reachability`: a measured `reachable`, `blocked`, `off-screen` or `clipped`,
  or an `unknown` naming what could not be judged. `occludedBy` names a cover.

An action refused before it dispatched carries none. `ui-bridge-python` keeps the
object as `actuation` on `ActionResponse`, `ComponentActionResponse` and
`NLActionResponse`.

A `drag` whose drop target is missing or not found is now a refusal, so it leaves
a held hover in place.

Breaking for a host that passes its own clicker to `clickByTextPrimitive` or
`clickBySelectorPrimitive`: it answers `{ ok: true, actuation }` once it clicked,
not `null`, or `{ ok: false, code, error }` for a refusal. `gatedPrimaryClick`
answers the same.
