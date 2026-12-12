/**
 * Test-only typed construction of a `RedisRelayBus` over fake clients (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * The bus's constructor is private: the public doors (`RedisRelayBus.create`,
 * `createRedisRelayBus`) build their own clients from a URL and an injected
 * Redis class, asynchronously. Tests that drive the bus over a fake server
 * want it synchronously, over clients they already hold, so this one factory
 * reaches the private constructor — at one marked site, instead of a cast at
 * every test that needs a bus.
 */

import { RedisRelayBus, type RedisLike, type RedisRelayBusOptions } from '../relay-bus';

type RedisRelayBusConstructor = new (
  pub: RedisLike,
  sub: RedisLike,
  options?: Pick<RedisRelayBusOptions, 'onError'>
) => RedisRelayBus;

// type-boundary: RedisRelayBus's constructor is private, and a test builds the
// bus synchronously over fake clients it holds; the public doors cannot.
const Constructor = RedisRelayBus as unknown as RedisRelayBusConstructor;

/** A real `RedisRelayBus` over `pub` and `sub` (often `pub.duplicate()`). */
export function redisRelayBusOver(
  pub: RedisLike,
  sub: RedisLike,
  options: Pick<RedisRelayBusOptions, 'onError'> = {}
): RedisRelayBus {
  return new Constructor(pub, sub, options);
}

/**
 * An inert `RedisLike` (status `ready`, every command resolving empty), with
 * `overrides` on top — for a test that drives one or two commands.
 */
export function fakeRedisLike(overrides: Partial<RedisLike> = {}): RedisLike {
  const client: RedisLike = {
    status: 'ready',
    publish: async () => 0,
    subscribe: async () => 0,
    unsubscribe: async () => 0,
    on: () => undefined,
    zadd: async () => 0,
    zrem: async () => 0,
    zremrangebyscore: async () => 0,
    zcount: async () => 0,
    zscore: async () => null,
    zrange: async () => [],
    pexpireat: async () => 1,
    set: async () => 'OK',
    del: async () => 0,
    exists: async () => 0,
    quit: async () => 'OK',
    duplicate: () => client,
    ...overrides,
  };
  return client;
}
