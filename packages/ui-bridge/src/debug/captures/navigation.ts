/**
 * Navigation Capture Sub-module
 *
 * Watches the page's session history and emits navigation events with from/to
 * URLs and trigger type.
 */

import { watchHistory } from '../../core/watch-history';
import type { NavigationCapturedEvent, AnyCapturedEvent } from '../browser-capture-types';

type Emit = (event: AnyCapturedEvent) => void;

const TRIGGER = {
  push: 'pushState',
  replace: 'replaceState',
  pop: 'popstate',
} as const satisfies Record<string, NavigationCapturedEvent['trigger']>;

export function installNavigationCapture(emit: Emit): () => void {
  if (typeof window === 'undefined' || typeof history === 'undefined') {
    return () => {};
  }

  let lastUrl = window.location.href;
  return watchHistory((change) => {
    const from = lastUrl;
    const to = window.location.href;
    lastUrl = to;
    if (from === to) return;
    emit({
      type: 'navigation',
      timestamp: Date.now(),
      url: to,
      from,
      to,
      trigger: TRIGGER[change],
    });
  });
}
