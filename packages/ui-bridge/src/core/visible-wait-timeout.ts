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
  /** An element that matched the predicate but not the requirement. */
  closestMatch?: Record<string, unknown>;
};

/**
 * The reason an element wait ran out: unmeasured when it waited for `visible`
 * and its closest match's visibility was not measured, else a timeout.
 */
export function visibleWaitTimeoutReason(
  requirement: string,
  closestMatch: Record<string, unknown> | undefined
): { reason: 'timeout' } | typeof VISIBILITY_UNMEASURED_TIMEOUT {
  const state = closestMatch?.state as { visibilityReason?: string } | undefined;
  return requirement === 'visible' && isVisibilityUnmeasured(state)
    ? VISIBILITY_UNMEASURED_TIMEOUT
    : { reason: 'timeout' };
}
