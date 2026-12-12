// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * The server package's `getElements` / `getElement` (`/control/elements`,
 * `/control/element/:id`) answer serialized rows (`serializeRegisteredElement`
 * in `@qontinui/ui-bridge`), so each row's `role` is the registered row role —
 * `registeredRowRole`: an explicit recognised role, then the tag's implicit
 * W3C role, then the registration hint, then an unrecognised computed role,
 * then the raw hint (no kind fallback) — the same value the engine's rows carry.
 *
 * They used to return the raw `RegisteredElement` objects, whose `role` is the
 * bare registration hint: an `<a href>` registered with role `button` read
 * `button`, and an element registered without the option read no role.
 *
 * Plan: 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561
 * (Phase 2, item 8).
 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UIBridgeRegistry } from '@qontinui/ui-bridge/core';
import { createHandlers, type ActionExecutorLike } from './handlers';
import { liveRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { polyfillCssEscape } from './__fixtures__/css-escape';

const executor: ActionExecutorLike = makeActionExecutorLike();

// jsdom has no `CSS.escape`, which the registry uses to build a selector for
// the registered id; the ids here are plain word characters.
beforeAll(polyfillCssEscape);

afterEach(() => {
  document.body.innerHTML = '';
});

function registry(): UIBridgeRegistry {
  const reg = new UIBridgeRegistry();
  const div = document.createElement('div');
  div.setAttribute('role', 'x-a');
  div.textContent = 'Div action';
  document.body.appendChild(div);
  reg.registerElement('xdiv', div, {
    type: 'custom',
    label: 'Div action',
    role: 'button',
  });

  const link = document.createElement('a');
  link.setAttribute('href', '#docs');
  link.textContent = 'Docs';
  document.body.appendChild(link);
  reg.registerElement('alink', link, { type: 'button', label: 'Docs', role: 'button' });
  return reg;
}

describe('server-package element rows carry the registered row role', () => {
  it('getElements answers serialized rows with the registered row role', async () => {
    const handlers = createHandlers(liveRegistryLike(registry()), executor);
    const res = await handlers.getElements();
    expect(res.success).toBe(true);
    const rows = res.data ?? [];
    const roles = Object.fromEntries(rows.map((r) => [r.id, r.role]));
    expect(roles).toEqual({ xdiv: 'button', alink: 'link' });
    // A serialized row, not the live entry: no DOM node rides the wire.
    expect(rows.every((r) => !('element' in r) || r.element === undefined)).toBe(true);
  });

  it('getElement answers the same row', async () => {
    const handlers = createHandlers(liveRegistryLike(registry()), executor);
    const xdiv = await handlers.getElement('xdiv');
    const alink = await handlers.getElement('alink');
    expect((xdiv.data as { role?: string }).role).toBe('button');
    expect((alink.data as { role?: string }).role).toBe('link');
  });
});
