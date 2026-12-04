/**
 * Navigation Capture Sub-module
 *
 * Patches history.pushState/replaceState and listens for popstate events
 * to emit navigation events with from/to URLs and trigger type.
 */

import type { NavigationCapturedEvent, AnyCapturedEvent } from '../browser-capture-types';

type Emit = (event: AnyCapturedEvent) => void;

export function installNavigationCapture(emit: Emit): () => void {
  if (typeof window === 'undefined' || typeof history === 'undefined') {
    return () => {};
  }

  let lastUrl = window.location.href;

  function emitNav(to: string, trigger: NavigationCapturedEvent['trigger']) {
    const from = lastUrl;
    lastUrl = to;
    if (from === to || !sink) return;
    sink({
      type: 'navigation',
      timestamp: Date.now(),
      url: to,
      from,
      to,
      trigger,
    });
  }

  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;

  // Restored on uninstall only while `history` still holds these patches; a
  // wrapper installed on top since (a router, an analytics hook) is left in
  // place, and the patch under it stays an inert pass-through holding no
  // reference to `emit`.
  let sink: Emit | null = emit;

  const patchedPushState = function (this: History, ...args: Parameters<typeof history.pushState>) {
    originalPushState.apply(this, args);
    if (sink) emitNav(window.location.href, 'pushState');
  };

  const patchedReplaceState = function (
    this: History,
    ...args: Parameters<typeof history.replaceState>
  ) {
    originalReplaceState.apply(this, args);
    if (sink) emitNav(window.location.href, 'replaceState');
  };

  history.pushState = patchedPushState;
  history.replaceState = patchedReplaceState;

  const popstateHandler = () => {
    emitNav(window.location.href, 'popstate');
  };
  window.addEventListener('popstate', popstateHandler);

  return () => {
    sink = null;
    if (history.pushState === patchedPushState) history.pushState = originalPushState;
    if (history.replaceState === patchedReplaceState) history.replaceState = originalReplaceState;
    window.removeEventListener('popstate', popstateHandler);
  };
}
