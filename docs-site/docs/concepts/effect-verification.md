---
sidebar_position: 6
---

# Effect Verification

Effect verification checks that an action did what it said it would do, and
nothing else. An action declares an `EffectSignature`. Its `predicts(params,
pre)` function states the whole effect from the pre-snapshot, before the action
runs. The executor then:

1. captures a pre-snapshot,
2. asks the signature for its prediction,
3. runs the action and waits for its settle window,
4. captures a post-snapshot,
5. diffs the two snapshots into the observed delta, and
6. classifies the cycle with two set containments.

The containments are P ⊆ O (everything predicted was observed) and O ⊆ P
(nothing unpredicted changed). Together they give one of five outcomes:

| Outcome | Meaning |
|---|---|
| `Confirmed` | Everything predicted was observed, and nothing else changed. |
| `Surprise` | The prediction held, but something unpredicted also changed. It is also used when the cause is `mixed` or `unknown`. |
| `Failure` | A predicted change did not happen. |
| `Contradiction` | A predicted change was met by its opposite. |
| `Partial` | Part of the predicted scope could not be observed. |

The result comes back as `effectVerification` on the action's response.

## Declaring a signature

Declaring a `signature` on a component action opts that action into
verification:

```tsx
import type { EffectSignature } from '@qontinui/ui-bridge';
import { useUIComponent } from '@qontinui/ui-bridge/react';

const saveSignature: EffectSignature = {
  scope: {},
  reversibility: 'reversible',
  predicts: () => ({
    elementsModify: [{ criteria: { id: 'settings.save' }, expect: { enabled: false } }],
    elementsAppear: [{ id: 'settings.saved-toast' }],
  }),
};

function SettingsForm() {
  useUIComponent({
    id: 'settings',
    name: 'Settings',
    actions: [{ id: 'save', signature: saveSignature, handler: save }],
  });
  return <form>{/* … */}</form>;
}
```

The fields of a prediction are `elementsAppear`, `elementsDisappear`,
`elementsModify`, `navigationTo`, `errorsAppear`, `stateActivates`,
`stateDeactivates` and `coveredBy`. An omitted field predicts "no change of
that kind". Element criteria match by id, either exact or a glob such as
`menu.*`.

## The check sees every change

The diff behind the check is uncapped. `computeDiff` keeps a
`maxModifications` limit (20 by default) for its summary and suggested actions,
and it reports `modifiedTotal` and `modifiedTruncated` when that limit cuts the
list. The verifier always diffs with `maxModifications: Infinity`, so a change
past the 20th still counts against O ⊆ P. Snapshots work the same way. A
snapshot's `maxElements` (500 by default) is a display limit, reported as
`elementsTotal` and `elementsTruncated`, and the verifier's own captures pass
`maxElements: Infinity`.

## Verifying overlays

**The rule: verification instrumentation must never require a product behaviour
change. An instrumented check that cannot predict or observe a behaviour is an
instrument gap, fixed in the instrument or recorded as UNKNOWN.** Do not hide
the page, close a menu early, or reshape a layout because it makes an effect
easier to predict. If no prediction can state the effect, the instrument is
missing something.

Dropdowns, popovers and menus are the common case. An overlay over live content
turns the elements under it to `visible: false`, with
`visibilityReason: 'occluded'` and `occludedBy` naming what covers them. Which
elements it covers depends on the overlay's box, and that box does not exist
until the overlay opens. A prediction written from the pre-snapshot therefore
cannot list them.

`coveredBy` lets the prediction name the overlay instead of what it covers:

1. **Register the overlay**, so that `occludedBy` names it. Either form
   works: `data-ui-bridge-id="menu.panel"`, or registration as content with
   `data-ui-bridge-content="menu.panel"`. `occludedBy` is the registry id of
   the nearest registered element, counting the occluder itself. A sample that
   lands on the overlay's padding or on an unregistered child still names the
   overlay. When nothing in the chain is registered, `occludedBy` is a DOM
   descriptor such as `div.menu`, which never matches. An unregistered overlay
   then reads `Surprise`, never a silent pass. Registering an overlay is
   instrumentation, so it is an allowed change.
2. **Predict `coveredBy: [{ id: 'menu.*' }]`** on the action that opens the
   overlay and on the action that closes it. Keep predicting the overlay's own
   appearance as usual.

```tsx
import type { EffectSignature } from '@qontinui/ui-bridge';

// The overlay: <div data-ui-bridge-id="menu.panel" role="menu">…</div>

const openMenu: EffectSignature = {
  scope: {},
  reversibility: 'reversible',
  predicts: () => ({
    elementsAppear: [{ id: 'menu.panel' }],
    coveredBy: [{ id: 'menu.*' }],
  }),
};

const closeMenu: EffectSignature = {
  scope: {},
  reversibility: 'reversible',
  predicts: () => ({
    elementsDisappear: [{ id: 'menu.panel' }],
    coveredBy: [{ id: 'menu.*' }],
  }),
};
```

The rules `coveredBy` follows:

- It absorbs only a change to `visible`. Opening counts when the element goes
  `true → false` and its post-state reads `visibilityReason: 'occluded'` with an
  `occludedBy` that matches a criterion's `id`. Closing counts when the element
  goes `false → true` and its pre-state read the same.
- Any other change on a covered element still needs its own prediction, such as
  a `textContent` or `enabled` change.
- `clipped`, `hidden`, `off-screen` and `no-layout` are never absorbed. Nor is
  an element that a different occluder covers.
- It asserts nothing. A `coveredBy` overlay that covers nothing still reads
  `Confirmed`, as long as everything else in the prediction holds.
- Background observation follows the same rule. A covered element that a
  background tick records inside the action's window belongs to the action, so
  it does not make the cause `mixed`.
- Composed workflows merge `coveredBy` across their steps.

Every absorbed change is listed on the verification as
`occlusionAbsorbed: { elementId, by, direction }[]`, where `direction` is
`'covered'` or `'uncovered'`. A reader can see and count exactly what the
overlay covered. Use the narrowest id glob that names the overlay: a glob broad
enough to match an unrelated registered occluder, such as a toast, absorbs that
occluder's coverage as well.
