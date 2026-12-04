/**
 * Cross-instance relay bus (P0a).
 *
 * The {@link CommandRelay} keeps its tab registry, pending-command promises and
 * SSE listeners in per-process memory (on `globalThis`). That is correct for a
 * single always-on server, but BREAKS on horizontally-scaled serverless
 * (Vercel): a tab's SSE stream is held open on one lambda instance while a
 * `/control/*` command POST round-robins to a different instance that has no
 * listener for it — so the command times out / 404s. Proven on staging
 * 2026-05-25: 6 consecutive `/health` calls hit 6 distinct `x-vercel-id`
 * instances, all reporting `connectedTabs=[]`.
 *
 * A `RelayBus` is an OPTIONAL shared message bus that bridges instances:
 *
 *  - The instance holding a tab's SSE stream subscribes to that tab's command
 *    channel ({@link subscribeCommands}). Any instance can {@link publishCommand}
 *    to deliver a command to whichever instance holds the stream.
 *  - The originating instance (holding the pending promise) subscribes to the
 *    command's response channel ({@link subscribeResponse}); whichever instance
 *    receives the browser's response POST {@link publishResponse}es it back.
 *
 * When no bus is configured the relay behaves EXACTLY as before (single-process
 * in-memory) — every bus call site in `CommandRelay` is guarded by `if (this.bus)`.
 * Activate by constructing a bus (e.g. {@link createRedisRelayBus}) and passing
 * it via `CommandRelayOptions.bus`.
 */

/** A command in flight to a tab, mirrored across instances. */
export interface RelayCommandEnvelope {
  commandId: string;
  action: string;
  payload: unknown;
  timestamp: number;
  /** Target tab; absent = broadcast to all tabs. */
  targetTabId?: string;
  /**
   * Per-user tab scoping (§4.2): the userId of the authenticated caller
   * that originated this dispatch. The instance HOLDING the target tab
   * compares this value against its LOCAL `tabOwnership[targetTabId]`
   * before forwarding to the listener — necessary because the sending
   * instance may carry stale ownership metadata. Absent when the
   * caller is unscoped (admin / trusted server-side caller); receivers
   * skip the check in that case.
   */
  senderUserId?: string;
}

/** A browser response, routed back to the originating instance. */
export interface RelayResponseEnvelope {
  commandId: string;
  /** true = resolve with `result`; false = reject with `error`. */
  ok: boolean;
  /**
   * On `ok: true`, the answer. On `ok: false`, what the tab posted with its
   * failure (the dispatcher's `{ success: false, … }` envelope), when it
   * posted one: the sender rejects with a `TabReportedFailure` carrying it,
   * so the tab's own code and `failureDetails` reach the caller. Absent from
   * a `NOT_DELIVERED` reply and from a responder that predates it.
   */
  result?: unknown;
  error?: string;
  /** Tab that produced the response (for success tracking). */
  tabId?: string;
  /**
   * The verified identity of the request that carried the response, and the
   * stream id it presented. The instance holding the pending command checks
   * both against where the command went (per-user tab scoping, §4.2).
   */
  responderUserId?: string;
  streamId?: string;
  /**
   * Set by the instance holding the tab when it refuses the sender's identity
   * (per-user tab scoping, §4.2). The sender rejects with `OwnerMismatchError`,
   * which the HTTP layer answers exactly like a tab that does not exist.
   * `NOT_DELIVERED`: the instance holding the tab could not write the command
   * to its stream, so the sender fails at once instead of waiting out its
   * bus timeout. `error` carries the relay's not-delivered message.
   */
  code?: 'OWNER_MISMATCH' | 'NOT_DELIVERED';
}

export interface RelayBus {
  /** Publish a command so the instance holding the target tab delivers it. */
  publishCommand(env: RelayCommandEnvelope): void;
  /**
   * Subscribe to commands targeted at `tabId` (plus broadcasts). Returns an
   * unsubscribe fn. The handler is invoked on the instance holding the tab.
   */
  subscribeCommands(tabId: string, handler: (env: RelayCommandEnvelope) => void): () => void;
  /** Publish a browser response back to the originating instance. */
  publishResponse(env: RelayResponseEnvelope): void;
  /** Subscribe to the response for `commandId`. Returns an unsubscribe fn. */
  subscribeResponse(commandId: string, handler: (env: RelayResponseEnvelope) => void): () => void;

  // --- Shared tab-presence registry (KV) ---------------------------------
  // Lets any instance answer "is this tab connected to SOME instance?" so the
  // per-tab routing guard doesn't reject a command for a tab held elsewhere.
  // Presence is PER HOLDER: during a stream rotation two instances can hold
  // the same tab, and one letting go must not erase the other's hold (plan
  // 2026-11-09-a-dead-relay-tab-stays-the-operators-primary-and-a-command-sent-during-a-stream-reopen-is-lost,
  // D2).

  /** Mark THIS instance as holding `tabId` for `ttlSeconds` (a refresh extends it). */
  registerTab(tabId: string, ttlSeconds: number): void;
  /** Withdraw THIS instance's hold on `tabId`; another instance's hold stands. */
  unregisterTab(tabId: string): void;
  /**
   * True if any instance holds `tabId` unexpired, false if none does, and null
   * when the registry could not be read — unknown, which a caller routing a
   * command must not read as "no instance streams this tab" (that would answer
   * a confident `TAB_NOT_FOUND` nobody measured).
   */
  isTabKnown(tabId: string): Promise<boolean | null>;
  /**
   * True if an instance OTHER than this one holds `tabId` unexpired, false if
   * none does, and null when the registry could not be read — unknown, which
   * a caller deciding to hold a tab for its owner must not read as absent. A
   * stream sent its `rotate` frame asks it before delivering a bus command,
   * so the instance its replacement landed on delivers it instead.
   */
  holdsElsewhere(tabId: string): Promise<boolean | null>;

  // --- Shared command registry (KV) --------------------------------------
  // Lets an instance that holds no pending command for a result ask "does
  // SOME instance await this command?" before it publishes the result on the
  // bus (plan 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
  // D2). The dispatching instance registers every command it delivers or
  // publishes, and forgets it when it settles.

  /** Record that an instance awaits `commandId`, for `ttlSeconds` at most. */
  registerCommand(commandId: string, ttlSeconds: number): void;
  /** The command settled: no instance awaits it any more. */
  forgetCommand(commandId: string): void;
  /** True if some instance awaits `commandId`; `null` when the read failed. */
  isCommandKnown(commandId: string): Promise<boolean | null>;

  /** Release underlying connections. */
  close(): Promise<void>;
}

const CMD_TAB_PREFIX = 'uibridge:cmd:tab:';
const CMD_BROADCAST = 'uibridge:cmd:broadcast';
const RESP_PREFIX = 'uibridge:resp:';
/** One string key per command some instance awaits (see `RelayBus.registerCommand`). */
const CMD_KNOWN_PREFIX = 'uibridge:cmd:known:';

/**
 * The Redis client surface this adapter calls: a subset of an ioredis client,
 * declared structurally so the SDK depends on no Redis package at all. An
 * ioredis `Redis` instance satisfies it as it stands, with no cast.
 */
export interface RedisLike {
  /**
   * The connection's status, which {@link RedisRelayBus.readiness} reads. ioredis
   * reports `wait` | `reconnecting` | `connecting` | `connect` | `ready` |
   * `close` | `end`.
   */
  readonly status: string;
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(...channels: string[]): Promise<unknown>;
  unsubscribe(...channels: string[]): Promise<unknown>;
  on(event: 'message', cb: (channel: string, message: string) => void): unknown;
  /** Connection errors. Listening also stops ioredis printing "Unhandled error event". */
  on(event: 'error', cb: (err: unknown) => void): unknown;
  /** The connection is (again) ready for commands: after its first connect and after every reconnect. */
  on(event: 'ready', cb: () => void): unknown;
  /** The connection closed; ioredis may reconnect it. */
  on(event: 'close', cb: () => void): unknown;
  /** ZADD key score member. */
  zadd(key: string, score: number, member: string): Promise<unknown>;
  /** ZREM key member. */
  zrem(key: string, member: string): Promise<unknown>;
  /** ZREMRANGEBYSCORE key min max (`-inf`, `+inf` and `(n` bounds included). */
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<unknown>;
  /** ZCOUNT key min max. */
  zcount(key: string, min: number | string, max: number | string): Promise<number>;
  /** ZSCORE key member: the member's score, or null when it is not in the set. */
  zscore(key: string, member: string): Promise<string | null>;
  /** ZRANGE key start stop WITHSCORES: each member, then its score. */
  zrange(key: string, start: number, stop: number, withScores: 'WITHSCORES'): Promise<string[]>;
  /** PEXPIREAT key unix-time-milliseconds. */
  pexpireat(key: string, unixTimeMs: number): Promise<unknown>;
  /** SET key value EX seconds. */
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  /** DEL key. */
  del(key: string): Promise<unknown>;
  /** EXISTS key: how many of the keys exist. */
  exists(key: string): Promise<number>;
  quit(): Promise<unknown>;
  /** Close the connection at once, sending nothing (ioredis has it; a client without it is quit). */
  disconnect?(): void;
  /**
   * A second connection with the same options, each key of `override` replacing
   * the inherited value, as ioredis's `duplicate(override)` does.
   */
  duplicate(override?: Record<string, unknown>): RedisLike;
}

/**
 * Each instance holding a tab is one member of `uibridge:tab-holders:<tabId>`,
 * a sorted set scored by when that hold expires (ms since the epoch). An
 * instance adds and removes only its own member, so a dead stream's slot
 * letting go of a tab never erases the hold of the instance its replacement
 * landed on. Its prefix differs from the retired `uibridge:tab:<tabId>`
 * string key that held presence before it, so a stale one of those can never
 * turn a ZADD here into a WRONGTYPE error. That key is neither written nor
 * read any more.
 */
const TAB_HOLDERS_PREFIX = 'uibridge:tab-holders:';

/**
 * A Redis client class — in practice the consumer's own `import Redis from
 * 'ioredis'`, passed as {@link RedisRelayBusOptions.Redis}.
 *
 * WHY THE CONSUMER INJECTS IT. The bus used to load ioredis itself, through a
 * dynamic `import()` whose specifier sat in a variable so that ioredis could stay
 * an optional dependency of the SDK's own build. A consumer that BUNDLES the SDK
 * cannot resolve such an import: webpack turns it into an expression context
 * ("Critical dependency: the request of a dependency is an expression") whose
 * runtime lookup throws `Cannot find module 'ioredis'` even where ioredis is
 * installed — which is how qontinui-web's deployed relay bus never started. A
 * static `import Redis from 'ioredis'` in the consumer's OWN code is a
 * dependency its bundler and its file tracer both follow, so the SDK takes the
 * class from the consumer and makes no import of a Redis client at all.
 */
export type RedisConstructorLike = new (
  url: string,
  options?: Record<string, unknown>
) => RedisLike;

/** What {@link RedisRelayBus} reports about a Redis failure. Never the raw error. */
export interface RelayBusErrorSummary {
  /** Which connection failed. */
  role: 'pub' | 'sub' | 'init';
  name: string;
  code: string | null;
  /** The error message with any `user:password@` userinfo replaced by `***@`. */
  message: string;
}

/** What {@link createRedisRelayBus} and {@link RedisRelayBus.create} build a bus from. */
export interface RedisRelayBusOptions {
  /**
   * The Redis client class to construct. REQUIRED, and there is no fallback: a
   * call without it is refused with {@link RelayBusInitError} rather than
   * resolving to a bus that can never connect (see {@link RedisConstructorLike}).
   */
  Redis: RedisConstructorLike;
  /**
   * Passed to `Redis` as its second argument — e.g. `{ lazyConnect: true }` for
   * a construction that must open no socket. The subscriber connection inherits
   * it through `duplicate()`, with one exception: the subscriber always gets
   * `autoResubscribe: false`, whatever is passed here. The bus re-subscribes
   * every channel itself on each `ready` and handles each reply; ioredis's own
   * re-subscribe would send a second SUBSCRIBE whose rejection it leaves
   * unhandled, which is fatal to a default Node process.
   */
  redisOptions?: Record<string, unknown>;
  /**
   * Called with a sanitised summary of a Redis connection error or a failed
   * write the bus fires and forgets. Default: a `console.warn` of the
   * {@link RelayBusReadiness.lastError} rendering, at most once a minute per
   * process. The raw error, its `command` / `input` properties and its stack
   * never reach it. A failed READ is not reported here: its caller gets `null`,
   * and {@link RelayBusReadiness.lastError} records it.
   */
  onError?: (summary: RelayBusErrorSummary) => void;
}

/** {@link RedisRelayBus.readiness}: both connections' state, read without sending a Redis command. */
export interface RelayBusReadiness {
  /**
   * `ready` only when BOTH connections are `ready` and no channel is
   * unconfirmed ({@link unconfirmedChannels} is 0); `closed` when EITHER
   * connection has ended for good (`end`: ioredis will not reconnect it);
   * `not-ready` otherwise, including while either is still connecting or
   * reconnecting.
   *
   * A bus built with `redisOptions: { lazyConnect: true }` reads `not-ready`
   * until each connection has sent its first command: ioredis leaves such a
   * client in status `wait`, with no socket, until something is sent on it — a
   * SUBSCRIBE dials only the subscriber, and the publisher waits for its first
   * command of any kind (a publish, a holder write, or a read such as
   * `isTabKnown`).
   */
  state: 'ready' | 'not-ready' | 'closed';
  /** The publisher connection's status. */
  pub: string;
  /** The subscriber connection's status. */
  sub: string;
  /**
   * How many channels with a live handler are not known to be subscribed on the
   * subscriber's current connection, including while it has none (between its
   * `close` and its next `ready`). A channel is counted from the moment
   *
   *  - its SUBSCRIBE is rejected (an ACL `NOPERM`, a connection that dropped
   *    with the command queued),
   *  - the subscriber's connection closes: the server dropped every
   *    subscription with it, so the bus counts EVERY channel with a handler, or
   *  - the subscriber reaches `ready` — on its first connect and after every
   *    reconnect — at which point the bus counts EVERY channel with a handler
   *    and re-issues SUBSCRIBE for each one it is not already waiting on a
   *    SUBSCRIBE for (the bus re-subscribes, not ioredis: the subscriber runs
   *    with `autoResubscribe: false`, see {@link RedisRelayBusOptions.redisOptions}),
   *
   * until a SUBSCRIBE for it resolves. The first SUBSCRIBE of a channel
   * registered while the subscriber is ready is not counted while it is in
   * flight; a channel registered before the first `ready` is counted from that
   * `ready` on. Messages published on a counted channel may not reach this
   * instance. The bus retries a rejected SUBSCRIBE, and one whose reply a
   * dropped connection lost (ioredis with `autoResendUnfulfilledCommands:
   * false`), on the subscriber's next `ready`, and a rejected one also on the
   * channel's next handler registration. It waits on at most one SUBSCRIBE per
   * channel; an attempt superseded by an UNSUBSCRIBE or a connection close may
   * still be on the wire (ioredis may resend it), and its reply is ignored — a
   * duplicate SUBSCRIBE is a no-op on the server. `state` reads `not-ready`
   * while this is above 0.
   */
  unconfirmedChannels: number;
  /**
   * The most recent connection error, failed write or failed read on either
   * connection, or `null` before the first. A closed shape that never carries
   * text the client derived from the URL: a Redis server reply as its text, a
   * Node system error as `<code> <syscall>` only, one of the fixed ioredis
   * messages in {@link KNOWN_SAFE_IOREDIS_MESSAGES} as itself, anything else as
   * its `name`; credentials redacted ({@link redactRedisUserinfo}), at most 160
   * characters.
   */
  lastError: string | null;
}

/** Why {@link createRedisRelayBus} or {@link RedisRelayBus.create} refused to build a bus. */
export class RelayBusInitError extends Error {
  readonly code: 'RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED';

  constructor(code: 'RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED', message: string) {
    super(message);
    this.name = 'RelayBusInitError';
    this.code = code;
  }
}

const MAX_ERROR_MESSAGE_CHARS = 300;
const LAST_ERROR_MAX_CHARS = 160;
/** How ioredis words a refused ready check: `Ready check failed: <the server's reply>`. */
const READY_CHECK_FAILED = 'Ready check failed: ';
/**
 * ioredis messages that are fixed strings, carrying nothing derived from the URL
 * or the host, kept as text in {@link RelayBusReadiness.lastError} because their
 * `name` alone (`Error`) says nothing. Matched by exact equality: a message that
 * merely starts with one of them is not on the list.
 */
const KNOWN_SAFE_IOREDIS_MESSAGES: ReadonlySet<string> = new Set([
  'Connection is closed.',
  "Stream isn't writeable and enableOfflineQueue options is false",
]);

/** Collect a credential for redaction. Shorter than 3 characters it would shred ordinary text. */
function addSecret(secrets: string[], x: string | undefined): void {
  if (x && x.length >= 3) secrets.push(x);
}

/**
 * The userinfo and password parts of a Redis URL, for redacting text that echoes
 * them back. ioredis builds some errors from a mis-parsed URL: a password holding
 * `/` is read as a unix socket path, and the failed connect then reports
 * `connect ENOENT /:pw@host:6379` with the password in the MESSAGE, on every retry.
 * A server reply can repeat an AUTH argument bare, so the username is collected
 * too: over-redaction (a common one such as `default` disappears from a reply) is
 * the safe direction.
 */
function urlSecrets(url: string): string[] {
  const trimmed = url.trim();
  const secrets: string[] = [];
  try {
    const parsed = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `redis://${trimmed}`
    );
    // ioredis hands AUTH the percent-DECODED password, so that is what an error can echo.
    for (const raw of [parsed.password, parsed.username]) {
      addSecret(secrets, raw);
      try {
        addSecret(secrets, decodeURIComponent(raw));
      } catch {
        /* not valid percent-encoding: the raw form above is all there is */
      }
    }
  } catch {
    /* unparseable: the greedy split below still names the userinfo */
  }
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(.*)@[^@]*$/is.exec(trimmed);
  if (m?.[1]) {
    addSecret(secrets, m[1]);
    const colon = m[1].indexOf(':');
    if (colon !== -1) addSecret(secrets, m[1].slice(colon + 1));
  }
  return secrets;
}

/**
 * Every credential the bus was configured with: the URL's ({@link urlSecrets})
 * and the `username` / `password` passed through `redisOptions`, which ioredis
 * sends in AUTH exactly as it sends a URL's. Longest first.
 */
function configuredSecrets(url: string, redisOptions?: Record<string, unknown>): string[] {
  const secrets = urlSecrets(url);
  for (const key of ['password', 'username']) {
    const value = redisOptions?.[key];
    if (typeof value === 'string') addSecret(secrets, value);
  }
  return [...new Set(secrets)].sort((x, y) => y.length - x.length);
}

/**
 * Throw a credential-free error when `url` is not a URL Node can parse.
 *
 * Handing ioredis a URL it cannot parse is not harmless: it falls back to the
 * legacy `url.parse`, which makes Node itself print
 * `DeprecationWarning: The URL //user:pw@host is invalid` (DEP0170) with the
 * WHOLE URL, password included, on every construction, and a password holding
 * `/` is then taken for a unix socket path whose failed connect repeats the
 * password in the error message. A reserved character in a password needs
 * percent-encoding, so a URL that fails here is a configuration error to report
 * once, not a connection to retry.
 */
function assertParseableRedisUrl(url: string): void {
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `redis://${url}`;
  let parsed = false;
  try {
    new URL(candidate);
    parsed = true;
  } catch {
    /* handled below, without the underlying error */
  }
  if (!parsed) {
    throw new Error(
      'Redis relay bus init failed: the URL is not parseable (a reserved character in the password probably needs percent-encoding)'
    );
  }
}

/**
 * Replace every span of `text` that any secret occupies with one `marker`.
 * Matches are found in the ORIGINAL text and their ranges merged before anything
 * is replaced, so two credentials that overlap (`abcX` beside `Xdef`), or one
 * nested in another, never leave part of either printed — and a short secret can
 * never match inside an earlier marker.
 */
function redactSpans(text: string, secrets: readonly string[], marker: string): string {
  const ranges: Array<[number, number]> = [];
  for (const secret of secrets) {
    if (secret === '') continue;
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
      ranges.push([at, at + secret.length]);
    }
  }
  if (ranges.length === 0) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  let [start, end] = ranges[0];
  for (const [s, e] of ranges.slice(1)) {
    if (s <= end) {
      end = Math.max(end, e);
      continue;
    }
    out += text.slice(cursor, start) + marker;
    cursor = end;
    [start, end] = [s, e];
  }
  return out + text.slice(cursor, start) + marker + text.slice(end);
}

/**
 * Replace credentials in free text: every `secrets` entry (as merged spans, see
 * {@link redactSpans}), `scheme://user:pw@host` up to the last `@` of the run, and
 * scheme-less `user:pw@host` (any run of non-space characters ending in `@`, so a
 * `/` inside the password does not break it). This is the ONE redaction both
 * {@link RelayBusErrorSummary} and {@link RelayBusReadiness.lastError} go through.
 */
export function redactRedisUserinfo(text: string, secrets: readonly string[] = []): string {
  // Known secrets first: a generic pattern cuts a password holding `@` at the wrong place and
  // leaves its tail behind. Then bound the work of the patterns on a long message.
  let out = redactSpans(text, secrets, '***');
  out = out.slice(0, MAX_ERROR_MESSAGE_CHARS * 2);
  return out
    .replace(/([a-z][a-z0-9+.-]*:\/\/)\S*@/gi, '$1***@')
    .replace(/(^|[\s'"(=,])[^\s@'"]*:[^\s@'"]*@/g, '$1***@');
}

/**
 * Reduce an ioredis/Node error to name, code and a redacted message. ioredis
 * puts the secret on PROPERTIES (`ReplyError.command.args`, `ERR_INVALID_URL`'s
 * `input`) and, for a mis-parsed URL, in `message` too, so a summary built only
 * from these three scalar fields, each redacted, cannot carry it.
 */
export function summarizeRedisError(
  err: unknown,
  role: RelayBusErrorSummary['role'],
  secrets: readonly string[] = []
): RelayBusErrorSummary {
  const e = (err ?? {}) as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof e.name === 'string' ? e.name : 'Error';
  const code = typeof e.code === 'string' ? e.code : null;
  const raw = typeof e.message === 'string' ? e.message : '';
  return {
    role,
    name: redactRedisUserinfo(name, secrets).slice(0, 80),
    code: code === null ? null : redactRedisUserinfo(code, secrets).slice(0, 80),
    message: redactRedisUserinfo(raw, secrets).slice(0, MAX_ERROR_MESSAGE_CHARS),
  };
}

/** The unbounded, unredacted form of {@link renderRelayBusError}: which of its shapes `error` takes. */
function describeRelayBusError(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'non-Error value';
  const { name, message, code, syscall } = error as Record<string, unknown>;
  // Node system errors first: their message spells the host the client dialled.
  if (typeof code === 'string' && typeof syscall === 'string') return `${code} ${syscall}`;
  if (
    typeof message === 'string' &&
    (name === 'ReplyError' || message.startsWith(READY_CHECK_FAILED))
  ) {
    return message;
  }
  if (typeof message === 'string' && KNOWN_SAFE_IOREDIS_MESSAGES.has(message)) return message;
  return typeof name === 'string' && name !== '' ? name : 'non-Error value';
}

/**
 * Render an error for {@link RelayBusReadiness.lastError}, which a consumer may
 * serve on a shared health endpoint. Only four shapes leave this function:
 *
 *  - a Redis server reply — a `ReplyError` (as redis-errors names its class), or
 *    ioredis's `Ready check failed: <reply>` — as its text. That text is the
 *    SERVER's, and it is how a provider's refusal (`ERR … rate-limited`)
 *    reaches an operator;
 *  - a Node system error as `<code> <syscall>` only (`ENOTFOUND getaddrinfo`),
 *    never its message, hostname, address or port: Node spells those from the
 *    host the client dialled, which ioredis took from the configured URL;
 *  - one of the fixed ioredis messages in {@link KNOWN_SAFE_IOREDIS_MESSAGES}
 *    (`Connection is closed.`), as itself, matched exactly;
 *  - anything else as its `name`.
 *
 * Each then goes through {@link redactRedisUserinfo} with the configured
 * credentials, so a server or proxy reply that repeats a bare AUTH argument
 * cannot carry it out, and is cut to 160 characters.
 */
function renderRelayBusError(error: unknown, secrets: readonly string[] = []): string {
  let described: string;
  try {
    described = describeRelayBusError(error);
  } catch {
    described = 'unreadable error'; // a throwing getter must not turn a handled failure into a thrown one
  }
  return redactRedisUserinfo(described, secrets).slice(0, LAST_ERROR_MAX_CHARS);
}

const WARN_INTERVAL_MS = 60_000;
/** When this process last logged a relay bus error. Module state: one budget per process, every bus shares it. */
let lastWarnAt = Number.NEGATIVE_INFINITY;

/** `console.warn` at most once per minute per process; what is not logged is still in `lastError`. */
function warnAtMostOncePerMinute(line: string): void {
  const now = Date.now();
  if (now - lastWarnAt < WARN_INTERVAL_MS) return;
  lastWarnAt = now;
  console.warn(
    `${line} (further relay bus errors in the next 60 s are not logged; readiness().lastError keeps the latest)`
  );
}

/**
 * Close one client: `disconnect()` it — at once, sending nothing — when it has
 * one and either the close is not `graceful` or the client never connected
 * (status `wait`, as `lazyConnect` leaves it: ioredis's `quit()` would dial it
 * first only to tear it down again); else `quit()` it, which lets queued
 * commands finish. A synchronous throw arrives as a rejection.
 */
async function closeClient(client: RedisLike, { graceful }: { graceful: boolean }): Promise<void> {
  if (typeof client.disconnect === 'function' && (!graceful || client.status === 'wait')) {
    client.disconnect();
    return;
  }
  await client.quit();
}

/** Close a client a failed construction left behind, so it does not retry in the background. */
function closeHalfBuilt(client: RedisLike | undefined): void {
  if (!client) return;
  void closeClient(client, { graceful: false }).catch(() => undefined);
}

/**
 * Redis pub/sub implementation of {@link RelayBus}.
 *
 * Uses one publisher connection and one dedicated subscriber connection (Redis
 * requires a connection in subscribe mode to be used only for (un)subscribe).
 * Channels are subscribed/unsubscribed dynamically; handlers are routed by
 * channel name. Both connections come from the consumer's injected Redis class
 * ({@link RedisRelayBusOptions}); the bus imports no Redis client of its own.
 *
 * Construction never waits for a connection. {@link readiness} reports whether
 * both are up, and every write the bus fires and forgets records its rejection
 * there — and reports it, sanitised, through `onError` (default: a log line at
 * most once a minute per process) — instead of leaving it unhandled: ioredis's
 * offline queue rejects a queued command only after its retry limit, long after
 * the call that sent it returned. An unhandled rejection would also reach the
 * runtime's own printer, which inspects the error object whole: for an ioredis
 * `ReplyError` that includes the failed command's arguments (an `AUTH`
 * command's password).
 */
export class RedisRelayBus implements RelayBus {
  private readonly pub: RedisLike;
  private readonly sub: RedisLike;
  /** channel -> set of handlers (untyped envelope; narrowed per channel kind). */
  private readonly handlers = new Map<string, Set<(env: never) => void>>();
  /**
   * Channels in {@link handlers} the server may not deliver (see
   * {@link RelayBusReadiness.unconfirmedChannels}): their SUBSCRIBE was rejected,
   * or they were counted on the subscriber's `close` or `ready` and no SUBSCRIBE
   * for them has resolved since — including one skipped on `ready` because a
   * SUBSCRIBE for it was already pending. Each leaves the set when a SUBSCRIBE
   * for it resolves.
   */
  private readonly unconfirmed = new Set<string>();
  /**
   * The SUBSCRIBE the bus is waiting on per channel, as an identity token: at
   * most one per channel. An UNSUBSCRIBE drops the channel's entry, so a later
   * registration sends a SUBSCRIBE ordered after it; the subscriber's `close`
   * drops every entry, because a reply in flight may never come
   * (`autoResendUnfulfilledCommands: false`) and the next `ready` must re-issue.
   * A dropped attempt may still be on the wire — ioredis resends unfulfilled
   * commands by default — and its reply is ignored; a duplicate SUBSCRIBE is a
   * no-op on the server.
   */
  private readonly pendingSubscribe = new Map<string, object>();
  /** This instance's member in a tab's holder set (see {@link TAB_HOLDERS_PREFIX}). */
  private readonly holderId = crypto.randomUUID();
  /** See {@link RelayBusReadiness.lastError}. */
  private lastError: string | null = null;
  private readonly onError: RedisRelayBusOptions['onError'];
  /** The configured credentials (see {@link configuredSecrets}), never rendered into a report. */
  private readonly secrets: readonly string[];

  private constructor(
    pub: RedisLike,
    sub: RedisLike,
    options: Pick<RedisRelayBusOptions, 'onError'> = {},
    secrets: readonly string[] = []
  ) {
    this.pub = pub;
    this.sub = sub;
    this.onError = options.onError;
    this.secrets = secrets;
    // Without a listener ioredis prints its own `Unhandled error event` line, and an
    // embedder's handler would see the raw error. Both clients report sanitised.
    this.pub.on('error', (err) => this.noteError('pub connection error', 'pub', err));
    this.sub.on('error', (err) => this.noteError('sub connection error', 'sub', err));
    // A closed connection holds no subscription: count every channel until the
    // next `ready` re-subscribes it. It may also lose the replies in flight:
    // forget every outstanding SUBSCRIBE so that `ready` re-issues it instead of
    // waiting forever.
    this.sub.on('close', () => {
      for (const channel of this.handlers.keys()) this.unconfirmed.add(channel);
      this.pendingSubscribe.clear();
    });
    // The bus, not ioredis, re-subscribes (the subscriber runs with
    // autoResubscribe: false): a (re)connected subscriber holds no channel, so
    // count every one until the server confirms it, and re-issue SUBSCRIBE for
    // each the bus is not already waiting on one for (subscribeChannel skips it).
    this.sub.on('ready', () => {
      for (const channel of this.handlers.keys()) {
        this.unconfirmed.add(channel);
        this.subscribeChannel(channel);
      }
    });
    this.sub.on('message', (channel, message) => {
      const set = this.handlers.get(channel);
      if (!set || set.size === 0) return;
      let env: unknown;
      try {
        env = JSON.parse(message);
      } catch {
        return;
      }
      for (const h of set) {
        try {
          (h as (e: unknown) => void)(env);
        } catch {
          /* handler is self-cleaning */
        }
      }
    });
  }

  /**
   * Construct a Redis-backed bus: `new options.Redis(url, options.redisOptions)`
   * for the publisher and its `duplicate({ autoResubscribe: false })` for the
   * subscriber (see {@link RedisRelayBusOptions.redisOptions}). `url` is a
   * standard `redis://` / `rediss://` connection string.
   *
   * Async so that every refusal arrives as a rejection: {@link RelayBusInitError}
   * when `options.Redis` is missing (an untyped caller — the type requires it),
   * or a sanitised `Error` (no `cause`, `input` or `command`) when the URL cannot
   * be parsed or the client cannot be built. It never waits for a connection;
   * {@link readiness} does that.
   */
  static async create(url: string, options: RedisRelayBusOptions): Promise<RedisRelayBus> {
    const Redis = (options as Partial<RedisRelayBusOptions> | undefined)?.Redis;
    if (typeof Redis !== 'function') {
      throw new RelayBusInitError(
        'RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED',
        'createRedisRelayBus(url, { Redis }) needs the Redis client class to construct: pass your own ' +
          "`import Redis from 'ioredis'` as `Redis`. The SDK imports no Redis client itself, because a " +
          'bundler cannot resolve that import for it (see RedisConstructorLike).'
      );
    }
    assertParseableRedisUrl(url);
    const secrets = configuredSecrets(url, options.redisOptions);
    let pub: RedisLike | undefined;
    let sub: RedisLike;
    try {
      pub = new Redis(url, options.redisOptions);
      // A client with no `error` listener makes ioredis print its own raw error line, so the
      // listener goes on before anything else can fail.
      pub.on('error', () => undefined);
      // The bus re-subscribes on every `ready` itself; ioredis's re-subscribe would
      // leave its rejection unhandled.
      sub = pub.duplicate({ autoResubscribe: false });
    } catch (err) {
      // Do not leave a half-built client retrying in the background.
      closeHalfBuilt(pub);
      // ioredis' `ERR_INVALID_URL` carries the whole URL, password included, on `input`.
      const { code } = summarizeRedisError(err, 'init', secrets);
      // No `cause`: it would carry the error's `input`, the URL with the password.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Redis relay bus init failed${code ? `: ${code}` : ''}`);
    }
    return new RedisRelayBus(pub, sub, { onError: options.onError }, secrets);
  }

  /**
   * Both connections' state, read synchronously from their `status`: it sends no
   * Redis command, so a health endpoint can call it on every read without
   * spending a rate-limited database's budget. Readiness is lost and regained
   * over a process's life, which is why this is read live rather than awaited
   * once at construction.
   */
  readiness(): RelayBusReadiness {
    const pub = this.pub.status;
    const sub = this.sub.status;
    const unconfirmedChannels = this.unconfirmed.size;
    const state: RelayBusReadiness['state'] =
      pub === 'end' || sub === 'end'
        ? 'closed'
        : pub === 'ready' && sub === 'ready' && unconfirmedChannels === 0
          ? 'ready'
          : 'not-ready';
    return { state, pub, sub, unconfirmedChannels, lastError: this.lastError };
  }

  /** Record `error` as {@link RelayBusReadiness.lastError}; return its rendering. */
  private recordError(error: unknown): string {
    const rendered = renderRelayBusError(error, this.secrets);
    this.lastError = rendered;
    return rendered;
  }

  /**
   * Record `error` and report it: a sanitised summary to `onError` when one was
   * given, else a log line within the per-process budget.
   */
  private noteError(what: string, role: 'pub' | 'sub', error: unknown): void {
    const rendered = this.recordError(error);
    if (!this.onError) {
      warnAtMostOncePerMinute(`[ui-bridge] relay bus ${what}: ${rendered}`);
      return;
    }
    try {
      this.onError(summarizeRedisError(error, role, this.secrets));
    } catch {
      /* a throwing reporter must not take the process down */
    }
  }

  /**
   * Fire and forget one write, handling its rejection. Every write this bus sends
   * without awaiting goes through here: an unhandled one would surface as an
   * `unhandledRejection` the moment the database refuses commands. It takes a
   * thunk, called at once, so that a client which throws synchronously is
   * handled the same way as one that rejects. `onSettled`, when given, learns
   * whether the write succeeded, after a failure has been noted; a throw from it
   * is swallowed rather than becoming an unhandled rejection.
   */
  private fireAndForget(
    op: string,
    role: 'pub' | 'sub',
    write: () => unknown,
    onSettled?: (ok: boolean) => void
  ): void {
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(write());
    } catch (error) {
      pending = Promise.reject(error);
    }
    const settled = (ok: boolean): void => {
      try {
        onSettled?.(ok);
      } catch {
        /* bookkeeping must not surface as an unhandled rejection */
      }
    };
    void pending.then(
      () => settled(true),
      (error: unknown) => {
        this.noteError(`${op} failed`, role, error);
        settled(false);
      }
    );
  }

  /**
   * SUBSCRIBE `channel` unless the bus is already waiting on one for it, tracking the
   * outcome in {@link unconfirmed}: confirmed, it leaves the set; rejected, it
   * joins the set to be retried. The settlement of a superseded attempt (see
   * {@link pendingSubscribe}) is ignored. Two things supersede one: the
   * channel's UNSUBSCRIBE, which travels on the same connection, after it; and
   * the subscriber's `close`, after which the connection that carried it is
   * gone — ioredis may resend it on the next one, and its reply is ignored.
   */
  private subscribeChannel(channel: string): void {
    if (this.pendingSubscribe.has(channel)) return;
    const attempt = {};
    this.pendingSubscribe.set(channel, attempt);
    this.fireAndForget(
      'subscribe',
      'sub',
      () => this.sub.subscribe(channel),
      (ok) => {
        if (this.pendingSubscribe.get(channel) !== attempt) return;
        this.pendingSubscribe.delete(channel);
        if (ok) this.unconfirmed.delete(channel);
        else this.unconfirmed.add(channel);
      }
    );
  }

  private addHandler(channel: string, handler: (env: never) => void): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      this.subscribeChannel(channel);
    } else if (this.unconfirmed.has(channel)) {
      // Retry here as well as on `ready`: a server-side refusal (an ACL `NOPERM`)
      // leaves the connection `ready`, so no `ready` event would ever come.
      this.subscribeChannel(channel);
    }
    set.add(handler);
    return () => {
      const s = this.handlers.get(channel);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) {
        this.handlers.delete(channel);
        this.unconfirmed.delete(channel);
        this.pendingSubscribe.delete(channel);
        this.fireAndForget('unsubscribe', 'sub', () => this.sub.unsubscribe(channel));
      }
    };
  }

  publishCommand(env: RelayCommandEnvelope): void {
    const channel = env.targetTabId ? `${CMD_TAB_PREFIX}${env.targetTabId}` : CMD_BROADCAST;
    this.fireAndForget('publish', 'pub', () => this.pub.publish(channel, JSON.stringify(env)));
  }

  subscribeCommands(tabId: string, handler: (env: RelayCommandEnvelope) => void): () => void {
    const offTab = this.addHandler(`${CMD_TAB_PREFIX}${tabId}`, handler as (e: never) => void);
    const offBroadcast = this.addHandler(CMD_BROADCAST, handler as (e: never) => void);
    return () => {
      offTab();
      offBroadcast();
    };
  }

  publishResponse(env: RelayResponseEnvelope): void {
    this.fireAndForget('publish', 'pub', () =>
      this.pub.publish(`${RESP_PREFIX}${env.commandId}`, JSON.stringify(env))
    );
  }

  subscribeResponse(commandId: string, handler: (env: RelayResponseEnvelope) => void): () => void {
    return this.addHandler(`${RESP_PREFIX}${commandId}`, handler as (e: never) => void);
  }

  registerTab(tabId: string, ttlSeconds: number): void {
    const key = `${TAB_HOLDERS_PREFIX}${tabId}`;
    const ttl = Math.max(1, ttlSeconds);
    const now = Date.now();
    const expiresAt = now + ttl * 1000;
    this.fireAndForget('zadd', 'pub', () => this.pub.zadd(key, expiresAt, this.holderId));
    // A holder that lapsed without letting go (its instance was killed) is
    // dropped here.
    this.fireAndForget('zremrangebyscore', 'pub', () =>
      this.pub.zremrangebyscore(key, '-inf', now)
    );
    // The key lives as long as its longest hold, read back after this one was
    // added: a holder refreshing with a shorter TTL cannot expire it early, and
    // a key whose every holder lapsed expires with them (review A7). Two
    // instances whose refreshes interleave their read and their PEXPIREAT can
    // still leave the key the shorter expiry, until the longer holder's next
    // refresh (every sweep, a third of its TTL at most) restores it.
    this.fireAndForget('zrange/pexpireat', 'pub', () =>
      this.pub
        .zrange(key, -1, -1, 'WITHSCORES')
        .then((top) => this.pub.pexpireat(key, Math.max(expiresAt, Number(top[1] ?? 0))))
    );
  }

  unregisterTab(tabId: string): void {
    this.fireAndForget('zrem', 'pub', () =>
      this.pub.zrem(`${TAB_HOLDERS_PREFIX}${tabId}`, this.holderId)
    );
  }

  async isTabKnown(tabId: string): Promise<boolean | null> {
    try {
      return (await this.pub.zcount(`${TAB_HOLDERS_PREFIX}${tabId}`, `(${Date.now()}`, '+inf')) > 0;
    } catch (error) {
      this.recordError(error);
      return null;
    }
  }

  async holdsElsewhere(tabId: string): Promise<boolean | null> {
    const key = `${TAB_HOLDERS_PREFIX}${tabId}`;
    const now = Date.now();
    try {
      const [live, own] = await Promise.all([
        this.pub.zcount(key, `(${now}`, '+inf'),
        this.pub.zscore(key, this.holderId),
      ]);
      const ownLive = own !== null && Number(own) > now ? 1 : 0;
      return live - ownLive > 0;
    } catch (error) {
      this.recordError(error);
      return null;
    }
  }

  registerCommand(commandId: string, ttlSeconds: number): void {
    this.fireAndForget('set', 'pub', () =>
      this.pub.set(`${CMD_KNOWN_PREFIX}${commandId}`, '1', 'EX', Math.max(1, Math.ceil(ttlSeconds)))
    );
  }

  forgetCommand(commandId: string): void {
    this.fireAndForget('del', 'pub', () => this.pub.del(`${CMD_KNOWN_PREFIX}${commandId}`));
  }

  async isCommandKnown(commandId: string): Promise<boolean | null> {
    try {
      return (await this.pub.exists(`${CMD_KNOWN_PREFIX}${commandId}`)) > 0;
    } catch (error) {
      this.recordError(error);
      return null;
    }
  }

  /**
   * Release both connections: each is quit, or disconnected when it never
   * connected (see {@link closeClient}). Every handler, unconfirmed channel and
   * outstanding SUBSCRIBE is forgotten FIRST, so a `ready` that fires while the
   * QUIT waits (behind a reconnecting client's offline queue) re-issues no
   * SUBSCRIBE — one the closing connection would reject into `lastError`.
   */
  async close(): Promise<void> {
    this.handlers.clear();
    this.unconfirmed.clear();
    this.pendingSubscribe.clear();
    await Promise.allSettled([
      closeClient(this.pub, { graceful: true }),
      closeClient(this.sub, { graceful: true }),
    ]);
  }
}

/**
 * Build a {@link RedisRelayBus} from a Redis URL and the consumer's own Redis
 * client class, or `null` when `url` is empty or unset — the in-memory,
 * single-process default, for which nothing is constructed.
 *
 * `options.Redis` is REQUIRED and is constructed with the trimmed URL and
 * `options.redisOptions`; {@link RedisConstructorLike} says why the SDK takes it
 * from the consumer instead of importing a Redis client itself:
 *
 *   `createRedisRelayBus(process.env.REDIS_URL, { Redis })`, where the
 *   consumer's module has `import Redis from 'ioredis'`.
 *
 * Rejects with {@link RelayBusInitError} (`code:
 * 'RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED'`) when `options.Redis` is missing, and
 * with a sanitised `Error` when the URL is unparseable or the client cannot be
 * built. The bus it resolves to may not be connected yet — read
 * {@link RedisRelayBus.readiness} for that.
 */
export async function createRedisRelayBus(
  url: string | undefined | null,
  options: RedisRelayBusOptions
): Promise<RedisRelayBus | null> {
  if (!url || !url.trim()) return null;
  return RedisRelayBus.create(url.trim(), options);
}
