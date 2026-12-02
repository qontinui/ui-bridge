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
  // The element carries no `role` attribute, so the filter falls back to the
  // registration `role` option, which holds the token list alone.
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

// Plan 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 2): the
// filter reads the live `role` attribute, then the registration hint, then the
// implicit role of the kind — not the registration hint alone.
describe('aiSemanticSearch finds an element by its live or implicit role', () => {
  function registerBare(id: string, el: HTMLElement, type: string, label: string): void {
    el.textContent = label;
    document.body.appendChild(el);
    getGlobalRegistry().registerElement(id, el, { type: type as never, label });
  }

  it('a native <button> and a <div role="button">, registered without the role option, are found by button', async () => {
    registerBare('native', document.createElement('button'), 'button', 'Native item');
    const div = document.createElement('div');
    div.setAttribute('role', 'button');
    // `custom` implies no role, so only the live attribute can make it a button.
    registerBare('divbutton', div, 'custom', 'Div item');
    expect(await searchIds('button')).toEqual(['divbutton', 'native', 'save']);
  });

  it('a native <button> registered as type custom is found by button', async () => {
    // `custom` implies no role and there is no `role` attribute, so only the
    // tag's implicit role (the computed role) makes it a button.
    registerBare('nativecustom', document.createElement('button'), 'custom', 'Native item');
    expect(await searchIds('button')).toEqual(['nativecustom', 'save']);
  });

  it('a <button role="x-cta"> registered as button is found by button', async () => {
    // ARIA falls back from an unrecognised role to the implicit role, so the
    // custom role does not hide the button; it stays findable as written too.
    const el = document.createElement('button');
    el.setAttribute('role', 'x-cta');
    registerBare('cta', el, 'button', 'Cta item');
    expect(await searchIds('button')).toEqual(['cta', 'save']);
  });

  it('a custom role with no implicit role behind it is found as written', async () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-cta');
    registerBare('ctadiv', el, 'custom', 'Cta item');
    expect(await searchIds('X-CTA')).toEqual(['ctadiv']);
  });

  it('the live role attribute beats a stale registration hint', async () => {
    const div = document.createElement('div');
    div.setAttribute('role', 'link');
    div.textContent = 'Stale item';
    document.body.appendChild(div);
    getGlobalRegistry().registerElement('stale', div, {
      type: 'custom' as never,
      label: 'Stale item',
      role: 'button',
    });
    expect(await searchIds('link')).toEqual(['docs', 'stale']);
    expect(await searchIds('button')).toEqual(['save']);
  });
});
