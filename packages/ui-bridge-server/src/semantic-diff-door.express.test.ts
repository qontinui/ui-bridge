/**
 * `GET /ai/diff?since=<id>` through this package's Express route reaches the
 * `/ai/diff` door as that id (plan `2026-12-13-game-bridge-followups-residue`,
 * Phase 1 step 5).
 *
 * The adapter hands a GET handler the whole `req.query`, so the handler reads
 * `query.since`; and `GET /ai/snapshot` records into the same door, so the
 * `snapshotId` it answers names a snapshot `since` can diff from. Both of this
 * package's handler sets are driven, each behind the real Express app.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SemanticContribution, SemanticDiff, SemanticSnapshot } from '@qontinui/ui-bridge/ai';
import { createExpressApp } from './express';
import { createAIHandlers, createHandlers, type RegistryLike } from './handlers';
import type { APIResponse, UIBridgeServerHandlers } from './types';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { makeServerHandlers } from './__fixtures__/server-handlers';

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    const closed = new Promise<void>((resolve) => server!.close(() => resolve()));
    // A kept-alive connection would otherwise hold close() until it times out.
    server.closeAllConnections();
    await closed;
  }
  server = undefined;
});

async function listen(handlers: UIBridgeServerHandlers): Promise<number> {
  server = createServer(createExpressApp(handlers) as Parameters<typeof createServer>[1]);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

async function get<T>(port: number, path: string): Promise<APIResponse<T>> {
  const response = await fetch(`http://127.0.0.1:${port}/ui-bridge${path}`);
  return (await response.json()) as APIResponse<T>;
}

function contribution(digest: string): SemanticContribution {
  return { summary: `scene at ${digest}`, digest, facts: { digest } };
}

const HANDLER_SETS: Array<[string, (registry: RegistryLike) => UIBridgeServerHandlers]> = [
  ['createHandlers', (registry) => createHandlers(registry, makeActionExecutorLike())],
  [
    'createAIHandlers',
    (registry) => makeServerHandlers(createAIHandlers(registry, makeActionExecutorLike())),
  ],
];

describe.each(HANDLER_SETS)('%s behind the Express route', (_name, handlersOver) => {
  it('GET /ai/diff?since=<the snapshotId GET /ai/snapshot answered> diffs from that snapshot', async () => {
    let digest = 'd1';
    const registry = fakeRegistryLike({
      findElements: () => [],
      getSemanticContributions: () => ({ 'scene:main': contribution(digest) }),
    });
    const port = await listen(handlersOver(registry));

    const snapshot = await get<SemanticSnapshot>(port, '/ai/snapshot');
    // A /ai/diff in between: without `since` the next diff would start here.
    await get<SemanticDiff | null>(port, '/ai/diff');
    digest = 'd2';
    const id = snapshot.data?.snapshotId ?? '';
    const sinceSnapshot = await get<SemanticDiff | null>(
      port,
      `/ai/diff?since=${encodeURIComponent(id)}`
    );

    expect(id).toMatch(/^snapshot-/);
    expect(sinceSnapshot.success, sinceSnapshot.error).toBe(true);
    expect(sinceSnapshot.data?.fromSnapshotId).toBe(id);
    expect(sinceSnapshot.data?.contributionChanges?.map((c) => c.name)).toEqual(['scene:main']);
  });

  it('GET /ai/diff?since=<an id the door never issued> is refused UB-VALIDATION-ERROR, naming it', async () => {
    const port = await listen(handlersOver(fakeRegistryLike({ findElements: () => [] })));

    await get<SemanticDiff | null>(port, '/ai/diff');
    const refused = await get<SemanticDiff | null>(port, '/ai/diff?since=snapshot-999-1');

    expect(refused.success).toBe(false);
    expect(refused.code).toBe('UB-VALIDATION-ERROR');
    expect(refused.error).toContain('"snapshot-999-1"');
  });
});
