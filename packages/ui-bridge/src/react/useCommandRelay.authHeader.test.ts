/**
 * Tests for the authHeader hook helpers in useCommandRelay.
 *
 * The helpers it composes (`resolveAuthToken`, `transportHeaders`,
 * `parseSSEDataBlock`) are pure functions and the security boundary that
 * matters; lock them here. The last block mounts the hook itself, to pin
 * WHICH `authHeader` the relay client calls: the one of the latest committed
 * render.
 *
 * The helpers are NOT publicly exported from the package — this test
 * file lives next to the source so it can import them via the source
 * module, not the published entry point.
 */

import {
  createElement as h,
  Suspense,
  startTransition,
  use,
  type Context,
  type ReactNode,
} from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import type { UIState } from '../core/types';
import type { UIBridgeContextValue } from './UIBridgeProvider';
import { makeUIBridgeContextValue } from './__fixtures__/bridge-context';
import { outsideAct } from './__tests__/outside-act';

// The relay client the hook starts, captured rather than run: these cases read
// the hooks and the dispatcher it was handed, and call them exactly as it does
// on each request, heartbeat and relayed command. Hoisted, because the mock
// factory runs at the first import.
const relay = vi.hoisted(() => ({
  configs: [] as Array<{
    execute: (action: string, payload: unknown) => Promise<unknown>;
    authHeader?: () => string | null | undefined;
    registrationMetadata?: () => { userId: string; sessionId: string } | null | undefined;
  }>,
}));
vi.mock('../relay/relay-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../relay/relay-client')>();
  return {
    ...actual,
    startRelayClient: (config: (typeof relay.configs)[number]) => {
      relay.configs.push(config);
      return { stop: () => {} };
    },
  };
});

// The UI Bridge context the hook reads, supplied per render through a test
// context. The real provider builds one registry for its whole life, so it
// cannot hand one render a different bridge from the next. With no provider
// rendered, the hook reads null, as it does outside a real UIBridgeProvider.
const bridgeContext = vi.hoisted(() => ({
  Context: undefined as undefined | Context<UIBridgeContextValue | null>,
}));
vi.mock('./UIBridgeProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./UIBridgeProvider')>();
  const { createContext, use } = await import('react');
  const TestContext = createContext<UIBridgeContextValue | null>(null);
  bridgeContext.Context = TestContext;
  return { ...actual, useUIBridgeOptional: () => use(TestContext) };
});

// Import the source module directly so we can reach the internal helpers
// that are intentionally not in the public surface.
import {
  // The public option type, re-exported alongside the helpers below.
  type UseCommandRelayOptions,
} from './useCommandRelay';

// Re-implement the helper signatures here to keep the test honest about
// the contract. The actual implementations live inside useCommandRelay.ts
// — we import them via a thin re-export.
// (When the implementation drifts from these signatures, the import
// statement breaks and the test surfaces the API change.)
import {
  useCommandRelay,
  __test_resolveAuthToken as resolveAuthToken,
  __test_transportHeaders as transportHeaders,
  __test_parseSSEDataBlock as parseSSEDataBlock,
} from './useCommandRelay';

type Hook = UseCommandRelayOptions['authHeader'];

/**
 * A hook returning `value`, whatever its type. The runtime-tolerance cases feed
 * the resolver a hook that returns a non-string, which is their subject.
 */
// type-boundary: the subject is a consumer hook returning a value its declared return type forbids (a number, an object)
const untyped = (value: unknown) => (() => value) as Hook;

describe('resolveAuthToken', () => {
  it('returns null when no hook is supplied', () => {
    expect(resolveAuthToken(undefined)).toBe(null);
  });

  it('returns null when the hook returns null / undefined', () => {
    expect(resolveAuthToken((() => null) as Hook)).toBe(null);
    expect(resolveAuthToken((() => undefined) as Hook)).toBe(null);
  });

  it('returns null when the hook returns an empty / whitespace string', () => {
    expect(resolveAuthToken((() => '') as Hook)).toBe(null);
    expect(resolveAuthToken((() => '   ') as Hook)).toBe(null);
  });

  it('returns the trimmed token when the hook returns a non-empty string', () => {
    expect(resolveAuthToken((() => 'eyJhbGc.token') as Hook)).toBe('eyJhbGc.token');
    expect(resolveAuthToken((() => '  padded  ') as Hook)).toBe('padded');
  });

  it('returns null when the hook returns a non-string (defensive)', () => {
    // The hook signature says `string | null | undefined`, but a consumer
    // could pass a buggy implementation. Don't crash; treat as no token.
    expect(resolveAuthToken(untyped(42))).toBe(null);
    expect(resolveAuthToken(untyped({}))).toBe(null);
  });

  it('returns null when the hook throws (defensive)', () => {
    expect(
      resolveAuthToken((() => {
        throw new Error('storage unavailable');
      }) as Hook)
    ).toBe(null);
  });
});

describe('transportHeaders', () => {
  it('returns just Content-Type when no token is available', () => {
    expect(transportHeaders(undefined)).toEqual({
      'Content-Type': 'application/json',
    });
    expect(transportHeaders((() => null) as Hook)).toEqual({
      'Content-Type': 'application/json',
    });
  });

  it('attaches Authorization: Bearer when a token resolves', () => {
    expect(transportHeaders((() => 'tok-123') as Hook)).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-123',
    });
  });

  it('uses the trimmed token in the Authorization header', () => {
    expect(transportHeaders((() => '  padded-token  ') as Hook)).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer padded-token',
    });
  });

  it('omits Authorization when the hook returns empty after trim', () => {
    expect(transportHeaders((() => '   ') as Hook)).toEqual({
      'Content-Type': 'application/json',
    });
  });
});

describe('parseSSEDataBlock', () => {
  it('extracts the data payload from a single data: line', () => {
    expect(parseSSEDataBlock('data: {"a":1}')).toBe('{"a":1}');
  });

  it('returns null for a comment-only (heartbeat) block', () => {
    expect(parseSSEDataBlock(': heartbeat')).toBe(null);
  });

  it('returns null for an empty block', () => {
    expect(parseSSEDataBlock('')).toBe(null);
  });

  it('ignores event: lines and returns just the data payload', () => {
    expect(parseSSEDataBlock('event: foo\ndata: {"x":2}')).toBe('{"x":2}');
  });

  it('joins multi-line data: payloads with a newline', () => {
    expect(parseSSEDataBlock('data: line1\ndata: line2')).toBe('line1\nline2');
  });

  it('preserves data with no leading space after the colon', () => {
    expect(parseSSEDataBlock('data:nospace')).toBe('nospace');
  });
});

// A render that never commits must not hand the relay its hooks or its bridge.
// The relay client calls `authHeader()` on every request,
// `registrationMetadata()` on every heartbeat and its dispatcher on every
// relayed command, so a ref written during render served an abandoned render's
// token and bridge. `act` is off: it would drive a suspended transition to its
// end.
describe('useCommandRelay hands the relay the COMMITTED hooks, outside act', () => {
  const { mount, until } = outsideAct();
  beforeEach(() => {
    relay.configs.length = 0;
  });

  const never = new Promise<never>(() => {});

  it('after an abandoned render, authHeader() returns the committed value', async () => {
    let suspends = 0;
    function Never(): null {
      suspends += 1;
      return use(never);
    }
    const rendered: string[] = [];
    function Relay({ token, suspend }: { token: string; suspend: boolean }) {
      rendered.push(token);
      useCommandRelay({
        disablePhoneHome: true,
        authHeader: () => token,
        registrationMetadata: () => ({ userId: 'user-1', sessionId: token }),
      });
      return h('span', null, token, suspend ? h(Never) : null);
    }
    const app = (token: string, suspend: boolean) =>
      h(Suspense, { fallback: h('i', null, 'fallback') }, h(Relay, { token, suspend }));

    const { container, root } = mount();
    root.render(app('committed', false));
    await until(() => relay.configs.length > 0, 'the relay client to start');
    const client = relay.configs[0];
    expect(client.authHeader?.()).toBe('committed');

    // A transition renders the hook with a new token, then suspends.
    startTransition(() => {
      root.render(app('abandoned', true));
    });
    await until(() => suspends > 0, 'the transition render to suspend');
    expect(rendered).toContain('abandoned');
    // It never committed: the DOM is unchanged, and the relay was not restarted.
    expect(container.textContent).toBe('committed');
    expect(relay.configs).toHaveLength(1);

    expect(client.authHeader?.()).toBe('committed');
    expect(transportHeaders(client.authHeader)).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer committed',
    });
    expect(client.registrationMetadata?.()).toEqual({
      userId: 'user-1',
      sessionId: 'committed',
    });
  });

  it('after an abandoned render, a relayed command dispatches through the committed bridge', async () => {
    // Two bridges, told apart by the one state each registry holds. The relay
    // answers `getStates` from the bridge it dispatches through.
    const committedRegistry = new UIBridgeRegistry();
    committedRegistry.registerState({ id: 'committed-state', name: 'Committed', elements: [] });
    const abandonedRegistry = new UIBridgeRegistry();
    abandonedRegistry.registerState({ id: 'abandoned-state', name: 'Abandoned', elements: [] });
    const committedBridge = makeUIBridgeContextValue({ registry: committedRegistry });
    const abandonedBridge = makeUIBridgeContextValue({ registry: abandonedRegistry });
    const stateIds = async () => {
      const states = (await relay.configs[0].execute('getStates', {})) as UIState[];
      return states.map((state) => state.id);
    };

    let suspends = 0;
    function Never(): null {
      suspends += 1;
      return use(never);
    }
    function Relay({ suspend }: { suspend: boolean }) {
      useCommandRelay({ disablePhoneHome: true });
      return h('span', null, 'relay', suspend ? h(Never) : null);
    }
    // Records which bridge each render of the subtree was handed.
    const seen: unknown[] = [];
    function Probe({ children }: { children: ReactNode }) {
      seen.push(use(bridgeContext.Context!));
      return children;
    }
    const app = (bridge: UIBridgeContextValue, suspend: boolean) =>
      h(
        Suspense,
        { fallback: h('i', null, 'fallback') },
        h(bridgeContext.Context!.Provider, { value: bridge }, h(Probe, null, h(Relay, { suspend })))
      );

    const { container, root } = mount();
    root.render(app(committedBridge, false));
    await until(() => relay.configs.length > 0, 'the relay client to start');
    expect(await stateIds()).toEqual(['committed-state']);

    // A transition hands the subtree another bridge, then suspends.
    startTransition(() => {
      root.render(app(abandonedBridge, true));
    });
    await until(() => suspends > 0, 'the transition render to suspend');
    expect(seen).toContain(abandonedBridge);
    // It never committed, and the relay was not restarted.
    expect(container.textContent).toBe('relay');
    expect(relay.configs).toHaveLength(1);

    expect(await stateIds()).toEqual(['committed-state']);
  });
});
