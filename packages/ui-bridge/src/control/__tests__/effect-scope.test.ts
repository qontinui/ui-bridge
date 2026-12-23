/**
 * A signature's `scope.elementIds` narrows O ⊆ P (plan
 * `2026-12-04-ui-bridge-effect-prediction-may-change-and-scoped-semantic-snapshot`,
 * D5/D5b): scope only ever removes UNPREDICTED changes, never hides one a
 * prediction needs, never hides navigation or errors, and every dropped
 * change is reported in `outOfScope`.
 */

import { describe, it, expect } from 'vitest';
import {
  scrubContentRequired,
  verdictFromState,
  trustDeveloperContent,
} from '../../core/redaction';
import { attributeConcurrentChanges, computeVerification } from '../effect-containment';
import type { ObservabilityScope, ObservedDelta, PredictedDelta } from '../effect-types';
import type { SemanticSnapshot, ElementChange, ElementModification } from '../../ai/types';

// SemanticSnapshot fixture fields are minted the way convertElement
// (ai/semantic-snapshot.ts) mints them: through the content scrubber against
// the verdict of the element's state, which here carries no redaction stamp.
// trustDeveloperContent stays only on the developer-written predicted
// `expect:` values of effect signatures.
const NOT_REDACTED = verdictFromState({});

let snapId = 0;

function makeSnapshot(ids: string[]): SemanticSnapshot {
  snapId++;
  return {
    timestamp: Date.now(),
    snapshotId: `snap-scope-${snapId}`,
    page: { url: 'http://localhost/a', title: 't', activeModals: [] },
    elements: ids.map((id) => ({
      id,
      type: 'div',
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
    elementsTotal: ids.length,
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

const FORM: ObservabilityScope = { elementIds: ['form.*'] };
const SNAP = makeSnapshot(['form.email', 'shell.clock']);

describe('scope narrows O ⊆ P', () => {
  it('S1: an unpredicted change outside the scope is reported, not a Surprise', () => {
    const clock = modification('shell.clock', 'textContent');
    const v = computeVerification(
      {
        elementsModify: [
          { criteria: { id: 'form.email' }, expect: { value: trustDeveloperContent('a@b') } },
        ],
      },
      observed({ modified: [modification('form.email', 'value'), clock] }),
      SNAP,
      SNAP,
      FORM,
      'causal',
      0
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.outOfScope).toEqual({ appeared: [], disappeared: [], modified: [clock] });
    // `observed` stays the full observation.
    expect(v.observed.modified).toHaveLength(2);
  });

  it('an unpredicted change inside the scope is still a Surprise', () => {
    const v = computeVerification(
      {
        elementsModify: [
          { criteria: { id: 'form.email' }, expect: { value: trustDeveloperContent('a@b') } },
        ],
      },
      observed({
        modified: [modification('form.email', 'value'), modification('form.name', 'value')],
      }),
      SNAP,
      SNAP,
      FORM,
      'causal',
      0
    );
    expect(v.outcome).toBe('Surprise');
    expect(v.outOfScope?.modified).toEqual([]);
  });

  it('D1t: narrowToScope false reads the whole observation and reports no outOfScope', () => {
    const v = computeVerification(
      {
        elementsModify: [
          { criteria: { id: 'form.email' }, expect: { value: trustDeveloperContent('a@b') } },
        ],
      },
      observed({
        modified: [modification('form.email', 'value'), modification('shell.clock', 'textContent')],
      }),
      SNAP,
      SNAP,
      FORM,
      'causal',
      0,
      { narrowToScope: false }
    );
    expect(v.outcome).toBe('Surprise');
    expect('outOfScope' in v).toBe(false);
  });

  it('S2: scope never hides a predicted id-less match outside it', () => {
    const toast = change('toast.1', { type: 'status', description: 'Profile saved' });
    const predicted: PredictedDelta = {
      elementsAppear: [{ role: 'status', textContains: 'saved' }],
    };
    const v = computeVerification(
      predicted,
      observed({ appeared: [toast] }),
      makeSnapshot([]),
      makeSnapshot(['toast.1']),
      FORM,
      'causal',
      0
    );
    expect(v.outcome).toBe('Confirmed');
    expect(v.outOfScope?.appeared ?? []).not.toContain(toast);
  });

  it('S3: scope never hides errors', () => {
    const v = computeVerification(
      { errorsAppear: 'none' },
      observed({ appeared: [change('toast.err', { type: 'alert' })], errorsAppeared: 1 }),
      makeSnapshot([]),
      makeSnapshot(['toast.err']),
      FORM,
      'causal',
      0
    );
    expect(v.outcome).toBe('Failure');
  });

  it('scope never hides a navigation', () => {
    const v = computeVerification(
      {},
      observed({ navigatedTo: '/elsewhere' }),
      SNAP,
      SNAP,
      FORM,
      'causal',
      0
    );
    expect(v.outcome).toBe('Surprise');
  });

  it('S4: a whole-page scope reads every change and reports no outOfScope', () => {
    const v = computeVerification(
      {},
      observed({ modified: [modification('shell.clock', 'textContent')] }),
      SNAP,
      SNAP,
      {},
      'causal',
      0
    );
    expect(v.outcome).toBe('Surprise');
    expect('outOfScope' in v).toBe(false);
    const empty = computeVerification(
      {},
      observed({ modified: [modification('shell.clock', 'textContent')] }),
      SNAP,
      SNAP,
      { elementIds: [] },
      'causal',
      0
    );
    expect(empty.outcome).toBe('Surprise');
    expect('outOfScope' in empty).toBe(false);
  });
});

describe('scope in concurrent attribution', () => {
  const NOTHING_OWNED = { elementIds: [], incidental: [] };

  it('A2: a recorded change outside the scope that matches no prediction is not foreign', () => {
    expect(
      attributeConcurrentChanges(
        {
          saw: true,
          changes: [{ kind: 'modified', elementId: 'shell.clock', property: 'textContent' }],
          overflow: false,
        },
        {},
        NOTHING_OWNED,
        SNAP,
        FORM
      )
    ).toBe(false);
  });

  it('a recorded unpredicted change inside the scope is still foreign', () => {
    expect(
      attributeConcurrentChanges(
        {
          saw: true,
          changes: [{ kind: 'modified', elementId: 'form.name', property: 'value' }],
          overflow: false,
        },
        {},
        NOTHING_OWNED,
        SNAP,
        FORM
      )
    ).toBe(true);
  });

  it('a page change and an element-less change keep their rules under a scope', () => {
    const run = (c: { kind: 'page' } | { kind: 'modified' }) =>
      attributeConcurrentChanges(
        { saw: true, changes: [c], overflow: false },
        {},
        NOTHING_OWNED,
        SNAP,
        FORM
      );
    expect(run({ kind: 'page' })).toBe(true);
    expect(run({ kind: 'modified' })).toBe(true);
  });
});
