/**
 * Manual-test iter-4 remediation tests for page-health POST empty body.
 *
 * Item B — `POST /control/page-health` with `Content-Type: application/json`
 * but a zero-byte body must NOT 400 with "Unexpected end of JSON input"
 * (EOF). The handler takes no required parameters, so a no-body POST is
 * the natural shape for callers; making it a 400 forces callers to send
 * `'{}'` payloads they shouldn't have to construct.
 *
 * Fix lives in `express.ts` (pre-body-parser middleware normalizes empty
 * JSON bodies to `{}`) and `standalone.ts` (already correct — verified
 * here to lock in the contract). The handler itself is parameterless.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { StandaloneServer } from './standalone';
import { createHandlers } from './handlers';
import type { RegistryLike, ActionExecutorLike } from './handlers';
import type { PageHealthObservation } from './page-health';
import type { APIResponse } from './types';

/**
 * The route's JSON body, typed. `res.json()` is untyped (`unknown` under
 * node's types, `any` under the DOM lib this test program loads); the cast names the
 * envelope (`APIResponse`) and the `data` the page-health handler answers
 * (`PageHealthObservation`), and the assertions below check it field by field.
 */
async function readBody(res: Response): Promise<APIResponse<PageHealthObservation>> {
  return (await res.json()) as APIResponse<PageHealthObservation>;
}

const registry: RegistryLike = {
  getAllElements: () => [],
  getElement: () => undefined,
  getAllComponents: () => [],
  getComponent: () => undefined,
  findElements: () => [],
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
  find: async () => ({ elements: [] }) as never,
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

describe('iter-4 Item B — POST /control/page-health empty body', () => {
  it('200 OK with empty body + application/json (no payload required)', async () => {
    const res = await fetch(`${base}/control/page-health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // No body — this is the curl case from the manual test report.
    });
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();
    // The answer is an Observation envelope. This registry is EMPTY (zero
    // elements, zero components), so the honest answer is "nothing to look
    // at yet" — never a report that calls an empty registry unhealthy.
    expect(body.data?.status).toBe('unknown');
    if (body.data?.status !== 'unknown') throw new Error('expected an unknown Observation');
    expect(body.data.unknown.code).toBe('producer_not_run');
    expect(body.data.provenance.producer.id).toBe('sdk-server/page-health');
    expect(JSON.stringify(body)).not.toContain('unhealthy');
  });

  it('200 OK with explicit "{}" body (regression — both shapes work)', async () => {
    const res = await fetch(`${base}/control/page-health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.success).toBe(true);
  });

  it('200 OK with NO Content-Type header at all (no parser conflict)', async () => {
    const res = await fetch(`${base}/control/page-health`, {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.success).toBe(true);
  });
});
