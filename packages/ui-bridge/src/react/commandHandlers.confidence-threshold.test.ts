/**
 * The relay honours a caller's `confidenceThreshold` with and without
 * `withDiff`. The diff path used to drop it and match at the default.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry } from '../core/registry';
import { executeCommand, type BridgeAccess } from './commandHandlers';

describe('relay — a caller confidenceThreshold', () => {
  afterEach(() => {
    getGlobalRegistry().clear();
    document.body.innerHTML = '';
  });

  it.each([
    ['aiExecute', {}],
    ['aiExecute', { withDiff: true }],
    ['executeWithDiff', {}],
  ])(
    '%s %j refuses a click whose match cannot meet it',
    async (command, extra) => {
      const button = document.createElement('button');
      button.textContent = 'Publish';
      let clicks = 0;
      button.addEventListener('click', () => clicks++);
      document.body.appendChild(button);
      const registry = getGlobalRegistry();
      registry.registerElement('publish-button', button, {
        type: 'button',
        label: 'Publish',
        actions: ['click'],
      });
      const bridge: BridgeAccess = {
        elements: registry.getAllElements(),
        components: [],
        workflows: [],
        getElement: (id) => registry.getElement(id),
      };

      const result = (await executeCommand(
        command,
        { instruction: 'click Publish', confidenceThreshold: 1.01, settleTimeout: 200, ...extra },
        bridge
      )) as { success?: boolean; error?: string };

      expect(result).toMatchObject({ success: false, error: 'Best match confidence too low' });
      expect(clicks).toBe(0);
    },
    30_000
  );
});
