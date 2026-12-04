/**
 * `aiSemanticSearch` filters by role through the one role-query rule
 * (`requestedRole` / `roleAttrForMatching` in `core/aria-role`): the first
 * recognised token, ASCII case-insensitive, and a blank requested role names
 * no role, so it leaves the results unfiltered.
 *
 * Plan: 2026-12-01-ui-bridge-559-role-rule-review-follow-ups (item 5).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';

function makeHandlers() {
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

function register(id: string, tag: string, role: string, label: string): void {
  const el = document.createElement(tag);
  el.setAttribute('role', role);
  el.textContent = label;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, {
    type: tag === 'a' ? 'link' : 'button',
    label,
    role,
  });
}

async function searchIds(role: string): Promise<string[]> {
  const res = (await makeHandlers().aiSemanticSearch!({ query: 'item', threshold: 0, role })) as {
    success: boolean;
    data?: { results: Array<{ element: { id: string } }> };
  };
  expect(res.success).toBe(true);
  return res.data!.results.map((r) => r.element.id).sort();
}

beforeEach(() => {
  resetGlobalRegistry();
  register('save', 'button', 'button', 'Save item');
  register('docs', 'a', 'link', 'Docs item');
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

describe('aiSemanticSearch role filter uses the one role rule', () => {
  it('a token-list role finds its first recognised token', async () => {
    expect(await searchIds('x-custom button')).toEqual(['save']);
  });

  it('a whitespace-only role leaves the results unfiltered', async () => {
    expect(await searchIds('   ')).toEqual(['docs', 'save']);
  });

  it('a KELVIN SIGN is not folded to k, so LIN\\u212A finds no link', async () => {
    expect(await searchIds('LIN\u212A')).toEqual([]);
    // Control: the ASCII spelling does find it.
    expect(await searchIds('LINK')).toEqual(['docs']);
  });

  // The element side is read by the same rule: an element whose role is a
  // mixed-case token list is found by the role its first recognised token names.
  // The filter reads the registration `role` option, not the DOM attribute, so
  // this element carries the token list in the option alone.
  it('an element role token list is matched by its first recognised token', async () => {
    const el = document.createElement('button');
    el.textContent = 'Mixed item';
    document.body.appendChild(el);
    getGlobalRegistry().registerElement('mixed', el, {
      type: 'button',
      label: 'Mixed item',
      role: 'x-custom Button',
    });
    expect(await searchIds('button')).toEqual(['mixed', 'save']);
  });
});
