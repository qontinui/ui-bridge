/**
 * The params an element action runs with, read off its request the same way
 * on every door.
 *
 * A request may carry an action's fields in `params`, the documented spelling,
 * or at the request root, the "flat format" (`{"action":"drag",
 * "targetPosition":{…}}`, a root `text` on `type`). The HTTP executor
 * (`DefaultActionExecutor.executeAction`) and the React relay
 * (`executeCommand('executeElementAction', …)`) each call
 * {@link elementActionParams} once, for every action, and their verb arms
 * read `params` only. Each door used to fold a hand-written list of root
 * fields of its own, with opposite precedence, so a field sent in both places
 * decided differently on the two doors, and a field one list missed
 * (`stepDelay`, `modifiers`) worked on one door or on neither.
 *
 * Two parts of the rule are the runner's control route's
 * (`action_wire::control_element_action`), over the same compiler-checked
 * field list: a request field is never a param, and `params` wins over the
 * root. The runner folds every other root key into `params`, the routing,
 * addressing and settle keys included; these doors leave those out.
 * `componentActionInvocation` shares {@link ROUTING_FIELDS} for component
 * actions. In full:
 *   - a request field, a key of {@link CONTROL_ACTION_REQUEST_FIELDS}, is read
 *     by its own name and is never a param;
 *   - a routing key ({@link ROUTING_FIELDS}) or an addressing key
 *     ({@link ID_KEYS}) says where the request goes, not what the action does,
 *     and is never a param;
 *   - a settle key ({@link SETTLE_KEYS}) is read by the dispatcher before the
 *     command runs, and is never a param;
 *   - every other root key is a param, and a key `params` defines keeps its
 *     `params` value: `params` is the documented spelling, so a root field
 *     only fills in what `params` leaves out or leaves `undefined`.
 *
 * It lives in neither `./request-fields.ts`, whose text the runner's
 * `sdk_contract_pins` reads up to its first `};`, nor `./drag-sequence.ts`,
 * which takes a drag's options and knows nothing of the request's shape.
 *
 * Plan: 2026-12-08-ui-bridge-drag-reads-its-flat-request-fields-one-way-on-both-doors (D1, D2).
 */

import { CONTROL_ACTION_REQUEST_FIELDS } from './request-fields';

/**
 * The routing keys. The adapters splice them into a body, and a transport
 * reads them to pick the tab and the caller, so neither an element action nor
 * a component action ever receives one as a param.
 */
export const ROUTING_FIELDS = ['tabId', 'targetTabId', '__callerUserId'] as const;

export type RoutingField = (typeof ROUTING_FIELDS)[number];

/** The addressing keys: the keys that name the target element. */
export const ID_KEYS: ReadonlySet<string> = new Set(['id', 'elementId']);

const ROUTING_KEYS: ReadonlySet<string> = new Set<string>(ROUTING_FIELDS);

/**
 * The settle keys: the relay's dispatcher reads them before a command runs
 * (the pre-read settle), and the relay's flat reader tolerates them at the top
 * of a payload for that reason (`../react/element-command-payload.ts`). No
 * action reads either, so neither is folded: a custom action with a strict
 * `paramSchema` would be refused for a key it never declared.
 */
const SETTLE_KEYS: ReadonlySet<string> = new Set(['settleTimeout', 'skipSettle']);

/**
 * Whether `key` is a request field. Read by own key, at call time, so a
 * prototype name such as `toString` is never one.
 */
function isRequestField(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(CONTROL_ACTION_REQUEST_FIELDS, key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The params `request` runs with: its `params`, with every flat root key
 * folded in under the rule in the module comment. A key whose value is
 * `undefined` carries nothing, at the root or in `params`: a root key so sent
 * is not folded, and a `params` key so sent does not hide a root key of the
 * same name.
 *
 * When nothing is folded, `request.params` is answered as it is, unchecked, so
 * a request in the documented spelling runs exactly as it was sent. When
 * something is, the answer is a new object, and the request is not written
 * to. A `params` that is not a plain object has no keys to keep, so the flat
 * keys stand alone, as on the runner's control route.
 *
 * Every key is DEFINED on the answer, never assigned (`Object.fromEntries`),
 * so a `"__proto__"` key that `JSON.parse` left on a request stays an own
 * param instead of becoming the answer's prototype.
 */
export function elementActionParams(request: object): Record<string, unknown> | undefined {
  const fields = request as Record<string, unknown>;
  const flat = Object.entries(fields).filter(
    ([key, value]) =>
      value !== undefined &&
      !isRequestField(key) &&
      !ROUTING_KEYS.has(key) &&
      !ID_KEYS.has(key) &&
      !SETTLE_KEYS.has(key)
  );
  const params = fields.params;
  if (flat.length === 0) return params as Record<string, unknown> | undefined;
  // `params` last: on a key both define, its value is the one kept. An
  // undefined `params` entry is dropped, as an undefined root entry is, so
  // the root value fills it in.
  const kept = isPlainObject(params)
    ? Object.entries(params).filter(([, value]) => value !== undefined)
    : [];
  return Object.fromEntries([...flat, ...kept]);
}
