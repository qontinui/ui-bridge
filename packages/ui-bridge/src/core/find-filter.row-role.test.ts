/**
 * The find/discover role filter (`applyCanonicalFindFilter`'s `role`) matches
 * on the one row rule `UIBridgeRegistry.searchElements` uses:
 * `semanticRole(registeredRowRole(element, hint), type)` against the requested
 * role (`requestedRole`).
 *
 * It used to accept a row whose registration hint, type, or kind-implied role
 * named the requested role, so `find({ role: 'button' })` returned an
 * `<a href>` registered with role `button` — a row whose reported role is
 * `link` (`registeredRowRole` reads the tag's implicit role before the hint).
 * The kind fallback for a role-less element stays, through `semanticRole`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from './registry';
import { applyCanonicalFindFilter, type FindFilterableElement } from './find-filter';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

beforeEach(() => {
  resetGlobalRegistry();
  const link = document.createElement('a');
  link.setAttribute('href', '#docs');
  link.textContent = 'Docs';
  document.body.appendChild(link);
  getGlobalRegistry().registerElement('docs-link', link, {
    type: 'button',
    label: 'Docs',
    role: 'button',
  });

  const div = document.createElement('div');
  div.textContent = 'Save';
  document.body.appendChild(div);
  getGlobalRegistry().registerElement('save-div', div, { type: 'button', label: 'Save' });
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

function filterIds(role: string): string[] {
  const rows = getGlobalRegistry().getAllElements() as unknown as FindFilterableElement[];
  return applyCanonicalFindFilter(rows, { role })
    .map((e) => e.id as string)
    .sort();
}

async function findIds(role: string): Promise<string[]> {
  const res = (await executeCommand('find', { role }, emptyBridge)) as {
    elements: Array<{ id: string }>;
  };
  return res.elements.map((e) => e.id).sort();
}

describe('the find role filter follows the registered row role', () => {
  it('an <a href> registered with role button is not a button; it is a link', async () => {
    expect(filterIds('button')).not.toContain('docs-link');
    expect(filterIds('link')).toEqual(['docs-link']);
    expect(filterIds('LINK')).toEqual(['docs-link']);
    expect(await findIds('button')).not.toContain('docs-link');
    expect(await findIds('link')).toEqual(['docs-link']);
  });

  it('a role-less <div> registered type button with no role is still a button', async () => {
    expect(filterIds('button')).toEqual(['save-div']);
    expect(await findIds('button')).toEqual(['save-div']);
  });

  it('the role find matches is the role find reports', async () => {
    const res = (await executeCommand('find', { role: 'link' }, emptyBridge)) as {
      elements: Array<{ id: string; role?: string }>;
    };
    expect(res.elements.map((e) => [e.id, e.role])).toEqual([['docs-link', 'link']]);
  });
});
