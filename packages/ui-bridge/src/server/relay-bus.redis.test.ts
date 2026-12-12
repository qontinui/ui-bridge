/**
 * The Redis relay bus's contract with the consumer that injects its client
 * (plan 2026-11-09-webpack-bundles-the-relay-sdks-ioredis-import-so-the-
 * deployed-relay-bus-never-starts, Phase 1).
 *
 * The bus used to load ioredis itself, through `await import(specifier)`. A
 * consumer that BUNDLES the SDK (qontinui-web, through webpack) turned that into
 * an expression context it could not resolve, so the deployed bus never started
 * and the relay reported `in-memory-degraded`. The bus now constructs the
 * consumer's own statically imported Redis class — REQUIRED — and never loads a
 * Redis client of its own; it reports readiness read live from both of its
 * connections; and it handles the rejection of every write it fires and forgets.
 *
 * Every client here is a fake that records how it was constructed and what it
 * was asked to do. `ioredis` itself is mocked with a factory that COUNTS its own
 * evaluations, and each test loads a fresh copy of the bus module, so a bus that
 * loads a Redis client of its own shows up as a count above zero.
 *
 * `npm run typecheck` compiles this file (packages/ui-bridge/tsconfig.test.json),
 * so the `@ts-expect-error` below is a real assertion: the typecheck fails if a
 * call without the constructor ever type-checks again.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RedisConstructorLike, RelayBusReadiness } from './relay-bus';

const ioredisModule = vi.hoisted(() => ({ evaluations: 0 }));

vi.mock('ioredis', () => {
  ioredisModule.evaluations += 1;
  return {
    default: class {
      constructor() {
        throw new Error('the relay bus constructed a Redis client of its own');
      }
    },
  };
});

/** A fresh copy of the bus module, so no test can lean on another's cached `ioredis` evaluation. */
async function loadRelayBus() {
  vi.resetModules();
  ioredisModule.evaluations = 0;
  return import('./relay-bus');
}

/** ioredis's connection statuses (ioredis 5.11.1 `built/Redis.d.ts`, `RedisStatus`). */
type Status = 'wait' | 'reconnecting' | 'connecting' | 'connect' | 'ready' | 'close' | 'end';
/**
 * `never[]`, not `unknown[]`: TypeScript compares a callback's parameters
 * covariantly, so only `never` (or ioredis's own `any`) accepts both of
 * RedisLike's listener shapes, `(channel, message)` and `(err)`.
 */
type Listener = (...args: never[]) => void;

interface FakeBehaviour {
  /**
   * When set, every write (publish, subscribe, unsubscribe, zadd, zremrangebyscore,
   * zrange, pexpireat, zrem, set, del) returns a promise rejected with it.
   */
  rejectWritesWith?: unknown;
  /**
   * Rejections for the subscriber's SUBSCRIBEs, consumed one per call in order;
   * a SUBSCRIBE with none left behaves as `rejectWritesWith` says.
   */
  subscribeRejections?: unknown[];
  /** Give the client ioredis's optional `disconnect()`, recorded in `closes`. */
  withDisconnect?: boolean;
}

/** One command the fake carries: its name, its effect on the server, and its reply. */
interface FakeCommand {
  name: string;
  apply: () => void;
  reply: () => void;
}

/**
 * A structural Redis client: a settable `status`, `on` handlers that `emit`
 * fires, every write recorded, and a `duplicate()` that inherits the options it
 * was constructed with, overridden by its argument, as ioredis's does.
 *
 * Like a server, it applies SUBSCRIBE and UNSUBSCRIBE in wire order (when sent,
 * since one connection carries both), delivers a `message` only on a channel
 * it holds a subscription for (see `confirmed`), and answers each command a
 * microtask later — so a {@link reconnect} can drop, or resend, the commands
 * still in flight. During a reconnect a command waits in an offline queue, as
 * in ioredis, and goes on the wire after the resent ones.
 */
class FakeClient {
  status: Status = 'wait';
  readonly writes: string[] = [];
  readonly duplicateCalls: unknown[][] = [];
  /** Every `quit()` and `disconnect()`, in order. */
  readonly closes: Array<'quit' | 'disconnect'> = [];
  /** Channels the server holds a subscription for: SUBSCRIBEd, not rejected, not UNSUBSCRIBEd since. */
  readonly confirmed = new Set<string>();
  /**
   * The commands whose reply is not yet delivered: each one's name, its effect on
   * the server (re-applied when a reconnect resends it), and its reply.
   */
  private readonly inFlight = new Set<FakeCommand>();
  /** Commands sent while a {@link reconnect} has the connection down, in order; `null` while up. */
  private offline: FakeCommand[] | null = null;
  disconnect?: () => void;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(
    readonly url: string,
    readonly options: Record<string, unknown> | undefined,
    private readonly behaviour: FakeBehaviour,
    private readonly registry: FakeClient[]
  ) {
    registry.push(this);
    if (behaviour.withDisconnect) this.disconnect = () => void this.closes.push('disconnect');
  }

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  /**
   * Fire `event` at its listeners; returns how many there were. A `message` on
   * a channel the server never confirmed is dropped, as Redis would never send it.
   */
  emit(event: string, ...args: unknown[]): number {
    if (event === 'message' && !this.confirmed.has(String(args[0]))) return 0;
    const listeners = this.listeners.get(event) ?? [];
    for (const listener of listeners) (listener as (...received: unknown[]) => void)(...args);
    return listeners.length;
  }

  /**
   * Send `name`, answered a microtask after it reaches the wire: `OK`, or
   * rejected with `rejection`. While the connection is down it waits offline.
   */
  private send(
    name: string,
    rejection: unknown,
    apply: () => void = () => undefined
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const command: FakeCommand = {
        name,
        apply,
        reply: () => (rejection === undefined ? resolve('OK') : reject(rejection)),
      };
      if (this.offline) this.offline.push(command);
      else this.transmit(command);
    });
  }

  /** Put `command` on the wire: recorded, applied on the server, and answered a microtask later. */
  private transmit(command: FakeCommand): void {
    this.writes.push(command.name);
    command.apply();
    this.inFlight.add(command);
    queueMicrotask(() => {
      if (this.inFlight.delete(command)) command.reply();
    });
  }

  private write(name: string): Promise<unknown> {
    return this.send(name, this.behaviour.rejectWritesWith);
  }

  /**
   * The connection drops and comes back: `close`, and the server forgets every
   * subscription. `beforeReady` then runs while the client is disconnected; what
   * it sends waits in the offline queue. On the new connection, as ioredis's
   * readyHandler orders it, the commands that were in flight when it dropped go
   * first — lost unsettled (`dropInFlight`, ioredis with
   * `autoResendUnfulfilledCommands: false`), resent (`resendInFlight`, ioredis's
   * default: recorded again in `writes` and applied again, keeping their
   * original replies) — then the offline queue. Then `ready`. With commands in
   * flight, exactly one of the two flags is required: ioredis has no third mode.
   */
  reconnect({
    dropInFlight = false,
    resendInFlight = false,
    beforeReady,
  }: { dropInFlight?: boolean; resendInFlight?: boolean; beforeReady?: () => void } = {}): void {
    if (dropInFlight && resendInFlight)
      throw new Error('dropInFlight and resendInFlight exclude each other');
    if (!dropInFlight && !resendInFlight && this.inFlight.size > 0)
      throw new Error('commands are in flight: pass dropInFlight or resendInFlight');
    this.status = 'reconnecting';
    this.offline = [];
    const onTheWire = [...this.inFlight];
    this.emit('close');
    this.confirmed.clear();
    beforeReady?.();
    for (const command of onTheWire) {
      if (dropInFlight) this.inFlight.delete(command);
      if (resendInFlight && this.inFlight.has(command)) {
        this.writes.push(command.name);
        command.apply();
      }
    }
    const queued = this.offline;
    this.offline = null;
    for (const command of queued) this.transmit(command);
    this.status = 'ready';
    this.emit('ready');
  }

  publish(_channel: string, _message: string): Promise<unknown> {
    return this.write('publish');
  }
  subscribe(...channels: string[]): Promise<unknown> {
    const rejection =
      this.behaviour.subscribeRejections?.shift() ?? this.behaviour.rejectWritesWith;
    return this.send('subscribe', rejection, () => {
      if (rejection === undefined) for (const channel of channels) this.confirmed.add(channel);
    });
  }
  unsubscribe(...channels: string[]): Promise<unknown> {
    return this.send('unsubscribe', this.behaviour.rejectWritesWith, () => {
      for (const channel of channels) this.confirmed.delete(channel);
    });
  }
  zadd(_key: string, _score: number, _member: string): Promise<unknown> {
    return this.write('zadd');
  }
  zrem(_key: string, _member: string): Promise<unknown> {
    return this.write('zrem');
  }
  zremrangebyscore(_key: string, _min: number | string, _max: number | string): Promise<unknown> {
    return this.write('zremrangebyscore');
  }
  /** Read back as part of registerTab's expiry refresh: recorded, and rejected like a write. */
  zrange(
    _key: string,
    _start: number,
    _stop: number,
    _withScores: 'WITHSCORES'
  ): Promise<string[]> {
    return this.write('zrange').then(() => []);
  }
  pexpireat(_key: string, _unixTimeMs: number): Promise<unknown> {
    return this.write('pexpireat');
  }
  zcount(_key: string, _min: number | string, _max: number | string): Promise<number> {
    return Promise.resolve(0);
  }
  zscore(_key: string, _member: string): Promise<string | null> {
    return Promise.resolve(null);
  }
  set(_key: string, _value: string, _mode: 'EX', _ttlSeconds: number): Promise<unknown> {
    return this.write('set');
  }
  del(_key: string): Promise<unknown> {
    return this.write('del');
  }
  exists(_key: string): Promise<number> {
    return Promise.resolve(0);
  }
  quit(): Promise<unknown> {
    this.closes.push('quit');
    return Promise.resolve('OK');
  }
  duplicate(...args: unknown[]): FakeClient {
    this.duplicateCalls.push(args);
    const override = args[0] as Record<string, unknown> | undefined;
    const options = override === undefined ? this.options : { ...this.options, ...override };
    return new FakeClient(this.url, options, this.behaviour, this.registry);
  }
}

interface FakeRedis {
  /** The constructor a consumer injects. */
  Redis: RedisConstructorLike;
  /** The arguments of every `new Redis(...)`, in order. `duplicate()` is not a construction. */
  constructed: Array<[string, Record<string, unknown> | undefined]>;
  /** Every client in existence: `[0]` the publisher, `[1]` its duplicate, the subscriber. */
  clients: FakeClient[];
}

function fakeRedis(behaviour: FakeBehaviour = {}): FakeRedis {
  const constructed: FakeRedis['constructed'] = [];
  const clients: FakeClient[] = [];
  class Redis extends FakeClient {
    constructor(url: string, options?: Record<string, unknown>) {
      super(url, options, behaviour, clients);
      constructed.push([url, options]);
    }
  }
  return { Redis, constructed, clients };
}

/**
 * What the bus sees of a Redis server's error reply: an Error named
 * `ReplyError`. That is redis-errors' `ReplyError` (ioredis's reply errors),
 * whose `name` getter returns its constructor's name.
 */
class ReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplyError';
  }
}

/** A Node system error: its message spells the host it dialled; `code`/`syscall` do not. */
function systemError(message: string, fields: Record<string, unknown>): Error {
  return Object.assign(new Error(message), fields);
}

/** Let rejection handlers — and Node's unhandled-rejection detection — run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const RATE_LIMITED = 'ERR Your database has been temporarily rate-limited';

describe('createRedisRelayBus — the consumer injects the Redis constructor', () => {
  it('(1) constructs the injected class once with the trimmed URL, duplicates it once, and never loads ioredis', async () => {
    const { createRedisRelayBus, RedisRelayBus } = await loadRelayBus();
    const { Redis, constructed, clients } = fakeRedis();

    const bus = await createRedisRelayBus(' redis://h:1 ', { Redis });

    expect(bus).toBeInstanceOf(RedisRelayBus);
    expect(constructed).toEqual([['redis://h:1', undefined]]);
    expect(clients).toHaveLength(2);
    expect(clients[0].duplicateCalls).toEqual([[{ autoResubscribe: false }]]);
    expect(clients[1].duplicateCalls).toEqual([]);
    expect(ioredisModule.evaluations).toBe(0);
  });

  it('(1) RedisRelayBus.create constructs the injected class the same way', async () => {
    const { RedisRelayBus } = await loadRelayBus();
    const { Redis, constructed, clients } = fakeRedis();

    const bus = await RedisRelayBus.create('redis://h:2', { Redis });

    expect(bus).toBeInstanceOf(RedisRelayBus);
    expect(constructed).toEqual([['redis://h:2', undefined]]);
    expect(clients).toHaveLength(2);
    expect(ioredisModule.evaluations).toBe(0);
  });

  it('(2) an untyped caller that passes no Redis constructor is refused with RelayBusInitError, and ioredis is never loaded', async () => {
    const { createRedisRelayBus, RedisRelayBus, RelayBusInitError } = await loadRelayBus();
    type Untyped = (url: string, options?: unknown) => Promise<unknown>;
    // type-boundary: the subject is an untyped caller passing options the type
    // forbids (no Redis constructor), which must be refused at run time.
    const untypedCreate = createRedisRelayBus as unknown as Untyped;
    // type-boundary: the same untyped caller, through the static door.
    const untypedStatic = RedisRelayBus.create.bind(RedisRelayBus) as unknown as Untyped;

    for (const options of [
      undefined,
      {},
      { Redis: undefined },
      { Redis: 'ioredis' },
      { redisOptions: {} },
    ]) {
      for (const create of [untypedCreate, untypedStatic]) {
        const refusal = create('redis://h:1', options);
        await expect(refusal).rejects.toBeInstanceOf(RelayBusInitError);
        await expect(refusal).rejects.toMatchObject({
          name: 'RelayBusInitError',
          code: 'RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED',
        });
      }
    }
    expect(ioredisModule.evaluations).toBe(0);
  });

  it('(3) a one-argument call does not type-check, and is refused at run time', async () => {
    const { createRedisRelayBus, RelayBusInitError } = await loadRelayBus();

    // type-boundary: the directive is itself the assertion that a call without
    // the Redis constructor does not compile.
    // @ts-expect-error -- the Redis constructor is required (plan D1); `npm run typecheck` enforces this line.
    const refusal = createRedisRelayBus('redis://h:1');

    await expect(refusal).rejects.toBeInstanceOf(RelayBusInitError);
    await expect(refusal).rejects.toMatchObject({ code: 'RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED' });
    expect(ioredisModule.evaluations).toBe(0);
  });

  it('the subscriber is duplicated with autoResubscribe: false, over a consumer value: the bus re-subscribes itself', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const { Redis, clients } = fakeRedis();

    await createRedisRelayBus('redis://h:1', { Redis, redisOptions: { autoResubscribe: true } });

    expect(clients[0].options).toEqual({ autoResubscribe: true });
    expect(clients[0].duplicateCalls).toEqual([[{ autoResubscribe: false }]]);
    expect(clients[1].options).toEqual({ autoResubscribe: false });
  });

  it('(5) redisOptions reach the constructor as its second argument; the subscriber inherits them through duplicate()', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const { Redis, constructed, clients } = fakeRedis();

    await createRedisRelayBus('redis://h:1', { Redis, redisOptions: { lazyConnect: true } });

    expect(constructed).toEqual([['redis://h:1', { lazyConnect: true }]]);
    expect(clients[0].duplicateCalls).toEqual([[{ autoResubscribe: false }]]);
    expect(clients[1].options).toEqual({ lazyConnect: true, autoResubscribe: false });
  });

  it('(8) an empty, whitespace or absent URL is the in-memory default: null, and nothing is constructed', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const { Redis, constructed, clients } = fakeRedis();

    for (const url of ['', '   ', '\n\t', undefined, null]) {
      expect(await createRedisRelayBus(url, { Redis })).toBeNull();
    }
    expect(constructed).toEqual([]);
    expect(clients).toEqual([]);
    expect(ioredisModule.evaluations).toBe(0);
  });
});

describe('RedisRelayBus.readiness — read live from both connections, sending no Redis command', () => {
  const PAIRS: Array<[Status, Status, RelayBusReadiness['state']]> = [
    ['ready', 'ready', 'ready'],
    ['ready', 'connecting', 'not-ready'],
    ['reconnecting', 'ready', 'not-ready'],
    ['wait', 'wait', 'not-ready'],
    ['end', 'ready', 'closed'],
    ['ready', 'end', 'closed'],
    // Every other status, in each position.
    ['connect', 'ready', 'not-ready'],
    ['ready', 'close', 'not-ready'],
    ['close', 'reconnecting', 'not-ready'],
    ['end', 'end', 'closed'],
    ['reconnecting', 'end', 'closed'],
  ];

  it.each(PAIRS)('(4) pub %s, sub %s → %s', async (pub, sub, state) => {
    const { createRedisRelayBus } = await loadRelayBus();
    const { Redis, clients } = fakeRedis();
    const bus = await createRedisRelayBus('redis://h:1', { Redis });
    clients[0].status = pub;
    clients[1].status = sub;

    expect(bus?.readiness()).toEqual({ state, pub, sub, unconfirmedChannels: 0, lastError: null });
    expect(clients[0].writes).toEqual([]);
    expect(clients[1].writes).toEqual([]);
  });

  it('(4) follows the connections as they change, with no re-construction', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const { Redis, constructed, clients } = fakeRedis();
    const bus = await createRedisRelayBus('redis://h:1', { Redis });

    clients[0].status = 'ready';
    clients[1].status = 'ready';
    expect(bus?.readiness().state).toBe('ready');
    clients[1].status = 'reconnecting';
    expect(bus?.readiness().state).toBe('not-ready');
    clients[1].status = 'ready';
    expect(bus?.readiness().state).toBe('ready');
    expect(constructed).toHaveLength(1);
  });
});

describe('RedisRelayBus — every fire-and-forget write handles its rejection', () => {
  it('(6) a client whose every write rejects raises no unhandledRejection, and lastError carries the rendered error', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const { Redis, clients } = fakeRedis({ rejectWritesWith: new ReplyError(RATE_LIMITED) });
      const bus = await createRedisRelayBus('redis://h:1', { Redis });
      if (!bus) throw new Error('expected a bus');

      const offCommands = bus.subscribeCommands('tab-1', () => undefined);
      const offResponse = bus.subscribeResponse('cmd-1', () => undefined);
      bus.publishCommand({
        commandId: 'cmd-1',
        action: 'click',
        payload: null,
        timestamp: 1,
        targetTabId: 'tab-1',
      });
      bus.publishCommand({ commandId: 'cmd-2', action: 'click', payload: null, timestamp: 2 });
      bus.publishResponse({ commandId: 'cmd-1', ok: true, result: null });
      bus.registerTab('tab-1', 30);
      bus.unregisterTab('tab-1');
      bus.registerCommand('cmd-1', 30);
      bus.forgetCommand('cmd-1');
      offCommands();
      offResponse();

      // Every write was attempted — the publisher's and the subscriber's.
      // registerTab's zrange rejects, so its chained pexpireat is never sent.
      expect(clients[0].writes).toEqual([
        'publish',
        'publish',
        'publish',
        'zadd',
        'zremrangebyscore',
        'zrange',
        'zrem',
        'set',
        'del',
      ]);
      expect(clients[1].writes).toEqual([
        'subscribe',
        'subscribe',
        'subscribe',
        'unsubscribe',
        'unsubscribe',
        'unsubscribe',
      ]);

      await settle();

      expect(unhandled).toEqual([]);
      expect(bus.readiness().lastError).toBe(RATE_LIMITED);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      warn.mockRestore();
    }
  });

  it('(6) logs failures at most once per minute per process, in the rendered (credential-free) form', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const refusal = new ReplyError(
        'ERR max requests limit exceeded for rediss://default:s3cr3t@top-yeti:6379'
      );
      const { Redis, clients } = fakeRedis({ rejectWritesWith: refusal });
      const bus = await createRedisRelayBus('redis://h:1', { Redis });
      if (!bus) throw new Error('expected a bus');

      bus.registerTab('tab-1', 30);
      bus.registerTab('tab-2', 30);
      await settle();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toEqual([
        '[ui-bridge] relay bus zadd failed: ERR max requests limit exceeded for ***@top-yeti:6379 ' +
          '(further relay bus errors in the next 60 s are not logged; readiness().lastError keeps the latest)',
      ]);

      // The same budget covers connection errors: still inside the minute, so not logged...
      now.mockReturnValue(1_000_000 + 59_999);
      clients[1].emit(
        'error',
        systemError('getaddrinfo ENOTFOUND top-yeti', { code: 'ENOTFOUND', syscall: 'getaddrinfo' })
      );
      bus.unregisterTab('tab-1');
      await settle();
      expect(warn).toHaveBeenCalledTimes(1);
      // ...but still recorded.
      expect(bus.readiness().lastError).toBe(
        'ERR max requests limit exceeded for ***@top-yeti:6379'
      );

      // A minute after the last logged line, the next failure is logged again.
      now.mockReturnValue(1_000_000 + 60_000);
      clients[0].emit(
        'error',
        systemError('connect ECONNREFUSED 10.0.0.7:6399', {
          code: 'ECONNREFUSED',
          syscall: 'connect',
        })
      );
      bus.unregisterTab('tab-2');
      await settle();
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[1]).toEqual([
        '[ui-bridge] relay bus pub connection error: ECONNREFUSED connect ' +
          '(further relay bus errors in the next 60 s are not logged; readiness().lastError keeps the latest)',
      ]);
      for (const call of warn.mock.calls) expect(String(call[0])).not.toContain('s3cr3t');
    } finally {
      warn.mockRestore();
      now.mockRestore();
    }
  });
});

describe('RedisRelayBus.readiness().lastError — a closed shape, never URL-derived client text', () => {
  async function busWithClients() {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis();
    const bus = await createRedisRelayBus('redis://h:1', { Redis: fake.Redis });
    if (!bus) throw new Error('expected a bus');
    return { bus, pub: fake.clients[0], sub: fake.clients[1] };
  }

  it('listens for `error` on both connections (ioredis prints an unhandled error event otherwise)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, pub, sub } = await busWithClients();
      // The publisher also keeps the no-op listener create() attaches before duplicate() can throw.
      expect(pub.emit('error', new ReplyError('ERR from pub'))).toBeGreaterThan(0);
      expect(bus.readiness().lastError).toBe('ERR from pub');
      expect(sub.emit('error', new ReplyError('ERR from sub'))).toBeGreaterThan(0);
      expect(bus.readiness().lastError).toBe('ERR from sub');
    } finally {
      warn.mockRestore();
    }
  });

  it('(7) renders each error class in its closed shape', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, pub, sub } = await busWithClients();
      const lastErrorAfter = (error: unknown, client = pub) => {
        client.emit('error', error);
        return bus.readiness().lastError;
      };

      // A server reply carrying a credential span: stripped, then cut to 160 characters.
      const long = new ReplyError(
        `ERR bad target rediss://user:s3cr3t@host:6379 ${'x'.repeat(300)}`
      );
      const rendered = lastErrorAfter(long);
      expect(rendered).not.toContain('s3cr3t');
      expect(rendered).not.toContain('user:');
      expect(rendered).toHaveLength(160);
      expect(rendered).toBe(`ERR bad target ***@host:6379 ${'x'.repeat(300)}`.slice(0, 160));

      // A Node system error: `<code> <syscall>` only — never its hostname, address, port or message.
      expect(
        lastErrorAfter(
          systemError('getaddrinfo ENOTFOUND AXs3cr3t', {
            code: 'ENOTFOUND',
            syscall: 'getaddrinfo',
            hostname: 'AXs3cr3t',
            errno: -3008,
          })
        )
      ).toBe('ENOTFOUND getaddrinfo');
      expect(
        lastErrorAfter(
          systemError('connect ECONNREFUSED 10.0.0.7:6399', {
            code: 'ECONNREFUSED',
            syscall: 'connect',
            address: '10.0.0.7',
            port: 6399,
          }),
          sub
        )
      ).toBe('ECONNREFUSED connect');

      // The provider's refusal, as ioredis delivers it, and as its ready-check wrapper spells it.
      expect(lastErrorAfter(new ReplyError(RATE_LIMITED))).toBe(RATE_LIMITED);
      expect(lastErrorAfter(new Error(`Ready check failed: ${RATE_LIMITED}`))).toBe(
        `Ready check failed: ${RATE_LIMITED}`
      );
      expect(
        lastErrorAfter(new Error('Ready check failed: ERR auth rediss://user:s3cr3t@host:6379'))
      ).toBe('Ready check failed: ERR auth ***@host:6379');

      // Anything else: its name, whatever its message says.
      expect(lastErrorAfter(new Error('connect to rediss://user:s3cr3t@host:6379 failed'))).toBe(
        'Error'
      );
      class MaxRetriesPerRequestError extends Error {
        constructor() {
          super('Reached the max retries per request limit (which is 20).');
          this.name = 'MaxRetriesPerRequestError';
        }
      }
      expect(lastErrorAfter(new MaxRetriesPerRequestError())).toBe('MaxRetriesPerRequestError');
      // Not an Error at all: a label, never the value.
      expect(lastErrorAfter('rediss://user:s3cr3t@host:6379')).toBe('non-Error value');
      expect(lastErrorAfter({ message: 'rediss://user:s3cr3t@host:6379' })).toBe('non-Error value');
    } finally {
      warn.mockRestore();
    }
  });

  it('(7) keeps the two client messages ioredis words without any URL text, by exact match only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, pub } = await busWithClients();
      const lastErrorAfter = (error: unknown) => {
        pub.emit('error', error);
        return bus.readiness().lastError;
      };

      expect(lastErrorAfter(new Error('Connection is closed.'))).toBe('Connection is closed.');
      expect(
        lastErrorAfter(new Error("Stream isn't writeable and enableOfflineQueue options is false"))
      ).toBe("Stream isn't writeable and enableOfflineQueue options is false");
      // A near-miss is not on the list: it renders as its name, never its text.
      expect(lastErrorAfter(new Error('Connection is closed. redis://u:p@h'))).toBe('Error');
      expect(lastErrorAfter(new Error('connection is closed.'))).toBe('Error');
      // A system error that happens to carry the same text is still `<code> <syscall>`.
      expect(
        lastErrorAfter(
          systemError('Connection is closed.', { code: 'ECONNRESET', syscall: 'read' })
        )
      ).toBe('ECONNRESET read');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('RedisRelayBus — the review follow-ups', () => {
  it('(7) never renders the configured password, even in a server reply that repeats it bare', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const fake = fakeRedis();
      const bus = await createRedisRelayBus('rediss://default:pw%2Fs3cr3t@host:6379', {
        Redis: fake.Redis,
      });
      if (!bus) throw new Error('expected a bus');

      fake.clients[0].emit('error', new ReplyError('ERR invalid password pw/s3cr3t'));
      expect(bus.readiness().lastError).toBe('ERR invalid password ***');
      fake.clients[1].emit('error', new ReplyError('ERR auth pw%2Fs3cr3t refused'));
      expect(bus.readiness().lastError).toBe('ERR auth *** refused');
      for (const call of warn.mock.calls) expect(String(call[0])).not.toContain('s3cr3t');
    } finally {
      warn.mockRestore();
    }
  });

  it('(7) never renders a password or username passed through redisOptions either', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const fake = fakeRedis();
      const bus = await createRedisRelayBus('redis://host:6379', {
        Redis: fake.Redis,
        redisOptions: { username: 'svc-user', password: 'opt-s3cr3t' },
      });
      if (!bus) throw new Error('expected a bus');

      fake.clients[0].emit('error', new ReplyError('ERR auth svc-user opt-s3cr3t refused'));
      expect(bus.readiness().lastError).toBe('ERR auth *** *** refused');
      for (const call of warn.mock.calls) expect(String(call[0])).not.toContain('s3cr3t');
    } finally {
      warn.mockRestore();
    }
  });

  it('(7) redacts a credential that contains another whole, and a URL username repeated alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const fake = fakeRedis();
      const bus = await createRedisRelayBus('redis://urluser:abc@host:6379', {
        Redis: fake.Redis,
        redisOptions: { username: 'abcdef' },
      });
      if (!bus) throw new Error('expected a bus');

      fake.clients[0].emit('error', new ReplyError('ERR auth abcdef refused'));
      expect(bus.readiness().lastError).toBe('ERR auth *** refused');
      fake.clients[0].emit('error', new ReplyError('ERR user urluser unknown'));
      expect(bus.readiness().lastError).toBe('ERR user *** unknown');
    } finally {
      warn.mockRestore();
    }
  });

  it('(7) redacts two credentials that overlap without nesting as one span', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const fake = fakeRedis();
      const bus = await createRedisRelayBus('redis://host:6379', {
        Redis: fake.Redis,
        redisOptions: { username: 'abcX', password: 'Xdef' },
      });
      if (!bus) throw new Error('expected a bus');

      fake.clients[0].emit('error', new ReplyError('ERR x abcXdef y'));
      expect(bus.readiness().lastError).toBe('ERR x *** y');
    } finally {
      warn.mockRestore();
    }
  });

  it('a duplicate() that throws leaves the publisher with an error listener before it quits', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis();
    class Throwing extends fake.Redis {
      duplicate(): FakeClient {
        throw new Error('duplicate refused');
      }
    }

    // Refused with the bus's sanitised init error, never the client's own (it can carry the URL).
    await expect(createRedisRelayBus('redis://h:1', { Redis: Throwing })).rejects.toThrow(
      /^Redis relay bus init failed$/
    );
    // The only client constructed is the publisher (`duplicate()` threw).
    expect(fake.clients).toHaveLength(1);
    const publisher = fake.clients[0];
    if (!publisher) throw new Error('expected a publisher');
    // ioredis prints an "Unhandled error event" with the raw, host-bearing message when
    // an 'error' fires with no listener; the bus must have attached one.
    expect(
      publisher.emit('error', new Error('connect ECONNREFUSED secret-host:6379'))
    ).toBeGreaterThan(0);
  });

  it('a failed isTabKnown read is recorded in lastError and answers null (unknown)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const fake = fakeRedis();
      const bus = await createRedisRelayBus('redis://h:1', { Redis: fake.Redis });
      if (!bus) throw new Error('expected a bus');
      fake.clients[0].zcount = () => Promise.reject(new ReplyError(RATE_LIMITED));

      expect(await bus.isTabKnown('tab-1')).toBeNull();
      expect(bus.readiness().lastError).toBe(RATE_LIMITED);
    } finally {
      warn.mockRestore();
    }
  });

  it('a client whose write throws synchronously does not throw out of the bus, and is recorded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { createRedisRelayBus } = await loadRelayBus();
      const fake = fakeRedis();
      const bus = await createRedisRelayBus('redis://h:1', { Redis: fake.Redis });
      if (!bus) throw new Error('expected a bus');
      fake.clients[0].publish = () => {
        throw new ReplyError('ERR thrown, not rejected');
      };

      expect(() =>
        bus.publishCommand({ commandId: 'c', action: 'click', payload: null, timestamp: 1 })
      ).not.toThrow();
      await settle();
      expect(bus.readiness().lastError).toBe('ERR thrown, not rejected');
    } finally {
      warn.mockRestore();
    }
  });

  it('a duplicate() that throws rejects the create and closes the publisher it built', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const quits: string[] = [];
    class Redis extends fakeRedis().Redis {
      duplicate(): FakeClient {
        throw new Error('no second connection');
      }
      quit(): Promise<unknown> {
        quits.push('quit');
        return Promise.resolve('OK');
      }
    }

    await expect(createRedisRelayBus('redis://h:1', { Redis })).rejects.toThrow(
      /^Redis relay bus init failed$/
    );
    await settle();
    expect(quits).toEqual(['quit']);
  });
});

describe('RedisRelayBus — a rejected SUBSCRIBE is retried and counted until confirmed', () => {
  const NOPERM = 'NOPERM User has no permissions to access the channel';

  /**
   * A bus whose subscriber answers its SUBSCRIBEs in order from `outcomes`
   * (`ok`, or rejected with a `NOPERM` reply), then accepts every later one;
   * both connections read `ready`.
   */
  async function busWithRejectingSubscriber(outcomes: Array<'ok' | 'reject'> = ['reject']) {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis({
      subscribeRejections: outcomes.map((o) => (o === 'ok' ? undefined : new ReplyError(NOPERM))),
    });
    const bus = await createRedisRelayBus('redis://h:1', { Redis: fake.Redis });
    if (!bus) throw new Error('expected a bus');
    const [pub, sub] = fake.clients;
    pub.status = 'ready';
    sub.status = 'ready';
    return { bus, pub, sub };
  }

  it('a later registration on the same channel issues a new SUBSCRIBE', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber();
      bus.subscribeResponse('cmd-1', () => undefined);
      await settle();
      expect(sub.writes).toEqual(['subscribe']);

      bus.subscribeResponse('cmd-1', () => undefined);
      expect(sub.writes).toEqual(['subscribe', 'subscribe']);
      await settle();
      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
    } finally {
      warn.mockRestore();
    }
  });

  it("the subscriber's next `ready` re-subscribes the channel, and the handlers registered before the rejection receive its messages", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber();
      const received: unknown[] = [];
      bus.subscribeResponse('cmd-1', (env) => received.push(env));
      await settle();

      sub.emit('ready');
      expect(sub.writes).toEqual(['subscribe', 'subscribe']);
      await settle();
      sub.emit('message', 'uibridge:resp:cmd-1', JSON.stringify({ commandId: 'cmd-1', ok: true }));
      expect(received).toEqual([{ commandId: 'cmd-1', ok: true }]);
    } finally {
      warn.mockRestore();
    }
  });

  it('readiness() reads not-ready, counting the unconfirmed channels, until the retry resolves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber();
      bus.subscribeCommands('tab-1', () => undefined);
      await settle();
      expect(bus.readiness()).toEqual({
        state: 'not-ready',
        pub: 'ready',
        sub: 'ready',
        unconfirmedChannels: 1,
        lastError: NOPERM,
      });

      sub.emit('ready');
      // Both channels are re-issued on `ready`, and neither is confirmed until its SUBSCRIBE resolves.
      expect(bus.readiness()).toMatchObject({ state: 'not-ready', unconfirmedChannels: 2 });
      await settle();
      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
    } finally {
      warn.mockRestore();
    }
  });

  it('a channel unsubscribed before `ready` is not re-subscribed, and is no longer counted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber();
      const off = bus.subscribeResponse('cmd-1', () => undefined);
      await settle();
      expect(bus.readiness().unconfirmedChannels).toBe(1);

      off();
      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
      sub.emit('ready');
      await settle();
      expect(sub.writes).toEqual(['subscribe', 'unsubscribe']);
    } finally {
      warn.mockRestore();
    }
  });

  it('a rejection that arrives after the channel lost its last handler is not counted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber();
      bus.subscribeResponse('cmd-1', () => undefined)();
      await settle();

      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
      sub.emit('ready');
      await settle();
      expect(sub.writes).toEqual(['subscribe', 'unsubscribe']);
    } finally {
      warn.mockRestore();
    }
  });

  it('a confirmed channel whose re-SUBSCRIBE after a reconnect is rejected is counted, and a later retry clears it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber(['ok', 'reject']);
      const received: unknown[] = [];
      bus.subscribeResponse('cmd-1', (env) => received.push(env));
      await settle();
      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });

      // The subscriber reconnects: the server has forgotten the channel, and the re-SUBSCRIBE is refused.
      sub.reconnect();
      await settle();
      expect(sub.writes).toEqual(['subscribe', 'subscribe']);
      expect(bus.readiness()).toMatchObject({ state: 'not-ready', unconfirmedChannels: 1 });

      bus.subscribeResponse('cmd-1', () => undefined);
      await settle();
      expect(sub.writes).toEqual(['subscribe', 'subscribe', 'subscribe']);
      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
      sub.emit('message', 'uibridge:resp:cmd-1', JSON.stringify({ commandId: 'cmd-1', ok: true }));
      expect(received).toEqual([{ commandId: 'cmd-1', ok: true }]);
    } finally {
      warn.mockRestore();
    }
  });

  it('a registration storm while the subscriber is reconnecting leaves at most one bus SUBSCRIBE per channel outstanding, and the channel ends confirmed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus, sub } = await busWithRejectingSubscriber(['reject', 'ok', 'reject']);
      const received: unknown[] = [];
      bus.subscribeCommands('tab-1', (env) => received.push(env));
      await settle();
      // The tab channel was refused, the broadcast channel confirmed.
      expect(sub.writes).toEqual(['subscribe', 'subscribe']);

      // The connection drops; five registrations on both channels arrive before it is ready again.
      sub.reconnect({
        resendInFlight: true,
        beforeReady: () => {
          for (let i = 0; i < 5; i++) bus.subscribeCommands('tab-1', () => undefined);
        },
      });
      // The close counted both channels, so the first registration retries both (the tab
      // channel is refused again, broadcast succeeds); the other four find a SUBSCRIBE
      // pending, and `ready` re-issues neither.
      expect(sub.writes).toEqual(['subscribe', 'subscribe', 'subscribe', 'subscribe']);
      await settle();
      // That outstanding tab SUBSCRIBE was rejected again: still counted.
      expect(bus.readiness()).toMatchObject({ state: 'not-ready', unconfirmedChannels: 1 });

      sub.reconnect({ resendInFlight: true });
      await settle();
      expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
      const env = { commandId: 'cmd-1', action: 'click', payload: null, timestamp: 1 };
      sub.emit('message', 'uibridge:cmd:tab:tab-1', JSON.stringify(env));
      expect(received).toEqual([env]);
    } finally {
      warn.mockRestore();
    }
  });

  it('while the subscriber is reconnecting every channel is counted unconfirmed, until its re-SUBSCRIBE resolves', async () => {
    const { bus, sub } = await busWithRejectingSubscriber([]);
    bus.subscribeResponse('cmd-1', () => undefined);
    await settle();
    expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });

    let whileDown: unknown;
    sub.reconnect({ beforeReady: () => (whileDown = bus.readiness().unconfirmedChannels) });
    expect(whileDown).toBe(1);
    await settle();
    expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
  });

  it('a channel whose SUBSCRIBE is in flight across a default reconnect (ioredis resends it) recovers', async () => {
    const { bus, sub } = await busWithRejectingSubscriber([]);
    const received: unknown[] = [];
    bus.subscribeResponse('cmd-1', (env) => received.push(env));
    sub.reconnect({ resendInFlight: true });
    // The original, resent by ioredis, then the bus's own re-issue on `ready`.
    expect(sub.writes).toEqual(['subscribe', 'subscribe', 'subscribe']);
    await settle();

    expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
    sub.emit('message', 'uibridge:resp:cmd-1', JSON.stringify({ commandId: 'cmd-1', ok: true }));
    expect(received).toEqual([{ commandId: 'cmd-1', ok: true }]);
  });

  it('a SUBSCRIBE whose reply a reconnect dropped is re-issued on the next ready, and the channel recovers', async () => {
    const { bus, sub } = await busWithRejectingSubscriber([]);
    const received: unknown[] = [];
    bus.subscribeResponse('cmd-1', (env) => received.push(env));
    // The connection drops with the SUBSCRIBE in flight; its reply never comes.
    sub.reconnect({ dropInFlight: true });
    expect(sub.writes).toEqual(['subscribe', 'subscribe']);
    await settle();

    expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
    sub.emit('message', 'uibridge:resp:cmd-1', JSON.stringify({ commandId: 'cmd-1', ok: true }));
    expect(received).toEqual([{ commandId: 'cmd-1', ok: true }]);
  });

  it('a channel re-registered after its UNSUBSCRIBE sends a fresh SUBSCRIBE even while the first is outstanding', async () => {
    const { bus, sub } = await busWithRejectingSubscriber([]);
    const received: unknown[] = [];
    bus.subscribeResponse('cmd-1', () => undefined)();
    bus.subscribeResponse('cmd-1', (env) => received.push(env));
    expect(sub.writes).toEqual(['subscribe', 'unsubscribe', 'subscribe']);
    await settle();
    expect(bus.readiness()).toMatchObject({ state: 'ready', unconfirmedChannels: 0 });
    sub.emit('message', 'uibridge:resp:cmd-1', JSON.stringify({ commandId: 'cmd-1', ok: true }));
    expect(received).toEqual([{ commandId: 'cmd-1', ok: true }]);
  });

  it('a `ready` that fires while close() is quitting re-issues no SUBSCRIBE and leaves lastError alone', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis({
      subscribeRejections: [undefined, new Error('Connection is closed.')],
    });
    const bus = await createRedisRelayBus('redis://h:1', { Redis: fake.Redis });
    if (!bus) throw new Error('expected a bus');
    const [pub, sub] = fake.clients;
    pub.status = 'ready';
    sub.status = 'ready';
    bus.subscribeResponse('cmd-1', () => undefined);
    await settle();
    expect(bus.readiness()).toMatchObject({ unconfirmedChannels: 0, lastError: null });

    // The QUIT waits behind a reconnecting client's offline queue, so `ready` fires mid-close.
    sub.quit = () => {
      sub.emit('ready');
      return Promise.resolve('OK');
    };
    await bus.close();
    await settle();

    expect(sub.writes).toEqual(['subscribe']);
    expect(bus.readiness()).toMatchObject({ unconfirmedChannels: 0, lastError: null });
  });

  it('close() forgets the unconfirmed channels', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus } = await busWithRejectingSubscriber();
      bus.subscribeResponse('cmd-1', () => undefined);
      await settle();
      expect(bus.readiness().unconfirmedChannels).toBe(1);

      await bus.close();
      expect(bus.readiness().unconfirmedChannels).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('RedisRelayBus.close — a never-connected client is disconnected, not quit', () => {
  it('a duplicate() that throws disconnects a publisher that has disconnect(), and never quits it', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis({ withDisconnect: true });
    class Redis extends fake.Redis {
      duplicate(): FakeClient {
        throw new Error('no second connection');
      }
    }

    await expect(createRedisRelayBus('redis://h:1', { Redis })).rejects.toThrow(
      /^Redis relay bus init failed$/
    );
    await settle();
    expect(fake.clients).toHaveLength(1);
    expect(fake.clients[0].closes).toEqual(['disconnect']);
  });

  it('disconnects a client in status `wait` (lazyConnect: quit would dial it first) and quits a connected one', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis({ withDisconnect: true });
    const bus = await createRedisRelayBus('redis://h:1', {
      Redis: fake.Redis,
      redisOptions: { lazyConnect: true },
    });
    if (!bus) throw new Error('expected a bus');
    const [pub, sub] = fake.clients;
    pub.status = 'wait';
    sub.status = 'ready';

    await bus.close();

    expect(pub.closes).toEqual(['disconnect']);
    expect(sub.closes).toEqual(['quit']);
  });

  it('quits a client in status `wait` that has no disconnect()', async () => {
    const { createRedisRelayBus } = await loadRelayBus();
    const fake = fakeRedis();
    const bus = await createRedisRelayBus('redis://h:1', { Redis: fake.Redis });
    if (!bus) throw new Error('expected a bus');

    await bus.close();

    expect(fake.clients.map((c) => c.closes)).toEqual([['quit'], ['quit']]);
  });
});

/**
 * Type-level, enforced by `npm run typecheck` (tsconfig.test.json): the real
 * ioredis class must satisfy the constructor a consumer injects. A type query, so
 * the mocked `ioredis` above is never evaluated by it. `RedisLike` declares its
 * methods with method syntax, whose parameters are compared bivariantly rather
 * than contravariantly, so this pins each required member's presence and return
 * shape (not the optional `disconnect`), and not every parameter type.
 */
type IoredisSatisfiesConstructor = typeof import('ioredis').default extends RedisConstructorLike
  ? true
  : never;
const _ioredisSatisfiesConstructor: IoredisSatisfiesConstructor = true;
