/**
 * This package's element-action route applies the wire wait limits: a
 * `waitOptions.timeout` past 29000 ms is refused by name before the action
 * runs. The package once carried its own handlers, which forwarded
 * `waitOptions` to the executor unread.
 *
 * Plan: 2026-12-08-ui-bridge-action-waits-left-four-gaps-after-the-relay-wait-fix
 * (Phase 3).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createHandlers, StandaloneServer, type RegistryLike } from './index';

let server: StandaloneServer | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

/** POST a click with `timeout`; the answer, and how many actions the executor ran. */
async function click(timeout: number): Promise<{ body: unknown; ran: number }> {
  let ran = 0;
  const registry: RegistryLike = {
    getAllElements: () => [],
    getElement: (id) => ({ id, type: 'button', actions: ['click'] }),
    getAllComponents: () => [],
    getComponent: () => undefined,
    createSnapshot: () => ({ timestamp: 0, elements: [], components: [], workflows: [] }),
  };
  const handlers = createHandlers(registry, {
    executeAction: async () => {
      ran += 1;
      return { success: true, durationMs: 0, timestamp: 0 };
    },
    executeComponentAction: async () => ({ success: true, durationMs: 0, timestamp: 0 }),
  });
  server = new StandaloneServer(handlers, { port: 0, host: '127.0.0.1', log: () => {} });
  await server.start();
  const res = await fetch(
    `http://127.0.0.1:${server.getAddress()!.port}/ui-bridge/control/element/save/action`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'click', waitOptions: { timeout } }),
    }
  );
  return { body: await res.json(), ran };
}

describe('POST /control/element/:id/action', () => {
  it('refuses waitOptions.timeout 29001 as UB-VALIDATION-ERROR naming waitOptions', async () => {
    const { body, ran } = await click(29001);
    expect(body).toMatchObject({
      success: false,
      code: 'UB-VALIDATION-ERROR',
    });
    expect(JSON.stringify(body)).toContain('"field":"waitOptions"');
    expect(ran).toBe(0);
  });

  it('runs the action at the limit, 29000', async () => {
    const { body, ran } = await click(29000);
    expect(body).toMatchObject({ success: true });
    expect(ran).toBe(1);
  });
});
