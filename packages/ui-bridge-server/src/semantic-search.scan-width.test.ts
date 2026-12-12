/**
 * `aiSemanticSearch` scans every registered element.
 *
 * Since 29a851e9 it searches over a semantic snapshot (so the `element` it
 * re-emits is §4.6-branded by ui-bridge's converter). That snapshot came from
 * the handlers' shared `SemanticSnapshotManager`, whose default caps a snapshot
 * at 500 elements, so a label on element 501+ was never matched and
 * `scannedCount` read 500 on a larger page.
 */

import { describe, expect, it } from 'vitest';
import { createHandlers, type ActionExecutorLike, type RegistryLike } from './handlers';
import { fakeRegistryLike, makeControlSnapshot } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import {
  makeElementRow,
  makeElementState,
  scrubbedText,
  type ElementRow,
} from './__fixtures__/element-rows';

const COUNT = 600;

function button(i: number): ElementRow {
  return makeElementRow(`b${i}`, {
    label: scrubbedText(`Item ${i}`),
    state: makeElementState({ textContent: scrubbedText(`Item ${i}`) }),
  });
}

function registry(): RegistryLike {
  const elements = Array.from({ length: COUNT }, (_, i) => button(i));
  return fakeRegistryLike({
    getAllElements: () => elements,
    getElement: (id: string) => elements.find((e) => e.id === id),
    findElements: () => [],
    createSnapshot: () => makeControlSnapshot({ elements }),
  });
}

const executor: ActionExecutorLike = makeActionExecutorLike();

describe('aiSemanticSearch scan width', () => {
  it('scans every element and finds a match past the 500th', async () => {
    const handlers = createHandlers(registry(), executor);
    const res = (await handlers.aiSemanticSearch!({ query: 'item 599' })) as {
      success: boolean;
      data?: { scannedCount: number; results: Array<{ element: { id: string } }> };
    };
    expect(res.success).toBe(true);
    expect(res.data!.scannedCount).toBe(COUNT);
    expect(res.data!.results.some((r) => r.element.id === 'b599')).toBe(true);
  });
});
