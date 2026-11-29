/**
 * `tabRegistered` answers from the fleet — plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 6 (D4).
 *
 * The heartbeat handler used to answer `tabRegistered` from THIS instance's
 * open listeners alone. A heartbeat that lands on an instance not holding the
 * tab's stream read `false`, and the client reopened a healthy stream. It now
 * answers `<an open listener here> || <another instance holds the tab, per the
 * bus>` (`CommandRelay.isTabStreamedAnywhere`), omits the field when the bus
 * could not be read, and still answers only inside the ownership guard.
 *
 * Two `CommandRelay`s share one in-memory bus hub (per-holder presence, as the
 * Redis adapter keeps it). Literals throughout.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';
import { createNextRouteHandlers } from './nextjs';
import { InMemoryBusHub, type InMemoryBus } from './__fixtures__/in-memory-relay-bus';

const BASE = '/api/ui-bridge';
const relays: CommandRelay[] = [];
const hub = new InMemoryBusHub();

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
  hub.clear();
  vi.restoreAllMocks();
});

type Routes = ReturnType<typeof createNextRouteHandlers>;

function instance(bus?: InMemoryBus): { relay: CommandRelay; routes: Routes } {
  const relay = new CommandRelay({
    globalPrefix: `__uiBridgeFleetReg_${Math.random().toString(36).slice(2, 10)}`,
    proactiveSnapshot: false,
    ...(bus ? { bus } : {}),
  });
  relays.push(relay);
  return { relay, routes: createNextRouteHandlers(createRelayHandlers(relay), { relay }) };
}

/** POST a strict-mode heartbeat for `tabId` claiming `userId`, proven as `caller`. */
async function heartbeat(
  routes: Routes,
  tabId: string,
  userId: string,
  caller: string = userId
): Promise<Record<string, unknown>> {
  const url = `http://app.test${BASE}/heartbeat`;
  const request = Object.assign(
    new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Caller-User-Id': caller },
      body: JSON.stringify({
        tabId,
        visibility: 'visible',
        registrationMetadata: { userId, sessionId: `session-${userId}` },
      }),
    }),
    { nextUrl: new URL(url) }
  );
  const response = await routes.POST(
    request as never,
    { params: { path: ['heartbeat'] } } as never
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: Record<string, unknown> }).data;
}

describe('heartbeat · tabRegistered answers from the fleet (D4)', () => {
  it('(1) tab streamed on A, heartbeat on B → tabRegistered: true', async () => {
    const a = instance(hub.bus('A'));
    const b = instance(hub.bus('B'));
    a.relay.subscribeToCommands(() => {}, 'tab-a');
    expect(await heartbeat(b.routes, 'tab-a', 'u1')).toEqual({
      received: true,
      tabRegistered: true,
    });
  });

  it('(2) tab streamed nowhere (its presence expired) → tabRegistered: false', async () => {
    const a = instance(hub.bus('A'));
    const b = instance(hub.bus('B'));
    a.relay.subscribeToCommands(() => {}, 'tab-a');
    hub.holders.delete('tab-a'); // A's hold lapsed in the registry
    expect(await heartbeat(b.routes, 'tab-a', 'u1')).toEqual({
      received: true,
      tabRegistered: false,
    });
  });

  it('(3) the bus read throws → the field is omitted', async () => {
    const busB = hub.bus('B');
    const b = instance(busB);
    vi.spyOn(busB, 'holdsElsewhere').mockRejectedValue(new Error('redis down'));
    const data = await heartbeat(b.routes, 'tab-a', 'u1');
    expect(data).toEqual({ received: true });
    expect(data).not.toHaveProperty('tabRegistered');
  });

  it('(3b) the bus answers unknown (null) → the field is omitted', async () => {
    const busB = hub.bus('B');
    const b = instance(busB);
    vi.spyOn(busB, 'holdsElsewhere').mockResolvedValue(null as unknown as boolean);
    expect(await heartbeat(b.routes, 'tab-a', 'u1')).toEqual({ received: true });
  });

  it('(4) a caller who is not the owner gets no tabRegistered field (control)', async () => {
    const a = instance(hub.bus('A'));
    const b = instance(hub.bus('B'));
    a.relay.subscribeToCommands(() => {}, 'tab-a');
    await heartbeat(b.routes, 'tab-a', 'u1');
    const data = await heartbeat(b.routes, 'tab-a', 'u2');
    expect(data.ownershipAssigned).toBe(false);
    expect(data).not.toHaveProperty('tabRegistered');
  });

  it('(5) a stream open on this instance answers true without asking the bus (control)', async () => {
    const busB = hub.bus('B');
    const b = instance(busB);
    b.relay.subscribeToCommands(() => {}, 'tab-a');
    const read = vi.spyOn(busB, 'holdsElsewhere');
    expect(await heartbeat(b.routes, 'tab-a', 'u1')).toEqual({
      received: true,
      tabRegistered: true,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('(6) no bus and no stream here → tabRegistered: false (control)', async () => {
    const solo = instance();
    expect(await heartbeat(solo.routes, 'tab-a', 'u1')).toEqual({
      received: true,
      tabRegistered: false,
    });
  });
});
