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
| `Partial` | Part of what the check had to read could not be observed: a predicted element outside the captured scope, or an [unmeasured visibility](#unmeasured-visibility). |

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
`stateDeactivates`, `coveredBy` and `mayChange`. An omitted field predicts "no
change of that kind". Element criteria match by id, either exact or a glob such
as `menu.*`. `coveredBy` and `mayChange` are permissions rather than
predictions: they let a change through without asserting that it happens (see
[Verifying overlays](#verifying-overlays) and
[Permitting changes](#permitting-changes-maychange)).

## The check sees every change

The diff behind the check is uncapped. `computeDiff` keeps a
`maxModifications` limit (20 by default) on each of `changes.appeared`,
`changes.disappeared` and `changes.modified`, and it reports `appearedTotal` /
`appearedTruncated`, `disappearedTotal` / `disappearedTruncated` and
`modifiedTotal` / `modifiedTruncated` when that limit cuts a list. The verifier always diffs with `maxModifications: Infinity`, so a change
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
- `clipped`, `hidden`, `off-screen`, `no-layout` and `unmeasured` are never
  absorbed. Nor is an element that a different occluder covers. (`unmeasured`
  means no measurement reached the element, so whether it is visible is
  UNKNOWN; it never means "not rendered".) See
  [Unmeasured visibility](#unmeasured-visibility).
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

## Unmeasured visibility

A `visible` change with a side whose `visibilityReason` is `'unmeasured'` may or
may not have happened. The verifier neither credits it to a prediction nor calls
it a surprise. It lists the change in `unobservable: { elementId, property, side }[]`,
where `side` is `'pre'`, `'post'` or `'both'`. An element that reads not visible
on both sides, with a side unmeasured, may have been shown or hidden although the
diff shows nothing, so it is listed too. One measured on neither side is listed
only when a prediction names it.

The measured side still counts. An element measured hidden after the action was
not shown, so a prediction that it would be reads `Failure`.

The change lowers `coverage`, so the cycle reads `Partial`, when it is the only
evidence for a predicted fact, or when nothing predicts it and the check would
have had to judge it. A change that `mayChange` permits or that lies out of
scope is listed and changes nothing else.

`Partial` wins over the other outcomes, as it does for any missing coverage. A
cycle that also has a measured surprise or a measured failure reads `Partial`;
`containment.observedSubsetPredicted` and
`containment.predictedSubsetObserved` are `false` there and say so.

## Permitting changes: `mayChange`

Some actions change things a signature cannot know in advance. A navigate
replaces the page with whatever the target route renders, and a filter may or
may not empty a list. `mayChange` lets a prediction say "this region may
change" without asserting that it does:

```ts
import type { EffectSignature } from '@qontinui/ui-bridge';

const openOrders: EffectSignature = {
  scope: {},
  reversibility: 'reversible',
  predicts: () => ({
    navigationTo: '/orders',
    errorsAppear: 'none',
    elementsAppear: [{ id: 'orders.table' }],
    mayChange: [{ criteria: { id: 'page.*' } }],
  }),
};
```

Each entry names elements with the usual `criteria` (id exact or glob, `role`,
`text`, `textContains`, `ariaLabel`) and can narrow what it permits:

- `kinds` limits the kinds of change: `'appear'`, `'disappear'`, `'modify'`.
  Omitted means all three.
- `properties` limits which properties a `modify` may touch: `'visible'`,
  `'enabled'`, `'focused'`, `'checked'`, `'value'`, `'textContent'`. Omitted
  means any tracked property.

So `{ criteria: { id: 'page.*' }, properties: ['textContent'] }` lets the page's
text change but still reads `Surprise` if a `page.*` element vanishes.

The rules `mayChange` follows:

- It is a permission only. It never satisfies P ⊆ O, and a permitted region
  that does not change is fine. Active negation does not read it. Coverage reads
  it only to leave out a permitted change that was not measured.
- It never absorbs a navigation. `navigationTo` governs that.
- It never absorbs an error. An appeared error element (an `alert`, or a
  semantic type containing `error`) is governed by `errorsAppear` alone, even
  under `mayChange: [{ criteria: {} }]`. So is an error element that was
  already on the page being shown or given text, such as an alert region whose
  text fills in, and so is an error toast a background tick records appearing
  inside the window. Clearing an error (hiding it, emptying it, removing it)
  may be permitted. A background tick records a text or property change
  without the element's type, so an error that fills in a mounted alert region
  and clears again inside the window is not caught; one that persists is.
- A change an explicit prediction already covers counts as predicted, not
  absorbed.
- A `modify` is matched against the modified element's post-snapshot type, so
  a `role` constraint is honoured.
- `criteria: {}` is allowed and means "any element may change".
- An entry with `kinds: []` or `properties: []`, or with `properties` beside
  `kinds` that exclude `'modify'`, permits nothing. The authoring lint
  (`assertSignatureEffectConsistency`, `assertComponentActionEffectConsistency`)
  names it.
- Background observation follows the same rule. A change a background tick
  records inside the action's window belongs to the action when an entry
  permits it. A recorded `content` change counts as a `textContent` modify. A
  recorded `modified` or `content` change carries no element type, so an entry
  that constrains `role` never owns one, and the cause reads `mixed`.
- Composed workflows merge `mayChange` across their steps.

Every absorbed change is listed on the verification as
`mayChangeAbsorbed: { elementId, kind, property?, entry }[]`, in observation
order (appeared, then disappeared, then modified). `entry` is the index of the
first matching entry.

The built-in `navigate` signature predicts
`{ navigationTo: url, mayChange: [{ criteria: {} }] }`. A navigate to the right
route with no error reads `Confirmed`, and every content change is listed in
`mayChangeAbsorbed`. A wrong route reads `Failure`, and an appeared error reads
`Surprise`. To check a navigate more strictly, for example that the shell
header must not change, declare your own signature with narrower `mayChange`
entries. Because a composed workflow merges this entry too, a workflow that
contains a built-in `navigate` step absorbs every element change across the
run. Its check reduces to P ⊆ O plus navigation plus errors.

## Scope

A signature's `scope.elementIds` (ids or globs) names the part of the page it
answers for. Capture is always whole-page: the prediction reads page-wide
pre-state, and errors are page-wide facts. Scope is applied where the verdict
is computed:

- When `elementIds` is empty or omitted, every observed change counts.
- Otherwise O ⊆ P ignores an observed element change only when its id matches
  no scope id or glob and no prediction covers it. Scope never hides a change
  that something predicts or permits, so an id-less criterion such as
  `{ role: 'status', textContains: 'saved' }` still matches outside the scope.
- Navigation and errors are page-level and are never narrowed. An error
  element (an `alert`, or a semantic type containing `error`) outside the
  scope still counts when it appears, is shown or is given text.
- P ⊆ O, active negation, `coveredBy` and `mayChange` read the full observation.
- Background observation follows the same rule. A recorded element change
  outside the scope that nothing predicts does not make the cause `mixed`,
  unless it is an error.

Each change O ⊆ P ignored is listed on the verification as
`outOfScope: { appeared, disappeared, modified }`. The field is present
whenever the scope names `elementIds`, and absent for a whole-page scope.
`observed` stays the full observation.

The built-in element signatures (`click` with `reveals`, `type`, `select`,
`focus`, `fill`, `wait` with a `state`) are scoped to the ids they predict. So
`focus` on `b` reads `Confirmed` even though the previously focused `a` lost
focus, and `a`'s change is listed in `outOfScope`.

Workflow composition is the exception. Its composed scope is the union of the
signature-bearing steps' scopes. A `custom` step or a step with no signature
contributes no scope but can change anything, so the composition check keeps
whole-page O ⊆ P. `computeVerification` takes this as an option,
`{ narrowToScope: false }`, and with it no `outOfScope` is reported.
