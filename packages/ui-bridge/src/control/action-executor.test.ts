/**
 * Action Executor Tests — Drag-and-Drop
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import {
  CentralTargetRegistry,
  createCtrEntry,
  resetGlobalCtr,
  setGlobalCtr,
} from '../ctr/registry';
import { DefaultActionExecutor } from './action-executor';
import { getElementState } from '../core/element-state';
// `executeAction` lazily imports the click highlight on every action that
// dispatches successfully. Loaded here, that import resolves from the module
// cache, so the fake-clock wait tests below never wait on a cold module load —
// real I/O no fake clock moves.
import '../debug/click-highlight';
import { track } from '../core/__tests__/tracked-run';

import { performAction } from './executor-element-verbs';

describe('DefaultActionExecutor - drag', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  function createPositionedElement(id: string, x: number, y: number, size = 50): HTMLDivElement {
    const el = document.createElement('div');
    el.setAttribute('data-testid', id);
    el.style.position = 'absolute';
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
    container.appendChild(el);
    return el;
  }

  it('should dispatch mousedown, mousemove, mouseup sequence for drag to target position', async () => {
    const source = createPositionedElement('source', 10, 10);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const events: string[] = [];
    source.addEventListener('mousedown', () => events.push('mousedown'));

    // Listen on document for mousemove/mouseup since they may hit different elements
    document.addEventListener('mousemove', () => events.push('mousemove'));
    document.addEventListener('mouseup', () => events.push('mouseup'));

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        targetPosition: { x: 200, y: 200 },
        steps: 3,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    expect(result.success).toBe(true);
    // Should have mousedown, then 3 mousemoves, then mouseup
    expect(events[0]).toBe('mousedown');
    expect(events.filter((e) => e === 'mousemove').length).toBe(3);
    expect(events[events.length - 1]).toBe('mouseup');
  });

  // DragEvent is not available in jsdom, so we test HTML5 mode only when the
  // constructor exists (real browser). In jsdom we verify the flag is accepted
  // without crashing when DragEvent is unavailable.
  it('should accept html5 option and dispatch mouse events regardless', async () => {
    const source = createPositionedElement('source', 10, 10);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const events: string[] = [];
    source.addEventListener('mousedown', () => events.push('mousedown'));
    document.addEventListener('mousemove', () => events.push('mousemove'));
    document.addEventListener('mouseup', () => events.push('mouseup'));

    // HTML5 drag events may or may not fire depending on environment
    if (typeof DragEvent !== 'undefined') {
      source.addEventListener('dragstart', () => events.push('dragstart'));
      document.addEventListener('drop', () => events.push('drop'));
    }

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        targetPosition: { x: 200, y: 200 },
        steps: 2,
        holdDelay: 0,
        releaseDelay: 0,
        html5: true,
      },
    });

    expect(result.success).toBe(true);
    // Mouse events always fire
    expect(events).toContain('mousedown');
    expect(events).toContain('mousemove');
    expect(events).toContain('mouseup');
  });

  it('should resolve target element by registry ID', async () => {
    const source = createPositionedElement('source', 10, 10);
    const target = createPositionedElement('target', 200, 200);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });
    registry.registerElement('target', target, { type: 'button', label: 'Target' });

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        target: { elementId: 'target' },
        steps: 2,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    expect(result.success).toBe(true);
  });

  it('should resolve target element by CSS selector', async () => {
    const source = createPositionedElement('source', 10, 10);
    const target = createPositionedElement('target', 200, 200);
    target.classList.add('drop-zone');
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        target: { selector: '.drop-zone' },
        steps: 2,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    expect(result.success).toBe(true);
  });

  it('should fail when no target is provided', async () => {
    const source = createPositionedElement('source', 10, 10);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        steps: 2,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('target');
  });

  it('should fail when target element is not found', async () => {
    const source = createPositionedElement('source', 10, 10);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        target: { elementId: 'nonexistent' },
        steps: 2,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });

  it('should use default steps and delays when not specified', async () => {
    const source = createPositionedElement('source', 10, 10);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    let moveCount = 0;
    document.addEventListener('mousemove', () => moveCount++);

    const result = await executor.executeAction('source', {
      action: 'drag',
      params: {
        targetPosition: { x: 200, y: 200 },
        // No steps/holdDelay/releaseDelay — use defaults (10 steps, 100ms hold, 50ms release)
      },
    });

    expect(result.success).toBe(true);
    // Default is 10 steps
    expect(moveCount).toBe(10);
  });

  it('should pass correct coordinates in mouse events', async () => {
    const source = createPositionedElement('source', 0, 0, 100);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const mousedownCoords: { x: number; y: number }[] = [];
    source.addEventListener('mousedown', (e: MouseEvent) => {
      mousedownCoords.push({ x: e.clientX, y: e.clientY });
    });

    const mouseupCoords: { x: number; y: number }[] = [];
    document.addEventListener('mouseup', (e: MouseEvent) => {
      mouseupCoords.push({ x: e.clientX, y: e.clientY });
    });

    await executor.executeAction('source', {
      action: 'drag',
      params: {
        targetPosition: { x: 300, y: 400 },
        steps: 1,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    // In jsdom, getBoundingClientRect returns all zeros, so source center is (0,0)
    // In a real browser this would be the actual element center
    expect(mousedownCoords[0].x).toBe(0);
    expect(mousedownCoords[0].y).toBe(0);
    // Target position should be exactly what we specified
    expect(mouseupCoords[0].x).toBe(300);
    expect(mouseupCoords[0].y).toBe(400);
  });

  it('should respect sourceOffset parameter', async () => {
    const source = createPositionedElement('source', 0, 0, 100);
    registry.registerElement('source', source, { type: 'button', label: 'Source' });

    const mousedownCoords: { x: number; y: number }[] = [];
    source.addEventListener('mousedown', (e: MouseEvent) => {
      mousedownCoords.push({ x: e.clientX, y: e.clientY });
    });

    await executor.executeAction('source', {
      action: 'drag',
      params: {
        targetPosition: { x: 200, y: 200 },
        sourceOffset: { x: 10, y: 20 },
        steps: 1,
        holdDelay: 0,
        releaseDelay: 0,
      },
    });

    // In jsdom, rect.left=0 + sourceOffset.x=10 = 10
    expect(mousedownCoords[0].x).toBe(10);
    expect(mousedownCoords[0].y).toBe(20);
  });
});

// ---------------------------------------------------------------------------
// Item 2 — generic `toggle` action. Covers <details>, aria-expanded buttons,
// and the <dialog> branch where available.
// ---------------------------------------------------------------------------

describe('DefaultActionExecutor - toggle', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  it('flips the <details> open property and dispatches a toggle event', async () => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Advanced';
    details.appendChild(summary);
    container.appendChild(details);
    registry.registerElement('details-advanced', details, {
      type: 'generic',
      actions: ['toggle'],
      label: 'Advanced',
    });

    expect(details.open).toBe(false);
    let toggleCount = 0;
    details.addEventListener('toggle', () => {
      toggleCount++;
    });

    const open = await executor.executeAction('details-advanced', { action: 'toggle' });
    expect(open.success).toBe(true);
    expect(details.open).toBe(true);
    expect(toggleCount).toBe(1);
    expect(open.elementState?.ariaExpanded).toBe(true);

    // Second toggle flips back.
    const close = await executor.executeAction('details-advanced', { action: 'toggle' });
    expect(close.success).toBe(true);
    expect(details.open).toBe(false);
    expect(toggleCount).toBe(2);
    expect(close.elementState?.ariaExpanded).toBe(false);
  });

  it('flips aria-expanded on a disclosure button and fires the click handler', async () => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = 'Open menu';
    container.appendChild(btn);
    registry.registerElement('button-open-menu', btn, {
      type: 'button',
      actions: ['toggle', 'click'],
      label: 'Open menu',
    });

    let clicks = 0;
    btn.addEventListener('click', () => {
      clicks++;
    });

    await executor.executeAction('button-open-menu', { action: 'toggle' });
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(clicks).toBe(1);

    await executor.executeAction('button-open-menu', { action: 'toggle' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(clicks).toBe(2);
  });
});

describe('DefaultActionExecutor - param validation', () => {
  // Required-param validation guards added so common caller mistakes
  // (forgetting `text` on a `type` action, or passing `value` because that's
  // what `select`/`setValue` use) surface as observable errors instead of
  // returning success: true with the field unchanged.

  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  it("type action without 'text' returns success: false with a descriptive error", async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('email-input', input, { type: 'input', label: 'Email' });

    const result = await executor.executeAction('email-input', { action: 'type', params: {} });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/'text' string parameter/);
    expect(input.value).toBe(''); // unchanged
  });

  it("type action with 'value' alias hints at the correct param name", async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('email-input', input, { type: 'input', label: 'Email' });

    const result = await executor.executeAction('email-input', {
      action: 'type',
      // A caller passing the wrong key: `params` is a free-form record, and the
      // bug we're guarding against ships from runtime callers — Rust handlers
      // forwarding free-form JSON, NL parsers, end-users via curl, etc.
      params: { value: 'foo@example.com' },
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/`value` — the `type` action expects `text`/);
  });

  it("type action with valid 'text' still works", async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('email-input', input, { type: 'input', label: 'Email' });

    const result = await executor.executeAction('email-input', {
      action: 'type',
      params: { text: 'foo@example.com' },
    });

    expect(result.success).toBe(true);
    expect(input.value).toBe('foo@example.com');
  });

  it("select action without 'value' returns success: false", async () => {
    const select = document.createElement('select');
    const opt1 = document.createElement('option');
    opt1.value = 'a';
    opt1.text = 'A';
    const opt2 = document.createElement('option');
    opt2.value = 'b';
    opt2.text = 'B';
    select.appendChild(opt1);
    select.appendChild(opt2);
    container.appendChild(select);
    registry.registerElement('size-select', select, { type: 'select', label: 'Size' });

    const result = await executor.executeAction('size-select', {
      action: 'select',
      params: {},
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/'value' parameter/);
    expect(select.value).toBe('a'); // unchanged (default first option)
  });

  it("sendKeys action without 'keys' returns success: false", async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('search-input', input, { type: 'input', label: 'Search' });

    const result = await executor.executeAction('search-input', {
      action: 'sendKeys',
      params: {},
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/'keys' array/);
  });

  // UI-3 (plan 2026-09-23-conductor-e2e-phase1-defects): the dispatch loop
  // destructured `{ key }` from each element and `continue`d when it was
  // missing, so a bare-string element was skipped and the action still
  // reported success while delivering nothing.
  it('sendKeys accepts a bare string element as shorthand for { key } and dispatches it', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('cmd-bar', input, { type: 'input', label: 'Command' });

    const seen: string[] = [];
    input.addEventListener('keydown', (e) => seen.push(`keydown:${e.key}:${e.keyCode}`));
    input.addEventListener('keyup', (e) => seen.push(`keyup:${e.key}`));

    const result = await executor.executeAction('cmd-bar', {
      action: 'sendKeys',
      params: { keys: ['Enter'] },
    });

    expect(result.success).toBe(true);
    expect(seen).toEqual(['keydown:Enter:13', 'keyup:Enter']);
  });

  it('sendKeys applies the modifiers of a bare-string combo element', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('cmd-bar', input, { type: 'input', label: 'Command' });

    const seen: string[] = [];
    input.addEventListener('keydown', (e) => seen.push(`${e.key}:ctrl=${e.ctrlKey}`));

    const result = await executor.executeAction('cmd-bar', {
      action: 'sendKeys',
      params: { keys: ['ctrl+a'] },
    });

    expect(result.success).toBe(true);
    expect(seen).toEqual(['a:ctrl=true']);
  });

  it('sendKeys types a bare-string space element into an input', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('cmd-bar', input, { type: 'input', label: 'Command' });

    const result = await executor.executeAction('cmd-bar', {
      action: 'sendKeys',
      params: { keys: ['h', 'i', ' ', 'x'] },
    });

    expect(result.success).toBe(true);
    expect(input.value).toBe('hi x');
  });

  it('sendKeys fails on a non-string, non-object key element instead of skipping it', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('cmd-bar', input, { type: 'input', label: 'Command' });

    const seen: string[] = [];
    input.addEventListener('keydown', (e) => seen.push(e.key));

    const result = await executor.executeAction('cmd-bar', {
      action: 'sendKeys',
      params: { keys: [{ key: 'a' }, 42] },
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/key entry must be a string or a \{ key, modifiers\? \} object/);
    // Validation runs before dispatch, so the valid leading element is not
    // delivered either — no half-applied sequence.
    expect(seen).toEqual([]);
  });

  it('sendKeys fails on an object element with no usable key instead of skipping it', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);
    registry.registerElement('cmd-bar', input, { type: 'input', label: 'Command' });

    const result = await executor.executeAction('cmd-bar', {
      action: 'sendKeys',
      params: { keys: [{ modifiers: { ctrl: true } }] },
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/non-empty string 'key'/);
  });
});

describe('DefaultActionExecutor - waitOptions precondition', () => {
  // Regression coverage for the time-base mixup at action-executor.ts:1220.
  // The private `waitForElement` method used `performance.now()` to compute
  // `deadline` but `Date.now()` to guard the polling loop. Date.now() is
  // ~10¹² (epoch-millis) and performance.now() is ~10⁵ (page-relative),
  // so `Date.now() < deadline` was always false on entry — every wait
  // returned `met:false` immediately with a misleading "Timeout waiting for
  // conditions after Nms" error, regardless of whether the conditions
  // were actually met.
  //
  // Only one site in the codebase passes waitOptions to executeAction —
  // `nl-action-executor.ts:366` — which is why this never surfaced in unit
  // tests until the Home-page NL prompt flow exercised it.
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let container: HTMLDivElement;
  // Click-highlight nodes already in the document when a test starts. Earlier
  // describes' actions run on real timers, so theirs may still be there; they
  // remove themselves on real time. Only a test's OWN nodes are its leak.
  const highlights = () =>
    Array.from(document.querySelectorAll('[class^="ui-bridge-click-highlight"]'));
  let highlightsBefore: Set<Element>;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    container = document.createElement('div');
    document.body.appendChild(container);
    highlightsBefore = new Set(highlights());
  });

  afterEach(() => {
    // The success path shows a click highlight that removes itself on a 600ms
    // timer, a fake one in a fake-clock test. Run it before restoring real
    // timers, which would discard it and leave the node in the document for
    // every later test; the finally restores them even if a timer throws.
    const wasFake = vi.isFakeTimers();
    try {
      if (wasFake) vi.runOnlyPendingTimers();
    } finally {
      vi.useRealTimers();
      document.body.removeChild(container);
    }
    // Only a fake-clock test is checked: a real-timer one's highlight is
    // still inside its own 600ms when this runs, and leaves on its own.
    if (wasFake) {
      expect(highlights().filter((node) => !highlightsBefore.has(node))).toEqual([]);
    }
  });

  // Stub getBoundingClientRect because jsdom doesn't compute layout —
  // the default {0,0,0,0} rect makes the canonical reader
  // (`core/element-state` `getElementState`) report `visible: false,
  // visibilityReason: 'no-layout'` and would mask the wait behavior we want
  // to verify. jsdom has no `elementFromPoint`, so the occlusion arm finds
  // nothing covering the element and does not affect these cases.
  function stubRect(
    el: HTMLElement,
    rect: { x: number; y: number; width: number; height: number }
  ) {
    el.getBoundingClientRect = () => new DOMRect(rect.x, rect.y, rect.width, rect.height);
  }

  it('passes the precondition immediately when an in-viewport element is already visible+enabled', async () => {
    // Use `toggle` on a <details> rather than `click` because jsdom can't
    // construct MouseEvent (`view is not of type Window`) — but we're
    // testing the wait, not the action dispatch. toggle exercises the
    // same waitOptions pre-check path and runs to completion in jsdom.
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Advanced';
    details.appendChild(summary);
    container.appendChild(details);
    stubRect(details, { x: 50, y: 50, width: 200, height: 24 });
    registry.registerElement('details-advanced', details, {
      type: 'generic',
      actions: ['toggle'],
      label: 'Advanced',
    });

    // Fake time, not wall-clock time: the wait polls on a `setTimeout` and
    // measures itself with `performance.now()`. Exactly those are faked (plus
    // `clearTimeout`, the timer's pair), so a loaded machine cannot move the
    // reported duration; the result's `Date.now()` timestamp stays real, as
    // nothing here reads it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('details-advanced', {
        action: 'toggle',
        waitOptions: { visible: true, enabled: true, timeout: 5000 },
      })
    );
    // The wait observes `visible:true, enabled:true` on the very first poll
    // iteration, so the call settles with no fake time passing at all — a
    // wait that slept before its first read, or ran to the 5s timeout, would
    // still be pending here.
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(details.open).toBe(true);
    expect(result.waitDurationMs).toBe(0);
  });

  it('returns a timeout failure that actually waits the configured duration when conditions are never met', async () => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Hidden';
    details.appendChild(summary);
    // display:none makes the canonical reader return `visible: false`
    // (`visibilityReason: 'hidden'`) unambiguously.
    details.style.display = 'none';
    container.appendChild(details);
    stubRect(details, { x: 50, y: 50, width: 200, height: 24 });
    registry.registerElement('details-hidden', details, {
      type: 'generic',
      actions: ['toggle'],
      label: 'Hidden',
    });

    // Fake time, not wall-clock time: the poll sleeps on `setTimeout` and the
    // deadline is read from `performance.now()`; exactly those are faked here
    // (plus `clearTimeout`).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('details-hidden', {
        action: 'toggle',
        waitOptions: { visible: true, timeout: 200 },
      })
    );

    // The wait must actually wait — pre-fix it returned at once because the
    // while-loop body never executed. Post-fix it polls (every 100ms) until
    // the 200ms deadline: still pending 1ms short of it ...
    await vi.advanceTimersByTimeAsync(199);
    expect(run.state, run.why).toBe('pending');
    // ... and settled at 200 ms: the 100 ms sleep ending on the deadline exits
    // the loop, and one final readState() reports the timeout.
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Timeout waiting for conditions/);
    expect(result.waitDurationMs).toBe(200);
  });

  it('accepts an in-process timeout past the wire cap: only the wire doors cap it', async () => {
    const details = document.createElement('details');
    details.appendChild(document.createElement('summary'));
    container.appendChild(details);
    stubRect(details, { x: 50, y: 50, width: 200, height: 24 });
    registry.registerElement('details-long', details, { type: 'generic', actions: ['toggle'] });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('details-long', {
        action: 'toggle',
        waitOptions: { visible: true, timeout: 40000 },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
  });

  it('refuses a malformed waitOptions as UB-VALIDATION-ERROR, without the wire cap', async () => {
    const button = document.createElement('button');
    container.appendChild(button);
    registry.registerElement('validated', button, { type: 'button' });

    const result = await executor.executeAction('validated', {
      action: 'focus',
      waitOptions: { timeout: -1 },
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe('waitOptions.timeout must be at least 0 ms');
    expect(result.failureDetails?.errorCode).toBe('UB-VALIDATION-ERROR');
    expect(result.failureDetails?.context).toEqual({ action: 'focus', field: 'waitOptions' });
  });

  it('acts at once on waitOptions: null, exactly as with no waitOptions', async () => {
    const button = document.createElement('button');
    button.disabled = true;
    container.appendChild(button);
    stubRect(button, { x: 50, y: 50, width: 120, height: 32 });
    registry.registerElement('null-wait', button, { type: 'button' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('null-wait', {
        action: 'click',
        waitOptions: null,
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const withNull = await run.result;
    const without = await executor.executeAction('null-wait', { action: 'click' });
    expect(withNull.success).toBe(false);
    expect(withNull.failureDetails?.errorCode).toBe(without.failureDetails?.errorCode);
    expect(withNull.error).toBe(without.error);
    expect(withNull.waitDurationMs).toBe(without.waitDurationMs);
  });

  it('waitFor with timeout 0 polls once and can be met', async () => {
    const button = document.createElement('button');
    container.appendChild(button);
    stubRect(button, { x: 50, y: 50, width: 120, height: 32 });
    registry.registerElement('wait-once', button, { type: 'button' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(executor.waitFor('wait-once', { visible: true, enabled: true, timeout: 0 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toMatchObject({ met: true, waitedMs: 0 });
  });

  it('acts at once on an unhover of a hidden target: its gate refuses nothing', async () => {
    const button = document.createElement('button');
    button.style.display = 'none';
    container.appendChild(button);
    registry.registerElement('hidden-unhover', button, { type: 'button' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('hidden-unhover', {
        action: 'unhover',
        waitOptions: { visible: true, enabled: true, timeout: 1000 },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.waitDurationMs).toBe(0);
  });

  it('waits on a click-like target with an inline zero size until it gains size, then acts', async () => {
    // The executor's click gate refuses an inline zero size (`no-layout`), so
    // the wait's `visible` must not pass before that gate would.
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Advanced';
    details.appendChild(summary);
    details.style.width = '0px';
    container.appendChild(details);
    stubRect(details, { x: 50, y: 50, width: 200, height: 24 });
    registry.registerElement('details-sized', details, {
      type: 'generic',
      actions: ['toggle'],
      label: 'Advanced',
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    setTimeout(() => {
      details.style.width = '200px';
    }, 100);
    const run = track(
      executor.executeAction('details-sized', {
        action: 'toggle',
        waitOptions: { visible: true, timeout: 1000 },
      })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(run.state, run.why).toBe('pending');
    expect(details.open).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.waitDurationMs).toBe(100);
    expect(details.open).toBe(true);
  });

  // `visible` in an action's wait is the action gate's question (for this
  // click-like `toggle`, `getClickVisibilityReason`) plus occlusion, not the
  // strict `ElementState.visible`: an
  // off-screen target is scrolled into view by the action and an `opacity: 0`
  // control still takes input, so a wait on the strict verdict would run to
  // its timeout on a target the action itself succeeds on (plan
  // `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`, D1).
  it.each([
    [
      'an off-screen',
      (el: HTMLElement) => stubRect(el, { x: 50, y: 5000, width: 200, height: 24 }),
    ],
    [
      'an opacity: 0',
      (el: HTMLElement) => {
        stubRect(el, { x: 50, y: 50, width: 200, height: 24 });
        el.style.opacity = '0';
      },
    ],
  ])('acts at once on %s target waited on with {visible: true}', async (_name, make) => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Advanced';
    details.appendChild(summary);
    container.appendChild(details);
    make(details);
    registry.registerElement('details-target', details, {
      type: 'generic',
      actions: ['toggle'],
      label: 'Advanced',
    });
    // The strict verdict reads it not visible: the wait must not ask that.
    expect(getElementState(details).visible).toBe(false);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('details-target', {
        action: 'toggle',
        waitOptions: { visible: true, timeout: 5000 },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(details.open).toBe(true);
    expect(result.waitDurationMs).toBe(0);
  });

  /** A laid-out button registered as `id`, and the clicks it received. */
  function mountButton(
    id: string,
    options: { disabled?: boolean; onPick?: () => void } = {}
  ): { el: HTMLButtonElement; clicks: () => number; unmount: () => void } {
    const el = document.createElement('button');
    el.disabled = options.disabled ?? false;
    container.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    registry.registerElement(id, el, {
      type: 'button',
      ...(options.onPick
        ? { customActions: { pick: { id: 'pick', label: 'Pick', handler: options.onPick } } }
        : {}),
    });
    let clicks = 0;
    el.addEventListener('click', () => clicks++);
    return {
      el,
      clicks: () => clicks,
      unmount: () => {
        el.remove();
        registry.unregisterElement(id);
      },
    };
  }

  it('follows an element that remounts during the wait and clicks the new node', async () => {
    const before = mountButton('remounts', { disabled: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('remounts', {
        action: 'click',
        waitOptions: { enabled: true, timeout: 1000 },
      })
    );
    before.unmount();
    await vi.advanceTimersByTimeAsync(150);
    expect(run.state, run.why).toBe('pending');
    const after = mountButton('remounts');
    await vi.advanceTimersByTimeAsync(50);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.waitDurationMs).toBe(200);
    expect(after.clicks()).toBe(1);
    expect(before.clicks()).toBe(0);
  });

  it('runs the handler of the registration that remounted, not the unmounted one', async () => {
    const picked: string[] = [];
    const before = mountButton('repick', { disabled: true, onPick: () => picked.push('old') });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('repick', { action: 'pick', waitOptions: { timeout: 1000 } })
    );
    before.unmount();
    mountButton('repick', { onPick: () => picked.push('new') });
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(picked).toEqual(['new']);
  });

  it('times out on an element that unmounts during the wait and never comes back', async () => {
    const before = mountButton('gone', { disabled: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('gone', { action: 'click', waitOptions: { timeout: 300 } })
    );
    before.unmount();
    await vi.advanceTimersByTimeAsync(300);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(result.error).toContain('left the page');
    expect(before.clicks()).toBe(0);
  });

  it('reports an element already gone before the wait as stale, at once', async () => {
    const before = mountButton('stale');
    before.el.remove();
    const result = await executor.executeAction('stale', {
      action: 'click',
      waitOptions: { timeout: 5000 },
    });
    expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
    expect(result.waitDurationMs).toBeUndefined();
  });

  /**
   * `id` between the two halves of a remount: still registered with a node
   * that left the page, beside a new node that carries its `data-testid`.
   */
  function midRemount(id: string, verb: string, options: { reveals?: string[] } = {}) {
    const ran: string[] = [];
    const old = document.createElement('button');
    registry.registerElement(id, old, {
      type: 'button',
      reveals: options.reveals,
      customActions: { [verb]: { id: verb, label: verb, handler: () => ran.push('old') } },
    });
    const el = document.createElement('button');
    el.setAttribute('data-testid', id);
    container.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    el.addEventListener('click', () => ran.push('dom click'));
    return { el, ran };
  }

  describe.each([
    ['without waitOptions', undefined],
    ['with waitOptions', { visible: true, timeout: 1000 }],
  ])('a request that arrives while its element remounts, %s', (_name, waitOptions) => {
    it.each([
      ['a custom verb', 'pick'],
      ['a custom verb that shadows a built-in one', 'click'],
    ])('refuses %s as stale instead of running the unmounted handler', async (_case, verb) => {
      const { el, ran } = midRemount('mid', verb);
      // Disabled, so a wait on it would time out: the refusal comes before one.
      el.disabled = true;
      const result = await executor.executeAction('mid', { action: verb, waitOptions });
      expect(result.success).toBe(false);
      expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
      expect(result.failureDetails?.staleReason).toBe('rerendered');
      expect(result.error).toContain('may be remounting');
      expect(result.waitDurationMs).toBeUndefined();
      expect(ran).toEqual([]);
    });

    it('still runs a built-in verb on the new node', async () => {
      const { ran } = midRemount('mid', 'pick');
      const result = await executor.executeAction('mid', { action: 'click', waitOptions });
      expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
      expect(result.success).toBe(true);
      expect(ran).toEqual(['dom click']);
    });

    it('runs the handler of the registration that owns the new node', async () => {
      for (const oldVerb of ['pick', 'other']) {
        const id = `mid-${oldVerb}`;
        const { el, ran } = midRemount(id, oldVerb);
        registry.registerElement(`${id}-owner`, el, {
          type: 'button',
          customActions: { pick: { id: 'pick', label: 'Pick', handler: () => ran.push('new') } },
        });
        const result = await executor.executeAction(id, { action: 'pick', waitOptions });
        expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
        expect(ran).toEqual(['new']);
      }
    });

    it.each(['pick', 'click'])(
      "refuses the old registration's %s when the new node's owner does not declare it",
      async (verb) => {
        const { el, ran } = midRemount('mid', verb);
        registry.registerElement('mid-owner', el, { type: 'button' });
        const result = await executor.executeAction('mid', { action: verb, waitOptions });
        expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
        expect(ran).toEqual([]);
      }
    );

    it("predicts from the new node's registration, never from the unmounted one", async () => {
      const { el } = midRemount('mid', 'pick', { reveals: ['old-menu'] });
      const request = { action: 'click', verifyEffect: true, waitOptions };
      const unowned = await executor.executeAction('mid', request);
      expect(unowned.success).toBe(true);
      expect(unowned.effectVerification).toBeUndefined();

      registry.registerElement('mid-owner', el, { type: 'button', reveals: ['new-menu'] });
      const owned = await executor.executeAction('mid', request);
      expect(owned.success).toBe(true);
      expect(owned.effectVerification?.predicted.elementsAppear).toEqual([{ id: 'new-menu' }]);

      // Nor does the id need a registration of its own.
      registry.unregisterElement('mid');
      const byTestId = await executor.executeAction('mid', request);
      expect(byTestId.success).toBe(true);
      expect(byTestId.effectVerification?.predicted.elementsAppear).toEqual([{ id: 'new-menu' }]);
    });
  });

  it("does not list the unmounted registration's custom verbs for an unknown one", async () => {
    midRemount('mid', 'pick');
    const result = await executor.executeAction('mid', { action: 'pik' });
    expect(result.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(result.error).toContain('click');
    expect(result.error).not.toContain('pick');
  });

  it.each([
    ['disabled', 'UB-ELEM-DISABLED', (el: HTMLButtonElement) => el.setAttribute('disabled', '')],
    [
      'hidden',
      'UB-ELEM-NOT-VISIBLE',
      (el: HTMLButtonElement) => el.style.setProperty('display', 'none'),
    ],
  ] as const)("reports the new node's state when it is %s", async (_case, code, refuse) => {
    const { el } = midRemount('mid', 'pick');
    refuse(el);
    const result = await executor.executeAction('mid', { action: 'click' });
    expect(result.failureDetails?.errorCode).toBe(code);
    expect(result.elementState).toEqual(getElementState(el));
  });

  it.each([
    ['without a wait', false],
    ['found by a wait', true],
  ])("reports the new node's state when it is covered, %s", async (_case, waits) => {
    const cover = document.createElement('div');
    container.appendChild(cover);
    const realElementFromPoint = document.elementFromPoint;
    try {
      const before = document.createElement('button');
      if (waits) {
        before.setAttribute('data-testid', 'mid');
        before.disabled = true;
        container.appendChild(before);
        stubRect(before, { x: 50, y: 50, width: 120, height: 32 });
      }
      const run = waits
        ? executor.executeAction('mid', { action: 'click', waitOptions: { timeout: 2000 } })
        : undefined;
      before.remove();
      const { el } = midRemount('mid', 'pick');
      // The wait's two readings (state, reachability) sample nine points each
      // and find the node clear; the refusal's own reading finds the cover.
      let clear = waits ? 18 : 0;
      document.elementFromPoint = () => (clear-- > 0 ? el : cover);
      const result = await (run ?? executor.executeAction('mid', { action: 'click' }));
      expect(result.failureDetails?.errorCode).toBe('UB-ELEM-BLOCKED');
      expect(result.elementState).toEqual(getElementState(el));
      expect(result.elementState?.visibilityReason).toBe('occluded');
    } finally {
      document.elementFromPoint = realElementFromPoint;
    }
  });

  it('uses the registration the id names when its node is registered twice', async () => {
    const ran: string[] = [];
    const el = document.createElement('button');
    container.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    for (const id of ['twice-a', 'twice-b']) {
      registry.registerElement(id, el, {
        type: 'button',
        customActions: { pick: { id: 'pick', label: 'Pick', handler: () => ran.push(id) } },
      });
    }
    await executor.executeAction('twice-a', { action: 'pick' });
    await executor.executeAction('twice-b', { action: 'pick' });
    expect(ran).toEqual(['twice-a', 'twice-b']);
  });

  it('runs a verb of the registration that owns a node only the target registry finds', async () => {
    const { el, ran } = midRemount('mid', 'other');
    el.removeAttribute('data-testid');
    el.id = 'by-selector';
    registry.registerElement('mid-owner', el, {
      type: 'button',
      customActions: { pick: { id: 'pick', label: 'Pick', handler: () => ran.push('new') } },
    });
    const ctr = new CentralTargetRegistry();
    ctr.register(createCtrEntry('mid', [{ strategy: 'css', value: '#by-selector' }]));
    setGlobalCtr(ctr);
    try {
      const result = await executor.executeAction('mid', { action: 'pick' });
      expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
      expect(ran).toEqual(['new']);
    } finally {
      resetGlobalCtr();
    }
  });

  it('refuses a verb as stale when the wait ends while the element remounts', async () => {
    const first = document.createElement('button');
    first.setAttribute('data-testid', 'mid-late');
    first.disabled = true;
    container.appendChild(first);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('mid-late', { action: 'click', waitOptions: { timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('pending');
    first.remove();
    const { ran } = midRemount('mid-late', 'click');
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
    expect(result.waitDurationMs).toBe(100);
    expect(ran).toEqual([]);
  });

  it('never runs a custom unhover whose node leaves the page during the wait', async () => {
    const picked: string[] = [];
    const el = document.createElement('input');
    el.type = 'checkbox';
    container.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    registry.registerElement('leaving', el, {
      type: 'checkbox',
      customActions: {
        unhover: { id: 'unhover', label: 'Unhover', handler: () => picked.push('old') },
      },
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.executeAction('leaving', {
        action: 'unhover',
        waitOptions: { state: { checked: true }, timeout: 1000 },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('pending');
    // The awaited check arrives only once the node has left the page.
    el.remove();
    el.checked = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(picked).toEqual([]);
  });

  it('refuses a custom unhover at dispatch when its node has left the page', async () => {
    const handler = vi.fn();
    const el = document.createElement('button');
    registry.registerElement('gone', el, {
      type: 'button',
      customActions: { unhover: { id: 'unhover', label: 'Unhover', handler } },
    });
    await expect(
      performAction(executor['ctx'], el, 'unhover', undefined, undefined, {}, () => {})
    ).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it('waits for the remounted node to be registered, whatever its data-testid', async () => {
    // A hook registers after the node is in the page, so for a while the new
    // node answers an identifier lookup with nobody's handlers behind it.
    for (const unregisters of [false, true]) {
      const picked: string[] = [];
      const id = `late-${unregisters}`;
      const before = mountButton(id, { disabled: true, onPick: () => picked.push('old') });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const run = track(
        executor.executeAction(id, { action: 'pick', waitOptions: { timeout: 1000 } })
      );
      before.el.remove();
      if (unregisters) registry.unregisterElement(id);
      const el = document.createElement('button');
      el.setAttribute('data-testid', id);
      container.appendChild(el);
      stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
      await vi.advanceTimersByTimeAsync(200);
      expect(run.state, run.why).toBe('pending');
      expect(picked).toEqual([]);

      registry.registerElement(id, el, {
        type: 'button',
        customActions: { pick: { id: 'pick', label: 'Pick', handler: () => picked.push('new') } },
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(run.state, run.why).toBe('fulfilled');
      expect((await run.result).success).toBe(true);
      expect(picked).toEqual(['new']);
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });

  it('never moves to another element that shares the data-testid', async () => {
    const before = mountButton('shared', { disabled: true });
    before.el.setAttribute('data-testid', 'shared');
    const sibling = mountButton('shared-2');
    sibling.el.setAttribute('data-testid', 'shared');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const gone = track(
      executor.waitFor('shared', {
        visible: false,
        enabled: false,
        state: { visible: false },
        timeout: 300,
      })
    );
    const click = track(
      executor.executeAction('shared', { action: 'click', waitOptions: { timeout: 300 } })
    );
    before.unmount();
    before.el.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    await vi.advanceTimersByTimeAsync(300);
    expect(gone.state, gone.why).toBe('fulfilled');
    expect((await gone.result).met).toBe(true);
    expect(click.state, click.why).toBe('fulfilled');
    expect((await click.result).failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(sibling.clicks()).toBe(0);
  });

  it('reports the resolution of the node it acted on, and re-finds an unregistered one', async () => {
    const mount = (disabled: boolean) => {
      const el = document.createElement('button');
      el.setAttribute('data-testid', 'unregistered');
      el.disabled = disabled;
      container.appendChild(el);
      stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
      return el;
    };
    const before = mount(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const wait = track(executor.waitFor('unregistered', { enabled: true, timeout: 1000 }));
    const run = track(
      executor.executeAction('unregistered', { action: 'focus', waitOptions: { timeout: 1000 } })
    );
    before.remove();
    const after = mount(false);
    // Registered by the time the wait reads it: now the registry answers.
    registry.registerElement('unregistered', after, { type: 'button' });
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.state, wait.why).toBe('fulfilled');
    expect(run.state, run.why).toBe('fulfilled');
    expect((await wait.result).met).toBe(true);
    const moved = await run.result;
    expect(moved.error, `unexpected error: ${moved.error}`).toBeUndefined();
    const direct = await executor.executeAction('unregistered', { action: 'focus' });
    expect(moved.elementResolution).toEqual(direct.elementResolution);
    expect(document.activeElement).toBe(after);
  });

  it('waitFor looks an unregistered element up again on every poll', async () => {
    const mount = (disabled: boolean) => {
      const el = document.createElement('button');
      el.setAttribute('data-testid', 'by-testid');
      el.disabled = disabled;
      container.appendChild(el);
      stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
      return el;
    };
    const before = mount(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(executor.waitFor('by-testid', { enabled: true, timeout: 1000 }));
    before.remove();
    mount(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    expect((await run.result).met).toBe(true);
  });

  it('keeps to its DOM node when a geometry entity takes the id over', async () => {
    const before = mountButton('entity', { disabled: true });
    const canvas = document.createElement('canvas');
    container.appendChild(canvas);
    stubRect(canvas, { x: 0, y: 0, width: 400, height: 300 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const wait = track(executor.waitFor('entity', { enabled: true, timeout: 1000 }));
    const run = track(
      executor.executeAction('entity', { action: 'focus', waitOptions: { timeout: 1000 } })
    );
    registry.unregisterElement('entity');
    registry.registerElement('entity', canvas, {
      geometry: () => ({ rect: new DOMRect(0, 0, 10, 10), inViewport: true, visible: true }),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.state, wait.why).toBe('pending');
    expect(run.state, run.why).toBe('pending');

    before.el.disabled = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.state, wait.why).toBe('fulfilled');
    expect(run.state, run.why).toBe('fulfilled');
    expect((await wait.result).met).toBe(true);
    expect((await run.result).success).toBe(true);
    expect(document.activeElement).toBe(before.el);
    // Nor is the DOM node's focus written onto the entity.
    expect(registry.getElement('entity')?.getState().focused).not.toBe(true);
  });

  it('waitFor follows an element that remounts under its id', async () => {
    const before = mountButton('wait-remount', { disabled: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(executor.waitFor('wait-remount', { enabled: true, timeout: 1000 }));
    before.unmount();
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('pending');
    mountButton('wait-remount');
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toMatchObject({ met: true, waitedMs: 200 });
  });

  it('waitFor still reads an element that left the page as not visible', async () => {
    const before = mountButton('wait-leaves');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      executor.waitFor('wait-leaves', { visible: false, state: { visible: false }, timeout: 1000 })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('pending');
    before.el.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    before.unmount();
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    expect((await run.result).met).toBe(true);
  });

  it.each([
    ['timeout: Infinity', { timeout: Infinity }, 'waitOptions.timeout'],
    ['timeout: NaN', { timeout: NaN }, 'waitOptions.timeout'],
    ['a negative timeout', { timeout: -1 }, 'waitOptions.timeout'],
    ['interval: 0', { interval: 0 }, 'waitOptions.interval'],
  ])('waitFor refuses %s at once instead of waiting a default', async (_name, options, field) => {
    mountButton('wait-malformed', { disabled: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(executor.waitFor('wait-malformed', options));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toEqual({
      met: false,
      waitedMs: 0,
      error: expect.stringContaining(field),
    });
  });
});

// ---------------------------------------------------------------------------
// Value-mutation lifecycle — `type` / `setValue` / `clear` now route through
// the shared `applyValueMutation` helper, so every one of them must emit
// focus BEFORE input (so focus-gated inputs react) and, by default, NO
// trailing blur (the element stays focused). Pre-fix these paths set the
// value without ever focusing, so a focus-gated dropdown never opened.
// ---------------------------------------------------------------------------

describe('DefaultActionExecutor - value mutation focus lifecycle', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  function registerInput(
    id: string,
    initial = '',
    el: HTMLInputElement | HTMLTextAreaElement = document.createElement('input')
  ): { el: HTMLInputElement | HTMLTextAreaElement; events: string[] } {
    el.value = initial;
    container.appendChild(el);
    registry.registerElement(id, el, { type: 'input', label: id });
    const events: string[] = [];
    for (const t of ['focus', 'input', 'change', 'blur']) {
      el.addEventListener(t, () => events.push(t));
    }
    return { el, events };
  }

  it('`type` dispatches focus before input with no trailing blur', async () => {
    const { el, events } = registerInput('type-input');

    const result = await executor.executeAction('type-input', {
      action: 'type',
      params: { text: 'hello' },
    });

    expect(result.success).toBe(true);
    expect(el.value).toBe('hello');
    expect(events).toContain('focus');
    expect(events).toContain('input');
    expect(events.indexOf('focus')).toBeLessThan(events.indexOf('input'));
    expect(events).not.toContain('blur');
  });

  it('`setValue` dispatches focus before input with no trailing blur', async () => {
    const { el, events } = registerInput('setvalue-input', 'old');

    const result = await executor.executeAction('setvalue-input', {
      action: 'setValue',
      params: { value: 'fresh' },
    });

    expect(result.success).toBe(true);
    expect(el.value).toBe('fresh');
    expect(events.indexOf('focus')).toBeLessThan(events.indexOf('input'));
    expect(events).not.toContain('blur');
  });

  it('`clear` dispatches focus before input with no trailing blur', async () => {
    const { el, events } = registerInput('clear-input', 'remove me');

    const result = await executor.executeAction('clear-input', { action: 'clear' });

    expect(result.success).toBe(true);
    expect(el.value).toBe('');
    expect(events.indexOf('focus')).toBeLessThan(events.indexOf('input'));
    expect(events).not.toContain('blur');
  });

  it('`type` into a <textarea> also focuses before input', async () => {
    const { el, events } = registerInput('type-textarea', '', document.createElement('textarea'));

    const result = await executor.executeAction('type-textarea', {
      action: 'type',
      params: { text: 'area' },
    });

    expect(result.success).toBe(true);
    expect(el.value).toBe('area');
    expect(events.indexOf('focus')).toBeLessThan(events.indexOf('input'));
    expect(events).not.toContain('blur');
  });
});
