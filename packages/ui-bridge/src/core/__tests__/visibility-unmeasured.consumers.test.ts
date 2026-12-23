/**
 * Readers of `state.visible` over a row whose visibility was NOT measured
 * (`visibilityReason: 'unmeasured'`): unknown, neither visible nor hidden. Plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1. An exclusion keeps the row, a selection does not claim it, a verdict
 * answers unknown, and a label names the doubt.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiscoveredElement } from '../../control/types';
import type { ElementState, GeometryReading } from '../types';
import { makeControlSnapshot } from '../../control/__fixtures__/control-snapshot';
import { AssertionExecutor } from '../../ai/assertions';
import { find } from '../../ai/find';
import { SearchEngine } from '../../ai/search-engine';
import { createSnapshotManager } from '../../ai/semantic-snapshot';
import { generateElementDescription } from '../../ai/summary-generator';
import { pollWaitForElement } from '../../ai/wait-for-element';
import { makeElementState } from '../__fixtures__/element-builders';
import { makeSceneHost, reading } from '../__fixtures__/geometry-scene';
import { findElements } from '../find';
import { applyCanonicalFindFilter, type CanonicalFindContext } from '../find-filter';
import { scrubContentRequired, verdictOf } from '../redaction';
import { UIBridgeRegistry } from '../registry';

const NOT_REDACTED = verdictOf(document.createElement('div'));

const STATES: Record<'a' | 'b' | 'c', Partial<ElementState>> = {
  a: { visible: true },
  b: { visible: false, visibilityReason: 'hidden' },
  c: { visible: false, visibilityReason: 'unmeasured' },
};

function row(id: 'a' | 'b' | 'c', type = 'button', label = 'Launch'): DiscoveredElement {
  const text = scrubContentRequired(label, NOT_REDACTED);
  return {
    id,
    type,
    label: text,
    tagName: type,
    role: type,
    accessibleName: text,
    actions: ['click'],
    state: makeElementState({ ...STATES[id], textContent: text }),
    registered: true,
  };
}

function engineOver(...ids: Array<'a' | 'b' | 'c'>): SearchEngine {
  const engine = new SearchEngine({ includeHidden: false });
  engine.updateElements(ids.map((id) => row(id)));
  return engine;
}

function semanticSnapshotOf(element: DiscoveredElement) {
  return createSnapshotManager().createSnapshot(
    makeControlSnapshot({
      timestamp: 0,
      elements: [
        {
          id: element.id,
          type: element.type,
          label: element.label,
          actions: element.actions,
          state: element.state,
          registeredAt: 0,
          mounted: true,
        },
      ],
    })
  );
}

describe('an unmeasured visibility is unknown to every reader', () => {
  const rows = [row('a'), row('b'), row('c')];

  it('1: find with include_hidden: false keeps the unmeasured row', () => {
    const ctx: CanonicalFindContext = {};
    const kept = applyCanonicalFindFilter(rows, { include_hidden: false }, ctx);

    expect(kept.map((r) => r.id)).toEqual(['a', 'c']);
    expect(kept[1].state.visibilityReason).toBe('unmeasured');
    expect(ctx.unevaluated).toBeUndefined();
  });

  it('2: find with include_hidden: true returns every row', () => {
    const kept = applyCanonicalFindFilter(rows, { include_hidden: true });
    expect(kept.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('3: the registry search keeps the unmeasured element', () => {
    const registry = new UIBridgeRegistry();
    const host = makeSceneHost();
    const readings: Record<string, GeometryReading> = {
      a: reading(),
      b: reading({ visible: false, visibilityReason: 'hidden' }),
      c: reading({ visible: false, visibilityReason: 'unmeasured' }),
    };
    for (const [id, value] of Object.entries(readings)) {
      registry.registerElement(id, host, {
        geometry: () => value,
        label: 'Launch',
        type: 'button',
      });
    }

    const found = registry.searchElements({ text: 'Launch', fuzzy: false });
    expect(found.map((r) => r.element.id).sort()).toEqual(['a', 'c']);
  });

  it('4: the AI search with includeHidden: false keeps the unmeasured element', () => {
    const { results } = engineOver('a', 'b', 'c').search({
      text: 'Launch',
      fuzzy: false,
    });
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.element.id)).toContain('c');
  });

  it('5: "hidden" selects the element measured to be hidden', () => {
    const result = find('hidden Launch', engineOver('b', 'c'));
    expect(result.found && !result.ambiguous && result.element.id).toBe('b');
  });

  it.each(['hidden', 'visible'])(
    '6/7: "%s" does not select an unmeasured element, and the miss names it',
    (filter) => {
      const result = find(`${filter} Launch`, engineOver('c'));
      expect(result.found).toBe(false);
      const reason = result.found ? '' : result.reason;
      expect(reason).toContain('unmeasured');
      expect(reason).toMatch(/for: c$/);
    }
  );

  it.each(['visible', 'hidden'] as const)(
    '8/9: a "%s" assertion on an unmeasured element is unknown',
    async (type) => {
      const executor = new AssertionExecutor();
      executor.updateElements([row('c')]);

      const result = await executor.assert({ target: 'c', type, timeout: 0 });
      expect(result.outcome).toBe('unknown');
      expect(result.code).toBe('hit_test_unmeasurable');
      expect(result.failureCode).toBe('UB-OBS-HIT-TEST-UNMEASURABLE');
      expect(result.actual).toBeUndefined();
    }
  );

  it('10: measured elements keep their assertion verdicts', async () => {
    const executor = new AssertionExecutor();
    executor.updateElements([row('a'), row('b')]);

    expect((await executor.assert({ target: 'a', type: 'visible', timeout: 0 })).outcome).toBe(
      'passed'
    );
    expect((await executor.assert({ target: 'b', type: 'hidden', timeout: 0 })).outcome).toBe(
      'passed'
    );
  });

  it('14: a wait for absent is met by a hidden element, not by an unmeasured one', async () => {
    const waitAbsent = (state: Partial<ElementState>) =>
      pollWaitForElement({
        takeSnapshot: () => ({ registered: true, state }),
        predicate: 'absent',
        timeoutMs: 100,
        pollMs: 20,
      });

    expect((await waitAbsent(STATES.c)).found).toBe(false);
    expect((await waitAbsent(STATES.b)).found).toBe(true);
  });

  it('15: a semantic snapshot lists the ids it could not judge', () => {
    const snapshot = semanticSnapshotOf(row('c', 'dialog', 'Confirm'));
    expect(snapshot.activeModals).toEqual([]);
    expect(snapshot.visibilityUnmeasured).toEqual(['c']);
  });

  it('16: a summary says the visibility is unmeasured, not hidden', () => {
    const description = generateElementDescription(semanticSnapshotOf(row('c')).elements[0]);
    expect(description).toContain('visibility unmeasured');
    expect(description).not.toContain('hidden');
  });
});

describe("a geometry row's top-level `visible` is the bounding-box hint", () => {
  let registry: UIBridgeRegistry;
  let host: HTMLCanvasElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    host = makeSceneHost();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  function visibleOnlyOver(value: GeometryReading) {
    registry.registerElement('ship', host, { geometry: () => value, label: 'Ship' });
    const { elements } = registry.createSnapshot();
    return {
      top: elements.find((e) => e.id === 'ship')?.visible,
      ids: findElements(elements, { text: 'Ship', visibleOnly: true }).map((m) => m.element.id),
    };
  }

  it('29: a drawn entity whose verdict is unmeasured is returned by visibleOnly', () => {
    const { top, ids } = visibleOnlyOver({
      rect: { x: 10, y: 10, width: 100, height: 40 },
      visible: false,
      visibilityReason: 'unmeasured',
      inViewport: true,
    });
    expect(top).toBe(true);
    expect(ids).toEqual(['ship']);
  });

  it('30: an entity with no rect is not', () => {
    const { top, ids } = visibleOnlyOver({
      rect: null,
      visible: false,
      visibilityReason: 'unmeasured',
      inViewport: true,
    });
    expect(top).toBe(false);
    expect(ids).toEqual([]);
  });
});
