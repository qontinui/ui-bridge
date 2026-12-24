/**
 * `mapInternalErrorCode` turns every loose internal code string the server
 * handlers and adapters use into a canonical `UiBridgeErrorCode`, so
 * `APIResponse.code` is one of them on every `success: false`.
 *
 * Plan: 2026-05-18-ui-bridge-diagnostic-discipline-plan.md §8 (Phase 1).
 */

import { describe, it, expect } from 'vitest';
import { mapInternalErrorCode, UI_BRIDGE_ERROR_CODES } from './index';

const VALID = new Set<string>(UI_BRIDGE_ERROR_CODES);

// Every loose internal code string passed as `error(msg, 'X')` / `code: 'X'`
// across handlers.ts + relay-handlers.ts + adapters (audited 2026-05-18).
const INTERNAL_CODES = [
  'NOT_FOUND',
  'NOT_IMPLEMENTED',
  'INVALID_REQUEST',
  'VALIDATION_ERROR',
  'RUNNER_REQUIRED',
  'RUNNER_UNAVAILABLE',
  'RUNNER_ERROR',
  'COMMAND_FAILED',
  'HEADLESS_SPAWN_UNSUPPORTED_ON_RELAY',
  'HEADLESS_SPAWN_DISABLED',
  'HEADLESS_PEER_MISSING',
  'HEADLESS_LAUNCH_FAILED',
  'CDP_DISABLED',
  'UNAUTHORIZED',
  'INTERNAL_ERROR',
  'RENDER_LOG_ERROR',
  'SNAPSHOT_ERROR',
  'ELEMENTS_ERROR',
  'ELEMENT_ERROR',
  'ELEMENT_STATE_ERROR',
  'COMPONENTS_ERROR',
  'COMPONENT_ERROR',
  'COMPONENT_STATE_ERROR',
  'COMPONENT_ACTION_ERROR',
  'FIND_ERROR',
  'DISCOVER_ERROR',
  'WORKFLOWS_ERROR',
  'WORKFLOW_ERROR',
  'WORKFLOW_STATUS_ERROR',
  'ACTION_HISTORY_ERROR',
  'METRICS_ERROR',
  'HIGHLIGHT_ERROR',
  'ELEMENT_TREE_ERROR',
  'AI_SEARCH_ERROR',
  'AI_FIND_ERROR',
  'AI_EXECUTE_ERROR',
  'AI_ASSERT_ERROR',
  'AI_ASSERT_BATCH_ERROR',
  'AI_SEMANTIC_SEARCH_ERROR',
  'SEMANTIC_SNAPSHOT_ERROR',
  'SEMANTIC_DIFF_ERROR',
  'PAGE_SUMMARY_ERROR',
  'PAGE_HEALTH_ERROR',
  'SCREEN_ANALYSIS_ERROR',
  'ELEMENT_HISTORY_ERROR',
  'QUERY_ERROR',
  'WAIT_ERROR',
];

describe('Phase 1 — APIResponse.code error-mapper', () => {
  it('every internal handler code maps to a valid canonical UiBridgeErrorCode', () => {
    for (const code of INTERNAL_CODES) {
      const mapped = mapInternalErrorCode(code, 'some failure message');
      expect(VALID.has(mapped), `${code} -> ${mapped} must be a catalog code`).toBe(true);
      expect(mapped).toMatch(/^UB-/);
    }
  });

  it('canonical codes pass through unchanged (idempotent)', () => {
    for (const code of UI_BRIDGE_ERROR_CODES) {
      expect(mapInternalErrorCode(code)).toBe(code);
    }
  });

  it('semantic mappings are correct for the load-bearing codes', () => {
    expect(mapInternalErrorCode('NOT_FOUND')).toBe('UB-ELEM-NOT-FOUND');
    expect(mapInternalErrorCode('VALIDATION_ERROR')).toBe('UB-VALIDATION-ERROR');
    expect(mapInternalErrorCode('INVALID_REQUEST')).toBe('UB-VALIDATION-ERROR');
    expect(mapInternalErrorCode('NOT_IMPLEMENTED')).toBe('UB-UNSUPPORTED-ACTION');
    expect(mapInternalErrorCode('RUNNER_UNAVAILABLE')).toBe('UB-OBS-APP-UNREACHABLE');
    expect(mapInternalErrorCode('RUNNER_ERROR')).toBe('UB-OBS-PRODUCER-FAILED');
    expect(mapInternalErrorCode('RUNNER_REQUIRED')).toBe('UB-CAPABILITY-UNAVAILABLE');
  });

  it('falls back to message heuristic when no code given', () => {
    expect(mapInternalErrorCode(undefined, 'Element not found: btn-1')).toBe('UB-ELEM-NOT-FOUND');
    expect(mapInternalErrorCode(undefined, 'request timed out')).toBe('UB-ACTION-TIMEOUT');
    expect(mapInternalErrorCode(undefined, 'disconnected from network')).toBe('UB-NET-ERROR');
    expect(mapInternalErrorCode(undefined, 'totally opaque')).toBe('UB-UNKNOWN-ERROR');
  });

  it('an unknown code with no message resolves to UB-UNKNOWN-ERROR (never undefined)', () => {
    const mapped = mapInternalErrorCode('SOME_BRAND_NEW_CODE');
    expect(VALID.has(mapped)).toBe(true);
    expect(mapped).toBe('UB-UNKNOWN-ERROR');
  });
});
