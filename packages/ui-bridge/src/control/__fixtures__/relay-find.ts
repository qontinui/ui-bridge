/**
 * Test-only reader for the relay's `find` reply (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * `executeCommand` answers `unknown` — it is the relay's JSON — so a test that
 * reads a `find` reply used to write `(await executeCommand('find', …)) as
 * unknown as FindResponse` at each call site. This reader is that one claim,
 * made once and only after checking the reply carries an `elements` array, so a
 * relay that answers some other shape fails here instead of in a field read.
 */

import type { FindResponse } from '../types';

function hasElements(reply: unknown): reply is { elements: unknown[] } {
  return (
    typeof reply === 'object' &&
    reply !== null &&
    Array.isArray((reply as { elements?: unknown }).elements)
  );
}

/** `reply` as the {@link FindResponse} the relay's `find` arm serializes. */
export function relayFindResponse(reply: unknown): FindResponse {
  if (!hasElements(reply)) {
    throw new Error(`relay find reply carries no elements array: ${JSON.stringify(reply)}`);
  }
  // type-boundary: the relay answers `unknown` (its JSON); the check above is all a test can establish before reading it as the FindResponse it serializes
  return reply as FindResponse;
}
