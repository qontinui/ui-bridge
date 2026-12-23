/**
 * What a `visible` element wait answers when it runs out: that the element
 * never became visible, or that its visibility could not be measured, which is
 * unknown. Shared by the server's and the React relay's element waits.
 */

import { isVisibilityUnmeasured } from './element-state';

/** The fields a wait answers when visibility was not measured. */
export const VISIBILITY_UNMEASURED_TIMEOUT = {
  reason: 'unmeasured',
  code: 'hit_test_unmeasurable',
} as const;

/** What `waitForElementRegistered` answers when it runs out. */
export type WaitForElementTimeoutResponse = (
  | { reason: 'timeout' }
  | typeof VISIBILITY_UNMEASURED_TIMEOUT
) & {
  elapsedMs: number;
  /**
   * The last element that matched the predicate but not the requirement. It
   * may be gone by the time the wait ran out, so `reason` is not read from it.
   */
  closestMatch?: Record<string, unknown>;
};

/**
 * The reason an element wait ran out: unmeasured when it waited for `visible`
 * and the visibility of any row its last poll matched was not measured, else a
 * timeout.
 */
export function visibleWaitTimeoutReason(
  requirement: string,
  lastMatches: ReadonlyArray<Record<string, unknown>>
): { reason: 'timeout' } | typeof VISIBILITY_UNMEASURED_TIMEOUT {
  const unmeasured = lastMatches.some((row) =>
    isVisibilityUnmeasured(row.state as { visibilityReason?: string } | undefined)
  );
  return requirement === 'visible' && unmeasured
    ? VISIBILITY_UNMEASURED_TIMEOUT
    : { reason: 'timeout' };
}
