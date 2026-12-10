/**
 * Phase 2 — diagnostic catalog HTTP routes.
 *
 * Plan: 2026-05-18-ui-bridge-diagnostic-discipline-plan.md §8 (Phase 2).
 *
 * Boots a real StandaloneServer on an ephemeral port and exercises the two
 * new read-only catalog routes end-to-end (route registration + handler):
 *
 *   GET /diagnostics/catalog       -> whole catalog (agent bootstrap)
 *   GET /diagnostics/:code         -> one code's catalog entry
 *
 * Asserts: known code returns the same JSON the generated single-source
 * catalog holds; unknown code returns a 404-shaped APIResponse carrying a
 * canonical UiBridgeErrorCode (Phase 1 error() path); the pre-existing
 * `GET /diagnostics` SDK-state endpoint is untouched.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { StandaloneServer } from './standalone';
import { createHandlers } from './handlers';
import type { RegistryLike, ActionExecutorLike } from './handlers';
import {
  DIAGNOSTICS,
  UI_BRIDGE_ERROR_CODES,
  type DiagnosticEntry,
} from '@qontinui/ui-bridge/diagnostics';
import type { APIResponse } from './types';

/** One catalog entry as `catalogEntry` in handlers.ts builds it. */
type CatalogEntry = DiagnosticEntry & { code: string };

/**
 * A route's JSON body, typed. `res.json()` is untyped (`unknown` under node's
 * types, `any` under the DOM lib this test program loads for its jsdom files);
 * the cast names the envelope every route answers (`APIResponse`) and the
 * `data` shape the route's handler builds, and the assertions below check that
 * shape field by field.
 */
async function readBody<T>(res: Response): Promise<APIResponse<T>> {
  return (await res.json()) as APIResponse<T>;
}

/** The body's `data`, failing the test when the route sent none. */
function dataOf<T>(body: APIResponse<T>): T {
  if (body.data === undefined) throw new Error(`no data in ${JSON.stringify(body)}`);
  return body.data;
}

// Minimal stubs — the catalog handlers do not touch the registry/executor.
const registry: RegistryLike = {
  getAllElements: () => [],
  getElement: () => undefined,
  getAllComponents: () => [],
  getComponent: () => undefined,
  createSnapshot: () =>
    ({
      elements: [],
      components: [],
      workflows: [],
      timestamp: Date.now(),
    }) as unknown as ReturnType<RegistryLike['createSnapshot']>,
};

const actionExecutor: ActionExecutorLike = {
  executeAction: async () => ({ success: true }) as never,
  executeComponentAction: async () => ({ success: true }),
};

let server: StandaloneServer;
let base: string;

beforeAll(async () => {
  const handlers = createHandlers(registry, actionExecutor);
  server = new StandaloneServer(handlers, { port: 0, host: '127.0.0.1' });
  await server.start();
  const addr = server.getAddress();
  if (!addr) throw new Error('server did not bind');
  base = `http://127.0.0.1:${addr.port}/ui-bridge`;
});

afterAll(async () => {
  await server.stop();
});

describe('Phase 2 — GET /diagnostics/catalog', () => {
  it('returns every catalog code with the codes.json entry shape', async () => {
    const res = await fetch(`${base}/diagnostics/catalog`);
    expect(res.status).toBe(200);
    const body = await readBody<{ codes: CatalogEntry[]; count: number }>(res);
    expect(body.success).toBe(true);
    const data = dataOf(body);
    expect(data.count).toBe(UI_BRIDGE_ERROR_CODES.length);
    expect(Array.isArray(data.codes)).toBe(true);

    const returned = new Set(data.codes.map((c) => c.code));
    for (const code of UI_BRIDGE_ERROR_CODES) {
      expect(returned.has(code), `${code} missing from catalog`).toBe(true);
    }

    const sample = data.codes.find((c) => c.code === 'UB-ELEM-NOT-FOUND');
    if (!sample) throw new Error('UB-ELEM-NOT-FOUND missing from catalog');
    expect(sample.category).toBe(DIAGNOSTICS['UB-ELEM-NOT-FOUND'].category);
    expect(sample.description).toBe(DIAGNOSTICS['UB-ELEM-NOT-FOUND'].description);
    expect(sample.commonCauses).toEqual(DIAGNOSTICS['UB-ELEM-NOT-FOUND'].commonCauses);
    expect(sample.recoveryTemplate).toEqual(DIAGNOSTICS['UB-ELEM-NOT-FOUND'].recoveryTemplate);
  });
});

describe('Phase 2 — GET /diagnostics/:code', () => {
  it('returns a single code entry for a known code', async () => {
    const res = await fetch(`${base}/diagnostics/UB-ELEM-NOT-FOUND`);
    expect(res.status).toBe(200);
    const body = await readBody<CatalogEntry>(res);
    expect(body.success).toBe(true);
    const data = dataOf(body);
    expect(data.code).toBe('UB-ELEM-NOT-FOUND');
    expect(data.category).toBe('element');
    expect(data.description).toBe(DIAGNOSTICS['UB-ELEM-NOT-FOUND'].description);
    expect(data.recoveryTemplate).toEqual(DIAGNOSTICS['UB-ELEM-NOT-FOUND'].recoveryTemplate);
  });

  it('every catalog code resolves via the :code route', async () => {
    for (const code of UI_BRIDGE_ERROR_CODES) {
      const res = await fetch(`${base}/diagnostics/${code}`);
      expect(res.status, `${code} should resolve`).toBe(200);
      const body = await readBody<CatalogEntry>(res);
      expect(body.success).toBe(true);
      expect(dataOf(body).code).toBe(code);
    }
  });

  it('unknown code returns a failure APIResponse with a canonical code', async () => {
    const res = await fetch(`${base}/diagnostics/UB-DOES-NOT-EXIST`);
    const body = await readBody<never>(res);
    expect(body.success).toBe(false);
    expect(body.error).toContain('Unknown diagnostic code: UB-DOES-NOT-EXIST');
    // Phase 1 mapper resolves the internal 'NOT_FOUND' to a canonical code.
    expect(body.code).toBe('UB-ELEM-NOT-FOUND');
    expect(UI_BRIDGE_ERROR_CODES).toContain(body.code);
  });
});

describe('Phase 2 — pre-existing /diagnostics (SDK state) is untouched', () => {
  it('GET /diagnostics still returns SDK runtime state, not the catalog', async () => {
    const res = await fetch(`${base}/diagnostics`);
    expect(res.status).toBe(200);
    const body = await readBody<unknown>(res);
    expect(body.success).toBe(true);
    // SDK-state shape, NOT a {codes,count} catalog payload.
    expect(body.data).toHaveProperty('sdk_initialized');
    expect(body.data).not.toHaveProperty('codes');
  });

  it('the catalog literal /diagnostics/catalog is not captured as :code', async () => {
    const res = await fetch(`${base}/diagnostics/catalog`);
    const body = await readBody<unknown>(res);
    expect(body.success).toBe(true);
    // Would be a single-entry {code:'catalog'...} failure if mis-routed.
    expect(body.data).toHaveProperty('count');
  });
});
