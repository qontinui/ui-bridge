/**
 * `/control/elements` and `/control/element/:id` (the engine's `createHandlers`
 * `getElements` / `getElement`, both through `materializeElements`) report the
 * registered row role — `registeredRowRole` (`core/a11y`): an explicit
 * recognised role, then the tag's implicit W3C role, then the registration
 * hint, then an unrecognised computed role, then the raw hint — the same value
 * `serializeRegisteredElement` reports for the element. There is no kind
 * fallback: a role-less element registered with no hint reports no role.
 *
 * `materializeElements` used to report `computeRoleSafe` of the live element
 * alone, with no hint fallback, and only for an `HTMLElement` of the current
 * realm, so an `<svg>` row carried no role at all.
 *
 * Plan: 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561
 * (Phase 2, item 1).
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

async function rowRoles(): Promise<Record<string, string | undefined>> {
  const res = await makeHandlers().getElements();
  expect(res.success).toBe(true);
  const rows = res.data as unknown as Array<{ id: string; role?: string }>;
  return Object.fromEntries(rows.map((r) => [r.id, r.role]));
}

beforeEach(() => {
  resetGlobalRegistry();
  const reg = getGlobalRegistry();

  // An unrecognised live token: the recognised registration hint answers.
  const div = document.createElement('div');
  div.setAttribute('role', 'x-a');
  div.textContent = 'Div action';
  document.body.appendChild(div);
  reg.registerElement('xdiv', div, {
    type: 'custom' as never,
    label: 'Div action',
    role: 'button',
  });

  // A tag's implicit role beats the hint (W3C first).
  const link = document.createElement('a');
  link.setAttribute('href', '#docs');
  link.textContent = 'Docs';
  document.body.appendChild(link);
  reg.registerElement('alink', link, { type: 'button', label: 'Docs', role: 'button' });

  // An `<svg>` is no `HTMLElement`; its live role is read all the same.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('role', 'img');
  document.body.appendChild(svg);
  reg.registerElement('chart', svg as unknown as HTMLElement, {
    type: 'custom' as never,
    label: 'Chart',
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

describe('/control/elements rows carry the registered row role', () => {
  it('a <div role="x-a"> registered with role button reports button', async () => {
    expect((await rowRoles()).xdiv).toBe('button');
  });

  it('an <a href> registered with role button reports link', async () => {
    expect((await rowRoles()).alink).toBe('link');
  });

  it('an <svg role="img"> row reports img', async () => {
    expect((await rowRoles()).chart).toBe('img');
  });

  it('/control/element/:id reports the same role', async () => {
    const handlers = makeHandlers();
    const xdiv = await handlers.getElement('xdiv');
    const alink = await handlers.getElement('alink');
    expect((xdiv.data as { role?: string }).role).toBe('button');
    expect((alink.data as { role?: string }).role).toBe('link');
  });

  it('matches the registry serializer row for row', async () => {
    const serialized = Object.fromEntries(
      getGlobalRegistry()
        .createSnapshot()
        .elements.map((e) => [e.id, (e as { role?: string }).role])
    );
    expect(await rowRoles()).toEqual(serialized);
  });
});
