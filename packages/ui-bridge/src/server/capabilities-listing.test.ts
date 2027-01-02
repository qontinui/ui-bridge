/**
 * The capability listings advertise only routes that exist.
 *
 * `getCapabilities` (`GET /capabilities`) is how an agent discovers what the SDK
 * serves. Both listings kept advertising routes long after their handlers were
 * deleted: the eight `/ai/media/*` routes and `/control/get-element-images`,
 * whose handlers were removed in the same commit, 2d35d0d (2026-05-14).
 * Measured live in plan
 * 2026-10-13-image-generation-and-visual-judgment Phase 1, a caller that
 * believed the listing got a 404 from the SDK route adapter, or a 30 s timeout
 * through a WebSocket-relayed app. The plan's D6 retires the media family
 * without a successor.
 *
 * The general invariant is that each listing advertises exactly what is served:
 * every route the SDK's route table (`UI_BRIDGE_ROUTES`) declares and the two
 * SSE streams the HTTP adapters serve ahead of that table (`express.ts`,
 * `nextjs.ts`, `standalone.ts`), and nothing else.
 */

import { describe, expect, it } from 'vitest';
import { createHandlers } from './handlers';
import { createRelayHandlers } from './relay-handlers';
import { CommandRelay } from './command-relay';
import { UI_BRIDGE_ROUTES, type CapabilitiesResponse } from './types';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';

/** Served by the HTTP adapters before the route table is consulted. */
const ADAPTER_SERVED = ['GET /control/events/stream', 'GET /control/changes/stream'];

const DECLARED = new Set([
  ...UI_BRIDGE_ROUTES.map((route) => `${route.method} ${route.path}`),
  ...ADAPTER_SERVED,
]);

function advertised(listing: CapabilitiesResponse): string[] {
  return Object.values(listing.categories).flatMap((category) =>
    category.endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`)
  );
}

async function serverListing(): Promise<CapabilitiesResponse> {
  const registry = new UIBridgeRegistry();
  // No idle detector: its debounced DOM scans would outlive this file's jsdom.
  const handlers = createHandlers(registry, new DefaultActionExecutor(registry), {
    idleDetection: false,
  });
  const response = await handlers.getCapabilities();
  expect(response.success).toBe(true);
  return response.data!;
}

async function relayListing(): Promise<CapabilitiesResponse> {
  // Own globalThis-key prefix: CommandRelay persists state on globalThis.
  const relay = new CommandRelay({
    globalPrefix: `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`,
  });
  const response = await createRelayHandlers(relay).getCapabilities();
  expect(response.success).toBe(true);
  return response.data!;
}

describe.each([
  ['server handlers', serverListing],
  ['relay handlers', relayListing],
])('%s · getCapabilities', (_transport, readListing) => {
  it('advertises no /ai/media route and no media category', async () => {
    const listing = await readListing();
    const endpoints = advertised(listing);
    // The listing was read, not empty: an empty one would pass vacuously.
    expect(endpoints.length).toBeGreaterThan(5);
    expect(endpoints.filter((endpoint) => endpoint.includes(' /ai/media'))).toEqual([]);
    expect(Object.keys(listing.categories)).not.toContain('media');
  });

  it('advertises only routes the SDK declares', async () => {
    const listing = await readListing();
    expect(advertised(listing).filter((endpoint) => !DECLARED.has(endpoint))).toEqual([]);
  });

  it('advertises every route the SDK declares, once', async () => {
    expect(advertised(await readListing()).sort()).toEqual([...DECLARED].sort());
  });

  it('describes every endpoint, under a category that says what it holds', async () => {
    const { categories } = await readListing();
    expect(categories).not.toHaveProperty('other');
    for (const [name, category] of Object.entries(categories)) {
      expect(category.description, name).toMatch(/\w/);
      for (const { path, description } of category.endpoints) {
        expect(description, path).toMatch(/\w \w/);
      }
    }
  });

  it('says what each read of the change buffer reads', async () => {
    const endpoints = Object.values((await readListing()).categories).flatMap((c) => c.endpoints);
    const text = (path: string) => endpoints.find((e) => e.path === path)!.description;
    expect(text('/control/changes/since')).toContain('execute-with-diff');
    for (const read of ['drain', 'size']) {
      expect(text(`/ai/change-buffer/${read}`)).toMatch(/over the relay.*page mutations/i);
    }
  });

  it('describes POST /control/batch-execute with every step kind it runs', async () => {
    const listing = await readListing();
    const batch = Object.values(listing.categories)
      .flatMap((category) => category.endpoints)
      .filter(
        (endpoint) => endpoint.method === 'POST' && endpoint.path === '/control/batch-execute'
      );
    expect(batch.map((endpoint) => endpoint.description)).toEqual([
      'Execute an ordered batch of action, componentAction, wait and snapshot steps',
    ]);
  });
});
