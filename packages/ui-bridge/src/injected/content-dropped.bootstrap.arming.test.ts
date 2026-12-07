/**
 * ARMING — plan 2026-11-02-text-over-image-contrast-cannot-see-what-the-snapshot-left-out,
 * Phase 1.
 *
 * Enters where the injected population enters: the injected runtime's bootstrap
 * (`injected/bootstrap.ts`, built to `dist/injected/bundle.global.js` and added
 * to a page by inject-cli / the headless transports). Loading it installs
 * `window.__uiBridgeInjected`, and a driver reads the page through that api's
 * `execute('getControlSnapshot')` after `whenSettled()`. This test does exactly
 * that over a page past the seeder's 500-row content cap, and asserts the served
 * `registration.contentDropped` is the exact number of rows refused.
 *
 * Nothing but layout is mocked (jsdom lays nothing out).
 */

import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    top: 0,
    left: 0,
    right: 100,
    bottom: 20,
    toJSON: () => ({}),
  });
});

afterAll(async () => {
  await settleInjectedCase();
  vi.restoreAllMocks();
  delete window.__uiBridgeInjectedConfig;
  delete window.__uiBridgeInjected;
  document.body.innerHTML = '';
});

// Content rows do not count toward settling (`observeAndSeed`'s `onSeed`, by
// design: a `<h1>Loading…</h1>` splash must not read as the page having
// arrived). Without a gate this page of only cells and a heading would idle to
// the bootstrap's 10 s hard cap. A driver that knows its page is content-only
// names the content it waits for with `expectSelector`, which replaces the
// element count as the settle condition — so the page settles on its 500 ms
// quiet window once the heading matches, and the test runs well inside the
// package's 30 s default.
it('the injected bootstrap serves registration.contentDropped = 11 for 510 cells and a heading', async () => {
  // 511 registrable elements against the seeder's cap of 500.
  const cells = Array.from({ length: 510 }, (_, i) => `<td>Cell ${i}</td>`).join('');
  document.body.innerHTML = `<table><tr>${cells}</tr></table><h1>Hero heading</h1>`;

  // A driver that knows the page is content-only says what it waits for.
  window.__uiBridgeInjectedConfig = { expectSelector: 'h1' };
  // Loading the bundle's entry module is what injecting it does: it boots.
  await bootInjected(() => import('./bootstrap'));
  const runtime = window.__uiBridgeInjected!;
  expect(runtime.ready).toBe(true);
  // Bounded below the package's 30 s testTimeout, so a wedged settle fails on the
  // settle assertions below rather than as an unexplained test timeout.
  const settled = await runtime.whenSettled(15_000);
  // A clean quiet-window settle, not the hard cap.
  expect(settled.settled).toBe(true);
  expect(settled.settledByTimeout).toBe(false);
  expect(settled.expectSatisfied).toBe(true);

  const snapshot = (await runtime.execute('getControlSnapshot', {})) as {
    registration: { contentDropped?: number };
    elements: Array<{ category?: string }>;
  };
  expect(snapshot.elements.filter((e) => e.category === 'content')).toHaveLength(500);
  expect(snapshot.registration.contentDropped).toBe(11);
});
