/**
 * Test-only typed builder for a tab-routed element-action body (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Over HTTP the relay reads its tab routing (`tabId` / `targetTabId`) off the
 * action body itself, and a transport adapter splices the caller's identity
 * (`__callerUserId`, `reserved-caller.ts`) into that same body. So a routed
 * body is a {@link ControlActionRequest} plus {@link RelayTabRouting} plus that
 * key. The literal is checked against that intersection, then handed on as
 * the request type it is a subtype of — an upcast, no cast.
 */

import type { ControlActionRequest } from '../../control/types';
import type { RelayTabRouting } from '../types';

/** The body a transport adapter forwards: routing plus the spliced caller. */
export type RoutedActionBody = ControlActionRequest & RelayTabRouting & { __callerUserId?: string };

export function routed(request: RoutedActionBody): ControlActionRequest {
  return request;
}
