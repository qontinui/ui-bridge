/**
 * The native `<select>` arm of the `select` action, shared by both SDK doors:
 * the HTTP executor (`DefaultActionExecutor.performSelect`) and the React
 * relay (`executeCommand('executeElementAction', …)`). One arm means one
 * reading of the params and one set of events. The relay used to set
 * `.value` from `value` alone, ignoring `byLabel`, `additive` and an array
 * value, and fired `change` without `input`.
 *
 * The params, as the executor has always read them:
 * - `value`: the option to select, or an array of them, which selects every
 *   option it names on a `<select multiple>`.
 * - `byLabel` (truthy): match each value against the option's text, not its
 *   `value` attribute.
 * - `additive` (truthy): keep the options already selected.
 *
 * A value is a string, or a number, which names the option of its string
 * (`2` matches an option `"2"`, as assigning `.value` would). Any other value
 * is refused, and so is an empty array, an array of more than one value for a
 * `<select>` that is not multiple, or a value that matches no option, before
 * anything changes. A select that matched nothing used to answer success, either
 * leaving the selection empty or letting the browser fall back to the first
 * option.
 *
 * What a refusal echoes. `react/element-command-payload.ts` refuses a payload
 * naming keys and the KIND of a value, never its content, because a typed
 * value can be a secret. A select refusal is the exception: it names the
 * values the caller sent, since a value that matches no option is only
 * diagnosable by seeing it. It echoes at most the first 64 characters of each
 * value, ending a longer one in `…`, and it never names the options: inside a
 * `data-bridge-redact` boundary every read scrubs them.
 */
import { readLiveValue } from './value-mutation';

/** What a `select` asks of a native `<select>`, read as the executor reads it. */
export interface NativeSelectParams {
  value: unknown;
  byLabel?: unknown;
  additive?: unknown;
}

/** The arm's answer: done, or refused with nothing changed and the reason. */
export type NativeSelectOutcome = { ok: true } | { ok: false; message: string };

/**
 * Selects the options `params` names on `select`, then fires the events the
 * executor fires. Refuses, changing nothing, when any value matches no option.
 */
export function selectNativeOptions(
  select: HTMLSelectElement,
  params: NativeSelectParams
): NativeSelectOutcome {
  const values: unknown[] = Array.isArray(params.value) ? params.value : [params.value];
  // An empty array names no option. Deselecting everything and answering
  // success let a single select fall back to its first option.
  if (values.length === 0) return { ok: false, message: EMPTY_VALUES_MESSAGE };
  // A <select> that is not multiple holds one option. Selecting several left
  // only the last one selected, and answered success for the rest.
  if (values.length > 1 && !select.multiple) {
    return { ok: false, message: tooManyValuesMessage(values.length) };
  }
  const unreadable = values.filter(
    (value) => typeof value !== 'string' && typeof value !== 'number'
  );
  if (unreadable.length > 0) return { ok: false, message: notAStringMessage(unreadable) };
  // A number names the option of its string, for `value` and `byLabel` alike.
  const wanted = values.map((value) => String(value));
  const byLabel = Boolean(params.byLabel);
  const options = Array.from(select.options);
  const matchOf = (option: HTMLOptionElement): string => (byLabel ? option.text : option.value);

  const missing = values.filter(
    (_value, i) => !options.some((option) => matchOf(option) === wanted[i])
  );
  if (missing.length > 0) return { ok: false, message: noOptionMessage(missing, byLabel) };

  // Save the old value before any changes — needed for React's value tracker.
  // Raw live read (written back to the tracker, never emitted to a client).
  const previousValue = readLiveValue(select);

  if (!params.additive) {
    for (const option of options) {
      option.selected = false;
    }
  }

  let selectedValue: string | undefined;
  for (const option of options) {
    if (wanted.includes(matchOf(option))) {
      option.selected = true;
      selectedValue = option.value;
    }
  }

  // React uses _valueTracker to compare old vs new values when handling
  // change events. Setting option.selected updates the DOM value through
  // React's intercepted setter, which also updates the tracker — making
  // React think old === new and skip the onChange call.
  // Fix: reset the tracker to the previous value so React detects the diff.
  const tracker = (select as unknown as { _valueTracker?: { setValue(v: string): void } })
    ._valueTracker;
  if (tracker) {
    tracker.setValue(previousValue);
  }
  // Also try calling React's onChange handler directly via internal props.
  // React 18+ stores event handlers on __reactProps$<key> on the DOM element.
  // Both doors run in the page, so both can reach them.
  const el = select as unknown as Record<string, unknown>;
  const reactPropsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  if (reactPropsKey) {
    const props = el[reactPropsKey] as Record<string, unknown> | undefined;
    if (props?.onChange && typeof props.onChange === 'function') {
      const syntheticEvent = {
        target: select,
        currentTarget: select,
        type: 'change',
        bubbles: true,
        preventDefault: () => {},
        stopPropagation: () => {},
        nativeEvent: new Event('change'),
      };
      (props.onChange as (e: unknown) => void)(syntheticEvent);
      return { ok: true }; // React handler called directly, no need for native events
    }
  }

  // Use the native setter as well, for non-React environments — on a single
  // select only. On a <select multiple>, assigning `value` deselects every
  // other option (HTML spec), which undid an array or `additive` selection
  // and left only the last option matched.
  if (!select.multiple && selectedValue !== undefined) {
    const nativeSelectValueSetter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      'value'
    )?.set;
    if (nativeSelectValueSetter) {
      nativeSelectValueSetter.call(select, selectedValue);
    }
  }

  // Dispatch events — React's event delegation will pick these up
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
}

/** Why a select sent an empty array was refused. */
const EMPTY_VALUES_MESSAGE =
  'select action was sent an empty array of values, so the selection was left as it was. Send at least one value.';

/** Why a select sent several values for a `<select>` that is not multiple was refused. */
function tooManyValuesMessage(count: number): string {
  return `select action was sent ${count} values for a <select> that selects one, so the selection was left as it was. Send one value, or select on a <select multiple>.`;
}

/** Why a select's value was not one it can match. Names only what was sent. */
function notAStringMessage(unreadable: readonly unknown[]): string {
  const sent = unreadable.map(describeSent).join(', ');
  return `select action's value must be a string or a number, or an array of them, but it was sent ${sent}, so the selection was left as it was.`;
}

/** The most characters of one sent value a refusal echoes (module header). */
const SENT_ECHO_LIMIT = 64;

/**
 * A value the caller sent, as a refusal names it. A number that is not finite
 * is named as written (`NaN`, `Infinity`): JSON renders it as `null`. A string
 * longer than `SENT_ECHO_LIMIT` characters is cut there and ends in `…`, as is
 * any other rendering that long.
 */
function describeSent(value: unknown): string {
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return JSON.stringify(capped(value));
  return capped(JSON.stringify(value) ?? String(value));
}

/** `text` cut to its first `SENT_ECHO_LIMIT` characters, then `…`. */
function capped(text: string): string {
  const chars = Array.from(text);
  return chars.length > SENT_ECHO_LIMIT ? `${chars.slice(0, SENT_ECHO_LIMIT).join('')}…` : text;
}

/**
 * Why a select matched no option. It names only the values the caller sent:
 * the options themselves are never listed, because inside a
 * `data-bridge-redact` boundary every read scrubs them.
 */
function noOptionMessage(missing: readonly unknown[], byLabel: boolean): string {
  const field = byLabel ? 'label' : 'value';
  const sent = missing.map(describeSent).join(', ');
  const which = missing.length === 1 ? `whose ${field} is ${sent}` : `for the ${field}s ${sent}`;
  const hint = byLabel ? '' : " To match an option's visible text instead, send byLabel: true.";
  return `select action found no option ${which}, so the selection was left as it was.${hint}`;
}
