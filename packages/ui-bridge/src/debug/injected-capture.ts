/**
 * The hand-off between the injected runtime's console capture and a React
 * provider that mounts after it (review round 1 of plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 8).
 *
 * The injected bootstrap installs a `BrowserEventCapture` into an EMPTY
 * `window.__UI_BRIDGE__.browserCapture` slot and keeps a handle to it here. A
 * provider that mounts later installs its own capture (with the app's config)
 * and publishes it in the same slot; before it does, it retires the injected
 * one — uninstalls its patches (console, fetch, history, the HMR socket
 * constructors; a page-owned socket is detached, never closed) and clears the slots that
 * still name it — so exactly one capture wraps the page. Retiring BEFORE the
 * provider installs is what lets the uninstall restore the originals rather
 * than unwrap a patch that sits underneath the provider's. A third party that
 * wrapped console / fetch after injection keeps its wrapper: the injected
 * patch under it stays as a pass-through that records nothing
 * (`captures/console.ts`, `captures/network.ts`).
 */

import { errorStateOf } from './error-state';
import type { ErrorSnapshot } from './error-snapshot';

/** What the hand-off needs of a capture. */
export interface RetirableCapture {
  uninstall(): void;
}

/** The realm key holding the injected runtime's capture. */
const INJECTED_CAPTURE_SLOT = 'injectedBrowserCapture';

function realm(): Record<string, unknown> | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { __UI_BRIDGE__?: Record<string, unknown> }).__UI_BRIDGE__;
}

/** Record `capture` as the injected runtime's, for a later provider to retire. */
export function publishInjectedCapture(capture: RetirableCapture): void {
  if (typeof window === 'undefined') return;
  const root = ((window as unknown as Record<string, unknown>).__UI_BRIDGE__ ??= {}) as Record<
    string,
    unknown
  >;
  root[INJECTED_CAPTURE_SLOT] = capture;
}

/** Whether the injected runtime reached this page first and installed a capture. */
export function hasInjectedCapture(): boolean {
  return realm()?.[INJECTED_CAPTURE_SLOT] !== undefined;
}

/**
 * Uninstall the injected runtime's capture, if one is installed, and clear
 * every realm slot that still names it. Idempotent; a no-op on a page the
 * injected runtime never reached. Returns the error snapshots it had taken, for
 * a successor to carry; its event buffer goes with it.
 */
export function retireInjectedCapture(): ErrorSnapshot[] {
  const root = realm();
  const capture = root?.[INJECTED_CAPTURE_SLOT] as RetirableCapture | undefined;
  if (!root || !capture) return [];
  delete root[INJECTED_CAPTURE_SLOT];
  // The instance is discarded, so its error state stops feeding.
  const state = errorStateOf(capture);
  const snapshots = state?.snapshots.getAll() ?? [];
  state?.detach();
  try {
    capture.uninstall();
  } catch {
    /* a failed cleanup must not stop the provider mounting */
  }
  if (root.browserCapture === capture) delete root.browserCapture;
  if (root.consoleCapture === capture) delete root.consoleCapture;
  return snapshots;
}
