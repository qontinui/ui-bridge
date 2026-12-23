/**
 * `PredictedDelta.mayChange` — a permission, never an assertion (plan
 * `2026-12-04-ui-bridge-effect-prediction-may-change-and-scoped-semantic-snapshot`,
 * D1-D4, qontinui/ui-bridge#372 cause 2).
 *
 * Pure: drives {@link computeVerification} and
 * {@link attributeConcurrentChanges} with hand-built snapshots and deltas.
 */

import { describe, it, expect } from 'vitest';
import {
  scrubContentRequired,
  verdictFromState,
  trustDeveloperContent,
} from '../../core/redaction';
import { attributeConcurrentChanges, computeVerification } from '../effect-containment';
import {
  assertComponentActionEffectConsistency,
  assertSignatureEffectConsistency,
} from '../effect-authoring';
import type { ConcurrentChange, ConcurrentObservations } from '../action-window-registry';
import type {
  EffectSignature,
  ObservabilityScope,
  ObservedDelta,
  PredictedDelta,
} from '../effect-types';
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

/** A snapshot whose elements carry the given `type` (default `div`). */
function makeSnapshot(elements: (string | { id: string; type: string })[]): SemanticSnapshot {
  snapId++;
  const list = elements.map((e) => (typeof e === 'string' ? { id: e, type: 'div' } : e));
  return {
    timestamp: Date.now(),
    snapshotId: `snap-may-${snapId}`,
    page: { url: 'http://localhost/a', title: 't', activeModals: [] },
    elements: list.map(({ id, type }) => ({
      id,
      type,
      label: scrubContentRequired(id, NOT_REDACTED),
      tagName: 'div',
      actions: [],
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
    elementsTotal: list.length,
    elementsTruncated: false,
  };
}

function change(id: string, extra: Partial<ElementChange> = {}): ElementChange {
  return { elementId: id, description: id, type: 'div', ...extra };
}

function modification(id: string, property: string): ElementModification {
  return { elementId: id, description: id, property, from: 'a', to: 'b', significant: true };
}

function observed(over: Partial<ObservedDelta> = {}): ObservedDelta {
  return { appeared: [], disappeared: [], modified: [], errorsAppeared: 0, ...over };
}

const WHOLE_PAGE: ObservabilityScope = {};

function verify(
  predicted: PredictedDelta,
  obs: ObservedDelta,
  pre: SemanticSnapshot,
  post: SemanticSnapshot,
  scope: ObservabilityScope = WHOLE_PAGE
) {
  return computeVerification(predicted, obs, pre, post, scope, 'causal', 0);
}

// ---------------------------------------------------------------------------
// Must fail on eac92178
// ---------------------------------------------------------------------------

describe('mayChange absorbs permitted changes from O ⊆ P', () => {
  it('M1: a navigate whose page content changes is Confirmed, every content change listed in order', () => {
    const pre = makeSnapshot(['page.body']);
    const post = makeSnapshot(['page.body', 'page.banner']);
    const mod = modification('page.body', 'textContent');
    const app = change('page.banner');
    const v = verify(
      { navigationTo: '/b', mayChange: [{ criteria: { id: 'page.*' } }] },
      observed({ navigatedTo: '/b', modified: [mod], appeared: [app] }),
      pre,
      post
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.mayChangeAbsorbed).toEqual([
      { elementId: 'page.banner', kind: 'appear', entry: 0 },
      { elementId: 'page.body', kind: 'modify', property: 'textContent', entry: 0 },
    ]);
  });

  it('M2: properties narrows a modify permission', () => {
    const snap = makeSnapshot(['x']);
    const predicted: PredictedDelta = {
      mayChange: [{ criteria: { id: 'x' }, properties: ['textContent'] }],
    };
    expect(
      verify(predicted, observed({ modified: [modification('x', 'textContent')] }), snap, snap)
        .outcome
    ).toBe('Confirmed');
    const refused = verify(
      predicted,
      observed({ modified: [modification('x', 'visible')] }),
      snap,
      snap
    );
    expect(refused.outcome).toBe('Surprise');
    expect(refused.mayChangeAbsorbed).toEqual([]);
  });

  it('M3: kinds narrows which kinds of change are permitted', () => {
    const pre = makeSnapshot(['x']);
    const predicted: PredictedDelta = { mayChange: [{ criteria: { id: 'x' }, kinds: ['modify'] }] };
    expect(
      verify(predicted, observed({ modified: [modification('x', 'value')] }), pre, pre).outcome
    ).toBe('Confirmed');
    expect(
      verify(predicted, observed({ disappeared: [change('x')] }), pre, makeSnapshot([])).outcome
    ).toBe('Surprise');
  });

  it("M4: a modification is matched against the element's role, read from the post-snapshot", () => {
    const predicted: PredictedDelta = { mayChange: [{ criteria: { role: 'heading' } }] };
    const heading = makeSnapshot([{ id: 'title', type: 'heading' }]);
    expect(
      verify(
        predicted,
        observed({ modified: [modification('title', 'textContent')] }),
        heading,
        heading
      ).outcome
    ).toBe('Confirmed');
    const button = makeSnapshot([{ id: 'title', type: 'button' }]);
    expect(
      verify(
        predicted,
        observed({ modified: [modification('title', 'textContent')] }),
        button,
        button
      ).outcome
    ).toBe('Surprise');
  });

  it('M10: an error-like appear is never absorbed, even by an any-element entry', () => {
    const pre = makeSnapshot([]);
    const post = makeSnapshot([{ id: 'err', type: 'alert' }]);
    const v = verify(
      { mayChange: [{ criteria: {} }], errorsAppear: { severityAtMost: 'error' } },
      observed({ appeared: [change('err', { type: 'alert' })], errorsAppeared: 1 }),
      pre,
      post
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.mayChangeAbsorbed).toEqual([]);
  });
});

describe('mayChange is owned for concurrent attribution (D3)', () => {
  const NOTHING_OWNED = { elementIds: [], incidental: [] };
  const PRE = makeSnapshot(['page.body']);
  const obs = (changes: ConcurrentChange[]): ConcurrentObservations => ({
    saw: true,
    changes,
    overflow: false,
  });

  it('A1: a recorded modification of a permitted element is not foreign', () => {
    expect(
      attributeConcurrentChanges(
        obs([{ kind: 'modified', elementId: 'page.body', property: 'textContent' }]),
        { mayChange: [{ criteria: { id: 'page.*' } }] },
        NOTHING_OWNED,
        PRE
      )
    ).toBe(false);
  });

  it("A1b: a recorded 'content' change maps to a textContent modify", () => {
    const content = obs([{ kind: 'content', elementId: 'page.body' }]);
    expect(
      attributeConcurrentChanges(
        content,
        { mayChange: [{ criteria: { id: 'page.*' } }] },
        NOTHING_OWNED,
        PRE
      )
    ).toBe(false);
    expect(
      attributeConcurrentChanges(
        content,
        { mayChange: [{ criteria: { id: 'page.*' }, properties: ['visible'] }] },
        NOTHING_OWNED,
        PRE
      )
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Non-regression pins (pass before and after)
// ---------------------------------------------------------------------------

describe('mayChange never asserts, and never absorbs navigation or errors', () => {
  it('M5: mayChange never satisfies P ⊆ O', () => {
    const snap = makeSnapshot([]);
    expect(
      verify(
        { elementsAppear: [{ id: 'a' }], mayChange: [{ criteria: {} }] },
        observed(),
        snap,
        snap
      ).outcome
    ).toBe('Failure');
  });

  it('M6: an appeared error is never absorbed', () => {
    const pre = makeSnapshot([]);
    const post = makeSnapshot([{ id: 'err', type: 'alert' }]);
    const v = verify(
      { mayChange: [{ criteria: {} }] },
      observed({ appeared: [change('err', { type: 'alert' })], errorsAppeared: 1 }),
      pre,
      post
    );
    expect(v.outcome).toBe('Surprise');
    expect(v.mayChangeAbsorbed ?? []).toEqual([]);
  });

  it('M7: a navigation is never absorbed', () => {
    const snap = makeSnapshot([]);
    expect(
      verify({ mayChange: [{ criteria: {} }] }, observed({ navigatedTo: '/elsewhere' }), snap, snap)
        .outcome
    ).toBe('Surprise');
  });

  it('M8: an explicitly asserted change is predicted, not absorbed', () => {
    const pre = makeSnapshot([]);
    const post = makeSnapshot(['a', 'b']);
    const v = verify(
      { elementsAppear: [{ id: 'a' }], mayChange: [{ criteria: {} }] },
      observed({ appeared: [change('a'), change('b')] }),
      pre,
      post
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.mayChangeAbsorbed?.map((a) => a.elementId) ?? []).toEqual(['b']);
  });

  it('M9: a malformed entry absorbs nothing, and the authoring lint names it', () => {
    const snap = makeSnapshot(['x']);
    const predicted: PredictedDelta = {
      mayChange: [
        { criteria: { id: 'x' }, kinds: [] },
        { criteria: { id: 'x' }, properties: [] },
        { criteria: { id: 'x' }, kinds: ['appear'], properties: ['value'] },
      ],
    };
    const v = verify(predicted, observed({ modified: [modification('x', 'value')] }), snap, snap);
    expect(v.outcome).toBe('Surprise');
    expect(v.mayChangeAbsorbed ?? []).toEqual([]);

    const sig: EffectSignature = {
      predicts: () => predicted,
      scope: {},
      reversibility: 'reversible',
    };
    const params = { action: 'click' };
    const transition = assertSignatureEffectConsistency('write', sig, params, snap);
    expect(transition).toHaveLength(3);
    expect(transition[0]).toMatch(/mayChange\[0\].*kinds is empty/);
    expect(transition[1]).toMatch(/mayChange\[1\].*properties is empty/);
    expect(transition[2]).toMatch(/mayChange\[2\].*excludes 'modify'/);
    expect(
      assertComponentActionEffectConsistency(undefined, sig, params, snap, 'c', 'a')
    ).toHaveLength(3);
  });

  it('a read-effect signature may declare mayChange without predicting a mutation', () => {
    const sig: EffectSignature = {
      predicts: () => ({ mayChange: [{ criteria: {} }] }),
      scope: {},
      reversibility: 'idempotent',
    };
    expect(
      assertSignatureEffectConsistency('read', sig, { action: 'x' }, makeSnapshot([]))
    ).toEqual([]);
  });

  it('no mayChange on the prediction: no mayChangeAbsorbed key', () => {
    const snap = makeSnapshot([]);
    expect('mayChangeAbsorbed' in verify({}, observed(), snap, snap)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Pre-PR review follow-ups: errors stay errors; keys and lint stay honest
// ---------------------------------------------------------------------------

describe('errors are never permitted or scoped away (review A1/A2)', () => {
  const NOTHING_OWNED = { elementIds: [], incidental: [] };

  it('a transient error toast recorded during a navigate stays foreign', () => {
    expect(
      attributeConcurrentChanges(
        {
          saw: true,
          changes: [{ kind: 'appeared', elementId: 'toast.err', type: 'alert' }],
          overflow: false,
        },
        { navigationTo: '/orders', mayChange: [{ criteria: {} }] },
        NOTHING_OWNED,
        makeSnapshot([])
      )
    ).toBe(true);
  });

  it('a recorded error toast outside a scope stays foreign', () => {
    expect(
      attributeConcurrentChanges(
        {
          saw: true,
          changes: [
            { kind: 'appeared', elementId: 'toast.err', type: 'div', semanticType: 'error' },
          ],
          overflow: false,
        },
        {},
        NOTHING_OWNED,
        makeSnapshot([]),
        { elementIds: ['form.*'] }
      )
    ).toBe(true);
  });

  it('a modification of an already-mounted alert region is never absorbed', () => {
    const snap = makeSnapshot([{ id: 'live.alert', type: 'alert' }]);
    const v = verify(
      { navigationTo: '/orders', mayChange: [{ criteria: {} }] },
      observed({ navigatedTo: '/orders', modified: [modification('live.alert', 'textContent')] }),
      snap,
      snap
    );
    expect(v.outcome).toBe('Surprise');
    expect(v.mayChangeAbsorbed).toEqual([]);
  });

  it('a modification of an alert region outside the scope is not dropped', () => {
    const snap = makeSnapshot([{ id: 'live.alert', type: 'alert' }, 'form.email']);
    const v = verify(
      {
        elementsModify: [
          { criteria: { id: 'form.email' }, expect: { value: trustDeveloperContent('x') } },
        ],
      },
      observed({
        modified: [modification('form.email', 'value'), modification('live.alert', 'textContent')],
      }),
      snap,
      snap,
      { elementIds: ['form.*'] }
    );
    expect(v.outcome).toBe('Surprise');
    expect(v.outOfScope?.modified).toEqual([]);
  });
});

describe('clearing an error may be permitted (re-review A1/A2)', () => {
  const NOTHING_OWNED = { elementIds: [], incidental: [] };

  it('a recorded error toast DISAPPEARING during a navigate is owned, as containment absorbs it', () => {
    expect(
      attributeConcurrentChanges(
        {
          saw: true,
          changes: [{ kind: 'disappeared', elementId: 'toast.err', type: 'alert' }],
          overflow: false,
        },
        { navigationTo: '/orders', mayChange: [{ criteria: {} }] },
        NOTHING_OWNED,
        makeSnapshot([{ id: 'toast.err', type: 'alert' }])
      )
    ).toBe(false);
  });

  it('hiding or emptying a mounted error banner is absorbed; showing it is not', () => {
    const snap = makeSnapshot([{ id: 'banner', type: 'alert' }]);
    const predicted: PredictedDelta = { mayChange: [{ criteria: {} }] };
    const mod = (property: string, from: string, to: string): ElementModification => ({
      elementId: 'banner',
      description: 'banner',
      property,
      from,
      to,
      significant: true,
    });
    expect(
      verify(predicted, observed({ modified: [mod('visible', 'true', 'false')] }), snap, snap)
        .outcome
    ).toBe('Confirmed');
    expect(
      verify(predicted, observed({ modified: [mod('textContent', 'Failed', '')] }), snap, snap)
        .outcome
    ).toBe('Confirmed');
    expect(
      verify(predicted, observed({ modified: [mod('visible', 'false', 'true')] }), snap, snap)
        .outcome
    ).toBe('Surprise');
    expect(
      verify(predicted, observed({ modified: [mod('textContent', '', 'Failed')] }), snap, snap)
        .outcome
    ).toBe('Surprise');
    // The diff reports emptied text as the string 'undefined' (formatValue).
    expect(
      verify(
        predicted,
        observed({ modified: [mod('textContent', 'Failed', 'undefined')] }),
        snap,
        snap
      ).outcome
    ).toBe('Confirmed');
    expect(
      verify(
        predicted,
        observed({ modified: [mod('textContent', 'undefined', 'Failed')] }),
        snap,
        snap
      ).outcome
    ).toBe('Surprise');
    // Scope: hiding an out-of-scope banner is dropped; showing it is not.
    const scoped = (m: ElementModification) =>
      verify({}, observed({ modified: [m] }), snap, snap, { elementIds: ['form.*'] }).outcome;
    expect(scoped(mod('visible', 'true', 'false'))).toBe('Confirmed');
    expect(scoped(mod('visible', 'false', 'true'))).toBe('Surprise');
  });
});

describe('mayChange keys and the lint (review A3/A4)', () => {
  it('entries differing only in nested attributes are not deduped as equal', async () => {
    const { mayChangeKey } = await import('../effect-containment');
    expect(mayChangeKey({ criteria: { attributes: { a: '1' } } })).not.toBe(
      mayChangeKey({ criteria: { attributes: { b: '2' } } })
    );
    expect(mayChangeKey({ criteria: { id: 'x', role: 'heading' } })).toBe(
      mayChangeKey({ criteria: { role: 'heading', id: 'x' } })
    );
  });

  it('a throwing predictor is reported by the lint, not thrown out of it', () => {
    const sig: EffectSignature = {
      predicts: () => {
        throw new Error('boom');
      },
      scope: {},
      reversibility: 'reversible',
    };
    const messages = assertSignatureEffectConsistency(
      'destructive',
      sig,
      { action: 'delete' },
      makeSnapshot([])
    );
    expect(messages.some((m) => m.includes('predicts threw (boom)'))).toBe(true);
    expect(messages).toContain("destructive transition must declare reversibility: 'one-way'");
  });
});
