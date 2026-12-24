/**
 * Watching the page's session history. The browser capture, the navigation
 * tracker and the render log do so for as long as they run, and the relay does
 * while it waits for a route change.
 */

import { noteUnavailable } from './instrument-unavailable';

/** How the page moved: `history.pushState`, `history.replaceState`, or back and forward. */
export type HistoryChange = 'push' | 'replace' | 'pop';

const METHODS = ['pushState', 'replaceState'] as const;
type Method = History[(typeof METHODS)[number]];

/**
 * On each patch: the method that it calls. A patch that stops finds the one above it
 * this way. The symbol is shared, because every entry point of this package is built
 * with a copy of this module of its own.
 */
const BELOW: unique symbol = Symbol.for('@qontinui/ui-bridge/history-below');
type Patch = Method & { [BELOW]: Method };
const isPatch = (method: Method): method is Patch => BELOW in method;

/** A patch over `method` that calls `after` once the page has moved. */
function patchOver(method: Method, after: () => void): Patch {
  const patch: Patch = Object.assign(
    (...args: Parameters<Method>) => {
      patch[BELOW].apply(history, args);
      after();
    },
    { [BELOW]: method }
  );
  return patch;
}

/** Take a patch out again: off the page where it is on top, else from under the patch above it. */
function takeOut(name: (typeof METHODS)[number], patch: Patch): void {
  let above: Method = history[name];
  if (above === patch) {
    history[name] = patch[BELOW];
    return;
  }
  while (isPatch(above) && above[BELOW] !== patch) above = above[BELOW];
  if (isPatch(above)) above[BELOW] = patch[BELOW];
}

/**
 * Call `onChange` after every change of the page's session history, until the
 * returned function is called.
 *
 * Each call patches `history` with functions of its own. Watchers can stop in any
 * order and start again, and the page has its own methods back when the last one has
 * stopped. A patch that something else (a router, an analytics script) has wrapped
 * since stays under that wrapper, and only forwards.
 *
 * Throws where the page refuses to have one of the two methods replaced, and then
 * has changed nothing. Where it ignores that instead, behind a setter that does
 * nothing, the changes made through that method are missed and the console is told.
 * A throw would take the host app down there: the provider watches from its first
 * render on.
 */
export function watchHistory(onChange: (change: HistoryChange) => void): () => void {
  // Dropped on stop, so that a patch left in place holds on to nothing.
  let listener: ((change: HistoryChange) => void) | null = onChange;
  const patches = {
    pushState: patchOver(history.pushState, () => listener?.('push')),
    replaceState: patchOver(history.replaceState, () => listener?.('replace')),
  };
  const onPop = () => listener?.('pop');
  const stop = () => {
    listener = null;
    window.removeEventListener('popstate', onPop);
    for (const name of METHODS) {
      try {
        takeOut(name, patches[name]);
      } catch {
        // The page has locked `history` since. What stays there only forwards.
      }
    }
  };

  try {
    for (const name of METHODS) history[name] = patches[name];
  } catch (error) {
    stop();
    throw error;
  }
  for (const name of METHODS) {
    if (history[name] === patches[name][BELOW]) {
      noteUnavailable(
        'navigations are missed, because the page keeps its own method of `history`:',
        name
      );
    }
  }
  window.addEventListener('popstate', onPop);
  return stop;
}
