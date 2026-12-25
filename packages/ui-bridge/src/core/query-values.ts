/**
 * Typed GET query values: the one reading of a query value as a number or a
 * boolean, for every place that receives one.
 *
 * A GET query reaches a handler as strings — `?limit=5` is `"5"`,
 * `?group=false` is `"false"` (truthy). A handler that destructured
 * `limit = 50` and handed `"5"` on read it as something else:
 * `BrowserEventCapture.getConsoleRecent("5")` took its options-object overload
 * and answered an object, so `errors.slice` threw. Three places read these
 * values, and all three read them through this module:
 *
 * - the HTTP adapters, per route (`RouteDefinition.queryTypes`, applied by
 *   `typedRouteQuery` in `../server/reserved-caller.ts`), so a value that does
 *   not parse is refused 400 `INVALID_REQUEST` before any handler runs;
 * - the in-page command handlers (`../react/commandHandlers.ts`), which a
 *   relayed command or another transport may still reach with a string;
 * - the direct transport's handlers (`../server/handlers.ts`), which a caller
 *   of `createHandlers` may call with one.
 *
 * Zero-dependency on purpose, so the server and the page share it.
 *
 * The vocabulary is closed:
 * - `positive` — an integer of at least 1 (`limit`: a limit of 0 read as
 *   "no limit" or as the default in some readers, so it is refused);
 * - `count` — a non-negative integer (an id cursor such as `sinceId`);
 * - `int` — an integer;
 * - `number` — a finite number (a millisecond timestamp);
 * - `boolean` — `true` or `false`.
 *
 * A value already of the type passes through. A string is read only when it
 * spells the type exactly (`"5"`, `"-3"`, `"1.5"`, `"true"`, `"false"`);
 * anything else — `"abc"`, `"2.5"` for a count, `""`, `"yes"` — is refused,
 * naming the key. An absent value (`undefined`, `null`) stays absent.
 */

/** The types a query value may be declared as. */
export type QueryValueType = 'positive' | 'count' | 'int' | 'number' | 'boolean';

/** Per-key declarations: which keys of a query are typed, and as what. */
export type QueryTypes = Readonly<Record<string, QueryValueType>>;

/** A refusal: the key whose value did not parse, and the message naming it. */
export interface QueryValueRefusal {
  ok: false;
  key: string;
  message: string;
}

/** One value's reading: its typed value (`undefined` when absent), or a refusal. */
export type QueryValueRead = { ok: true; value: number | boolean | undefined } | QueryValueRefusal;

/** A whole query's reading: the query with its declared keys typed, or a refusal. */
export type TypedQueryRead<Q> = { ok: true; query: Q } | QueryValueRefusal;

// The typed keys of the capture reads, declared once and read by the routes'
// `queryTypes` (`../server/types.ts`), the in-page command handlers and the
// direct transport's handlers alike.

/** `limit` and `since` over a capture buffer: a positive count and a millisecond timestamp. */
export const EVENT_WINDOW_QUERY_TYPES: QueryTypes = { limit: 'positive', since: 'number' };
/** `GET /render-log`. */
export const RENDER_LOG_QUERY_TYPES: QueryTypes = {
  ...EVENT_WINDOW_QUERY_TYPES,
  until: 'number',
};
/** `GET /control/console-errors`. */
export const CONSOLE_ERRORS_QUERY_TYPES: QueryTypes = {
  ...EVENT_WINDOW_QUERY_TYPES,
  sinceId: 'count',
  group: 'boolean',
};
/** `GET /control/health`. */
export const HEALTH_QUERY_TYPES: QueryTypes = { windowMs: 'positive' };

/** `GET /control/error-snapshots`. */
export const ERROR_SNAPSHOTS_QUERY_TYPES: QueryTypes = { limit: 'positive' };
/** `GET /control/browser-events`. */
export const BROWSER_EVENTS_QUERY_TYPES: QueryTypes = {
  ...EVENT_WINDOW_QUERY_TYPES,
  deduplicate: 'boolean',
};
/** `GET /control/network-chains` and `GET /control/network-requests`. */
export const NETWORK_QUERY_TYPES: QueryTypes = {
  ...EVENT_WINDOW_QUERY_TYPES,
  failuresOnly: 'boolean',
};

const EXPECTED: Record<QueryValueType, string> = {
  positive: 'an integer of at least 1',
  count: 'a non-negative integer',
  int: 'an integer',
  number: 'a finite number',
  boolean: '"true" or "false"',
};

const PATTERN: Record<Exclude<QueryValueType, 'boolean'>, RegExp> = {
  positive: /^\d+$/,
  count: /^\d+$/,
  int: /^-?\d+$/,
  number: /^-?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/,
};

function fits(type: Exclude<QueryValueType, 'boolean'>, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (type === 'number') return true;
  if (!Number.isSafeInteger(value)) return false;
  if (type === 'int') return true;
  return value >= (type === 'positive' ? 1 : 0);
}

function shown(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `a list of ${value.length} values`;
  return typeof value === 'object' ? 'an object' : String(value);
}

/** Read one value of `key` as `type`. See the module doc for the rules. */
export function readQueryValue(key: string, value: unknown, type: QueryValueType): QueryValueRead {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (type === 'boolean') {
    if (typeof value === 'boolean') return { ok: true, value };
    if (value === 'true') return { ok: true, value: true };
    if (value === 'false') return { ok: true, value: false };
  } else if (typeof value === 'number') {
    if (fits(type, value)) return { ok: true, value };
  } else if (typeof value === 'string' && PATTERN[type].test(value)) {
    const parsed = Number(value);
    if (fits(type, parsed)) return { ok: true, value: parsed };
  }
  return {
    ok: false,
    key,
    message: `Query parameter "${key}" must be ${EXPECTED[type]}; got ${shown(value)}`,
  };
}

/**
 * `query` with every key `types` declares read as its type (`readQueryValue`),
 * or the refusal for the first key that does not parse. Keys `types` does not
 * declare pass through unchanged. The result is a copy; `query` is never
 * mutated. Built with `Object.fromEntries`, so a key named `__proto__` stays a
 * plain own property.
 */
export function typedQuery<Q extends object>(
  query: Q,
  types: QueryTypes | undefined
): TypedQueryRead<Q> {
  if (!types) return { ok: true, query };
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(query)) {
    const type = Object.prototype.hasOwnProperty.call(types, key) ? types[key] : undefined;
    if (!type) {
      entries.push([key, value]);
      continue;
    }
    const read = readQueryValue(key, value, type);
    if (!read.ok) return read;
    if (read.value !== undefined) entries.push([key, read.value]);
  }
  return { ok: true, query: Object.fromEntries(entries) as Q };
}

/**
 * The in-page answer for a refused value: the failure envelope the command
 * handlers already return (`success: false` + `failureDetails.errorCode`),
 * with `INVALID_REQUEST`, which the relay maps to `UB-VALIDATION-ERROR`.
 */
export function queryValueFailure(refusal: QueryValueRefusal): {
  success: false;
  error: string;
  failureDetails: { errorCode: 'INVALID_REQUEST'; message: string; key: string };
  timestamp: number;
} {
  return {
    success: false,
    error: refusal.message,
    failureDetails: { errorCode: 'INVALID_REQUEST', message: refusal.message, key: refusal.key },
    timestamp: Date.now(),
  };
}
