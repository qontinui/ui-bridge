/**
 * `PredictedDelta.coveredBy` — a declared overlay's occlusion, resolved from
 * the occlusion sweep's own verdict (plan
 * `2026-12-01-ui-bridge-verifies-an-overlay-without-the-product-hiding-the-page`,
 * Phase 3, design decision D1).
 *
 * The containment core is pure, so most cases here run synthetic snapshots
 * through the real `computeDiff` (uncapped, as the verifier calls it) and
 * `computeVerification`. The concurrent-attribution case drives a real
 * `BackgroundObserver` tick inside a real `EffectVerifier` window, so the
 * observer's enrichment and the attribution rule are exercised together.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { scrubContentRequired, verdictFromState } from '../../core/redaction';
import { computeDiff } from '../../ai/semantic-diff';
import { BackgroundObserver } from '../../ai/background-observer';
import { makeSemanticSnapshotManager } from '../../ai/__fixtures__/semantic-snapshot-manager';
import type { AIDiscoveredElement, SemanticSnapshot } from '../../ai/types';
import type { ElementState } from '../../core/types';
import { makeControlSnapshot } from '../__fixtures__/control-snapshot';
import { computeVerification } from '../effect-containment';
import { composeSignatures, type CompositionStep } from '../effect-composition';
import { EffectVerifier } from '../effect-verifier';
import { buildComponentActionPrediction } from '../effect-predict';
import { resetGlobalActionWindowRegistry } from '../action-window-registry';
import type { SignatureLookup } from '../effect-signatures';
import type { EffectSignature, ObservedDelta, PredictedDelta } from '../effect-types';

// SemanticSnapshot fixture fields are minted the way convertElement
// (ai/semantic-snapshot.ts) mints them: through the content scrubber against
// the verdict of the element's state, which here carries no redaction stamp.
const NOT_REDACTED = verdictFromState({});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

interface Spec {
  id: string;
  state?: Partial<ElementState>;
}

let snapSeq = 0;

function element({ id, state }: Spec): AIDiscoveredElement {
  return {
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
      ...state,
    },
    registered: true,
    description: scrubContentRequired(id, NOT_REDACTED),
    aliases: [],
    suggestedActions: [],
    category: 'interactive',
  };
}

function snapshot(specs: Spec[]): SemanticSnapshot {
  snapSeq++;
  return {
    timestamp: 0,
    snapshotId: `cov-${snapSeq}`,
    page: { url: 'http://localhost/page', title: 't', activeModals: [] },
    elements: specs.map(element),
    elementsTotal: specs.length,
    elementsTruncated: false,
    forms: [],
    visibilityUnmeasured: [],
    activeModals: [],
    summary: 's',
    elementCounts: {},
  };
}

const COUNT = 30;
const PAGE_IDS = Array.from({ length: COUNT }, (_, i) => `page.item-${i}`);
const OVERLAY = 'menu.panel';

/** The page with the overlay closed: every page element visible. */
function closedPage(): Spec[] {
  return PAGE_IDS.map((id) => ({ id }));
}

/** The page with the overlay open and covering every page element. */
function openPage(occluderOf: (id: string) => Partial<ElementState> = () => ({})): Spec[] {
  return [
    ...PAGE_IDS.map((id) => ({
      id,
      state: {
        visible: false,
        visibilityReason: 'occluded' as const,
        occludedBy: OVERLAY,
        occludedPct: 100,
        ...occluderOf(id),
      },
    })),
    { id: OVERLAY },
  ];
}

/** The observed delta exactly as the verifier builds it (uncapped diff). */
function observe(pre: SemanticSnapshot, post: SemanticSnapshot): ObservedDelta {
  const diff = computeDiff(pre, post, { maxModifications: Infinity });
  return {
    appeared: diff.changes.appeared,
    disappeared: diff.changes.disappeared,
    modified: diff.changes.modified,
    errorsAppeared: 0,
  };
}

function verify(predicted: PredictedDelta, pre: SemanticSnapshot, post: SemanticSnapshot) {
  return computeVerification(predicted, observe(pre, post), pre, post, {}, 'causal', 1);
}

const OPEN: PredictedDelta = { elementsAppear: [{ id: OVERLAY }], coveredBy: [{ id: 'menu.*' }] };

// ---------------------------------------------------------------------------
// Containment (O ⊆ P) under D1's two rules
// ---------------------------------------------------------------------------

describe('coveredBy — containment', () => {
  it('a dropdown covering 30 registered elements reads Confirmed and lists 30 absorptions', () => {
    const pre = snapshot(closedPage());
    const post = snapshot(openPage());

    const v = verify(OPEN, pre, post);

    expect(v.observed.modified).toHaveLength(COUNT);
    expect(v.outcome).toBe('Confirmed');
    expect(v.containment.observedSubsetPredicted).toBe(true);
    expect(v.occlusionAbsorbed).toHaveLength(COUNT);
    expect(v.occlusionAbsorbed).toEqual(
      PAGE_IDS.map((elementId) => ({ elementId, by: OVERLAY, direction: 'covered' }))
    );
  });

  it('the same without coveredBy reads Surprise and reports no absorption list', () => {
    const pre = snapshot(closedPage());
    const post = snapshot(openPage());

    const v = verify({ elementsAppear: [{ id: OVERLAY }] }, pre, post);

    expect(v.outcome).toBe('Surprise');
    expect(v.containment.observedSubsetPredicted).toBe(false);
    expect(v.occlusionAbsorbed).toBeUndefined();
  });

  it('an exact-id criterion absorbs as the glob does', () => {
    const v = verify(
      { elementsAppear: [{ id: OVERLAY }], coveredBy: [{ id: OVERLAY }] },
      snapshot(closedPage()),
      snapshot(openPage())
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.occlusionAbsorbed).toHaveLength(COUNT);
  });

  it('an occludedBy that is a DOM descriptor or another registered id is NOT absorbed', () => {
    const pre = snapshot(closedPage());
    const post = snapshot(
      openPage((id) =>
        id === 'page.item-3'
          ? { occludedBy: 'div.menu' } // unregistered overlay: a DOM descriptor
          : id === 'page.item-7'
            ? { occludedBy: 'shell.header' } // a different registered occluder
            : {}
      )
    );

    const v = verify(OPEN, pre, post);

    expect(v.outcome).toBe('Surprise');
    expect(v.occlusionAbsorbed).toHaveLength(COUNT - 2);
    const absorbedIds = v.occlusionAbsorbed?.map((a) => a.elementId);
    expect(absorbedIds).not.toContain('page.item-3');
    expect(absorbedIds).not.toContain('page.item-7');
  });

  it('a textContent change on a covered element is NOT absorbed', () => {
    const pre = snapshot(closedPage());
    const post = snapshot(
      openPage((id) =>
        id === 'page.item-5'
          ? { textContent: scrubContentRequired('changed underneath', NOT_REDACTED) }
          : {}
      )
    );

    const v = verify(OPEN, pre, post);

    expect(v.outcome).toBe('Surprise');
    // The element's `visible` change is still absorbed; its text change is not.
    expect(v.occlusionAbsorbed).toHaveLength(COUNT);
    expect(
      v.observed.modified.some((m) => m.elementId === 'page.item-5' && m.property === 'textContent')
    ).toBe(true);
  });

  it('a boolean true→false on another property of a covered element is NOT absorbed', () => {
    // `checked` flips the same way `visible` does; only `visible` may be absorbed.
    const pre = snapshot(
      PAGE_IDS.map((id) => ({ id, state: id === 'page.item-9' ? { checked: true } : {} }))
    );
    const post = snapshot(openPage((id) => (id === 'page.item-9' ? { checked: false } : {})));

    const v = verify(OPEN, pre, post);

    expect(v.outcome).toBe('Surprise');
    expect(v.occlusionAbsorbed).toHaveLength(COUNT);
  });

  it('closing the overlay absorbs false→true from the PRE attribution', () => {
    const pre = snapshot(openPage());
    const post = snapshot(closedPage());

    const v = verify(
      { elementsDisappear: [{ id: OVERLAY }], coveredBy: [{ id: 'menu.*' }] },
      pre,
      post
    );

    expect(v.outcome).toBe('Confirmed');
    expect(v.occlusionAbsorbed).toEqual(
      PAGE_IDS.map((elementId) => ({ elementId, by: OVERLAY, direction: 'uncovered' }))
    );
  });

  it('false→true is NOT absorbed from the POST attribution', () => {
    // Pre reads hidden (not occluded); post — irrelevantly — names the overlay
    // as a partial occluder. D1 reads the PRE side for an uncover.
    const pre = snapshot(
      PAGE_IDS.map((id) => ({ id, state: { visible: false, visibilityReason: 'hidden' as const } }))
    );
    const post = snapshot(
      PAGE_IDS.map((id) => ({ id, state: { occludedBy: OVERLAY, occludedPct: 20 } }))
    );

    const v = verify({ coveredBy: [{ id: 'menu.*' }] }, pre, post);

    expect(v.outcome).toBe('Surprise');
    expect(v.occlusionAbsorbed).toEqual([]);
  });

  it('clipped is never absorbed, even naming the overlay', () => {
    const pre = snapshot(closedPage());
    const post = snapshot(openPage(() => ({ visibilityReason: 'clipped', clippedPct: 100 })));

    const v = verify(OPEN, pre, post);

    expect(v.outcome).toBe('Surprise');
    expect(v.occlusionAbsorbed).toEqual([]);
  });

  it('coveredBy asserts nothing: an overlay that covers nothing still reads Confirmed', () => {
    const pre = snapshot(closedPage());
    const post = snapshot([...closedPage(), { id: OVERLAY }]);

    const v = verify(OPEN, pre, post);

    expect(v.outcome).toBe('Confirmed');
    expect(v.containment.predictedSubsetObserved).toBe(true);
    expect(v.occlusionAbsorbed).toEqual([]);
  });

  it('a change an explicit elementsModify prediction covers is predicted, not absorbed', () => {
    const v = verify(
      {
        ...OPEN,
        elementsModify: [{ criteria: { id: 'page.item-0' }, expect: { visible: false } }],
      },
      snapshot(closedPage()),
      snapshot(openPage())
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.occlusionAbsorbed?.map((a) => a.elementId)).not.toContain('page.item-0');
    expect(v.occlusionAbsorbed).toHaveLength(COUNT - 1);
  });
});

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

describe('coveredBy — workflow composition', () => {
  it('two composed steps, one with coveredBy, read Confirmed on a covered post-snapshot', () => {
    const sig = (predicted: PredictedDelta): EffectSignature => ({
      predicts: () => predicted,
      scope: {},
      reversibility: 'reversible',
    });
    const lookup: SignatureLookup = {
      resolve: (action) =>
        action === 'focus-search'
          ? sig({
              elementsModify: [{ criteria: { id: 'page.item-0' }, expect: { focused: true } }],
            })
          : action === 'open-menu'
            ? sig(OPEN)
            : undefined,
      // This fixture has no component actions, so the Phase 5 arm honestly
      // answers `undefined`.
      resolveComponentSignature: () => undefined,
    };
    const steps: CompositionStep[] = [{ action: 'focus-search' }, { action: 'open-menu' }];
    const pre = snapshot(closedPage());
    const post = snapshot(openPage((id) => (id === 'page.item-0' ? { focused: true } : {})));

    const composed = composeSignatures(steps, pre, lookup);
    expect(composed.predicted.coveredBy).toEqual([{ id: 'menu.*' }]);

    const v = computeVerification(
      composed.predicted,
      observe(pre, post),
      pre,
      post,
      composed.scope,
      'causal',
      1
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.occlusionAbsorbed).toHaveLength(COUNT);
  });
});

// ---------------------------------------------------------------------------
// The predict route
// ---------------------------------------------------------------------------

describe('coveredBy — the predict route', () => {
  it('serves coveredBy exactly as the signature predicts it', () => {
    const declared: EffectSignature = {
      predicts: () => OPEN,
      scope: {},
      reversibility: 'reversible',
    };
    const answer = buildComponentActionPrediction({
      componentId: 'menu',
      actionId: 'open',
      arms: { signature: declared, declared },
      pre: snapshot(closedPage()),
    });
    expect(answer.status).toBe('predicted');
    expect(answer.predicted?.coveredBy).toEqual([{ id: 'menu.*' }]);
    expect(JSON.parse(JSON.stringify(answer)).predicted.coveredBy).toEqual([{ id: 'menu.*' }]);
  });
});

// ---------------------------------------------------------------------------
// Concurrent attribution — a background tick inside the action's window
// ---------------------------------------------------------------------------

describe('coveredBy — concurrent attribution', () => {
  let next: SemanticSnapshot;
  let observer: BackgroundObserver;
  let captured: number;

  beforeEach(async () => {
    resetGlobalActionWindowRegistry();
    captured = 0;
    observer = new BackgroundObserver(
      {
        snapshotManager: makeSemanticSnapshotManager(() => next),
        createControlSnapshot: () => makeControlSnapshot(),
        onCapture: async () => {
          captured += 1;
        },
      },
      // Every tick is driven by hand.
      { minCaptureIntervalMs: 1_000_000_000, maxCaptureIntervalMs: 1_000_000_000 }
    );
    next = snapshot(closedPage());
    observer.start();
    await vi.waitFor(() => expect(captured).toBe(1));
  });

  afterEach(() => {
    observer.stop();
    resetGlobalActionWindowRegistry();
  });

  /**
   * Verify an action whose execution opens the overlay, with a background
   * tick landing INSIDE the window that sees all 30 elements become covered.
   */
  async function runOpen(predicted: PredictedDelta) {
    const pre = snapshot(closedPage());
    const post = snapshot(openPage());
    const captures = [pre, post];
    const verifier = new EffectVerifier({
      captureSnapshot: async () => captures.shift() as SemanticSnapshot,
      settle: async () => {},
    });
    const signature: EffectSignature = {
      predicts: () => predicted,
      scope: {},
      reversibility: 'reversible',
      settleMs: 0,
    };
    return verifier.verifyAction({ action: 'open-menu' }, signature, async () => {
      next = post;
      // Element access reaches the private tick without widening the observer's type.
      await observer['tick']();
      return 'opened';
    });
  }

  it('30 covered-element visible concurrent changes read causal with coveredBy', async () => {
    const { verification } = await runOpen(OPEN);
    expect(verification.cause).toBe('causal');
    expect(verification.outcome).toBe('Confirmed');
    expect(verification.occlusionAbsorbed).toHaveLength(COUNT);
  });

  it('the same window reads mixed without coveredBy', async () => {
    const { verification } = await runOpen({ elementsAppear: [{ id: OVERLAY }] });
    expect(verification.cause).toBe('mixed');
    expect(verification.outcome).toBe('Surprise');
  });
});
