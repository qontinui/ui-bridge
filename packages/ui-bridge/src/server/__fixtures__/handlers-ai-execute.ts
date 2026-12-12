/**
 * Test-only typed `aiExecute` body with its transport extras (plan
 * `2026-12-10-ui-bridge-test-escape-census-counts-as-never-and-pins-boundaries-per-file`).
 *
 * `aiExecute` is declared over {@link NLActionRequest}, but the handler reads
 * the settle / diff / timeline extras a transport forwards off the same body
 * (`createHandlers`' `aiExecute`, its `reqExtra` view). A test sending those
 * extras used to write the literal `as never`. Here the literal is checked
 * against the request plus those extras, then handed on as the request type it
 * is a subtype of — an upcast, no cast.
 */

import type { NLActionRequest } from '../../ai';

/** The extras `aiExecute` reads off its body beside the NL request. */
export interface AiExecuteExtras {
  skipSettle?: boolean;
  settleTimeout?: number;
  settleMinStable?: number;
  scope?: string;
  withDiff?: boolean;
  summaryBudget?: number;
  analyzeStructured?: boolean;
  timeline?: boolean;
  timelineInterval?: number;
  expectStates?: string[];
  withinMs?: number;
}

export function aiExecuteRequest(request: NLActionRequest & AiExecuteExtras): NLActionRequest {
  return request;
}
