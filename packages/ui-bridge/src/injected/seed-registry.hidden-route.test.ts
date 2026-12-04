/**
 * T7c — the injected seeder hands a heading's id from a route React hid
 * offscreen (`<Activity>` / `cacheComponents`: inline `display:none
 * !important`, node still connected) to the live route's heading, and a later
 * eviction of the hidden route does not take the live heading's row with it
 * (plan `2026-12-04-ui-bridge-hidden-route-incumbent-keeps-a-shared-id`, D5).
 *
 * Imports only modules that exist without the change.
 */

import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { observeAndSeed } from './seed-registry';

let stop: (() => void) | undefined;

// jsdom lays nothing out, and content discovery skips an element with no box.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 20)
  );
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const settle = () => new Promise((r) => setTimeout(r, 100));

const route = (text: string) => {
  const main = document.createElement('main');
  const h = document.createElement('h2');
  h.textContent = text;
  main.appendChild(h);
  return { main, h };
};

it('T7c the live heading takes the base id from a hidden seeded one, and keeps it when the hidden route leaves', async () => {
  const old = route('Recommendations queue');
  document.body.appendChild(old.main);
  const registry = new UIBridgeRegistry();
  stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
  const id = registry.getAllElements().find((e) => e.element === old.h)?.id as string;
  expect(id).toBeDefined();

  old.main.style.setProperty('display', 'none', 'important');
  const live = route('Recommendations queue');
  document.body.appendChild(live.main);
  await settle();

  expect(registry.getElement(id)?.element).toBe(live.h);
  expect(registry.getElement(`${id}-2`)).toBeUndefined();

  old.main.remove();
  await settle();
  expect(registry.getElement(id)?.element).toBe(live.h);
});
