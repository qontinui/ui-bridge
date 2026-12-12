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
import { createHandlers, type ActionExecutorLike, type RegistryLike } from '../server/handlers';
import type { ElementType } from '../core/types';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { SemanticSearchCriteria } from '../ai/types';
import { listener, relayDispatchingTo, relayIntoListener } from './__tests__/relay-into-listener';
import { runSemanticSearch, SemanticSearchRequestError } from '../ai/semantic-search';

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
  const executor: ActionExecutorLike = {
    executeAction: async () => ({ success: true }),
    executeComponentAction: async () => ({ success: true }),
  };
  return createHandlers(registryLike, executor, { idleDetection: false });
}

function register(id: string, el: HTMLElement, type: ElementType, label: string): void {
  el.textContent = label;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type, label });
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
  const relay = (await relayIntoListener().aiSemanticSearch(criteria, {})) as Envelope;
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

// A request with no string `query` used to reach `criteria.query.toLowerCase()`
// and throw a raw `TypeError` ("Cannot read properties of undefined"), which
// the HTTP handler reported as `AI_SEMANTIC_SEARCH_ERROR` and the relay as an
// untyped tab failure. It is now refused, typed, on every transport.
describe('a semantic search with no string query is refused, typed', () => {
  // type-boundary: the subject is criteria with no string query, which SemanticSearchCriteria forbids
  const MISSING = [
    {},
    { role: 'button' },
    { query: 42 },
    { query: null },
  ] as unknown as SemanticSearchCriteria[];

  it('the producer throws SemanticSearchRequestError (UB-VALIDATION-ERROR)', () => {
    for (const criteria of MISSING) {
      let thrown: unknown;
      try {
        runSemanticSearch(getGlobalRegistry(), criteria);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(SemanticSearchRequestError);
      expect((thrown as SemanticSearchRequestError).code).toBe('UB-VALIDATION-ERROR');
      expect((thrown as Error).message).toMatch(/string "query"/);
    }
  });

  it('the direct HTTP handler answers UB-VALIDATION-ERROR, not AI_SEMANTIC_SEARCH_ERROR', async () => {
    for (const criteria of MISSING) {
      const res = (await directHandlers().aiSemanticSearch!(criteria)) as {
        success: boolean;
        error?: string;
        code?: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe('UB-VALIDATION-ERROR');
      expect(res.error).toMatch(/string "query"/);
    }
  });

  it('the relay refuses it before anything is queued to a tab', async () => {
    const queued: string[] = [];
    const relay = relayDispatchingTo(async (action) => {
      queued.push(action);
      return { success: true };
    });
    for (const criteria of MISSING) {
      const res = (await relay.aiSemanticSearch(criteria, {})) as {
        success: boolean;
        error?: string;
        code?: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe('UB-VALIDATION-ERROR');
      expect(res.error).toMatch(/string "query"/);
    }
    expect(queued).toEqual([]);
  });

  it('a dispatcher reached directly answers the typed refusal instead of throwing', async () => {
    const res = await listener('aiSemanticSearch', { role: 'button' });
    expect(res).toEqual(expect.objectContaining({ success: false, code: 'UB-VALIDATION-ERROR' }));
    expect(res.error).toMatch(/string "query"/);
  });
});
