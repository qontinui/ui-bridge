// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * The two semantic-search surfaces find the same elements by role.
 *
 * `@qontinui/ui-bridge`'s own `aiSemanticSearch` (`src/server/handlers.ts`)
 * reads the registry's live rows; this package's searches the engine's
 * semantic snapshot (`SemanticSnapshotManager.convertElement`). Both read the
 * ONE rule, `semanticRole(registeredRowRole(el, hint), type)` from
 * `@qontinui/ui-bridge/core`. This runs both over the same real registry, for
 * rows where a separate rule on either side would disagree, and pins the
 * answer as well as the agreement.
 *
 * Plan: 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (review
 * round 2).
 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UIBridgeRegistry, type ElementType } from '@qontinui/ui-bridge/core';
import type { SemanticSearchCriteria } from '@qontinui/ui-bridge/ai';
import {
  createHandlers as createEngineHandlers,
  type ActionExecutorLike as EngineActionExecutorLike,
  type RegistryLike as EngineRegistryLike,
} from '@qontinui/ui-bridge/server';
import { createHandlers, type ActionExecutorLike } from './handlers';
import { liveRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { polyfillCssEscape } from './__fixtures__/css-escape';

// jsdom has no `CSS.escape`, which the registry uses to build a selector for
// the registered id; the engine package polyfills it in its test setup. The
// ids here are plain word characters, so escaping them is the identity.
beforeAll(polyfillCssEscape);

afterEach(() => {
  document.body.innerHTML = '';
});

const executor: ActionExecutorLike = makeActionExecutorLike();

function build(): UIBridgeRegistry {
  const reg = new UIBridgeRegistry();
  const add = (
    id: string,
    el: HTMLElement,
    type: ElementType,
    role?: string,
    parent: HTMLElement = document.body
  ): void => {
    el.textContent = `${id} item`;
    parent.appendChild(el);
    reg.registerElement(id, el, { type, label: `${id} item`, role });
  };

  // An unrecognised live role with a recognised hint: the row role is
  // recognised-first across live and hint (`registeredRowRole`), so the hint
  // (`button`) wins over the live `x-a`, and over the kind's implied textbox.
  const a1 = document.createElement('div');
  a1.setAttribute('role', 'x-a');
  add('a1', a1, 'input', 'button');

  // A list of unrecognised tokens: the row role is getRole's first token.
  const a2 = document.createElement('div');
  a2.setAttribute('role', 'x-a x-b');
  add('a2', a2, 'custom');

  // A <legend> computes `legend`, which ARIA does not list: a custom role.
  const fieldset = document.createElement('fieldset');
  document.body.appendChild(fieldset);
  add('legend', document.createElement('legend'), 'custom', undefined, fieldset);

  // A native <button> registered as a kind that implies no role.
  add('nativecustom', document.createElement('button'), 'custom');

  // An <a href> registered as a button, with no role option: the tag's
  // implicit role (link) wins over the registered kind.
  const anchor = document.createElement('a');
  anchor.setAttribute('href', '#x');
  add('anchor', anchor, 'button');

  // An <a href> registered with the role option `button`: the tag's implicit
  // role (link) beats the registration hint (`registeredRowRole`).
  const hintedAnchor = document.createElement('a');
  hintedAnchor.setAttribute('href', '#y');
  add('hintedanchor', hintedAnchor, 'custom', 'button');

  // An <a href role="x-a"> with the role option `button`: an unrecognised
  // role token does not hide the tag's implicit role (link), which beats the
  // hint (`registeredRowRole`).
  const xaLink = document.createElement('a');
  xaLink.setAttribute('href', '#z');
  xaLink.setAttribute('role', 'x-a');
  add('xalink', xaLink, 'custom', 'button');

  // An <li> registered as type menuitem with no role option: the recognised
  // tag-implicit row role (listitem) beats the registered kind
  // (`semanticRole`'s docstring).
  const list = document.createElement('ul');
  document.body.appendChild(list);
  add('li', document.createElement('li'), 'menuitem', undefined, list);

  return reg;
}

type Results = { success: boolean; data?: { results: Array<{ element: { id: string } }> } };

/** The one handler both surfaces are compared on. */
type SemanticSearchSurface = {
  aiSemanticSearch?: (criteria: SemanticSearchCriteria) => Promise<unknown>;
};

async function ids(handlers: SemanticSearchSurface, role: string): Promise<string[]> {
  const res = (await handlers.aiSemanticSearch!({
    query: 'item',
    threshold: 0,
    role,
  })) as Results;
  expect(res.success).toBe(true);
  return res.data!.results.map((r) => r.element.id).sort();
}

const CASES: Array<[role: string, expected: string[]]> = [
  ['button', ['a1', 'nativecustom']],
  ['link', ['anchor', 'hintedanchor', 'xalink']],
  ['textbox', []],
  ['x-a', ['a2']],
  ['x-a x-b', []],
  ['legend', ['legend']],
  ['listitem', ['li']],
  ['menuitem', []],
];

describe('engine and server aiSemanticSearch agree on role', () => {
  it.each(CASES)('role %j finds %j on both surfaces', async (role, expected) => {
    const reg = build();
    const engineRegistry: EngineRegistryLike = {
      getAllElements: () => reg.getAllElements(),
      getElement: (id) => reg.getElement(id),
      getAllComponents: () => reg.getAllComponents(),
      getComponent: (id) => reg.getComponent(id),
      getComponentState: (id) => reg.getComponentState?.(id) ?? null,
      createSnapshot: () =>
        reg.createSnapshot() as ReturnType<EngineRegistryLike['createSnapshot']>,
    };
    const engineExecutor: EngineActionExecutorLike = {
      executeAction: async () => ({ success: true }),
      executeComponentAction: async () => ({ success: true }),
    };
    const engine = createEngineHandlers(engineRegistry, engineExecutor, { idleDetection: false });
    const server = createHandlers(liveRegistryLike(reg), executor);

    const engineIds = await ids(engine, role);
    const serverIds = await ids(server, role);
    expect({ engine: engineIds, server: serverIds }).toEqual({
      engine: expected,
      server: expected,
    });
  });
});
