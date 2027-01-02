/**
 * Loop B iter 3 — browser-side wait-for-element / wait-for-route handlers.
 *
 * Locks in the fix for the 2026-04-24 `0b5b438` orphan: the server relay
 * (`relay-handlers.ts:1832-1842`) forwards `waitForElementRegistered`,
 * `waitForElementByCondition`, and `waitForRouteChange` to the browser
 * dispatcher, but the browser-side switch in `commandHandlers.ts` never
 * had cases for them — every paired web frontend was getting
 * `COMMAND_FAILED: "Unknown command action: …"`.
 *
 * The DOM-driven browser implementations mirror the server-side shape
 * (success payload vs `{reason: 'timeout', ...}` envelope) so cross-runtime
 * callers can keep one response-handling code path.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { track, type Tracked } from '../core/__tests__/tracked-run';

/**
 * Start a command on a fake clock and track where it stands.
 *
 * The timeout tests below run on a fake clock: every handler waits on
 * `setTimeout` and reports `Date.now() - started` (waitForRouteChange also
 * clears its timer with `clearTimeout`). Exactly those three are faked, so the
 * reported value is exact. An exact `>= timeoutMs` check flaked in CI on
 * 2026-08-07 (`expected 149 to be greater than or equal to 150`); 98efb2b4
 * replaced it with `>= timeout - slop`. The cause was two clocks
 * (`setTimeout` on libuv's cached loop time and a truncating `Date.now()`),
 * which a fake clock replaces with one.
 */
function startOnFakeClock(
  action: string,
  payload: Record<string, unknown>
): Tracked<Record<string, unknown>> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  return track(executeCommand(action, payload, emptyBridge) as Promise<Record<string, unknown>>);
}

/**
 * How often the two polling handlers poll: `waitForElementRegistered`'s
 * default `pollMs` and `waitForElementByCondition`'s `POLL_MS`, both 100 in
 * `commandHandlers.ts` and neither exported. A polling handler answers a
 * timeout at the first poll at or past it, so the time it reports is the
 * timeout rounded up to a whole number of polls.
 */
const POLL_MS = 100;
const firstPollAtOrPast = (timeoutMs: number): number => Math.ceil(timeoutMs / POLL_MS) * POLL_MS;

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

describe('executeCommand · waitForElementRegistered (browser-side)', () => {
  let container: HTMLDivElement;
  const originalPathname = window.location.pathname;

  beforeEach(() => {
    resetGlobalRegistry();
    container = document.createElement('div');
    document.body.appendChild(container);
    window.history.pushState(null, '', '/');
  });

  afterEach(() => {
    document.body.removeChild(container);
    resetGlobalRegistry();
    window.history.pushState(null, '', originalPathname);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('resolves when a matching element appears in the registry', async () => {
    const registry = getGlobalRegistry();

    // Schedule the registration after the call begins; the handler must
    // poll until it appears.
    setTimeout(() => {
      const btn = document.createElement('button');
      btn.textContent = 'Save';
      container.appendChild(btn);
      registry.registerElement('save-btn', btn, {
        label: 'Save profile',
      });
    }, 80);

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { id: 'save-btn' }, timeoutMs: 2000 },
      emptyBridge
    )) as {
      element?: { id: string };
      elapsedMs?: number;
      reason?: string;
    };

    expect(result.reason).toBeUndefined();
    expect(result.element).toBeDefined();
    expect(result.element?.id).toBe('save-btn');
    expect(typeof result.elapsedMs).toBe('number');
  });

  it('matches via label substring (case-insensitive)', async () => {
    const registry = getGlobalRegistry();
    const el = document.createElement('button');
    el.textContent = 'Submit Form';
    container.appendChild(el);
    registry.registerElement('btn-1', el, { label: 'Submit Form' });

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { label: 'submit' }, timeoutMs: 500 },
      emptyBridge
    )) as { element?: { id: string }; reason?: string };

    expect(result.reason).toBeUndefined();
    expect(result.element?.id).toBe('btn-1');
  });

  it('returns timeout shape when predicate never matches', async () => {
    const run = startOnFakeClock('waitForElementRegistered', {
      predicate: { id: 'nonexistent' },
      timeoutMs: 150,
    });

    // Still waiting 1ms short of the timeout: the handler waits, it does not
    // return at once.
    await vi.advanceTimersByTimeAsync(149);
    expect(run.state, run.why).toBe('pending');
    // It answers at the first poll at or past the timeout (200ms for 150ms,
    // polling every POLL_MS), and that poll's time is the elapsed time it
    // reports, exactly.
    await vi.advanceTimersByTimeAsync(firstPollAtOrPast(150) - 149);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.reason).toBe('timeout');
    expect(result.elapsedMs).toBe(firstPollAtOrPast(150));
  });

  it.each([
    ['no predicate', undefined],
    ['an empty predicate', {}],
    ['a predicate of empty strings', { id: '', label: '', testId: '', selector: '' }],
    ['a whitespace-only predicate', { label: ' ', selector: '  ' }],
  ])(
    'refuses %s instead of returning an arbitrary registered element',
    async (_name, predicate) => {
      // An empty predicate constrained nothing, so the FIRST registered element
      // was returned as a success — the selector-only bug's twin.
      const btn = document.createElement('button');
      container.appendChild(btn);
      getGlobalRegistry().registerElement('button-give-feedback-0', btn, {
        label: 'Give Feedback',
      });

      await expect(
        executeCommand('waitForElementRegistered', { predicate, timeoutMs: 150 }, emptyBridge)
      ).rejects.toThrow(/at least one non-empty field/);
    }
  );

  it('does not satisfy a selector-only predicate with an unrelated registered element', async () => {
    // Regression: predicateMatches ignored `selector`, so ANY registered
    // element passed and the wait returned the first one immediately
    // (measured 2026-11-17 against qontinui.io; coord finding 9610b171).
    const registry = getGlobalRegistry();
    const unrelated = document.createElement('button');
    unrelated.textContent = 'Give Feedback';
    container.appendChild(unrelated);
    registry.registerElement('button-give-feedback-0', unrelated, { label: 'Give Feedback' });

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { selector: '[data-testid="doc-row-x"]' }, timeoutMs: 150 },
      emptyBridge
    )) as { element?: { id: string }; reason?: string };

    expect(result.element).toBeUndefined();
    expect(result.reason).toBe('timeout');
  });

  it('returns the registered element a selector-only predicate matches, by its registry id', async () => {
    const registry = getGlobalRegistry();
    const unrelated = document.createElement('button');
    container.appendChild(unrelated);
    registry.registerElement('unrelated-btn', unrelated, { label: 'Other' });

    setTimeout(() => {
      const row = document.createElement('div');
      row.setAttribute('data-testid', 'doc-row-x');
      container.appendChild(row);
      registry.registerElement('doc-row-x', row, { label: 'Doc row' });
    }, 60);

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { selector: '[data-testid="doc-row-x"]' }, timeoutMs: 1500 },
      emptyBridge
    )) as { element?: { id: string }; reason?: string };

    expect(result.reason).toBeUndefined();
    expect(result.element?.id).toBe('doc-row-x');
  });

  it('treats an invalid selector as matching no registered element', async () => {
    const registry = getGlobalRegistry();
    const el = document.createElement('button');
    container.appendChild(el);
    registry.registerElement('any-btn', el, { label: 'Any' });

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { selector: '[[[not-a-selector' }, timeoutMs: 150 },
      emptyBridge
    )) as { element?: { id: string }; reason?: string };

    expect(result.element).toBeUndefined();
    expect(result.reason).toBe('timeout');
  });

  it('keeps selector as a fallback beside id: a descendant selector still resolves the registered element', async () => {
    const registry = getGlobalRegistry();
    const row = document.createElement('div');
    row.setAttribute('data-testid', 'row-1');
    const title = document.createElement('span');
    title.className = 'title';
    row.appendChild(title);
    container.appendChild(row);
    registry.registerElement('row-1', row, { label: 'Row one' });

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { id: 'row-1', selector: '[data-testid="row-1"] .title' }, timeoutMs: 500 },
      emptyBridge
    )) as { element?: { id: string }; reason?: string };

    expect(result.reason).toBeUndefined();
    expect(result.element?.id).toBe('row-1');
  });

  it('falls back to document.querySelector when predicate.selector is given', async () => {
    setTimeout(() => {
      const div = document.createElement('div');
      div.setAttribute('data-third-party', 'widget-x');
      div.id = 'third-party';
      container.appendChild(div);
    }, 60);

    const result = (await executeCommand(
      'waitForElementRegistered',
      {
        predicate: { selector: '[data-third-party="widget-x"]' },
        timeoutMs: 1500,
      },
      emptyBridge
    )) as { element?: { id: string }; reason?: string };

    expect(result.reason).toBeUndefined();
    expect(result.element?.id).toBe('third-party');
  });
});

describe('executeCommand · waitForElementRegistered (browser-side) · selector row', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    resetGlobalRegistry();
  });

  it('reports an unregistered selector match as a materialized row: role and the scrubbed label', async () => {
    // Plan 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561,
    // Phase 3 item 7: the DOM-selector row is built by `materializeElements`,
    // as on the engine's server path.
    resetGlobalRegistry();
    const boundary = document.createElement('div');
    boundary.setAttribute('data-bridge-redact', 'true');
    const card = document.createElement('button');
    card.setAttribute('data-third-party', 'pay');
    card.textContent = '4111 1111 1111 1111';
    boundary.appendChild(card);
    document.body.appendChild(boundary);

    const result = (await executeCommand(
      'waitForElementRegistered',
      { predicate: { selector: '[data-third-party="pay"]' }, timeoutMs: 500 },
      emptyBridge
    )) as { element?: Record<string, unknown>; reason?: string };

    expect(result.reason).toBeUndefined();
    expect(result.element?.id).toBe('dom-[data-third-party="pay"]');
    expect(result.element?.role).toBe('button');
    expect(result.element?.label).toBe('[REDACTED]');
    expect(JSON.stringify(result.element)).not.toContain('4111 1111');
  });
});

describe('executeCommand · waitForElementByCondition (browser-side)', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    resetGlobalRegistry();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.removeChild(container);
    resetGlobalRegistry();
    vi.restoreAllMocks();
  });

  it('resolves matched=true when the present condition is satisfied', async () => {
    const registry = getGlobalRegistry();
    const btn = document.createElement('button');
    btn.textContent = 'Pay now';
    container.appendChild(btn);
    registry.registerElement('pay-btn', btn, { label: 'Pay now' });

    const result = (await executeCommand(
      'waitForElementByCondition',
      {
        selector: { id: 'pay-btn' },
        condition: 'present',
        timeout_ms: 500,
      },
      emptyBridge
    )) as { matched: boolean; element?: { id: string }; waited_ms: number };

    expect(result.matched).toBe(true);
    expect(result.element?.id).toBe('pay-btn');
    expect(typeof result.waited_ms).toBe('number');
  });

  it('text-matches condition uses textContent fallback for unlabeled elements', async () => {
    const registry = getGlobalRegistry();
    const el = document.createElement('span');
    el.textContent = 'Order confirmed';
    container.appendChild(el);
    registry.registerElement('status', el, {});

    const result = (await executeCommand(
      'waitForElementByCondition',
      {
        selector: { id: 'status' },
        condition: 'text-matches',
        text_match: 'confirmed',
        timeout_ms: 500,
      },
      emptyBridge
    )) as { matched: boolean };

    expect(result.matched).toBe(true);
  });

  it('returns matched=false when no element satisfies the selector before timeout', async () => {
    const run = startOnFakeClock('waitForElementByCondition', {
      selector: { id: 'never-registered' },
      condition: 'present',
      timeout_ms: 150,
    });

    // Still waiting 1ms short of the timeout.
    await vi.advanceTimersByTimeAsync(149);
    expect(run.state, run.why).toBe('pending');
    // It answers at the first poll at or past the timeout (polls run every
    // POLL_MS from 0, so 200ms for 150ms), the wait it reports exactly.
    await vi.advanceTimersByTimeAsync(firstPollAtOrPast(150) - 149);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.matched).toBe(false);
    expect(result.waited_ms).toBe(firstPollAtOrPast(150));
  });
});

describe('executeCommand · waitForRouteChange (browser-side)', () => {
  const originalPathname = window.location.pathname;

  beforeEach(() => {
    window.history.pushState(null, '', '/');
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.pushState(null, '', originalPathname);
    vi.restoreAllMocks();
  });

  it('resolves when window.history.pushState fires', async () => {
    const pending = executeCommand('waitForRouteChange', { timeoutMs: 2000 }, emptyBridge);

    setTimeout(() => {
      window.history.pushState(null, '', '/dashboard');
    }, 50);

    const result = (await pending) as {
      from?: string;
      to?: string;
      elapsedMs?: number;
      reason?: string;
    };

    expect(result.reason).toBeUndefined();
    expect(result.from).toBe('/');
    expect(result.to).toBe('/dashboard');
    expect(typeof result.elapsedMs).toBe('number');
  });

  it('honors toRoute exact match', async () => {
    const pending = executeCommand(
      'waitForRouteChange',
      { toRoute: '/settings', timeoutMs: 2000 },
      emptyBridge
    );

    setTimeout(() => {
      // First pushState goes somewhere else — must NOT resolve the wait.
      window.history.pushState(null, '', '/fleet');
    }, 30);
    setTimeout(() => {
      window.history.pushState(null, '', '/settings');
    }, 80);

    const result = (await pending) as {
      to?: string;
      reason?: string;
    };

    expect(result.reason).toBeUndefined();
    expect(result.to).toBe('/settings');
  });

  it('resolves on synthetic popstate (browser back/forward)', async () => {
    // Seed history so back navigation has a target.
    window.history.pushState(null, '', '/page-a');
    window.history.pushState(null, '', '/page-b');

    const pending = executeCommand('waitForRouteChange', { timeoutMs: 2000 }, emptyBridge);

    setTimeout(() => {
      // Simulate the user pressing back. jsdom doesn't fire popstate from
      // history.back(), so we drive the synthetic event the same way the
      // SDK's soft-navigate path does — pushState to a new url and
      // dispatch popstate explicitly.
      window.history.pushState(null, '', '/page-a');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, 50);

    const result = (await pending) as { to?: string; reason?: string };

    expect(result.reason).toBeUndefined();
    expect(result.to).toBe('/page-a');
  });

  it("leaves the page's history methods as it found them, and a router's wrapper on top", async () => {
    const { pushState, replaceState } = window.history;
    const pending = executeCommand(
      'waitForRouteChange',
      { toRoute: '/arrived', timeoutMs: 2000 },
      emptyBridge
    );
    await vi.waitFor(() => expect(window.history.pushState).not.toBe(pushState));

    // A router that loads while the command waits
    const below = window.history.pushState;
    const router: History['pushState'] = (...args) => below.apply(window.history, args);
    window.history.pushState = router;
    window.history.pushState(null, '', '/arrived');

    expect(await pending).toMatchObject({ from: '/', to: '/arrived' });
    expect(window.history.pushState).toBe(router);
    expect(window.history.replaceState).toBe(replaceState);
    window.history.pushState = pushState;
  });

  it('returns timeout envelope when no matching route change occurs', async () => {
    const run = startOnFakeClock('waitForRouteChange', {
      toRoute: '/never-visited',
      timeoutMs: 150,
    });

    // Still waiting 1ms short of the timeout ...
    await vi.advanceTimersByTimeAsync(149);
    expect(run.state, run.why).toBe('pending');
    // ... and answered by the timeout timer itself, at exactly 150ms.
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.reason).toBe('timeout');
    expect(result.elapsedMs).toBe(150);
  });

  it('rejects an invalid regex toRoute synchronously', async () => {
    const result = (await executeCommand(
      'waitForRouteChange',
      { toRoute: '[unclosed', matchMode: 'regex', timeoutMs: 500 },
      emptyBridge
    )) as { success?: boolean; error?: string; code?: string };

    expect(result.success).toBe(false);
    expect(result.code).toBe('UB-VALIDATION-ERROR');
    expect(result.error).toMatch(/Invalid regex/);
  });
});
