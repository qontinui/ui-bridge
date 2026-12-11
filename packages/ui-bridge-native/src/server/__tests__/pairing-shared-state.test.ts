/**
 * The build inlines `pairing.ts` into every entry point, CJS and ESM alike, so
 * a provider from one entry can drive a server from another. Two separately
 * loaded copies of the module must agree on the identity symbol and on which
 * stores a failed revoke left suspect.
 */
import { afterEach, beforeAll, describe, it, expect, vi } from 'vitest';
import type { PairingStore } from '../pairing';

type PairingModule = typeof import('../pairing');

const REGISTRY_KEY = Symbol.for('@qontinui/ui-bridge-native.suspect-pairing-stores');
const registry = globalThis as Record<symbol, unknown>;

/**
 * Every test here re-imports `pairing.ts` after `vi.resetModules()`. The first
 * import transforms the module cold, which on a loaded CI runner has taken
 * longer than the 5 s default test timeout. Warm the transform once, under a
 * generous hook timeout, so the tests themselves only re-evaluate it; and give
 * each test headroom beyond the default.
 */
const IMPORT_TIMEOUT_MS = 30_000;

async function freshCopy(): Promise<PairingModule> {
  vi.resetModules();
  return import('../pairing');
}

function unreadableStore(): PairingStore & { readable: boolean } {
  const store = {
    readable: false,
    token: 'o'.repeat(64) as string | null,
    get(): string | null {
      if (!store.readable) throw new Error('not loaded');
      return store.token;
    },
    set(token: string) {
      store.token = token;
    },
    clear() {
      store.token = null;
    },
    randomBytes: (n: number) => new Uint8Array(n).fill(0x42),
  };
  return store;
}

describe('pairing state shared across module copies', () => {
  let original: unknown;

  beforeAll(async () => {
    await import('../pairing');
    original = registry[REGISTRY_KEY];
  }, IMPORT_TIMEOUT_MS * 2);

  // Restore the registry in a hook rather than the test's own `finally`: a
  // test that times out is abandoned while its `finally` is still pending, and
  // the next test would then load over the planted non-WeakMap.
  afterEach(() => {
    registry[REGISTRY_KEY] = original;
    vi.resetModules();
  });

  it(
    'refuses to load over a registry that is not a WeakMap',
    async () => {
      registry[REGISTRY_KEY] = { has: () => false };
      vi.resetModules();
      await expect(import('../pairing')).rejects.toThrow(/other than a WeakMap/);
    },
    IMPORT_TIMEOUT_MS
  );

  it(
    'agrees on the identity symbol',
    async () => {
      const first = await freshCopy();
      const second = await freshCopy();
      expect(second.PairingAuthority).not.toBe(first.PairingAuthority);
      expect(second.PAIRING_STORE_IDENTITY).toBe(first.PAIRING_STORE_IDENTITY);
    },
    IMPORT_TIMEOUT_MS
  );

  it(
    'sees a suspicion one copy set, and clears it when the other revokes',
    { timeout: IMPORT_TIMEOUT_MS },
    async () => {
      const first = await freshCopy();
      const second = await freshCopy();
      const store = unreadableStore();

      await expect(new first.PairingAuthority(store).revoke()).rejects.toMatchObject({
        code: 'PAIRING_UNAVAILABLE',
      });
      store.readable = true;

      const other = new second.PairingAuthority(store);
      await expect(
        other.pair({ trustedLoopback: true, peer: undefined, body: undefined })
      ).resolves.toMatchObject({ ok: false, error: second.PAIRING_SUSPENDED_MESSAGE });

      await other.revoke();
      await expect(
        new first.PairingAuthority(store).pair({
          trustedLoopback: true,
          peer: undefined,
          body: undefined,
        })
      ).resolves.toMatchObject({ ok: true, token: '42'.repeat(32) });
    }
  );
});
