/**
 * Shared guards for the waits' requests, used by both the browser dispatcher
 * (`react/commandHandlers.ts`) and the server handler (`server/handlers.ts`) so
 * the two arms cannot drift.
 */

/** The `waitForElementRegistered` predicate fields that identify an element. */
const WAIT_PREDICATE_FIELDS = ['id', 'label', 'testId', 'selector'];

/** The `waitForElementByCondition` selector fields that identify an element. */
export const WAIT_SELECTOR_FIELDS: readonly string[] = [
  'id',
  'title',
  'aria_label',
  'text',
  'type',
];

/**
 * True when the predicate names at least one of `fields` holding
 * non-whitespace text (a whitespace-only label would match nearly every
 * element, and a whitespace-only selector is a syntax error).
 * A predicate naming none constrains nothing — every registered element
 * matches it — so a wait on it would report the FIRST registered element as
 * a success. Callers refuse such a predicate instead.
 */
export function predicateNamesAField(
  predicate: object | null | undefined,
  fields: readonly string[] = WAIT_PREDICATE_FIELDS
): boolean {
  if (!predicate || typeof predicate !== 'object') return false;
  return fields.some((key) => {
    const value = (predicate as Record<string, unknown>)[key];
    return typeof value === 'string' && value.trim().length > 0;
  });
}

export const EMPTY_WAIT_PREDICATE_MESSAGE =
  'waitForElementRegistered: predicate must name at least one non-empty field ' +
  '(id, label, testId or selector); an empty predicate would match any registered element';

export const EMPTY_WAIT_SELECTOR_MESSAGE =
  'waitForElementByCondition: selector must name at least one non-empty field ' +
  `(${WAIT_SELECTOR_FIELDS.join(', ')}); an empty selector would match any registered element`;

/**
 * Why `matchMode` cannot be honoured, or `undefined` when it can. An unknown
 * mode builds no `toRoute` matcher, so the wait would end on any route change.
 */
export function unknownMatchModeMessage(matchMode: unknown): string | undefined {
  return matchMode === 'exact' || matchMode === 'prefix' || matchMode === 'regex'
    ? undefined
    : `waitForRouteChange: unknown matchMode ${JSON.stringify(matchMode)} (expected exact, prefix or regex)`;
}
