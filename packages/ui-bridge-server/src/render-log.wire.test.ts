/**
 * `GET /render-log` on an in-process server answers the entries of the render
 * log given to `createHandlers`.
 *
 * Plan: 2026-12-24-a-render-log-that-is-not-running-still-reads-as-empty-in-the-runner-and-has-no-way-into-createhandlers
 * (Phase 1).
 */

import { afterEach, expect, it } from 'vitest';
import { InMemoryRenderLogStorage, RenderLogManager } from '@qontinui/ui-bridge';
import { createHandlers, StandaloneServer, type RegistryLike } from './index';

let server: StandaloneServer | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

it('GET /render-log answers the given log', async () => {
  const storage = new InMemoryRenderLogStorage();
  await storage.append({ id: 'a', type: 'custom', timestamp: 100, data: { note: 'saved' } });
  const registry: RegistryLike = {
    getAllElements: () => [],
    getElement: () => undefined,
    getAllComponents: () => [],
    getComponent: () => undefined,
    createSnapshot: () => ({ timestamp: 0, elements: [], components: [], workflows: [] }),
  };
  const done = async () => ({ success: true, durationMs: 0, timestamp: 0 });
  const handlers = createHandlers(
    registry,
    { executeAction: done, executeComponentAction: done },
    { renderLog: new RenderLogManager({ storage }) }
  );
  server = new StandaloneServer(handlers, { port: 0, host: '127.0.0.1', log: () => {} });
  await server.start();
  const res = await fetch(`http://127.0.0.1:${server.getAddress()!.port}/ui-bridge/render-log`);
  expect(await res.json()).toMatchObject({
    success: true,
    data: [{ id: 'a', type: 'custom', data: { note: 'saved' } }],
  });
});
