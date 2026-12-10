// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * The server package's `aiSemanticSearch` finds an element by its live role.
 *
 * It searches a semantic snapshot built by `@qontinui/ui-bridge`'s
 * `SemanticSnapshotManager`, whose `convertElement` used to set every row's
 * `role` to the implicit role of its kind and so discarded the role the
 * control row already carries (`serializeRegisteredElement`'s row role,
 * `registeredRowRole` in `@qontinui/ui-bridge`'s `core/a11y` — its docstring
 * states the order). A `<div role="button">` registered without the `role`
 * option therefore had no role a search could match.
 *
 * The rows come from a real `UIBridgeRegistry` over a jsdom element, so the
 * row role is the one the engine computes from the live DOM.
 *
 * Plan: 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 2).
 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UIBridgeRegistry } from '@qontinui/ui-bridge/core';
import { createHandlers, type ActionExecutorLike, type RegistryLike } from './handlers';

const executor: ActionExecutorLike = {
  executeAction: async () => ({ success: true }) as never,
  executeComponentAction: async () => ({ success: true }),
};

// jsdom has no `CSS.escape`, which the registry uses to build a selector for
// the registered id; the engine package polyfills it in its test setup. The
// ids here are plain word characters, so escaping them is the identity.
beforeAll(() => {
  const g = globalThis as unknown as { CSS?: { escape?: (s: string) => string } };
  g.CSS ??= {};
  g.CSS.escape ??= (s: string) => s;
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('server aiSemanticSearch reads the live role', () => {
  it('a <div role="button"> registered without the role option is found by button', async () => {
    const reg = new UIBridgeRegistry();
    const div = document.createElement('div');
    div.setAttribute('role', 'button');
    div.textContent = 'Div item';
    document.body.appendChild(div);
    // `custom` implies no role, so only the live attribute can make it a button.
    reg.registerElement('divbutton', div, { type: 'custom' as never, label: 'Div item' });

    const handlers = createHandlers(reg as unknown as RegistryLike, executor);
    const res = (await handlers.aiSemanticSearch!({
      query: 'item',
      threshold: 0,
      role: 'button',
    })) as {
      success: boolean;
      data?: { results: Array<{ element: { id: string } }> };
    };
    expect(res.success).toBe(true);
    expect(res.data!.results.map((r) => r.element.id)).toEqual(['divbutton']);
  });

  // A pin, not a regression test of this plan's change: the base's
  // implicit-role-only `convertElement` found this button too. It fails if the
  // unrecognised `x-cta` reaches the row role ahead of both the tag's implicit
  // role and the registered kind's.
  it('a <button role="x-cta"> registered as button is found by button', async () => {
    const reg = new UIBridgeRegistry();
    const el = document.createElement('button');
    el.setAttribute('role', 'x-cta');
    el.textContent = 'Cta item';
    document.body.appendChild(el);
    // An unrecognised `role` token falls back to the tag's implicit role: the
    // row role is the <button>'s `button` (`registeredRowRole`), so `x-cta`
    // does not hide it.
    reg.registerElement('cta', el, { type: 'button', label: 'Cta item' });

    const handlers = createHandlers(reg as unknown as RegistryLike, executor);
    const res = (await handlers.aiSemanticSearch!({
      query: 'item',
      threshold: 0,
      role: 'button',
    })) as {
      success: boolean;
      data?: { results: Array<{ element: { id: string } }> };
    };
    expect(res.success).toBe(true);
    expect(res.data!.results.map((r) => r.element.id)).toEqual(['cta']);
  });
});
