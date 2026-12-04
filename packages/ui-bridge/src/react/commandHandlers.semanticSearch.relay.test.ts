/**
 * The relay's `aiSemanticSearch` runs the SAME producer as the direct HTTP
 * route (`runSemanticSearch`, `ai/semantic-search.ts`).
 *
 * The relay case once passed the criteria into `SearchEngine.search`, whose
 * `SearchCriteria` has no `query`, so the query text was silently ignored, and
 * it answered `{ results, total, timestamp }` instead of
 * `SemanticSearchResponse`. Each case here enters through `createRelayHandlers`
 * (server half), crosses JSON, lands in the listener's `executeCommand`, and is
 * compared with the direct handler over the same registry.
 *
 * Plan: 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561
 * (Phase 1, item 3).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers, type RegistryLike } from '../server/handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { SemanticSearchCriteria } from '../ai/types';
import { relayIntoListener } from './__tests__/relay-into-listener';

function directHandlers() {
  const reg = getGlobalRegistry();
  const registryLike: RegistryLike = {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    getComponentState: (id) => reg.getComponentState?.(id) ?? null,
    createSnapshot: () => reg.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
  return createHandlers(
    registryLike,
    { executeAction: async () => ({ success: true }) } as never,
    { consoleCapture: null as never, idleDetection: false } as never
  );
}

function register(id: string, el: HTMLElement, type: string, label: string): void {
  el.textContent = label;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type: type as never, label });
}

interface Envelope {
  success: boolean;
  data?: Record<string, unknown> & {
    results?: Array<{ element: { id: string; role?: string } }>;
  };
}

function ids(res: Envelope): string[] {
  return (res.data?.results ?? []).map((r) => r.element.id);
}

async function bothTransports(criteria: SemanticSearchCriteria) {
  const direct = (await directHandlers().aiSemanticSearch!(criteria)) as Envelope;
  const relay = (await relayIntoListener().aiSemanticSearch(criteria, {} as never)) as Envelope;
  expect(direct.success).toBe(true);
  expect(relay.success).toBe(true);
  return { direct, relay };
}

const RESPONSE_KEYS = [
  'bestMatch',
  'durationMs',
  'providerInfo',
  'query',
  'results',
  'scannedCount',
  'timestamp',
];

beforeEach(() => {
  resetGlobalRegistry();
  register('save', document.createElement('button'), 'button', 'Save invoice');
  const link = document.createElement('a');
  link.setAttribute('href', '#docs');
  register('docs', link, 'link', 'Invoice docs');
  register('cancel', document.createElement('button'), 'button', 'Cancel order');
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

describe('relay aiSemanticSearch runs the shared producer', () => {
  it('a query and role return the same ids and the SemanticSearchResponse shape over both transports', async () => {
    const { direct, relay } = await bothTransports({ query: 'invoice', role: 'button' });

    expect(ids(direct)).toEqual(['save']);
    expect(ids(relay)).toEqual(ids(direct));
    expect(Object.keys(relay.data!).sort()).toEqual(RESPONSE_KEYS);
    expect(relay.data!.query).toBe('invoice');
    expect(relay.data!.scannedCount).toBe(direct.data!.scannedCount);
    expect((relay.data!.bestMatch as { element: { id: string } }).element.id).toBe('save');
  });

  it('the query is honoured: a query matching no element returns none over the relay', async () => {
    const { direct, relay } = await bothTransports({ query: 'zzz-no-such-text' });

    expect(ids(direct)).toEqual([]);
    expect(ids(relay)).toEqual([]);
    expect(relay.data!.bestMatch).toBeNull();
  });

  it('a role alone reports the same rows and roles over both transports', async () => {
    const { direct, relay } = await bothTransports({
      query: 'invoice',
      role: 'link',
      threshold: 0,
    });

    expect(ids(direct)).toEqual(['docs']);
    expect(relay.data!.results).toEqual(
      direct.data!.results!.map((r) =>
        expect.objectContaining({
          element: expect.objectContaining({ id: r.element.id, role: r.element.role }),
        })
      )
    );
  });
});
