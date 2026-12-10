/**
 * `aiSemanticSearch` filters by role through the one role rule
 * (`requestedRole` / `roleAttrForMatching`, exported by
 * `@qontinui/ui-bridge/core`): the first recognised token wins, matching is
 * ASCII case-insensitive, and a blank requested role names no role, so it
 * leaves the results unfiltered. The engine's own handler
 * (`@qontinui/ui-bridge`'s `src/server/handlers.ts`) reads it the same way.
 *
 * Plan: 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 1).
 */

import { describe, expect, it } from 'vitest';
import type { DiscoveredElement } from '@qontinui/ui-bridge/control';
import { createHandlers, type ActionExecutorLike, type RegistryLike } from './handlers';

function row(id: string, type: string, role: string | undefined, label: string): DiscoveredElement {
  return {
    id,
    type,
    label,
    tagName: type === 'link' ? 'a' : 'button',
    role,
    actions: ['click'],
    registered: true,
    state: { visible: true, enabled: true, focused: false, textContent: label },
  } as unknown as DiscoveredElement;
}

function registry(elements: DiscoveredElement[]): RegistryLike {
  return {
    getAllElements: () => elements,
    getElement: (id: string) => elements.find((e) => e.id === id),
    getAllComponents: () => [],
    getComponent: () => undefined,
    findElements: () => [],
    createSnapshot: () =>
      ({ elements, components: [], workflows: [], timestamp: 0 }) as unknown as ReturnType<
        RegistryLike['createSnapshot']
      >,
  } as unknown as RegistryLike;
}

const executor: ActionExecutorLike = {
  executeAction: async () => ({ success: true }) as never,
  executeComponentAction: async () => ({ success: true }),
};

async function searchIds(elements: DiscoveredElement[], role: string): Promise<string[]> {
  const handlers = createHandlers(registry(elements), executor);
  const res = (await handlers.aiSemanticSearch!({ query: 'item', threshold: 0, role })) as {
    success: boolean;
    data?: { results: Array<{ element: { id: string } }> };
  };
  expect(res.success).toBe(true);
  return res.data!.results.map((r) => r.element.id).sort();
}

const ROWS = [
  row('save', 'button', 'button', 'Save item'),
  row('docs', 'link', 'link', 'Docs item'),
];

describe('server aiSemanticSearch role filter uses the one role rule', () => {
  it('a token-list role finds its first recognised token', async () => {
    expect(await searchIds(ROWS, 'x-custom button')).toEqual(['save']);
  });

  it('a whitespace-only role leaves the results unfiltered', async () => {
    expect(await searchIds(ROWS, '   ')).toEqual(['docs', 'save']);
  });

  it('a KELVIN SIGN is not folded to k, so LIN\\u212A finds no link', async () => {
    expect(await searchIds(ROWS, 'LIN\u212A')).toEqual([]);
    // Control: the ASCII spelling does find it.
    expect(await searchIds(ROWS, 'LINK')).toEqual(['docs']);
  });
});

describe('server aiSemanticSearch type filter answers by kind family', () => {
  async function searchByType(elements: DiscoveredElement[], type: string): Promise<string[]> {
    const handlers = createHandlers(registry(elements), executor);
    const res = (await handlers.aiSemanticSearch!({ query: 'item', threshold: 0, type })) as {
      success: boolean;
      data?: { results: Array<{ element: { id: string } }> };
    };
    expect(res.success).toBe(true);
    return res.data!.results.map((r) => r.element.id).sort();
  }

  const FIELDS = [
    row('email', 'textbox', 'textbox', 'Email item'),
    row('country', 'combobox', 'combobox', 'Country item'),
    row('save', 'button', 'button', 'Save item'),
  ];

  it('a named type finds every kind in its family', async () => {
    expect(await searchByType(FIELDS, 'input')).toEqual(['email']);
    expect(await searchByType(FIELDS, 'Select')).toEqual(['country']);
    expect(await searchByType(FIELDS, 'button')).toEqual(['save']);
  });
});

describe('server aiSemanticSearch refuses a body with no query', () => {
  it('answers UB-VALIDATION-ERROR, not a raw TypeError', async () => {
    const handlers = createHandlers(registry(ROWS), executor);
    const res = (await handlers.aiSemanticSearch!({ threshold: 0 } as never)) as {
      success: boolean;
      code?: string;
      error?: string;
    };
    expect(res.success).toBe(false);
    expect(res.code).toBe('UB-VALIDATION-ERROR');
    expect(res.error).toMatch(/requires a string "query"/);
  });
});
