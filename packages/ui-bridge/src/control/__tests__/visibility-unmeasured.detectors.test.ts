/**
 * @vitest-environment jsdom
 *
 * Detectors and informational surfaces over a row whose visibility was NOT
 * measured (`visibilityReason: 'unmeasured'`). Plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 2: a detector fires nothing on it, a verdict answers unknown, and a
 * surface that lists it names the doubt.
 */

import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeTracker, type ChangeTrackerDeps } from '../../ai/change-tracker';
import { createErrorContext } from '../../ai/error-context';
import { createSnapshotManager } from '../../ai/semantic-snapshot';
import { computeDiff, describeDiff } from '../../ai/semantic-diff';
import type { SemanticSnapshot } from '../../ai/types';
import * as elementState from '../../core/element-state';
import { makeElementState } from '../../core/__fixtures__/element-builders';
import { trustDeveloperContent } from '../../core/redaction';
import type { ElementState } from '../../core/types';
import { InfoPanel } from '../../debug/inspector';
import { fakeRegistryLike } from '../../server/__fixtures__/registry-like';
import { CommandRelay } from '../../server/command-relay';
import { createHandlers } from '../../server/handlers';
import { diagnosePageHealth } from '../../server/page-health';
import { createRelayHandlers } from '../../server/relay-handlers';
import { buildVisibilityReport } from '../../server/visibility-report';
import { makeControlSnapshot } from '../__fixtures__/control-snapshot';
import { createActionExecutor } from '../action-executor';
import type { ConcurrentObservations } from '../action-window-registry';
import {
  attributeConcurrentChanges,
  computeVerification,
  predictsOutsideScope,
} from '../effect-containment';
import type { ObservabilityScope, PredictedDelta } from '../effect-types';
import type { ControlSnapshot, DiscoveredElement } from '../types';
import { UIBridgeRegistry } from '../../core/registry';

const BOX = { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 };
const VISIBLE: Partial<ElementState> = { visible: true, rect: BOX };
const UNMEASURED: Partial<ElementState> = {
  visible: false,
  visibilityReason: 'unmeasured',
  rect: BOX,
};
const OCCLUDED: Partial<ElementState> = { visible: false, visibilityReason: 'occluded', rect: BOX };

type SnapshotRow = ControlSnapshot['elements'][number];

function snapshotRow(id: string, state: Partial<ElementState>, type = 'button'): SnapshotRow {
  return {
    id,
    type,
    actions: ['click'],
    state: makeElementState(state),
    registeredAt: 0,
    mounted: true,
  };
}

function discovered(id: string, state: Partial<ElementState>, type = 'button'): DiscoveredElement {
  return {
    id,
    type,
    tagName: type,
    actions: [],
    registered: true,
    state: makeElementState(state),
  };
}

/** The semantic snapshot of a page holding `states`, by element id. */
function pageOf(states: Record<string, Partial<ElementState>>, type?: string): SemanticSnapshot {
  return createSnapshotManager().createSnapshot(
    makeControlSnapshot({
      elements: Object.entries(states).map(([id, state]) => snapshotRow(id, state, type)),
    })
  );
}

function verify(
  predicted: PredictedDelta,
  before: Record<string, Partial<ElementState>>,
  after: Record<string, Partial<ElementState>>,
  scope: ObservabilityScope = {}
) {
  const pre = pageOf(before);
  const post = pageOf(after);
  const { changes } = computeDiff(pre, post, { maxModifications: Infinity });
  const observed = { ...changes, errorsAppeared: 0 };
  return computeVerification(predicted, observed, pre, post, scope, 'causal', 1);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('effect verification', () => {
  it('1: a predicted hide with an unmeasured result is Partial, not Confirmed', () => {
    const result = verify(
      { elementsModify: [{ criteria: { id: 'X' }, expect: { visible: false } }] },
      { X: VISIBLE },
      { X: UNMEASURED }
    );
    expect(result.outcome).toBe('Partial');
    expect(result.containment.coverage).toBe(0);
    expect(result.unobservable).toEqual([{ elementId: 'X', property: 'visible', side: 'post' }]);
  });

  const HIDE_Y: PredictedDelta = {
    elementsModify: [{ criteria: { id: 'Y' }, expect: { visible: false } }],
  };

  it('2: an unpredicted change nothing measured is Partial, not Surprise', () => {
    const result = verify(HIDE_Y, { X: VISIBLE, Y: VISIBLE }, { X: UNMEASURED, Y: OCCLUDED });
    expect(result.outcome).toBe('Partial');
    expect(result.containment.coverage).toBe(0.5);
    expect(result.unobservable[0].elementId).toBe('X');
  });

  it('3: an unpredicted change that was measured is still Surprise', () => {
    const result = verify(HIDE_Y, { X: VISIBLE, Y: VISIBLE }, { X: OCCLUDED, Y: OCCLUDED });
    expect(result.outcome).toBe('Surprise');
  });
});

describe('effect verification: what an unmeasured side can and cannot hide', () => {
  const HIDDEN: Partial<ElementState> = { visible: false, visibilityReason: 'hidden', rect: BOX };
  const modify = (visible: boolean): PredictedDelta => ({
    elementsModify: [{ criteria: { id: 'X' }, expect: { visible } }],
  });

  it.each([
    ['a hide from an unmeasured start', modify(false), UNMEASURED, OCCLUDED, 'pre'],
    ['a show with an unmeasured end', modify(true), HIDDEN, UNMEASURED, 'post'],
    ['a hide measured on neither side', modify(false), UNMEASURED, UNMEASURED, 'both'],
    ['a state measured on neither side', { stateActivates: ['X'] }, UNMEASURED, UNMEASURED, 'both'],
  ] as const)('18: %s is Partial, not Failure', (_name, predicted, before, after, side) => {
    const result = verify(predicted as PredictedDelta, { X: before }, { X: after });
    expect(result.outcome).toBe('Partial');
    expect(result.containment.coverage).toBe(0);
    expect(result.unobservable).toEqual([{ elementId: 'X', property: 'visible', side }]);
  });

  it.each([
    ['a show that ended measured hidden', modify(true), UNMEASURED, HIDDEN],
    ['a hide that started measured hidden', modify(false), HIDDEN, UNMEASURED],
    ['a state that ended measured hidden', { stateActivates: ['X'] }, UNMEASURED, HIDDEN],
    [
      'a prediction about another role',
      { elementsModify: [{ criteria: { role: 'dialog' }, expect: { visible: false } }] },
      UNMEASURED,
      UNMEASURED,
    ],
  ] as const)('18b: the measured side settles %s as Failure', (_name, predicted, before, after) => {
    const result = verify(predicted as PredictedDelta, { X: before }, { X: after });
    expect(result.outcome).toBe('Failure');
  });

  it('18d: a prediction is outside a scope that does not hold its element', () => {
    expect(predictsOutsideScope(modify(true), { elementIds: ['Y'] })).toBe(true);
    expect(predictsOutsideScope(modify(true), { elementIds: ['X'] })).toBe(false);
    expect(predictsOutsideScope(modify(true), {})).toBe(false);
  });

  it('18c: an unpredicted element that may have been shown is Partial, not Confirmed', () => {
    const before = { X: VISIBLE, Y: HIDDEN };
    const after = { X: OCCLUDED, Y: UNMEASURED };
    const result = verify(modify(false), before, after);
    expect(result.outcome).toBe('Partial');
    expect(result.containment.coverage).toBe(0.5);
    expect(result.unobservable).toEqual([{ elementId: 'Y', property: 'visible', side: 'post' }]);
  });

  it('19: an element unmeasured throughout that nothing predicts does not matter', () => {
    const result = verify(
      modify(false),
      { X: VISIBLE, Y: UNMEASURED },
      { X: OCCLUDED, Y: UNMEASURED }
    );
    expect(result.outcome).toBe('Confirmed');
    expect(result.unobservable).toEqual([]);
  });

  it('20: a permitted or out-of-scope unmeasured change is listed and costs nothing', () => {
    const before = { X: VISIBLE, Y: VISIBLE };
    const after = { X: OCCLUDED, Y: UNMEASURED };
    const permitted = verify(
      { ...modify(false), mayChange: [{ criteria: { id: 'Y' } }] },
      before,
      after
    );
    const outOfScope = verify(modify(false), before, after, { elementIds: ['X'] });
    for (const result of [permitted, outOfScope]) {
      expect(result.outcome).toBe('Confirmed');
      expect(result.unobservable.map((u) => u.elementId)).toEqual(['Y']);
    }
  });

  it.each([
    ['unmeasured, then visible', UNMEASURED, VISIBLE],
    ['hidden, then unmeasured', HIDDEN, UNMEASURED],
  ])('21: an error that may have surfaced (%s) is not permitted away', (_name, start, end) => {
    const page = (state: Partial<ElementState>) => pageOf({ X: state }, 'alert');
    const pre = page(start);
    const post = page(end);
    const { changes } = computeDiff(pre, post, { maxModifications: Infinity });
    const predicted: PredictedDelta = { mayChange: [{ criteria: {} }] };
    const observed = { ...changes, errorsAppeared: 0 };
    const scope = { elementIds: ['elsewhere'] };
    expect(computeVerification(predicted, observed, pre, post, scope, 'causal', 1).outcome).toBe(
      'Partial'
    );
  });

  it('22: a background change nothing measured is no evidence of another actor', () => {
    const pre = pageOf({ X: VISIBLE });
    const change = (visibilityReason: 'unmeasured' | 'hidden'): ConcurrentObservations => ({
      saw: true,
      overflow: false,
      changes: [{ kind: 'modified', elementId: 'X', property: 'visible', visibilityReason }],
    });
    const foreign = (reason: 'unmeasured' | 'hidden') =>
      attributeConcurrentChanges(change(reason), {}, { elementIds: [], incidental: [] }, pre, {});
    expect(foreign('hidden')).toBe(true);
    expect(foreign('unmeasured')).toBe(false);
  });
});

describe('change tracking', () => {
  const diffOf = (after: Partial<ElementState>) =>
    computeDiff(pageOf({ X: VISIBLE }), pageOf({ X: after }));

  /** A tracker over a page that turns from visible to `after` once it has been read. */
  function trackerOver(after: Partial<ElementState>) {
    let reads = 0;
    return new ChangeTracker({
      snapshotManager: createSnapshotManager(),
      idleDetector: null,
      createControlSnapshot: () =>
        makeControlSnapshot({ elements: [snapshotRow('X', reads++ === 0 ? VISIBLE : after)] }),
    });
  }

  it.each([
    ['anySignificantChange', { anySignificantChange: true }],
    ['propertyChanged', { propertyChanged: { elementId: 'X', property: 'visible' } }],
  ])('23: a wait for %s is not met by it', async (_name, predicate) => {
    const wait = (after: Partial<ElementState>, timeout: number) =>
      trackerOver(after).waitForChange(predicate, { timeout, interval: 10 });
    await expect(wait(UNMEASURED, 60)).rejects.toThrow('timed out');
    await expect(wait(OCCLUDED, 10_000)).resolves.toBeDefined();
  });

  /** A tracker whose reads of the page go through `states` in turn and stay on the last. */
  function trackerThrough(
    states: Array<Partial<ElementState>>,
    subscribeChanges?: ChangeTrackerDeps['subscribeChanges']
  ) {
    let reads = 0;
    return new ChangeTracker({
      snapshotManager: createSnapshotManager(),
      idleDetector: null,
      createControlSnapshot: () => {
        const state = states[Math.min(reads++, states.length - 1)];
        return makeControlSnapshot({ elements: [snapshotRow('X', state)] });
      },
      executeNLAction: vi.fn().mockResolvedValue({ success: true }),
      subscribeChanges,
    });
  }

  it('23b: from an unmeasured start, a wait for an expected visibility is met by measuring it', async () => {
    const wait = (end: Partial<ElementState>, timeout: number, expected?: string, scope?: string) =>
      trackerThrough([UNMEASURED, end]).waitForChange(
        { propertyChanged: { elementId: 'X', property: 'visible', expectedValue: expected } },
        { timeout, interval: 10, scope }
      );
    for (const [expected, reached, other] of [
      ['true', VISIBLE, OCCLUDED],
      ['false', OCCLUDED, VISIBLE],
    ] as const) {
      await expect(wait(reached, 10_000, expected)).resolves.toBeDefined();
      await expect(wait(reached, 10_000, expected, 'x')).resolves.toBeDefined();
      // Out of scope, still unmeasured, the other value, or no value to reach.
      await expect(wait(reached, 60, expected, 'elsewhere')).rejects.toThrow('timed out');
      await expect(wait(UNMEASURED, 60, expected)).rejects.toThrow('timed out');
      await expect(wait(other, 60, expected)).rejects.toThrow('timed out');
      await expect(wait(reached, 60)).rejects.toThrow('timed out');
    }
  });

  it.each([
    ['true', VISIBLE],
    ['false', OCCLUDED],
  ])('23d: a pushed change meets a wait for visible=%s the same way', async (expected, end) => {
    const wait = (scope?: string) =>
      trackerThrough([UNMEASURED, end], (onChange) => {
        onChange({ type: 'element:stateChanged', timestamp: 0 });
        return () => {};
      }).waitForChange(
        { propertyChanged: { elementId: 'X', property: 'visible', expectedValue: expected } },
        { timeout: scope ? 60 : 2_500, scope }
      );
    await expect(wait()).resolves.toBeDefined();
    await expect(wait('elsewhere')).rejects.toThrow('timed out');
  });

  it('23c: an end nothing measured does not meet a wait for visible=false', async () => {
    await expect(
      trackerThrough([VISIBLE, UNMEASURED]).waitForChange(
        { propertyChanged: { elementId: 'X', property: 'visible', expectedValue: 'false' } },
        { timeout: 60, interval: 10 }
      )
    ).rejects.toThrow('timed out');
  });

  /** The `elements-modified` events of a timeline whose ticks read `states` in turn. */
  async function modifiedOver(states: Array<Partial<ElementState>>, scope?: string) {
    const { timeline } = await trackerThrough(states).executeWithDiff({
      instruction: 'click X',
      timelineInterval: 10,
      settleTimeout: 2_000,
      settleMinStable: 40,
      scope,
    });
    return timeline?.events.filter((e) => e.type === 'elements-modified');
  }

  it('27: the timeline records a hide that passed through an unmeasured tick', async () => {
    const states = [VISIBLE, UNMEASURED, OCCLUDED];
    const modified = await modifiedOver(states);
    expect(modified).toHaveLength(1);
    expect(modified?.[0]).toMatchObject({ elementIds: ['X'], count: 1 });
    expect(await modifiedOver(states, 'x')).toHaveLength(1);
    expect(await modifiedOver(states, 'elsewhere')).toHaveLength(0);
    // Hidden on one tick, visible on a later one: a change between ticks, still out of scope.
    const later = [...states, VISIBLE];
    expect(await modifiedOver(later, 'elsewhere')).toHaveLength(0);
  });

  it.each([
    ['hidden, unmeasured, visible', [OCCLUDED, UNMEASURED, VISIBLE], 1],
    ['visible, hidden', [VISIBLE, OCCLUDED], 1],
    ['visible, unmeasured, hidden, visible', [VISIBLE, UNMEASURED, OCCLUDED, VISIBLE], 2],
    ['visible, unmeasured, visible', [VISIBLE, UNMEASURED, VISIBLE], 0],
    ['visible, unmeasured', [VISIBLE, UNMEASURED], 0],
    ['unmeasured, hidden', [UNMEASURED, OCCLUDED], 0],
  ])('27b: the timeline of %s records each measured change once', async (_name, states, count) => {
    const modified = await modifiedOver(states);
    expect(modified).toHaveLength(count);
    for (const event of modified ?? []) {
      expect(event).toMatchObject({ elementIds: ['X'], count: 1 });
    }
  });

  it('24: it is no category, no trigger, and the summary says it was not measured', () => {
    const tracker = trackerOver(UNMEASURED);
    const diff = diffOf(UNMEASURED);
    expect(tracker.categorizeChanges(diff)).toMatchObject({ category: 'no-op', confidence: 0 });
    expect(tracker.categorizeChanges(diffOf(OCCLUDED)).category).toBe('ui-state');
    expect(diff.probableTrigger).toBeUndefined();
    expect(diffOf(OCCLUDED).probableTrigger).toBe('UI expansion/collapse');
    expect(diff.summary).toContain('(visibility unmeasured)');
    expect(diffOf(OCCLUDED).summary).not.toContain('unmeasured');
    expect(describeDiff(diff)).toBe('1 elements modified (1 with visibility unmeasured)');
  });
});

describe('page health', () => {
  const health = (elements: DiscoveredElement[]) =>
    diagnosePageHealth({ elements, registeredComponents: 0, observedAt: 1 });

  it('4: a page on which nothing was measured is unknown', () => {
    const obs = health(['a', 'b', 'c'].map((id) => discovered(id, UNMEASURED)));
    expect(obs).toMatchObject({
      status: 'unknown',
      unknown: { code: 'hit_test_unmeasurable' },
    });
    expect(obs.provenance.coverage?.unmeasured).toEqual([
      { dimension: 'visibility', count: 3, code: 'hit_test_unmeasurable' },
    ]);
  });

  it('5: an unmeasured element beside visible ones is counted, not dropped', () => {
    const placed = (id: string, x: number) =>
      discovered(id, { ...VISIBLE, normalizedRect: { x, y: 0.1, width: 0.3, height: 0.3 } });
    const obs = health([placed('a', 0.1), placed('b', 0.5), discovered('c', UNMEASURED)]);
    expect(obs.status).toBe('measured');
    expect(obs.provenance.coverage).toMatchObject({ considered: 3, measured: 2 });
    expect(obs.provenance.coverage?.unmeasured).toEqual([
      { dimension: 'visibility', count: 1, code: 'hit_test_unmeasurable' },
    ]);
  });
});

describe('page health severity', () => {
  const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const header = discovered('h', { ...VISIBLE, normalizedRect: rect(0.4, 0.01, 0.1, 0.02) });
  const read = (normalizedRect?: ReturnType<typeof rect>, extra: DiscoveredElement[] = []) => {
    const elements = [header, discovered('c', { ...UNMEASURED, normalizedRect }), ...extra];
    const obs = diagnosePageHealth({ elements, registeredComponents: 0, observedAt: 1 });
    return obs.status === 'measured'
      ? obs.value.summary
      : obs.status === 'unknown' && obs.unknown.code;
  };

  it('25: a page that only unmeasured elements could fill is unknown, not empty and not OK', () => {
    expect(read(rect(0.8, 0.9, 0.02, 0.02))).toBe('CRITICAL');
    expect(read(rect(0, 0, 1, 1))).toBe('hit_test_unmeasurable');
    expect(read(undefined)).toBe('hit_test_unmeasurable');
  });

  it('26: another CRITICAL check still stands', () => {
    const error = discovered(
      'e',
      {
        ...VISIBLE,
        normalizedRect: rect(0.4, 0.01, 0.1, 0.02),
        textContent: trustDeveloperContent('An error occurred'),
      },
      'paragraph'
    );
    expect(read(undefined, [error])).toBe('CRITICAL');
  });
});

/** Relay handlers whose tab answers every snapshot read with `elements`. */
function relayOver(elements: SnapshotRow[]) {
  const relay = new CommandRelay({ globalPrefix: `__uiBridgeTest_${crypto.randomUUID()}` });
  vi.spyOn(relay, 'queueCommand').mockResolvedValue(makeControlSnapshot({ elements }));
  return createRelayHandlers(relay);
}

describe('the visibility report', () => {
  const a = { id: 'a' };
  const c = { id: 'c', visibilityReason: 'unmeasured' };

  it('7: an unmeasured element keeps the sweep from reading clear', () => {
    const report = buildVisibilityReport({ elements: [a, c] });
    expect(report.verdict).toBe('unknown_unmeasured');
    expect(report.occlusions).toEqual([]);
    expect(report.unmeasured).toEqual([{ element: 'c' }]);
  });

  it('8: a measured occlusion stands beside an unmeasured element', () => {
    const report = buildVisibilityReport({
      elements: [{ ...a, occludedBy: 'div#x', occludedPct: 50 }, c],
    });
    expect(report.verdict).toBe('occlusions_found');
    expect(report.unmeasured).toHaveLength(1);
  });

  it('9: a fully measured, uncovered registry is clear', () => {
    const report = buildVisibilityReport({ elements: [a] });
    expect(report.verdict).toBe('clear');
    expect(report.unmeasured).toEqual([]);
  });

  it('10: the relay reads the reason off its cached snapshot', async () => {
    const answer = await relayOver([snapshotRow('c', UNMEASURED)]).visibility!();
    expect(answer.data?.verdict).toBe('unknown_unmeasured');
  });

  it('10b: the in-page handler reads it off the live registry', async () => {
    const registry = new UIBridgeRegistry();
    registry.registerElement('c', document.createElement('canvas'), {
      geometry: () => ({
        rect: BOX,
        visible: false,
        visibilityReason: 'unmeasured',
        inViewport: true,
      }),
    });
    const handlers = createHandlers(registry, createActionExecutor(registry));
    if (handlers.visibility === undefined) throw new Error('no visibility handler');
    const answer = await handlers.visibility();
    expect(answer.data?.verdict).toBe('unknown_unmeasured');
  });
});

describe('informational surfaces', () => {
  it('11: an unmeasured dialog is named as one, not as a blocker', () => {
    const { pageContext, suggestions } = createErrorContext('UB-ELEM-NOT-FOUND', 'click', [
      discovered('c', UNMEASURED, 'dialog'),
    ]);
    expect(pageContext.possibleBlockers).toContain('Modal dialog (visibility unmeasured): c');
    expect(pageContext.possibleBlockers).not.toContain('Modal dialog: c');
    expect(suggestions.map((s) => s.suggestion).join()).not.toContain('Close the blocking element');
  });

  it('12: the state summary counts unmeasured elements apart, in page and over the relay', async () => {
    const elements = [snapshotRow('a', VISIBLE), snapshotRow('c', UNMEASURED)];
    const counts = { visibleElementCount: 1, visibilityUnmeasuredCount: 1 };

    const registry = fakeRegistryLike({ createSnapshot: () => makeControlSnapshot({ elements }) });
    const inPage = createHandlers(registry, createActionExecutor(new UIBridgeRegistry()));
    expect((await inPage.getStateSummary()).data).toMatchObject(counts);

    expect((await relayOver(elements).getStateSummary()).data).toMatchObject(counts);
  });

  it('14: the inspector says the visibility is unknown', () => {
    vi.spyOn(elementState, 'getElementState').mockReturnValue(makeElementState(UNMEASURED));
    const target = document.body.appendChild(document.createElement('button'));
    const { container, baseElement } = render(
      createElement(InfoPanel, { element: target, onClose: () => {} })
    );
    expect(`${container.textContent}${baseElement.textContent}`).toContain('Unknown (unmeasured)');
  });
});
