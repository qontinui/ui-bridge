/**
 * A typed `FramePage['evaluate']` for fake pages: it RUNS the function it is
 * handed against a fake page window holding `metrics`, the way Playwright runs
 * it in the page, so the fake answers whatever that function returns — no
 * cast to the caller's `R`. Only the window members `readPageMetrics` reads are
 * present; a function that reads anything else throws, as it would on a page
 * that lacked it.
 */
import type { FramePage, PageMetrics } from '../../src/frame-page.js';

/** The page window a fake realm serves: just what the metrics read touches. */
interface RealmWindow {
  devicePixelRatio: number;
  innerWidth: number;
  innerHeight: number;
  matchMedia(query: string): { matches: boolean };
}

function realmWindow(metrics: PageMetrics): RealmWindow {
  return {
    devicePixelRatio: metrics.devicePixelRatio,
    innerWidth: metrics.innerWidth,
    innerHeight: metrics.innerHeight,
    matchMedia: (query) => ({
      matches: query === '(prefers-color-scheme: dark)' && metrics.colorScheme === 'dark',
    }),
  };
}

/**
 * An `evaluate` that runs `fn` with `globalThis.window` set to a fake page
 * window holding `metrics`, restoring whatever was there before `fn` returns
 * (synchronously, so no other code observes the fake window).
 */
export function evaluateInRealm(metrics: PageMetrics): FramePage['evaluate'] {
  return async <R>(fn: () => R | Promise<R>): Promise<R> => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', {
      value: realmWindow(metrics),
      configurable: true,
      writable: true,
    });
    let result: R | Promise<R>;
    try {
      result = fn();
    } finally {
      if (before) Object.defineProperty(globalThis, 'window', before);
      else Reflect.deleteProperty(globalThis, 'window');
    }
    return result;
  };
}
