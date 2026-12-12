/**
 * The one message a `type` with no `text` string is refused with, on every
 * door: the HTTP executor, the React relay, and the server relay's pre-check
 * (`../server/relay-handlers.ts`), which answers it under its own documented
 * codes (`MISSING_PARAM`, `WRONG_TYPE_PARAM`).
 *
 * It has no DOM dependency, so the server relay reads it without importing
 * the executor.
 */

/**
 * Why a `type` cannot run with `params`: it carries no `text` string. Names a
 * `value` sent in its place, the spelling `select` and `setValue` take.
 */
export function typeTextRequiredMessage(params: unknown): string {
  const sentValue =
    params != null && typeof (params as Record<string, unknown>)['value'] === 'string';
  const hint = sentValue
    ? ' Got `value` — the `type` action expects `text` instead. (Tip: `select`/`setValue` use `value`, but `type` uses `text`.)'
    : '';
  return `Type action requires a 'text' string parameter (the characters to type into the field).${hint}`;
}
