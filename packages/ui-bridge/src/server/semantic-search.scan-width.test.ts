/**
 * `aiSemanticSearch` scans every registered element.
 *
 * A search over a semantic snapshot is capped by the snapshot manager's
 * default of 500 elements, so a label on element 501+ would never match and
 * `scannedCount` would read 500 on a larger page. The search reads the
 * registry's rows instead.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createHandlers } from './handlers';
import { makeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

const COUNT = 600;

beforeEach(() => {
  resetGlobalRegistry();
  for (let i = 0; i < COUNT; i++) {
    const button = document.createElement('button');
    button.textContent = `Item ${i}`;
    document.body.appendChild(button);
    getGlobalRegistry().registerElement(`b${i}`, button, { type: 'button', label: `Item ${i}` });
  }
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

describe('aiSemanticSearch scan width', () => {
  it('scans every element and finds a match past the 500th', async () => {
    const handlers = createHandlers(makeRegistryLike(), makeActionExecutorLike(), {
      idleDetection: false,
      networkMonitoring: false,
    });
    const res = await handlers.aiSemanticSearch({ query: 'item 599' });
    expect(res.success).toBe(true);
    expect(res.data!.scannedCount).toBe(COUNT);
    expect(res.data!.results.some((r) => r.element.id === 'b599')).toBe(true);
  });
});
