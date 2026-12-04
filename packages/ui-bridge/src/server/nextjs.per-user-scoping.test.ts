/**
 * Next.js HTTP-layer test for per-user tab scoping (§4.2).
 *
 * Strict mode for `POST /heartbeat`: missing `registrationMetadata` →
 * HTTP 400 with `code: MISSING_REGISTRATION_METADATA`, no listener
 * entry / metadata created, no tab present in the relay's diagnostics.
 *
 * `GET /tabs` & `/tabs/wait` filter by the `X-Caller-User-Id` request
 * header. The header is consumer-trusted (qontinui-web sets it from
 * the auth gate, NEVER from a browser-supplied value) — without the
 * header the response is the unfiltered admin view.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandRelay } from './command-relay';
import { createNextRouteHandlers } from './nextjs';

interface NextRequestLike extends Request {
  nextUrl: URL;
}

/** Build a NextRequest-shaped Request for the route handlers. */
function makeRequest(
  method: string,
  path: string,
  init?: { body?: unknown; headers?: Record<string, string>; query?: string }
): NextRequestLike {
  const url = `https://test.local${path}${init?.query ? `?${init.query}` : ''}`;
  const req = new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    body:
      init?.body !== undefined && method !== 'GET' && method !== 'HEAD'
        ? JSON.stringify(init.body)
        : undefined,
  });
  // Attach `nextUrl` to satisfy the route handler's type.
  Object.defineProperty(req, 'nextUrl', {
    value: new URL(url),
    writable: false,
  });
  return req as NextRequestLike;
}

function freshRelay(): CommandRelay {
  const prefix = `__uiBridgeNextScopingTest_${Math.random().toString(36).slice(2, 10)}`;
  return new CommandRelay({ globalPrefix: prefix });
}

describe('Next.js · POST /heartbeat strict mode (§4.2)', () => {
  let relay: CommandRelay;
  let routes: ReturnType<typeof createNextRouteHandlers>;

  beforeEach(() => {
    relay = freshRelay();
    routes = createNextRouteHandlers({}, { relay });
  });

  afterEach(() => {
    relay.destroy();
  });

  it('rejects heartbeat without body → 400 MISSING_REGISTRATION_METADATA', async () => {
    const req = makeRequest('POST', '/heartbeat', { body: undefined });
    const res = await routes.POST(req, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { code?: string };
    expect(json.code).toBe('MISSING_REGISTRATION_METADATA');
  });

  it('rejects heartbeat without registrationMetadata → 400 MISSING_REGISTRATION_METADATA', async () => {
    const req = makeRequest('POST', '/heartbeat', {
      body: { tabId: 'tab-a', url: 'https://x' },
    });
    const res = await routes.POST(req, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { code?: string };
    expect(json.code).toBe('MISSING_REGISTRATION_METADATA');
    // CRITICAL: the rejection MUST NOT have created an ownership / metadata
    // entry for the half-valid tab.
    expect(relay.getOwnership('tab-a')).toBeNull();
  });

  it('rejects heartbeat with empty userId → 400', async () => {
    const req = makeRequest('POST', '/heartbeat', {
      body: {
        tabId: 'tab-a',
        registrationMetadata: { userId: '   ', sessionId: 's' },
      },
    });
    const res = await routes.POST(req, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(400);
    expect(relay.getOwnership('tab-a')).toBeNull();
  });

  it('rejects heartbeat with empty sessionId → 400', async () => {
    const req = makeRequest('POST', '/heartbeat', {
      body: {
        tabId: 'tab-a',
        registrationMetadata: { userId: 'alice', sessionId: '' },
      },
    });
    const res = await routes.POST(req, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(400);
    expect(relay.getOwnership('tab-a')).toBeNull();
  });

  it('accepts heartbeat with full metadata and records ownership', async () => {
    const req = makeRequest('POST', '/heartbeat', {
      body: {
        tabId: 'tab-a',
        registrationMetadata: { userId: 'alice', sessionId: 'sess-1' },
        url: 'https://x',
        title: 't',
        visibility: 'visible',
      },
    });
    const res = await routes.POST(req, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      success: boolean;
      data: { received: boolean; tabRegistered: boolean };
    };
    expect(json.success).toBe(true);
    expect(json.data.received).toBe(true);
    // tabRegistered is false here because the SSE listener was never
    // opened — that's correct: the heartbeat path doesn't subscribe.
    expect(json.data.tabRegistered).toBe(false);

    const owner = relay.getOwnership('tab-a');
    expect(owner).not.toBeNull();
    expect(owner!.userId).toBe('alice');
    expect(owner!.sessionId).toBe('sess-1');
  });
});

// U4 (P1 security): POST /heartbeat is the ONLY write path into the
// ownership registry. The claimed userId rides in the browser-supplied
// body; the auth-proven identity rides in `X-Caller-User-Id` (injected
// server-side, never a browser value). Ownership can only transfer to the
// proven identity — closing "know a victim's tabId → steal their tab".
describe('Next.js · POST /heartbeat ownership-transfer proof gate (§4.2)', () => {
  let relay: CommandRelay;
  let routes: ReturnType<typeof createNextRouteHandlers>;

  beforeEach(() => {
    relay = freshRelay();
    routes = createNextRouteHandlers({}, { relay });
  });

  afterEach(() => {
    relay.destroy();
  });

  /** Alice legitimately owns `victim-tab` (proven identity == claimed). */
  async function seedAlice(): Promise<{ unsubscribe: () => void; streamId: string }> {
    const stream = relay.openCommandStream(() => {}, 'victim-tab', 'alice');
    const req = makeRequest('POST', '/heartbeat', {
      headers: { 'X-Caller-User-Id': 'alice' },
      body: {
        tabId: 'victim-tab',
        registrationMetadata: { userId: 'alice', sessionId: 'alice-s1' },
      },
    });
    const res = await routes.POST(req, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(200);
    expect(relay.getOwnership('victim-tab')).toMatchObject({ userId: 'alice' });
    return stream;
  }

  it('attacker who knows the tabId but proves no matching identity CANNOT take it over', async () => {
    await seedAlice();

    // Attacker (proven `mallory`) POSTs a heartbeat for alice's tab. Even if
    // they assert `userId: alice` in the body to fool a naive body-only
    // check, the proven identity is `mallory` ≠ alice → refused.
    const attack = makeRequest('POST', '/heartbeat', {
      headers: { 'X-Caller-User-Id': 'mallory' },
      body: {
        tabId: 'victim-tab',
        registrationMetadata: { userId: 'alice', sessionId: 'attacker-session' },
      },
    });
    const res = await routes.POST(attack, { params: { path: ['heartbeat'] } });
    // Heartbeat is not bricked (200) but ownership did NOT move.
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: { ownershipAssigned?: boolean; ownerChangeRejected?: string };
    };
    expect(json.data.ownershipAssigned).toBe(false);
    expect(json.data.ownerChangeRejected).toBe('OWNER_CHANGE_UNVERIFIED');
    // Alice keeps her tab, session untouched.
    expect(relay.getOwnership('victim-tab')).toMatchObject({
      userId: 'alice',
      sessionId: 'alice-s1',
    });
  });

  it('unauthenticated takeover (no X-Caller-User-Id at all) is refused', async () => {
    await seedAlice();

    const attack = makeRequest('POST', '/heartbeat', {
      body: {
        tabId: 'victim-tab',
        registrationMetadata: { userId: 'mallory', sessionId: 'm-s1' },
      },
    });
    const res = await routes.POST(attack, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { ownershipAssigned?: boolean } };
    expect(json.data.ownershipAssigned).toBe(false);
    expect(relay.getOwnership('victim-tab')).toMatchObject({ userId: 'alice' });
  });

  it('genuine re-login (auth-proven new identity, same tab) registers once the stream is reopened under it', async () => {
    const aliceStream = await seedAlice();
    const relogin = (streamId?: string) =>
      makeRequest('POST', '/heartbeat', {
        headers: { 'X-Caller-User-Id': 'bob' },
        body: {
          tabId: 'victim-tab',
          ...(streamId ? { streamId } : {}),
          registrationMetadata: { userId: 'bob', sessionId: 'bob-s1' },
        },
      });

    // Same physical tab; operator logs out of alice, into bob. While the tab's
    // stream is alice's, bob's claim is refused however quiet alice has been.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 60_000);
      const early = await routes.POST(relogin(), { params: { path: ['heartbeat'] } });
      expect(early.status).toBe(200);
      const earlyJson = (await early.json()) as {
        data: { ownershipAssigned?: boolean; ownerChangeRejected?: string };
      };
      expect(earlyJson.data.ownershipAssigned).toBe(false);
      expect(earlyJson.data.ownerChangeRejected).toBe('OWNER_CHANGE_UNVERIFIED');
      // The page that holds the stream names it, and is told to reopen it.
      const holder = await routes.POST(relogin(aliceStream.streamId), {
        params: { path: ['heartbeat'] },
      });
      const holderJson = (await holder.json()) as { data: { ownerChangeRejected?: string } };
      expect(holderJson.data.ownerChangeRejected).toBe('STREAM_IDENTITY_CHANGED');
      expect(relay.getOwnership('victim-tab')).toMatchObject({ userId: 'alice' });
    } finally {
      vi.useRealTimers();
    }

    // The SDK reopens the stream on the refusal: alice's closes, bob's opens,
    // and bob's next heartbeat registers the tab.
    aliceStream.unsubscribe();
    relay.openCommandStream(() => {}, 'victim-tab', 'bob');
    const res = await routes.POST(relogin(), { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { ownershipAssigned?: boolean } };
    // No rejection flag present when ownership was assigned.
    expect(json.data.ownershipAssigned).toBeUndefined();
    expect(relay.getOwnership('victim-tab')).toMatchObject({
      userId: 'bob',
      sessionId: 'bob-s1',
    });
  });

  it('a scoped heartbeat reads every tab another user holds alike, and claims none of them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // alice: a registered live tab, a registered tab gone quiet, a tab
      // streaming to her whose first heartbeat has not landed, and a tab with
      // no stream here (its stream is on another instance) whose owner is live.
      relay.openCommandStream(() => {}, 'live-tab', 'alice');
      relay.recordRegistration(
        'live-tab',
        { userId: 'alice', sessionId: 'a' },
        { callerUserId: 'alice' }
      );
      relay.openCommandStream(() => {}, 'quiet-tab', 'alice');
      relay.recordRegistration(
        'quiet-tab',
        { userId: 'alice', sessionId: 'a' },
        { callerUserId: 'alice' }
      );
      relay.openCommandStream(() => {}, 'pending-tab', 'alice');
      vi.setSystemTime(Date.now() + 60_000);
      relay.recordRegistration(
        'live-tab',
        { userId: 'alice', sessionId: 'a' },
        { callerUserId: 'alice' }
      );
      relay.recordRegistration(
        'far-tab',
        { userId: 'alice', sessionId: 'a' },
        { callerUserId: 'alice' }
      );

      const answers: unknown[] = [];
      for (const tabId of ['live-tab', 'quiet-tab', 'pending-tab', 'far-tab']) {
        const res = await routes.POST(
          makeRequest('POST', '/heartbeat', {
            headers: { 'X-Caller-User-Id': 'mallory' },
            body: { tabId, registrationMetadata: { userId: 'mallory', sessionId: 'm' } },
          }),
          { params: { path: ['heartbeat'] } }
        );
        expect(res.status).toBe(200);
        const json = (await res.json()) as { data: unknown };
        answers.push(json.data);
      }
      expect(answers[0]).toEqual({
        received: true,
        ownershipAssigned: false,
        ownerChangeRejected: 'OWNER_CHANGE_UNVERIFIED',
      });
      for (const answer of answers) expect(answer).toEqual(answers[0]);
      expect(relay.getOwnership('pending-tab')).toBeNull();
      expect(relay.getOwnership('quiet-tab')).toMatchObject({ userId: 'alice' });
      expect(relay.getOwnership('far-tab')).toMatchObject({ userId: 'alice' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('current owner heartbeat (proven identity matches) refreshes normally', async () => {
    await seedAlice();

    const beat = makeRequest('POST', '/heartbeat', {
      headers: { 'X-Caller-User-Id': 'alice' },
      body: {
        tabId: 'victim-tab',
        registrationMetadata: { userId: 'alice', sessionId: 'alice-s2' },
      },
    });
    const res = await routes.POST(beat, { params: { path: ['heartbeat'] } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { ownershipAssigned?: boolean } };
    expect(json.data.ownershipAssigned).toBeUndefined();
    expect(relay.getOwnership('victim-tab')).toMatchObject({
      userId: 'alice',
      sessionId: 'alice-s2',
    });
  });
});

describe('Next.js · GET /tabs filters by X-Caller-User-Id (§4.2)', () => {
  let relay: CommandRelay;
  let routes: ReturnType<typeof createNextRouteHandlers>;

  beforeEach(() => {
    relay = freshRelay();
    routes = createNextRouteHandlers({}, { relay });
    // Two owned tabs across two users.
    relay.subscribeToCommands(() => {}, 'tab-a');
    relay.recordRegistration('tab-a', { userId: 'alice', sessionId: 's' });
    relay.subscribeToCommands(() => {}, 'tab-b');
    relay.recordRegistration('tab-b', { userId: 'bob', sessionId: 's' });
  });

  afterEach(() => {
    relay.destroy();
  });

  it('without X-Caller-User-Id, returns ALL tabs (admin / trusted server-side view)', async () => {
    const req = makeRequest('GET', '/tabs');
    const res = await routes.GET(req, { params: { path: ['tabs'] } });
    const json = (await res.json()) as { data: { tabs: Array<{ tabId: string }> } };
    const ids = json.data.tabs.map((t) => t.tabId).sort();
    expect(ids).toEqual(['tab-a', 'tab-b']);
  });

  it("with X-Caller-User-Id=alice, only alice's tab is returned", async () => {
    const req = makeRequest('GET', '/tabs', {
      headers: { 'X-Caller-User-Id': 'alice' },
    });
    const res = await routes.GET(req, { params: { path: ['tabs'] } });
    const json = (await res.json()) as { data: { tabs: Array<{ tabId: string }> } };
    expect(json.data.tabs.map((t) => t.tabId)).toEqual(['tab-a']);
  });

  it('with X-Caller-User-Id=eve (no tabs), the list is empty (no enumeration of others)', async () => {
    const req = makeRequest('GET', '/tabs', {
      headers: { 'X-Caller-User-Id': 'eve' },
    });
    const res = await routes.GET(req, { params: { path: ['tabs'] } });
    const json = (await res.json()) as { data: { tabs: Array<{ tabId: string }> } };
    expect(json.data.tabs).toEqual([]);
  });
});

/**
 * REGRESSION (U2, P1 security): `/health` spreads the FULL transport
 * diagnostics. It was authenticated but NOT scoped, while `/tabs` next to it
 * scoped correctly — so any authenticated user could route around the `/tabs`
 * gate and enumerate every other user's tab ids (plus their urls/titles via
 * `tabMetadata`, their `{userId, sessionId}` via `tabOwnership`, and their
 * in-flight `pendingCommandIds`, which `POST /commands` settles by id).
 *
 * `/health` must now scope by `X-Caller-User-Id` through the same mechanism
 * `/tabs` uses. No-header (admin / discovery-scanner) callers still get the
 * full view.
 */
describe('Next.js · GET /health is scoped per-user (§4.2 · U2 regression)', () => {
  let relay: CommandRelay;
  let routes: ReturnType<typeof createNextRouteHandlers>;

  interface HealthData {
    responsive: boolean;
    lastHeartbeat: number;
    connectedTabs: string[];
    activeTabs: string[];
    demotedTabs: string[];
    wsClientIds: string[];
    commandListenerCount: number;
    wsClientCount: number;
    primaryTabId: string | null;
    pendingCommandIds: string[];
    pendingCommandCount: number;
    tabHeartbeats: Record<string, number>;
    tabMetadata: Record<string, unknown>;
    tabOwnership: Record<string, { userId: string; sessionId: string }>;
  }

  async function getHealth(path: 'health' | 'status', userId?: string): Promise<HealthData> {
    const req = makeRequest('GET', `/${path}`, {
      headers: userId ? { 'X-Caller-User-Id': userId } : undefined,
    });
    const res = await routes.GET(req, { params: { path: [path] } });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: HealthData };
    return json.data;
  }

  beforeEach(() => {
    relay = freshRelay();
    routes = createNextRouteHandlers({}, { relay });
    relay.subscribeToCommands(() => {}, 'tab-alice');
    relay.recordRegistration('tab-alice', { userId: 'alice', sessionId: 'sess-alice' });
    relay.receiveHeartbeat('tab-alice', {
      url: 'https://app.local/alice',
      title: "Alice's page",
      visibility: 'visible',
    });
    relay.subscribeToCommands(() => {}, 'tab-bob');
    relay.recordRegistration('tab-bob', { userId: 'bob', sessionId: 'sess-bob' });
    relay.receiveHeartbeat('tab-bob', {
      url: 'https://app.local/bobs-secret-workspace',
      title: "Bob's page",
      visibility: 'visible',
    });
  });

  afterEach(() => {
    relay.destroy();
  });

  it("THE LEAK: bob's tab id is ABSENT from alice's /health", async () => {
    const data = await getHealth('health', 'alice');

    // Every tab-id-bearing field: alice's tab only, bob's nowhere.
    expect(data.connectedTabs).toEqual(['tab-alice']);
    expect(data.connectedTabs).not.toContain('tab-bob');
    expect(data.activeTabs).not.toContain('tab-bob');
    expect(data.demotedTabs).not.toContain('tab-bob');
    expect(data.wsClientIds).not.toContain('tab-bob');
    expect(Object.keys(data.tabHeartbeats)).toEqual(['tab-alice']);
    expect(Object.keys(data.tabMetadata)).toEqual(['tab-alice']);
    expect(Object.keys(data.tabOwnership)).toEqual(['tab-alice']);

    // Nothing of bob's anywhere in the serialized body — id, url, or session.
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain('tab-bob');
    expect(serialized).not.toContain('sess-bob');
    expect(serialized).not.toContain('bobs-secret-workspace');
  });

  it('/status (the /health alias) is scoped identically', async () => {
    const data = await getHealth('status', 'alice');
    expect(data.connectedTabs).toEqual(['tab-alice']);
    expect(JSON.stringify(data)).not.toContain('tab-bob');
  });

  it('eve (authenticated, zero tabs) can enumerate nothing', async () => {
    const data = await getHealth('health', 'eve');
    expect(data.connectedTabs).toEqual([]);
    expect(data.activeTabs).toEqual([]);
    expect(data.wsClientIds).toEqual([]);
    expect(data.tabHeartbeats).toEqual({});
    expect(data.tabMetadata).toEqual({});
    expect(data.tabOwnership).toEqual({});
    expect(data.primaryTabId).toBeNull();
    expect(data.commandListenerCount).toBe(0);
    expect(data.wsClientCount).toBe(0);
    // ...and no liveness bleed from someone else's heartbeat.
    expect(data.responsive).toBe(false);
    expect(data.lastHeartbeat).toBe(0);
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain('tab-alice');
    expect(serialized).not.toContain('tab-bob');
  });

  it("a scoped primaryTabId is the caller's own tab, never the global primary's id", async () => {
    // The relay elected bob's tab primary (it registered last), so only bob
    // may see that id: `primaryTabId` is a tab id like any other. A scoped
    // view names the tab the caller's OWN unpinned command reaches (the
    // owner-scoped dispatch arm), so alice sees her own tab, and a caller
    // with no tab sees none.
    expect(relay.getTransportDiagnostics().primaryTabId).toBe('tab-bob');

    expect((await getHealth('health', 'bob')).primaryTabId).toBe('tab-bob');
    expect((await getHealth('health', 'alice')).primaryTabId).toBe('tab-alice');
    expect((await getHealth('health', 'eve')).primaryTabId).toBeNull();
  });

  it("/tabs, /tabs?detailed=true and /tabs/wait mark as primary the tab the caller's own command reaches, as /health does", async () => {
    // Streams that answer getTabInfo, so the detailed listing does not wait
    // out its per-tab probe. Each replaces its tab's stream, which resumes
    // the tab, so the global primary stays bob's.
    for (const tabId of ['tab-alice', 'tab-bob']) {
      relay.subscribeToCommands(
        (command) =>
          relay.resolveCommand(command.commandId, { url: `https://app.local/${tabId}` }, tabId),
        tabId
      );
    }
    expect(relay.getTransportDiagnostics().primaryTabId).toBe('tab-bob');

    /** `{tabId: isPrimary}` for each tab one listing returns. */
    async function primaryFlags(
      route: 'tabs' | 'tabs/wait',
      userId?: string,
      query?: string
    ): Promise<Record<string, boolean>> {
      const req = makeRequest('GET', `/${route}`, {
        ...(userId ? { headers: { 'X-Caller-User-Id': userId } } : {}),
        ...(query ? { query } : {}),
      });
      const res = await routes.GET(req, { params: { path: route.split('/') } });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        data: { tabs: Array<{ tabId: string; isPrimary: boolean }> };
      };
      return Object.fromEntries(json.data.tabs.map((tab) => [tab.tabId, tab.isPrimary]));
    }

    expect(await primaryFlags('tabs', 'alice')).toEqual({ 'tab-alice': true });
    expect(await primaryFlags('tabs', 'alice', 'detailed=true')).toEqual({ 'tab-alice': true });
    expect(await primaryFlags('tabs/wait', 'alice')).toEqual({ 'tab-alice': true });
    expect(await primaryFlags('tabs', 'bob')).toEqual({ 'tab-bob': true });
    // The unscoped (admin) view still marks the global primary.
    expect(await primaryFlags('tabs')).toEqual({ 'tab-alice': false, 'tab-bob': true });
  });

  it('pendingCommandIds are withheld from a scoped view (POST /commands settles by id)', async () => {
    // In-flight command, never resolved — a pending entry exists.
    // `afterEach`'s destroy() rejects it with RelayDestroyedError; caught here.
    void relay.queueCommand('snapshot', {}, { targetTabId: 'tab-bob' }).catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(relay.getTransportDiagnostics().pendingCommandIds.length).toBeGreaterThan(0);

    const alice = await getHealth('health', 'alice');
    expect(alice.pendingCommandIds).toEqual([]);
    // The bare count is a non-identifying aggregate — still reported.
    expect(alice.pendingCommandCount).toBeGreaterThan(0);
  });

  it('WITHOUT the header, /health keeps the full admin view (discovery scanner)', async () => {
    const data = await getHealth('health');
    expect(data.connectedTabs.sort()).toEqual(['tab-alice', 'tab-bob']);
    expect(Object.keys(data.tabOwnership).sort()).toEqual(['tab-alice', 'tab-bob']);
    expect(data.responsive).toBe(true);
  });

  it("a foreign user cannot see another's tab even when they own one themselves", async () => {
    const bob = await getHealth('health', 'bob');
    expect(bob.connectedTabs).toEqual(['tab-bob']);
    expect(JSON.stringify(bob)).not.toContain('tab-alice');
    expect(JSON.stringify(bob)).not.toContain('sess-alice');
  });
});

describe('Next.js · POST /heartbeat streamId supersession (plan D7)', () => {
  const meta = (userId: string) => ({ userId, sessionId: 's' });
  let relay: CommandRelay;
  let routes: ReturnType<typeof createNextRouteHandlers>;

  beforeEach(() => {
    relay = freshRelay();
    routes = createNextRouteHandlers({}, { relay });
  });
  afterEach(() => relay.destroy());

  async function beat(userId: string, streamId: string | undefined, caller?: string) {
    const res = await routes.POST(
      makeRequest('POST', '/heartbeat', {
        body: { tabId: 'tab-a', registrationMetadata: meta(userId), streamId },
        ...(caller ? { headers: { 'X-Caller-User-Id': caller } } : {}),
      }),
      { params: { path: ['heartbeat'] } }
    );
    return (await res.json()) as { data: { tabRegistered?: boolean } };
  }

  it('an owner’s beat naming an unknown stream ends the listener and answers tabRegistered false', async () => {
    relay.openCommandStream(() => {}, 'tab-a', 'alice');
    expect((await beat('alice', undefined, 'alice')).data.tabRegistered).toBe(true);
    expect((await beat('alice', 'some-other-stream', 'alice')).data.tabRegistered).toBe(false);
    expect(relay.getConnectedTabs()).not.toContain('tab-a');
  });

  it('(3) a beat from a caller that does not own the tab changes nothing', async () => {
    relay.openCommandStream(() => {}, 'tab-a', 'alice');
    const body = await beat('mallory', 'some-other-stream', 'mallory');
    expect(body.data.tabRegistered).toBeUndefined();
    expect(relay.getConnectedTabs()).toContain('tab-a');
  });
});
