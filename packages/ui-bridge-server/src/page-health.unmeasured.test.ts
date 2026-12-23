/**
 * Page health and the screen analysis over elements whose visibility was NOT
 * measured (`visibilityReason: 'unmeasured'`). Plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 2: they are unknown, neither on screen nor hidden.
 */

import { describe, expect, it } from 'vitest';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import {
  makeElementRow,
  makeElementState,
  scrubbedText,
  type ElementRow,
} from './__fixtures__/element-rows';
import { fakeRegistryLike, makeControlSnapshot } from './__fixtures__/registry-like';
import { createHandlers } from './handlers';
import { diagnosePageHealth } from './page-health';

function unmeasured(id: string): ElementRow {
  return makeElementRow(id, {
    state: makeElementState({ visible: false, visibilityReason: 'unmeasured' }),
  });
}

function placed(id: string, x: number): ElementRow {
  const normalizedRect = { x, y: 0.1, width: 0.3, height: 0.3 };
  return makeElementRow(id, { state: makeElementState({ normalizedRect }) });
}

const health = (elements: ElementRow[]) =>
  diagnosePageHealth({ elements, registeredComponents: 0, observedAt: 1 });

describe('an unmeasured visibility in ui-bridge-server', () => {
  it('6a: a page on which nothing was measured is unknown', () => {
    const obs = health(['a', 'b', 'c'].map(unmeasured));
    expect(obs).toMatchObject({ status: 'unknown', unknown: { code: 'hit_test_unmeasurable' } });
    expect(obs.provenance.coverage?.unmeasured).toEqual([
      { dimension: 'visibility', count: 3, code: 'hit_test_unmeasurable' },
    ]);
  });

  it('6b: an unmeasured element beside visible ones is counted, not dropped', () => {
    const obs = health([placed('a', 0.1), placed('b', 0.5), unmeasured('c')]);
    expect(obs.status).toBe('measured');
    expect(obs.provenance.coverage).toMatchObject({ considered: 3, measured: 2 });
    expect(obs.provenance.coverage?.unmeasured).toEqual([
      { dimension: 'visibility', count: 1, code: 'hit_test_unmeasurable' },
    ]);
  });

  it('6c: a page that only unmeasured elements could fill is unknown, not empty and not healthy', () => {
    const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
    const header = makeElementRow('h', {
      state: makeElementState({ normalizedRect: rect(0.4, 0.01, 0.1, 0.02) }),
    });
    const status = (normalizedRect?: ReturnType<typeof rect>, extra: ElementRow[] = []) => {
      const row = unmeasured('c');
      const c: ElementRow = { ...row, state: { ...row.state, normalizedRect } };
      const obs = health([header, c, ...extra]);
      return obs.status === 'measured'
        ? obs.value.status
        : obs.status === 'unknown' && obs.unknown.code;
    };
    const error = makeElementRow('e', {
      type: 'paragraph',
      state: makeElementState({
        normalizedRect: rect(0.4, 0.01, 0.1, 0.02),
        textContent: scrubbedText('Something went wrong'),
      }),
    });

    expect(status(rect(0.8, 0.9, 0.02, 0.02))).toBe('unhealthy');
    expect(status(rect(0, 0, 1, 1))).toBe('hit_test_unmeasurable');
    expect(status(undefined)).toBe('hit_test_unmeasurable');
    expect(status(undefined, [error])).toBe('unhealthy');
  });

  it('6d: navigation-only is claimed only when no unmeasured element of another type could be showing', () => {
    const buttons = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
      ...placed(id, 0.1 * i),
      type: 'button' as const,
    }));
    const claimed = (extra: ElementRow[]) => {
      const obs = health([...buttons, ...extra]);
      return (
        obs.status === 'measured' &&
        obs.value.findings.some((f) => f.key === 'low-element-diversity')
      );
    };

    expect(claimed([])).toBe(true);
    expect(claimed([{ ...unmeasured('g'), type: 'button' }])).toBe(true);
    expect(claimed([{ ...unmeasured('g'), type: 'paragraph' }])).toBe(false);
  });

  it('13: a compact row says why it is not visible, and only then', async () => {
    const elements = [placed('a', 0.1), unmeasured('c')];
    const registry = fakeRegistryLike({ createSnapshot: () => makeControlSnapshot({ elements }) });
    const { data } = await createHandlers(registry, makeActionExecutorLike()).getScreenAnalysis();

    const rows = Object.values(data!.elements).flat();
    expect(rows.find((r) => r.id === 'c')).toMatchObject({
      visible: false,
      visibilityReason: 'unmeasured',
    });
    expect(rows.find((r) => r.id === 'a')).not.toHaveProperty('visibilityReason');
  });
});
