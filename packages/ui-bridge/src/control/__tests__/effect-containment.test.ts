/**
 * Tests for the D3 Effect Calculus pure containment core
 * ({@link computeVerification}). Covers every outcome in the §3.4 table plus
 * the §6.3 active-negation edge case and the mixed-cause downgrade, and the
 * concurrent-change attribution ({@link attributeConcurrentChanges}).
 */

import { describe, it, expect } from 'vitest';
import {
  scrubContentRequired,
  verdictFromState,
  trustDeveloperContent,
} from '../../core/redaction';
import { attributeConcurrentChanges, computeVerification } from '../effect-containment';
import type { ConcurrentChange, ConcurrentObservations } from '../action-window-registry';
import type { PredictedDelta, ObservedDelta, ObservabilityScope } from '../effect-types';
import type { SemanticSnapshot, ElementChange, ElementModification } from '../../ai/types';

// SemanticSnapshot fixture fields are minted the way convertElement
// (ai/semantic-snapshot.ts) mints them: through the content scrubber against
// the verdict of the element's state, which here carries no redaction stamp.
// trustDeveloperContent stays only on the developer-written predicted
// `expect:` values of effect signatures.
const NOT_REDACTED = verdictFromState({});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let snapId = 0;

/** Minimal SemanticSnapshot carrying only the fields the code reads. */
function makeSnapshot(elementIds: string[]): SemanticSnapshot {
  snapId++;
  return {
    timestamp: Date.now(),
    snapshotId: `snap-${snapId}`,
    page: { url: 'http://localhost/test', title: 't', activeModals: [] },
    elements: elementIds.map((id) => ({
      id,
      type: 'button',
      label: scrubContentRequired(id, NOT_REDACTED),
      tagName: 'button',
      actions: ['click'],
      state: {
        visible: true,
        enabled: true,
        disabled: false,
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        rect: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
        textContent: scrubContentRequired(id, NOT_REDACTED),
      },
      registered: true,
      description: scrubContentRequired(id, NOT_REDACTED),
      aliases: [],
      suggestedActions: [],
      category: 'interactive' as const,
    })),
    forms: [],
    visibilityUnmeasured: [],
    activeModals: [],
    summary: 's',
    elementCounts: {},
    elementsTotal: elementIds.length,
    elementsTruncated: false,
  };
}

function appeared(id: string, extra: Partial<ElementChange> = {}): ElementChange {
  return { elementId: id, description: id, type: 'button', ...extra };
}

function modification(id: string, property: string): ElementModification {
  return { elementId: id, description: id, property, from: 'a', to: 'b', significant: true };
}

function emptyObserved(over: Partial<ObservedDelta> = {}): ObservedDelta {
  return { appeared: [], disappeared: [], modified: [], errorsAppeared: 0, ...over };
}

const WHOLE_PAGE: ObservabilityScope = {};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('computeVerification — outcome table', () => {
  it('Confirmed: P⊆O and O⊆P (exact match)', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved({ appeared: [appeared('modal-1')] });
    const pre = makeSnapshot(['btn']); // modal not present pre

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Confirmed');
    expect(v.containment.predictedSubsetObserved).toBe(true);
    expect(v.containment.observedSubsetPredicted).toBe(true);
    expect(v.containment.activeNegation).toBe(false);
    expect(v.containment.coverage).toBe(1);
  });

  it('Surprise: P⊆O but extra unpredicted change observed', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved({ appeared: [appeared('modal-1'), appeared('toast-x')] });
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Surprise');
    expect(v.containment.predictedSubsetObserved).toBe(true);
    expect(v.containment.observedSubsetPredicted).toBe(false);
  });

  it('Failure: predicted appear, nothing observed, element absent in pre', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved();
    const pre = makeSnapshot(['btn']); // modal-1 absent pre

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Failure');
    expect(v.containment.predictedSubsetObserved).toBe(false);
    expect(v.containment.activeNegation).toBe(false);
  });

  it('Contradiction: predicted appear, element present in pre AND disappeared', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved({ disappeared: [appeared('modal-1')] });
    const pre = makeSnapshot(['btn', 'modal-1']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Contradiction');
    expect(v.containment.predictedSubsetObserved).toBe(false);
    expect(v.containment.activeNegation).toBe(true);
  });

  it('Contradiction: predicted disappear, element instead appeared', () => {
    const predicted: PredictedDelta = { elementsDisappear: [{ id: 'spinner' }] };
    const observed = emptyObserved({ appeared: [appeared('spinner')] });
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Contradiction');
    expect(v.containment.activeNegation).toBe(true);
  });

  it('§6.3 edge: predicted "modal appears" but modal already in pre + empty observed → Failure, not Contradiction', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved(); // empty delta for modal-1
    const pre = makeSnapshot(['btn', 'modal-1']); // already present pre

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Failure');
    expect(v.containment.activeNegation).toBe(false);
  });

  it('Partial: a predicted id outside scope → coverage<1 → Partial overrides', () => {
    // Predict two appears but scope only captures one of them.
    const predicted: PredictedDelta = {
      elementsAppear: [{ id: 'card-1' }, { id: 'out-of-scope' }],
    };
    // Even if both observed (would be Confirmed), coverage<1 forces Partial.
    const observed = emptyObserved({
      appeared: [appeared('card-1'), appeared('out-of-scope')],
    });
    const pre = makeSnapshot(['btn']);
    const scope: ObservabilityScope = { elementIds: ['card-1'] };

    const v = computeVerification(predicted, observed, pre, pre, scope, 'causal', 5);

    expect(v.outcome).toBe('Partial');
    expect(v.containment.coverage).toBeLessThan(1);
    expect(v.containment.coverage).toBeCloseTo(0.5);
  });

  it('mixed cause downgrades Confirmed → Surprise', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved({ appeared: [appeared('modal-1')] });
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'mixed', 5);

    expect(v.outcome).toBe('Surprise');
    expect(v.cause).toBe('mixed');
  });

  it('unknown cause downgrades Confirmed → Surprise', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved({ appeared: [appeared('modal-1')] });
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'unknown', 5);

    expect(v.outcome).toBe('Surprise');
    expect(v.cause).toBe('unknown');
    expect(v.containment.observedSubsetPredicted).toBe(true);
  });

  it('unknown cause does NOT change a Failure', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved();
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'unknown', 5);

    expect(v.outcome).toBe('Failure');
  });

  it('mixed cause does NOT upgrade a Failure', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'modal-1' }] };
    const observed = emptyObserved();
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'mixed', 5);

    expect(v.outcome).toBe('Failure');
  });

  it('Empty predicted delta → Confirmed with coverage 1', () => {
    const predicted: PredictedDelta = {};
    const observed = emptyObserved();
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Confirmed');
    expect(v.containment.coverage).toBe(1);
    expect(v.containment.predictedSubsetObserved).toBe(true);
    expect(v.containment.observedSubsetPredicted).toBe(true);
  });

  it('Empty predicted but observed has changes → Surprise (extra)', () => {
    const predicted: PredictedDelta = {};
    const observed = emptyObserved({ appeared: [appeared('surprise-el')] });
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    expect(v.outcome).toBe('Surprise');
    expect(v.containment.observedSubsetPredicted).toBe(false);
  });
});

describe('computeVerification — navigation', () => {
  it('Confirmed on string navigation match', () => {
    const predicted: PredictedDelta = { navigationTo: '/dashboard' };
    const observed = emptyObserved({ navigatedTo: '/dashboard' });
    const pre = makeSnapshot([]);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    expect(v.outcome).toBe('Confirmed');
  });

  it('Failure when navigation predicted but not observed', () => {
    const predicted: PredictedDelta = { navigationTo: '/dashboard' };
    const observed = emptyObserved();
    const pre = makeSnapshot([]);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    expect(v.outcome).toBe('Failure');
  });

  it('Confirmed on RegExp navigation match', () => {
    const predicted: PredictedDelta = { navigationTo: /^\/tasks\/\d+$/ };
    const observed = emptyObserved({ navigatedTo: '/tasks/42' });
    const pre = makeSnapshot([]);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    expect(v.outcome).toBe('Confirmed');
  });

  it('Surprise when unpredicted navigation observed', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'x' }] };
    const observed = emptyObserved({ appeared: [appeared('x')], navigatedTo: '/elsewhere' });
    const pre = makeSnapshot([]);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    expect(v.outcome).toBe('Surprise');
  });
});

describe('computeVerification — errors', () => {
  it("errorsAppear: 'none' Confirmed when no errors appeared", () => {
    const predicted: PredictedDelta = { errorsAppear: 'none' };
    const observed = emptyObserved({ errorsAppeared: 0 });
    const pre = makeSnapshot([]);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    expect(v.outcome).toBe('Confirmed');
  });

  it("errorsAppear: 'none' Failure when an error appeared", () => {
    const predicted: PredictedDelta = { errorsAppear: 'none' };
    const observed = emptyObserved({
      appeared: [appeared('err', { type: 'alert', semanticType: 'error-banner' })],
      errorsAppeared: 1,
    });
    const pre = makeSnapshot([]);

    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    // P⊄O (none-prediction violated) and no active negation → Failure.
    expect(v.outcome).toBe('Failure');
    expect(v.containment.predictedSubsetObserved).toBe(false);
  });
});

describe('computeVerification — glob id matching (reveals)', () => {
  it('Confirmed when a glob criterion matches a globbed appeared id', () => {
    const predicted: PredictedDelta = { elementsAppear: [{ id: 'session-card-*' }] };
    const observed = emptyObserved({ appeared: [appeared('session-card-7')] });
    const pre = makeSnapshot(['btn']);

    const v = computeVerification(
      predicted,
      observed,
      pre,
      pre,
      { elementIds: ['session-card-*'] },
      'causal',
      5
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.containment.coverage).toBe(1);
  });
});

// A predicted `role` is read by the one role-query rule (`requestedRole` in
// `core/aria-role`): first recognised token, ASCII case-insensitive, and a
// blank request names no role.
describe('computeVerification — role criteria use the one role rule', () => {
  function roleMatches(role: string, change: ElementChange, id?: string): boolean {
    const predicted: PredictedDelta = { elementsAppear: [{ ...(id ? { id } : {}), role }] };
    const observed = emptyObserved({ appeared: [change] });
    const pre = makeSnapshot(['btn']);
    const v = computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);
    return v.containment.predictedSubsetObserved;
  }

  it('a token-list role matches by its first recognised token', () => {
    expect(roleMatches('x-custom button', appeared('save', { type: 'button' }))).toBe(true);
  });

  it('a role is trimmed and ASCII-case-folded', () => {
    expect(roleMatches(' Button ', appeared('save', { type: 'button' }))).toBe(true);
  });

  it('a KELVIN SIGN is not folded to k, so LIN\\u212A is not link', () => {
    expect(roleMatches('LIN\u212A', appeared('docs', { type: 'link' }))).toBe(false);
    // Control: the ASCII spelling does match.
    expect(roleMatches('LINK', appeared('docs', { type: 'link' }))).toBe(true);
  });

  // The change carries a `semanticType`, so no side of the compare is blank:
  // a blank role can only match by constraining nothing.
  it.each(['', '  '])('a blank role %j constrains nothing', (role) => {
    const change = appeared('modal-1', { type: 'dialog', semanticType: 'modal' });
    expect(roleMatches(role, change, 'modal-1')).toBe(true);
  });

  // The same rule holds on the active-negation path: a blank role reads
  // exactly as no role, so `{ role: '' }` is the wildcard `{}` already is
  // and an unrelated disappearance contradicts the prediction.
  it.each(['', '  '])('on the negation path a blank role %j reads as no role', (role) => {
    const observed = emptyObserved({
      disappeared: [appeared('spinner', { type: 'status', semanticType: 'loading' })],
    });
    const pre = makeSnapshot(['btn']);
    const verify = (predicted: PredictedDelta) =>
      computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    const blank = verify({ elementsAppear: [{ role }] });
    const none = verify({ elementsAppear: [{}] });

    expect(blank.outcome).toBe(none.outcome);
    expect(blank.containment).toEqual(none.containment);
    expect(blank.containment.activeNegation).toBe(true);
  });

  // The change side is read by the same rule: a semanticType that is a role
  // token list matches the role its first recognised token names.
  it('a change semanticType token list matches by its first recognised token', () => {
    const change = appeared('dlg', { type: 'div', semanticType: 'x-custom dialog' });
    expect(roleMatches('dialog', change)).toBe(true);
  });

  // No producer emits a token list in `type` (an ElementType kind); this case
  // pins that both sides of the compare go through the same rule.
  it('a change type token list matches by its first recognised token', () => {
    expect(roleMatches('button', appeared('save', { type: 'x-custom button' }))).toBe(true);
  });

  // On O-subset-P a blank role reads as no role too: an id-less `{ role: '' }`
  // covers every appeared change exactly as `{}` does.
  it.each(['', '  '])('on O-subset-P a blank role %j reads as no role', (role) => {
    const observed = emptyObserved({
      appeared: [appeared('toast-1', { type: 'status', semanticType: 'toast' })],
    });
    const pre = makeSnapshot(['btn']);
    const verify = (predicted: PredictedDelta) =>
      computeVerification(predicted, observed, pre, pre, WHOLE_PAGE, 'causal', 5);

    const blank = verify({ elementsAppear: [{ role }] });
    const none = verify({ elementsAppear: [{}] });

    expect(blank.outcome).toBe(none.outcome);
    expect(blank.containment).toEqual(none.containment);
    expect(blank.containment.observedSubsetPredicted).toBe(true);
  });
});

describe('computeVerification — elementsModify', () => {
  it('Confirmed when predicted value modification observed on target', () => {
    const predicted: PredictedDelta = {
      elementsModify: [
        { criteria: { id: 'input-1' }, expect: { value: trustDeveloperContent('') } },
      ],
    };
    const observed = emptyObserved({ modified: [modification('input-1', 'value')] });
    const pre = makeSnapshot(['input-1']);

    const v = computeVerification(
      predicted,
      observed,
      pre,
      pre,
      { elementIds: ['input-1'] },
      'causal',
      5
    );
    expect(v.outcome).toBe('Confirmed');
  });

  it('Failure when predicted modification touches a different property', () => {
    const predicted: PredictedDelta = {
      elementsModify: [
        { criteria: { id: 'input-1' }, expect: { value: trustDeveloperContent('') } },
      ],
    };
    const observed = emptyObserved({ modified: [modification('input-1', 'focused')] });
    const pre = makeSnapshot(['input-1']);

    const v = computeVerification(
      predicted,
      observed,
      pre,
      pre,
      { elementIds: ['input-1'] },
      'causal',
      5
    );
    // predicted value-mod not satisfied (property mismatch) AND observed
    // focused-mod not predicted → P⊄O, no active negation → Failure.
    expect(v.outcome).toBe('Failure');
  });
});

describe('attributeConcurrentChanges — is a recorded concurrent change foreign?', () => {
  function obs(changes: ConcurrentChange[], overflow = false): ConcurrentObservations {
    return { saw: true, changes, overflow };
  }
  const NOTHING_OWNED = { elementIds: [], incidental: [] };
  const PRE = makeSnapshot(['menu-btn', 'existing-banner']);

  it('nothing recorded is not foreign', () => {
    expect(
      attributeConcurrentChanges(
        { saw: false, changes: [], overflow: false },
        {},
        NOTHING_OWNED,
        PRE
      )
    ).toBe(false);
  });

  it('an owned id (exact or glob) is not foreign', () => {
    const owned = { elementIds: ['drawer', 'drawer-progress-*'], incidental: [] };
    expect(
      attributeConcurrentChanges(
        obs([
          { kind: 'modified', elementId: 'drawer' },
          { kind: 'appeared', elementId: 'drawer-progress-bar', type: 'div' },
        ]),
        {},
        owned,
        PRE
      )
    ).toBe(false);
  });

  it('an incidental-criterion match is not foreign', () => {
    const owned = { elementIds: [], incidental: [{ role: 'progressbar' }] };
    expect(
      attributeConcurrentChanges(
        obs([{ kind: 'appeared', elementId: 'anon-42', type: 'progressbar' }]),
        {},
        owned,
        PRE
      )
    ).toBe(false);
  });

  // A blank predicted role reads as no role here too, so an id-less
  // `{ role: '' }` claims a concurrent change exactly as `{}` does.
  it.each(['', '  '])('a blank predicted role %j attributes as no role', (role) => {
    const changes = obs([
      { kind: 'appeared', elementId: 'toast-9', type: 'status', semanticType: 'toast' },
    ]);
    const blank = attributeConcurrentChanges(
      changes,
      { elementsAppear: [{ role }] },
      NOTHING_OWNED,
      PRE
    );
    const none = attributeConcurrentChanges(changes, { elementsAppear: [{}] }, NOTHING_OWNED, PRE);
    expect(blank).toBe(none);
    expect(blank).toBe(false);
  });

  it('a predicted element is not foreign', () => {
    const predicted: PredictedDelta = {
      elementsAppear: [{ id: 'user-menu' }],
      elementsModify: [{ criteria: { id: 'menu-btn' }, expect: {} }],
    };
    expect(
      attributeConcurrentChanges(
        obs([
          { kind: 'appeared', elementId: 'user-menu', type: 'menu' },
          { kind: 'modified', elementId: 'menu-btn' },
        ]),
        predicted,
        NOTHING_OWNED,
        PRE
      )
    ).toBe(false);
  });

  it('a change on an id the action does not own is foreign (mixed)', () => {
    const owned = { elementIds: ['drawer'], incidental: [{ id: 'spinner' }] };
    expect(
      attributeConcurrentChanges(
        obs([
          { kind: 'modified', elementId: 'drawer' },
          { kind: 'appeared', elementId: 'toast-1', type: 'div' },
        ]),
        { elementsAppear: [{ id: 'user-menu' }] },
        owned,
        PRE
      )
    ).toBe(true);
  });

  it('a change pre already reflects is dropped (the tick diffed across the window start)', () => {
    // 'existing-banner' is in pre: its "appeared" happened before the action.
    expect(
      attributeConcurrentChanges(
        obs([{ kind: 'appeared', elementId: 'existing-banner', type: 'div' }]),
        {},
        NOTHING_OWNED,
        PRE
      )
    ).toBe(false);
    // 'gone-toast' is already absent from pre: its "disappeared" did too.
    expect(
      attributeConcurrentChanges(
        obs([{ kind: 'disappeared', elementId: 'gone-toast', type: 'div' }]),
        {},
        NOTHING_OWNED,
        PRE
      )
    ).toBe(false);
    // An element that was in pre and then disappeared is NOT dropped.
    expect(
      attributeConcurrentChanges(
        obs([{ kind: 'disappeared', elementId: 'existing-banner', type: 'div' }]),
        {},
        NOTHING_OWNED,
        PRE
      )
    ).toBe(true);
  });

  it('an overflowed change list is foreign, even when every kept change is owned', () => {
    const owned = { elementIds: ['drawer'], incidental: [] };
    expect(
      attributeConcurrentChanges(
        obs([{ kind: 'modified', elementId: 'drawer' }], true),
        {},
        owned,
        PRE
      )
    ).toBe(true);
  });

  it('a non-page change naming no element is foreign', () => {
    expect(attributeConcurrentChanges(obs([{ kind: 'content' }]), {}, NOTHING_OWNED, PRE)).toBe(
      true
    );
  });

  it('a page change is owned only when the prediction carries navigationTo', () => {
    const page: ConcurrentChange[] = [{ kind: 'page' }];
    expect(attributeConcurrentChanges(obs(page), {}, NOTHING_OWNED, PRE)).toBe(true);
    expect(
      attributeConcurrentChanges(obs(page), { navigationTo: '/next' }, NOTHING_OWNED, PRE)
    ).toBe(false);
  });
});
