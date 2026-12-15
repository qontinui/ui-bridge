/**
 * `GET /ai/diff?since=<id>` through this package's Express route reaches the
 * `/ai/diff` door as that id (plan `2026-12-13-game-bridge-followups-residue`,
 * Phase 1 step 5).
 *
 * The adapter hands a GET handler the whole `req.query`, so the handler reads
 * `query.since`; and `GET /ai/snapshot` records into the same door, so the
 * `snapshotId` and the `timestamp` it answers each name a snapshot `since` can
 * diff from. Both of this package's handler sets are driven, each behind the
 * real Express app.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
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
  vi.restoreAllMocks();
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

/**
 * Every `Date.now()` read one millisecond after the one before, so two
 * snapshots one request takes never share an instant: they differ in id and
 * in timestamp, as they do under real time once a millisecond passes between
 * them.
 */
function tickOnEveryRead(): void {
  const now = Date.now.bind(Date);
  let reads = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + ++reads);
}

const HANDLER_SETS: Array<[string, (registry: RegistryLike) => UIBridgeServerHandlers]> = [
  ['createHandlers', (registry) => createHandlers(registry, makeActionExecutorLike())],
  [
    'createAIHandlers',
    (registry) => makeServerHandlers(createAIHandlers(registry, makeActionExecutorLike())),
  ],
];

describe.each(HANDLER_SETS)('%s behind the Express route', (_name, handlersOver) => {
  it('GET /ai/diff?since=<the snapshotId GET /ai/snapshot answered>, and since=<its timestamp>, diff from that snapshot', async () => {
    // The capped view /ai/snapshot answers is built just before the door's
    // record, so it is answered under the door's id and timestamp. With every
    // clock read a millisecond later, the view's own id and timestamp name no
    // snapshot the door holds, so neither rename can go missing unseen.
    tickOnEveryRead();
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
    const sinceId = await get<SemanticDiff | null>(
      port,
      `/ai/diff?since=${encodeURIComponent(id)}`
    );
    const sinceTimestamp = await get<SemanticDiff | null>(
      port,
      `/ai/diff?since=${snapshot.data?.timestamp}`
    );

    expect(id).toMatch(/^snapshot-/);
    for (const diff of [sinceId, sinceTimestamp]) {
      expect(diff.success, diff.error).toBe(true);
      expect(diff.data?.fromSnapshotId).toBe(id);
      expect(diff.data?.contributionChanges?.map((c) => c.name)).toEqual(['scene:main']);
    }
  });

  it('GET /ai/diff?since=<an id the door never issued> is refused UB-VALIDATION-ERROR, naming it', async () => {
    const port = await listen(handlersOver(fakeRegistryLike({ findElements: () => [] })));

    await get<SemanticDiff | null>(port, '/ai/diff');
    const refused = await get<SemanticDiff | null>(port, '/ai/diff?since=snapshot-999-1');

    expect(refused.success).toBe(false);
    expect(refused.code).toBe('UB-VALIDATION-ERROR');
    expect(refused.error).toContain('"snapshot-999-1"');
  });

  it('GET /ai/diff with a repeated ?since= is refused UB-VALIDATION-ERROR, naming the key', async () => {
    const port = await listen(handlersOver(fakeRegistryLike({ findElements: () => [] })));

    await get<SemanticDiff | null>(port, '/ai/diff');
    // The adapter reads the query through `readRouteQuery`, which refuses a
    // repeated scalar key before the door is reached
    // (`repeated-query-key.transports.test.ts` pins it on every adapter).
    const refused = await get<SemanticDiff | null>(port, '/ai/diff?since=a&since=b');

    expect(refused.success).toBe(false);
    expect(refused.code).toBe('UB-VALIDATION-ERROR');
    expect(refused.error).toContain('Query parameter "since"');
  });

  it('GET /ai/diff?since=<a refused since> answers the oldest retained snapshot as data', async () => {
    // Plan `2026-12-14-game-bridge-residue-followups`, Phase 1: the refusal
    // carries what it saw, so a caller reads the oldest retained snapshot
    // instead of parsing the message.
    tickOnEveryRead();
    const port = await listen(handlersOver(fakeRegistryLike({ findElements: () => [] })));

    const first = await get<SemanticDiff | null>(port, '/ai/diff');
    const second = await get<SemanticDiff | null>(port, '/ai/diff');
    const refused = await get<unknown>(port, '/ai/diff?since=snapshot-999-1');
    const data = refused.data as {
      since: string;
      oldestRetained: { snapshotId: string; timestamp: number } | null;
      retained: number;
    };

    expect(first).toMatchObject({ success: true, data: null });
    // The first read recorded the oldest snapshot the door retains; the second
    // diffed from it.
    expect(second.data?.fromSnapshotId).toMatch(/^snapshot-/);
    expect(refused.success).toBe(false);
    expect(refused.code).toBe('UB-VALIDATION-ERROR');
    expect(data.oldestRetained?.snapshotId).toBe(second.data?.fromSnapshotId);
    expect(data.retained).toBe(2);
    expect(data.since).toBe('"snapshot-999-1"');
  });

  it('GET /ai/diff?since=<an id> before the door holds a snapshot answers oldestRetained null', async () => {
    const port = await listen(handlersOver(fakeRegistryLike({ findElements: () => [] })));

    const refused = await get<SemanticDiff | null>(port, '/ai/diff?since=snapshot-1-1');

    expect(refused.success).toBe(false);
    expect(refused.data).toMatchObject({ oldestRetained: null, retained: 0 });
  });
});
