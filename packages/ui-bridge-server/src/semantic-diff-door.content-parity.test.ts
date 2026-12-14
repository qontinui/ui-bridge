// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * This package's two `/ai/diff` handler sets report the same non-empty
 * `contentChanges` as `@qontinui/ui-bridge`'s in-process door, for the same
 * page read twice (plan `2026-12-13-game-bridge-followups-residue`, Phase 1,
 * review round 1).
 *
 * `contentChanges` is computed only for a content element, which the door
 * recognises by the `category` and `contentMetadata` the registry's own
 * snapshot (`registry.createSnapshot()`) carries. Every door diffs that
 * snapshot; `semantic-diff-door.doors.test.ts` pins the relay against the
 * in-process door on the same kind of page.
 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UIBridgeRegistry } from '@qontinui/ui-bridge/core';
import type { SemanticDiff } from '@qontinui/ui-bridge/ai';
import {
  createHandlers as createEngineHandlers,
  type ActionExecutorLike as EngineActionExecutorLike,
  type RegistryLike as EngineRegistryLike,
} from '@qontinui/ui-bridge/server';
import { createAIHandlers, createHandlers } from './handlers';
import { liveRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { polyfillCssEscape } from './__fixtures__/css-escape';

// jsdom has no `CSS.escape`, which the registry uses to build a selector for
// the registered id; the id here is plain word characters.
beforeAll(polyfillCssEscape);

afterEach(() => {
  document.body.innerHTML = '';
});

/** The one route every door is compared on. */
type DiffRoute = {
  getSemanticDiff: () => Promise<{ success: boolean; error?: string; data?: SemanticDiff | null }>;
};

/** The engine's in-process handlers over `reg`, as a host serving it would build them. */
function engineDoor(reg: UIBridgeRegistry): DiffRoute {
  const registry: EngineRegistryLike = {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    getComponentState: (id) => reg.getComponentState?.(id) ?? null,
    createSnapshot: () => reg.createSnapshot() as ReturnType<EngineRegistryLike['createSnapshot']>,
  };
  const executor: EngineActionExecutorLike = {
    executeAction: async () => ({ success: true }),
    executeComponentAction: async () => ({ success: true }),
  };
  return createEngineHandlers(registry, executor, { idleDetection: false });
}

describe('a content element whose text changes', () => {
  it('gives the same non-empty contentChanges on the engine door and on both handler sets here', async () => {
    const reg = new UIBridgeRegistry();
    const count = document.createElement('p');
    count.textContent = '3 items in your cart';
    document.body.appendChild(count);
    // As the content scanner registers one: category `content`, with `contentMetadata`.
    reg.registerContentElement('cart-count', count, {
      contentType: 'paragraph',
      contentMetadata: { contentRole: 'body-text' },
      label: '3 items in your cart',
    });
    const doors: Record<string, DiffRoute> = {
      engine: engineDoor(reg),
      createHandlers: createHandlers(liveRegistryLike(reg), makeActionExecutorLike()),
      createAIHandlers: createAIHandlers(liveRegistryLike(reg), makeActionExecutorLike()),
    };

    for (const door of Object.values(doors)) await door.getSemanticDiff();
    count.textContent = '4 items in your cart';
    const changes: Record<string, SemanticDiff['contentChanges']> = {};
    for (const [name, door] of Object.entries(doors)) {
      const response = await door.getSemanticDiff();
      expect(response.success, response.error).toBe(true);
      changes[name] = response.data?.contentChanges;
    }

    expect(changes.engine?.textChanges).toEqual([
      {
        elementId: 'cart-count',
        contentType: 'body-text',
        oldText: '3 items in your cart',
        newText: '4 items in your cart',
        changeType: 'modified',
      },
    ]);
    expect(changes).toEqual({
      engine: changes.engine,
      createHandlers: changes.engine,
      createAIHandlers: changes.engine,
    });
  });
});
