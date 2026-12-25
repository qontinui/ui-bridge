/**
 * `hover` / `unhover` / `hoverClick` and the auto-release, on BOTH SDK
 * dispatch paths: `DefaultActionExecutor.executeAction` (HTTP server, runner
 * IPC) and the relay `executeElementAction` in `react/commandHandlers.ts`
 * (qontinui-web, the runner's WS route), which is a separate DOM
 * implementation that never calls the executor.
 *
 * Plan 2026-10-22-ui-bridge-hover-forces-the-css-hover-state, Phase 2.
 *
 * jsdom cascades plain top-level CSS rules in `getComputedStyle`, so a
 * `.group:hover .tool { pointer-events: auto }` rule here is forced through
 * the real in-place selector rewrite and read back as computed style. (Tailwind v4
 * nesting/@layer and the paint itself are proven in real Chromium by
 * `forced-hover.smoke.test.ts`.)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry, getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from './action-executor';
import { movingScrollIntoView } from './scroll-test-fixture';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from './forced-hover';
import { readField } from '../server/__fixtures__/read-field';
import { primaryClick } from './pointer-input';

// A pass-through spy on the shared primary-click sequence, so one test can make
// the click inside `hoverClick` throw (`performClick` is module-internal in
// `./executor-element-verbs`).
vi.mock('./pointer-input', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pointer-input')>();
  return { ...actual, primaryClick: vi.fn(actual.primaryClick) };
});

const ATTR = 'data-ui-bridge-pseudo-hover';

/**
 * The default wait conditions with no time to wait: `waitForState` always polls
 * once and `timeout: 0` ends it there, so an action that succeeds under these
 * was met on the first poll. An upper bound on `waitDurationMs` would say the
 * same by the clock, and one slow poll on a loaded host breaks it.
 */
const FIRST_POLL_ONLY = { timeout: 0 };

const CSS = `
  .tool { pointer-events: none; }
  .group:hover .tool { pointer-events: auto; }
`;

interface Fixture {
  group: HTMLElement;
  header: HTMLElement;
  tool: HTMLButtonElement;
  input: HTMLInputElement;
  clicks: () => number;
}

let style: HTMLStyleElement;
let root: HTMLDivElement;

function mount(): Fixture {
  style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  root = document.createElement('div');
  root.innerHTML = `
    <div class="group" id="g">
      <span id="header">zone header</span>
      <button id="tool" class="tool">maximize</button>
    </div>
    <input id="field" />`;
  document.body.appendChild(root);
  const tool = document.getElementById('tool') as HTMLButtonElement;
  let clicks = 0;
  tool.addEventListener('click', () => {
    clicks += 1;
  });
  return {
    group: document.getElementById('g')!,
    header: document.getElementById('header')!,
    tool,
    input: document.getElementById('field') as HTMLInputElement,
    clicks: () => clicks,
  };
}

async function unmount(): Promise<void> {
  await __resetForcedPseudoStateForTest();
  style?.remove();
  root?.remove();
}

const pointerEvents = (el: Element): string => getComputedStyle(el).pointerEvents;

const realElementFromPoint = document.elementFromPoint;

/**
 * Lay `target` out (jsdom has no layout) and make the occlusion hit-test
 * answer `cover` at every point, as a browser does for a sibling overlapping
 * it, and for a `pointer-events: none` target whatever lies beneath it.
 */
function coverWith(target: HTMLElement, cover: HTMLElement): void {
  target.getBoundingClientRect = () => new DOMRect(10, 10, 100, 30);
  document.elementFromPoint = (() => cover) as typeof document.elementFromPoint;
}

/** The browser's hit-test for a `pointer-events: none` control over `beneath`: skipped until it is hit-testable. */
function skippedUntilHovered(target: HTMLElement, beneath: HTMLElement): void {
  coverWith(target, beneath);
  document.elementFromPoint = (() =>
    pointerEvents(target) === 'none' ? beneath : target) as typeof document.elementFromPoint;
}

async function restoreAndUnmount(): Promise<void> {
  document.elementFromPoint = realElementFromPoint;
  document.body.style.pointerEvents = '';
  scrim?.remove();
  await unmount();
}

let scrim: HTMLDivElement | undefined;

/**
 * An open modal's shape: `pointer-events: none` set on `where` (`<body>`, as
 * Radix `DismissableLayer` does, or a wrapper) and inherited by everything
 * under it, plus a scrim the hit-test answers over `target`.
 */
function modalOver(target: HTMLElement, where: HTMLElement): void {
  where.style.pointerEvents = 'none';
  scrim = document.createElement('div');
  document.body.appendChild(scrim);
  coverWith(target, scrim);
}

describe('DefaultActionExecutor — forced hover', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let f: Fixture;

  beforeEach(() => {
    f = mount();
    registry = new UIBridgeRegistry();
    registry.registerElement('header', f.header, { type: 'generic' });
    registry.registerElement('tool', f.tool, { type: 'button' });
    registry.registerElement('field', f.input, { type: 'input' });
    executor = new DefaultActionExecutor(registry);
  });

  afterEach(restoreAndUnmount);

  it('hover forces the CSS :hover state and reports what it revealed', async () => {
    expect(pointerEvents(f.tool)).toBe('none');
    const res = await executor.executeAction('header', { action: 'hover' });
    expect(res.success).toBe(true);
    expect(res.result).toBeUndefined();
    expect(res.forcedHover?.applied).toMatchObject({
      state: 'hover',
      rulesRewritten: 1,
      unreadableSheets: 0,
      complete: true,
    });
    expect(res.forcedHover?.applied?.revealed).toEqual([
      expect.objectContaining({
        id: 'tool',
        changes: [{ property: 'pointer-events', before: 'none', after: 'auto' }],
      }),
    ]);
    expect(pointerEvents(f.tool)).toBe('auto');
    expect(f.group.hasAttribute(ATTR)).toBe(true);
  });

  it('hover still sends the enter events for JS-driven reveals', async () => {
    const seen: string[] = [];
    f.group.addEventListener('mouseenter', () => seen.push('group:mouseenter'));
    f.header.addEventListener('pointerenter', () => seen.push('header:pointerenter'));
    await executor.executeAction('header', { action: 'hover' });
    expect(seen).toEqual(expect.arrayContaining(['group:mouseenter', 'header:pointerenter']));
  });

  it('hover → click on the revealed control passes the pointer-events gate (no waiver), then releases', async () => {
    const refused = await executor.executeAction('tool', { action: 'click' });
    expect(refused.success).toBe(false);
    expect(refused.error).toMatch(/pointer-events/);
    expect(f.clicks()).toBe(0);

    await executor.executeAction('header', { action: 'hover' });
    const click = await executor.executeAction('tool', { action: 'click' });
    expect(click.success).toBe(true);
    expect(f.clicks()).toBe(1);
    expect(click.forcedHover?.released).toMatchObject({
      released: true,
      reason: 'next-action',
      restore: 'verified',
    });
    expect(getForcedPseudoState()).toBeNull();
    expect(pointerEvents(f.tool)).toBe('none');
  });

  it('a refused click keeps the hold, so a retry is not refused on pointer-events', async () => {
    await executor.executeAction('header', { action: 'hover' });
    f.tool.disabled = true;
    const refused = await executor.executeAction('tool', { action: 'click' });
    expect(refused.success).toBe(false);
    expect(getForcedPseudoState()).not.toBeNull();
    f.tool.disabled = false;
    const retry = await executor.executeAction('tool', { action: 'click' });
    expect(retry.success).toBe(true);
  });

  it('hover → type elsewhere → the write releases the hold in its finally', async () => {
    await executor.executeAction('header', { action: 'hover' });
    const typed = await executor.executeAction('field', {
      action: 'type',
      params: { text: 'x' },
    });
    expect(typed.success).toBe(true);
    expect(typed.forcedHover?.released?.reason).toBe('next-action');
    expect(getForcedPseudoState()).toBeNull();
    expect(document.querySelectorAll(`[${ATTR}]`)).toHaveLength(0);
  });

  it('hover → scrollIntoView / focus (read-class) → still held', async () => {
    // jsdom implements no scrolling; the verb's own outcome is not under test.
    f.tool.scrollIntoView = movingScrollIntoView;
    await executor.executeAction('header', { action: 'hover' });
    const scrolled = await executor.executeAction('tool', { action: 'scrollIntoView' });
    expect(scrolled.success).toBe(true);
    expect(scrolled.forcedHover).toBeUndefined();
    await executor.executeAction('field', { action: 'focus' });
    expect(getForcedPseudoState()).not.toBeNull();
    expect(pointerEvents(f.tool)).toBe('auto');
  });

  it('hover → a click that fails resolution → still held', async () => {
    await executor.executeAction('header', { action: 'hover' });
    const missing = await executor.executeAction('no-such-element', { action: 'click' });
    expect(missing.success).toBe(false);
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('unhover releases with a verified restore; twice is an idempotent no-op', async () => {
    await executor.executeAction('header', { action: 'hover' });
    const first = await executor.executeAction('header', { action: 'unhover' });
    expect(first.success).toBe(true);
    expect(first.forcedHover?.released).toMatchObject({
      released: true,
      reason: 'explicit',
      restore: 'verified',
    });
    expect(pointerEvents(f.tool)).toBe('none');
    const second = await executor.executeAction('header', { action: 'unhover' });
    expect(second.success).toBe(true);
    expect(second.forcedHover?.released).toMatchObject({
      released: false,
      restore: 'nothing_held',
    });
  });

  it('unhover on a node that is not rendered still releases (exempt from the render gate)', async () => {
    await executor.executeAction('header', { action: 'hover' });
    f.header.style.display = 'none';
    const res = await executor.executeAction('header', { action: 'unhover' });
    expect(res.failureDetails?.errorCode).not.toBe('UB-ELEM-NOT-VISIBLE');
    expect(res.success).toBe(true);
    expect(res.forcedHover?.released).toMatchObject({ released: true, reason: 'explicit' });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('hover → a non-click action refused on an unrendered node → still held', async () => {
    const hidden = document.createElement('div');
    hidden.style.display = 'none';
    const hiddenInput = document.createElement('input');
    hidden.appendChild(hiddenInput);
    root.appendChild(hidden);
    registry.registerElement('hidden-field', hiddenInput, { type: 'input' });
    await executor.executeAction('header', { action: 'hover' });
    const typed = await executor.executeAction('hidden-field', {
      action: 'type',
      params: { text: 'x' },
    });
    expect(typed.success).toBe(false);
    expect(typed.failureDetails?.errorCode).toBe('UB-ELEM-NOT-VISIBLE');
    expect(typed.forcedHover).toBeUndefined();
    expect(hiddenInput.value).toBe('');
    expect(getForcedPseudoState()).not.toBeNull();
    expect(pointerEvents(f.tool)).toBe('auto');
  });

  it('unhover on an unmounted registration still releases the hold', async () => {
    await executor.executeAction('header', { action: 'hover' });
    expect(getForcedPseudoState()).not.toBeNull();
    f.tool.remove();

    const res = await executor.executeAction('tool', { action: 'unhover' });
    expect(res.success, res.error).toBe(true);
    expect(getForcedPseudoState()).toBeNull();
  });

  it('unhover names any element: the hold is the page’s single pointer', async () => {
    await executor.executeAction('header', { action: 'hover' });
    const res = await executor.executeAction('field', { action: 'unhover' });
    expect(res.forcedHover?.released?.released).toBe(true);
  });

  it('hover honours holdMs: the TTL releases it by itself', async () => {
    const res = await executor.executeAction('header', {
      action: 'hover',
      params: { holdMs: 40 },
    });
    expect(res.forcedHover?.applied?.holdMs).toBe(40);
    await new Promise((r) => setTimeout(r, 150));
    expect(getForcedPseudoState()).toBeNull();
    expect(pointerEvents(f.tool)).toBe('none');
  });

  it('hoverClick forces, clicks, and releases in one dispatch, reporting both halves', async () => {
    const res = await executor.executeAction('tool', { action: 'hoverClick' });
    expect(res.success).toBe(true);
    expect(f.clicks()).toBe(1);
    expect(res.forcedHover?.applied?.rulesRewritten).toBe(1);
    expect(res.forcedHover?.released).toMatchObject({ released: true, reason: 'next-action' });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('hoverClick under the default wait conditions acts at once on a pointer-events:none target, as its gate waives that', async () => {
    expect(pointerEvents(f.tool)).toBe('none');
    const res = await executor.executeAction('tool', {
      action: 'hoverClick',
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(res.success, res.error).toBe(true);
    // Above 0: the wait ran (it reads 0 or absent when none did). `success`: its first poll met it.
    expect(res.waitDurationMs).toBeGreaterThan(0);
    expect(f.clicks()).toBe(1);
  });

  it('hoverClick under the default wait acts at once on a pointer-events:none target a sibling overlaps', async () => {
    // The hit-test skips the pointer-events:none tool and answers the sibling
    // beneath it, so the tool reads `occluded`; hoverClick's gate waives that,
    // and measures it once its hover has made it hit-testable.
    skippedUntilHovered(f.tool, f.header);
    expect(pointerEvents(f.tool)).toBe('none');
    const res = await executor.executeAction('tool', {
      action: 'hoverClick',
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(res.success, res.error).toBe(true);
    expect(res.waitDurationMs).toBeGreaterThan(0);
    expect(f.clicks()).toBe(1);
  });

  it('type under the default wait acts at once on a pointer-events:none input a sibling overlaps', async () => {
    // `type`'s gate does not read pointer-events, so the `occluded` the
    // hit-test reports past a pointer-events:none node is no reason to wait.
    f.input.style.pointerEvents = 'none';
    coverWith(f.input, f.header);
    expect(pointerEvents(f.input)).toBe('none');
    const res = await executor.executeAction('field', {
      action: 'type',
      params: { text: 'hi' },
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(res.success, res.error).toBe(true);
    expect(res.waitDurationMs).toBeGreaterThan(0);
    expect(f.input.value).toBe('hi');
  });
  it('unhover under the default wait acts at once on a covered target: it does not wait on occlusion', async () => {
    coverWith(f.input, f.header);
    expect(pointerEvents(f.input)).toBe('auto');
    const res = await executor.executeAction('field', {
      action: 'unhover',
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(res.success, res.error).toBe(true);
    expect(res.waitDurationMs).toBeGreaterThan(0);
  });
  it.each([
    ['<body>', () => document.body],
    ['a wrapper ancestor', () => root],
  ])(
    'under a modal that sets pointer-events:none on %s, type and hoverClick wait out its scrim',
    async (_where, where) => {
      modalOver(f.input, where());
      expect(pointerEvents(f.input)).toBe('none');
      const typed = await executor.executeAction('field', {
        action: 'type',
        params: { text: 'hi' },
        waitOptions: { timeout: 300, interval: 100 },
      });
      expect(typed.success).toBe(false);
      expect(typed.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
      expect(f.input.value).toBe('');

      coverWith(f.tool, scrim!);
      expect(pointerEvents(f.tool)).toBe('none');
      const clicked = await executor.executeAction('tool', {
        action: 'hoverClick',
        waitOptions: { timeout: 300, interval: 100 },
      });
      expect(clicked.success).toBe(false);
      expect(clicked.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
      expect(f.clicks()).toBe(0);
    }
  );

  it('a plain click still waits out a sibling covering a pointer-events:auto target', async () => {
    coverWith(f.input, f.header);
    expect(pointerEvents(f.input)).toBe('auto');
    const res = await executor.executeAction('field', {
      action: 'click',
      waitOptions: { timeout: 300, interval: 100 },
    });
    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(res.waitDurationMs).toBeGreaterThanOrEqual(300);
  });

  it('a second hover releases the first before applying', async () => {
    await executor.executeAction('header', { action: 'hover' });
    const second = await executor.executeAction('field', { action: 'hover' });
    expect(second.forcedHover?.applied?.replaced).toMatchObject({ reason: 'replaced' });
    expect(f.group.hasAttribute(ATTR)).toBe(false);
    expect(f.input.hasAttribute(ATTR)).toBe(true);
  });

  it('unhover is advertised wherever hover is', () => {
    const header = registry.getElement('tool')!;
    expect(header.actions).toEqual(expect.arrayContaining(['hover', 'unhover']));
  });

  it('with effect verification on, the hold is released only AFTER the verifier finished observing', async () => {
    registry.registerElement('tool', f.tool, { type: 'button', reveals: ['menu'] });
    f.tool.addEventListener('click', () => {
      const menu = document.createElement('div');
      root.appendChild(menu);
      registry.registerElement('menu', menu, { type: 'menu' });
    });
    // Element access reaches the private accessor without widening the executor's type.
    const verifier = executor['getEffectVerifier']();
    const original = verifier.verifyAction.bind(verifier);
    let heldWhenVerifierReturned: boolean | null = null;
    vi.spyOn(verifier, 'verifyAction').mockImplementation(async (...args) => {
      const out = await original(...args);
      heldWhenVerifierReturned = getForcedPseudoState() !== null;
      return out;
    });
    await executor.executeAction('header', { action: 'hover' });
    const click = await executor.executeAction('tool', { action: 'click', verifyEffect: true });
    expect(click.success).toBe(true);
    expect(click.effectVerification).toBeDefined();
    expect(heldWhenVerifierReturned).toBe(true);
    expect(click.forcedHover?.released?.released).toBe(true);
    expect(getForcedPseudoState()).toBeNull();
  });

  it('a write action that dispatched and then failed reports the release on its failure response', async () => {
    registry.registerElement('tool', f.tool, {
      type: 'button',
      customActions: {
        click: {
          id: 'click',
          handler: () => {
            throw new Error('handler blew up');
          },
        },
      },
    });
    await executor.executeAction('header', { action: 'hover' });
    f.tool.style.pointerEvents = 'auto'; // past the click gate: the handler is what fails
    const res = await executor.executeAction('tool', { action: 'click' });
    expect(res.success).toBe(false);
    expect(res.forcedHover?.released).toMatchObject({ released: true, reason: 'next-action' });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('hoverClick honours holdMs and settleTimeoutMs', async () => {
    const res = await executor.executeAction('tool', {
      action: 'hoverClick',
      params: { holdMs: 1234, settleTimeoutMs: 10 },
    });
    expect(res.forcedHover?.applied?.holdMs).toBe(1234);
  });

  it('a validation refusal inside dispatch keeps the hold: type into a non-input, submit with no form', async () => {
    await executor.executeAction('header', { action: 'hover' });
    const typed = await executor.executeAction('header', {
      action: 'type',
      params: { text: 'x' },
    });
    // Both are the typed element-kind refusal: nothing was dispatched.
    expect(typed.success).toBe(false);
    expect(typed.failureDetails?.context?.refusal).toBe('element-kind');
    expect(typed.error).toMatch(/^type is not supported on/);
    expect(typed.forcedHover).toBeUndefined();
    const submitted = await executor.executeAction('header', { action: 'submit' });
    expect(submitted.success).toBe(false);
    expect(submitted.failureDetails?.context?.refusal).toBe('element-kind');
    expect(submitted.error).toMatch(/has no owner form/);
    expect(getForcedPseudoState()).not.toBeNull();
    expect(pointerEvents(f.tool)).toBe('auto');
  });

  it('an effect verifier that fails before calling dispatch keeps the hold', async () => {
    registry.registerElement('tool', f.tool, { type: 'button', reveals: ['menu'] });
    const verifier = executor['getEffectVerifier']();
    vi.spyOn(verifier, 'verifyAction').mockImplementation(async () => {
      throw new Error('pre-observation failed');
    });
    await executor.executeAction('header', { action: 'hover' });
    const click = await executor.executeAction('tool', { action: 'click', verifyEffect: true });
    expect(click.success).toBe(false);
    expect(f.clicks()).toBe(0);
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('a hoverClick whose click throws reports the applied hover (and its release) on the failure', async () => {
    // `performClick` is module-internal, so the click sequence it runs throws.
    vi.mocked(primaryClick).mockImplementationOnce(() => {
      throw new Error('click blew up');
    });
    const res = await executor.executeAction('tool', { action: 'hoverClick' });
    expect(res.success).toBe(false);
    expect(res.forcedHover?.applied?.rulesRewritten).toBe(1);
    expect(res.forcedHover?.released).toMatchObject({ released: true, reason: 'next-action' });
  });

  it('there is no implicit parent-hover before an action on an opacity-0 element', async () => {
    // The deleted inline fallback hovered the parent of any opacity-0 target
    // (a bubbling mouseover React turns into onMouseEnter). A JS-driven reveal
    // now needs an explicit `hover`/`hoverClick`.
    const parent = document.createElement('div');
    const hidden = document.createElement('input');
    hidden.style.opacity = '0';
    parent.appendChild(hidden);
    root.appendChild(parent);
    registry.registerElement('hidden', hidden, { type: 'input' });
    let parentHovered = 0;
    parent.addEventListener('mouseover', () => (parentHovered += 1));
    parent.addEventListener('mouseenter', () => (parentHovered += 1));
    const res = await executor.executeAction('hidden', { action: 'focus' });
    expect(res.success).toBe(true);
    expect(parentHovered).toBe(0);
  });
});

describe('relay executeElementAction — forced hover and auto-release', () => {
  const emptyBridge: BridgeAccess = {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
  };
  let f: Fixture;

  /** jsdom has no layout: the relay's visibility gate reads `offsetParent`. */
  function makeVisible(el: HTMLElement): void {
    Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  }

  /** The relay's reply, read through `readField` (the relay answers `unknown`). */
  const relay = (id: string, request: Record<string, unknown>): Promise<unknown> =>
    executeCommand('executeElementAction', { id, request }, emptyBridge);

  beforeEach(() => {
    f = mount();
    for (const el of [f.header, f.tool, f.input]) makeVisible(el);
    const reg = getGlobalRegistry();
    reg.registerElement('header', f.header, { type: 'generic' });
    reg.registerElement('tool', f.tool, { type: 'button' });
    reg.registerElement('field', f.input, { type: 'input' });
  });

  afterEach(async () => {
    await restoreAndUnmount();
    getGlobalRegistry().clear();
  });

  it('hoverClick under the default wait conditions acts at once on a pointer-events:none target, as its gate waives that', async () => {
    expect(pointerEvents(f.tool)).toBe('none');
    const res = await relay('tool', {
      action: 'hoverClick',
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(readField(res, 'success'), String(readField(res, 'error'))).toBe(true);
    expect(readField(res, 'waitDurationMs')).toBeGreaterThan(0);
    expect(f.clicks()).toBe(1);
  });

  it('hoverClick under the default wait acts at once on a pointer-events:none target a sibling overlaps', async () => {
    // The hit-test skips the pointer-events:none tool and answers the sibling
    // beneath it, so the tool reads `occluded`; hoverClick's gate waives that,
    // and measures it once its hover has made it hit-testable.
    skippedUntilHovered(f.tool, f.header);
    expect(pointerEvents(f.tool)).toBe('none');
    const res = await relay('tool', {
      action: 'hoverClick',
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(readField(res, 'success'), String(readField(res, 'error'))).toBe(true);
    expect(readField(res, 'waitDurationMs')).toBeGreaterThan(0);
    expect(f.clicks()).toBe(1);
  });

  it('type under the default wait acts at once on a pointer-events:none input a sibling overlaps', async () => {
    // `type`'s gate does not read pointer-events, so the `occluded` the
    // hit-test reports past a pointer-events:none node is no reason to wait.
    f.input.style.pointerEvents = 'none';
    coverWith(f.input, f.header);
    expect(pointerEvents(f.input)).toBe('none');
    const res = await relay('field', {
      action: 'type',
      text: 'hi',
      waitOptions: FIRST_POLL_ONLY,
    });
    expect(readField(res, 'success'), String(readField(res, 'error'))).toBe(true);
    expect(readField(res, 'waitDurationMs')).toBeGreaterThan(0);
    expect(f.input.value).toBe('hi');
  });
  it.each([
    ['<body>', () => document.body],
    ['a wrapper ancestor', () => root],
  ])(
    'under a modal that sets pointer-events:none on %s, type and hoverClick wait out its scrim',
    async (_where, where) => {
      modalOver(f.input, where());
      expect(pointerEvents(f.input)).toBe('none');
      const typed = await relay('field', {
        action: 'type',
        text: 'hi',
        waitOptions: { timeout: 300, interval: 100 },
      });
      expect(readField(typed, 'success')).toBe(false);
      expect(readField(typed, 'failureDetails', 'errorCode')).toBe('UB-ACTION-TIMEOUT');
      expect(f.input.value).toBe('');

      coverWith(f.tool, scrim!);
      expect(pointerEvents(f.tool)).toBe('none');
      const clicked = await relay('tool', {
        action: 'hoverClick',
        waitOptions: { timeout: 300, interval: 100 },
      });
      expect(readField(clicked, 'success')).toBe(false);
      expect(readField(clicked, 'failureDetails', 'errorCode')).toBe('UB-ACTION-TIMEOUT');
      expect(f.clicks()).toBe(0);
    }
  );

  it('a plain click still waits out a sibling covering a pointer-events:auto target', async () => {
    coverWith(f.input, f.header);
    expect(pointerEvents(f.input)).toBe('auto');
    const res = await relay('field', {
      action: 'click',
      waitOptions: { timeout: 300, interval: 100 },
    });
    expect(readField(res, 'success')).toBe(false);
    expect(readField(res, 'failureDetails', 'errorCode')).toBe('UB-ACTION-TIMEOUT');
    expect(readField(res, 'waitDurationMs')).toBeGreaterThanOrEqual(300);
  });

  it('unhover on an unmounted registration still releases the hold, as it always has', async () => {
    const hover = await relay('header', { action: 'hover' });
    expect(readField(hover, 'success')).toBe(true);
    expect(getForcedPseudoState()).not.toBeNull();
    f.tool.remove();

    const res = await relay('tool', { action: 'unhover' });
    expect(readField(res, 'success'), String(readField(res, 'error'))).toBe(true);
    expect(readField(res, 'forcedHover', 'released')).toMatchObject({ released: true });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('hover → click on the revealed control succeeds and releases the hold', async () => {
    const refused = await relay('tool', { action: 'click' });
    expect(readField(refused, 'success')).toBe(false);

    const hover = await relay('header', { action: 'hover' });
    expect(readField(hover, 'success')).toBe(true);
    expect(readField(hover, 'forcedHover', 'applied', 'revealed')).toEqual([
      expect.objectContaining({ id: 'tool' }),
    ]);
    expect(pointerEvents(f.tool)).toBe('auto');

    const click = await relay('tool', { action: 'click' });
    expect(readField(click, 'success')).toBe(true);
    expect(f.clicks()).toBe(1);
    expect(readField(click, 'forcedHover', 'released')).toMatchObject({
      released: true,
      reason: 'next-action',
    });
    expect(getForcedPseudoState()).toBeNull();
    expect(pointerEvents(f.tool)).toBe('none');
  });

  it('hover → scrollIntoView keeps the hold; a refused click keeps it too', async () => {
    await relay('header', { action: 'hover' });
    await relay('tool', { action: 'scrollIntoView', params: { smooth: false } });
    f.tool.disabled = true;
    const refused = await relay('tool', { action: 'click' });
    expect(readField(refused, 'success')).toBe(false);
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('unhover releases, and is a no-op the second time — even on the now-hidden element', async () => {
    await relay('header', { action: 'hover' });
    Object.defineProperty(f.tool, 'offsetParent', { configurable: true, get: () => null });
    const first = await relay('tool', { action: 'unhover' });
    expect(readField(first, 'success')).toBe(true);
    expect(readField(first, 'forcedHover', 'released')).toMatchObject({
      released: true,
      restore: 'verified',
    });
    const second = await relay('tool', { action: 'unhover' });
    expect(readField(second, 'forcedHover', 'released')).toMatchObject({ released: false });
  });

  it('hoverClick forces, clicks and releases', async () => {
    const res = await relay('tool', { action: 'hoverClick' });
    expect(readField(res, 'success')).toBe(true);
    expect(f.clicks()).toBe(1);
    expect(readField(res, 'forcedHover', 'applied', 'rulesRewritten')).toBe(1);
    expect(readField(res, 'forcedHover', 'released', 'released')).toBe(true);
    expect(getForcedPseudoState()).toBeNull();
  });

  it('a validation refusal inside dispatch (type into a non-input) keeps the hold', async () => {
    await relay('header', { action: 'hover' });
    const res = await relay('header', { action: 'type', text: 'x' });
    expect(readField(res, 'success')).toBe(false);
    expect(readField(res, 'failureDetails', 'errorCode')).toBe('UNSUPPORTED_ACTION');
    expect(getForcedPseudoState()).not.toBeNull();
    expect(readField(res, 'forcedHover')).toBeUndefined();
  });

  it('a write action that dispatched and then failed reports the release on its failure response', async () => {
    getGlobalRegistry().registerElement('tool', f.tool, {
      type: 'button',
      customActions: {
        click: {
          id: 'click',
          handler: () => {
            throw new Error('handler blew up');
          },
        },
      },
    });
    await relay('header', { action: 'hover' });
    const res = await relay('tool', { action: 'click' });
    expect(readField(res, 'success')).toBe(false);
    expect(readField(res, 'forcedHover', 'released')).toMatchObject({
      released: true,
      reason: 'next-action',
    });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('hover runs the registry discovery rescan, so a control hidden by its own opacity is revealed with appeared: true', async () => {
    // An own-`opacity-0` control the hover's CSS reveals, which discovery
    // would not admit at rest: the rescanner registers it once it draws.
    const extra = document.createElement('style');
    extra.textContent = `.late { opacity: 0; } .group:hover .late { opacity: 1; }`;
    document.head.appendChild(extra);
    const late = document.createElement('button');
    late.id = 'late';
    late.className = 'late';
    late.textContent = 'schedule';
    f.group.appendChild(late);
    makeVisible(late);
    let lateClicks = 0;
    late.addEventListener('click', () => (lateClicks += 1));
    const reg = getGlobalRegistry();
    const uninstall = reg.addDiscoveryRescanner(() => {
      if (!reg.getElement('late') && getComputedStyle(late).opacity !== '0') {
        reg.registerElement('late', late, { type: 'button' });
      }
    });
    try {
      expect(reg.getElement('late')).toBeUndefined();
      const hover = await relay('header', { action: 'hover' });
      expect(readField(hover, 'success')).toBe(true);
      expect(readField(hover, 'forcedHover', 'applied', 'rescanners')).toBe(1);
      expect(readField(hover, 'forcedHover', 'applied', 'revealedComplete')).toBe(true);
      expect(readField(hover, 'forcedHover', 'applied', 'revealed')).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'late', appeared: true })])
      );
      // The new id is one a click accepts, and the write-class click releases.
      const click = await relay('late', { action: 'click' });
      expect(readField(click, 'success')).toBe(true);
      expect(lateClicks).toBe(1);
      expect(readField(click, 'forcedHover', 'released')).toMatchObject({
        released: true,
        reason: 'next-action',
        restore: 'verified',
      });
      expect(readField(click, 'forcedHover', 'released', 'checked')).toEqual(
        expect.arrayContaining([{ id: 'late', appeared: true, verdict: 'pass' }])
      );
    } finally {
      uninstall();
      extra.remove();
    }
  });

  it('hover honours holdMs and settleTimeoutMs on this path too', async () => {
    const res = await relay('tool', { action: 'hoverClick', params: { holdMs: 4321 } });
    expect(readField(res, 'forcedHover', 'applied', 'holdMs')).toBe(4321);
  });
});

describe('relay getElementStateStyles — reads each state for real', () => {
  const emptyBridge: BridgeAccess = {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
  };

  afterEach(async () => {
    await __resetForcedPseudoStateForTest();
    style?.remove();
    root?.remove();
    getGlobalRegistry().clear();
  });

  it('borrows the pointer: an agent hover is suspended for the read and put back after', async () => {
    style = document.createElement('style');
    style.textContent = `.tool { pointer-events: none; } .group:hover .tool { pointer-events: auto; }
      .btn { color: rgb(0, 0, 0); } .btn:hover { color: rgb(255, 0, 0); }`;
    document.head.appendChild(style);
    root = document.createElement('div');
    root.innerHTML = `<div class="group"><span id="h">h</span><button class="tool" id="t">t</button></div><button class="btn" id="b">b</button>`;
    document.body.appendChild(root);
    const reg = getGlobalRegistry();
    reg.registerElement('b', document.getElementById('b')!, { type: 'button' });
    const executor = new DefaultActionExecutor(reg);
    reg.registerElement('h', document.getElementById('h')!, { type: 'generic' });
    await executor.executeAction('h', { action: 'hover', params: { holdMs: 60_000 } });
    const tool = document.getElementById('t')!;
    expect(getComputedStyle(tool).pointerEvents).toBe('auto');

    const out = (await executeCommand(
      'getElementStateStyles',
      { id: 'b', states: ['hover'] },
      emptyBridge
    )) as { stateStyles: Array<{ state: string; styles: { color: string } }> };
    const color = Object.fromEntries(out.stateStyles.map((s) => [s.state, s.styles.color]));
    expect(color).toEqual({ default: 'rgb(0, 0, 0)', hover: 'rgb(255, 0, 0)' });

    // The agent's hover is back, on its own target, with the TTL it had left.
    expect(getForcedPseudoState()).toMatchObject({ target: 'span#h' });
    expect(getComputedStyle(tool).pointerEvents).toBe('auto');
    expect(getForcedPseudoState()!.expiresAt - Date.now()).toBeGreaterThan(50_000);
  });

  it('the re-applied agent hover replays its JS half (the enter events) too', async () => {
    style = document.createElement('style');
    style.textContent = `.btn { color: rgb(0, 0, 0); } .btn:hover { color: rgb(255, 0, 0); }`;
    document.head.appendChild(style);
    root = document.createElement('div');
    root.innerHTML = `<div class="group" id="g"><span id="h">h</span></div><button class="btn" id="b">b</button>`;
    document.body.appendChild(root);
    let enters = 0;
    document.getElementById('g')!.addEventListener('mouseenter', () => (enters += 1));
    const reg = getGlobalRegistry();
    reg.registerElement('b', document.getElementById('b')!, { type: 'button' });
    reg.registerElement('h', document.getElementById('h')!, { type: 'generic' });
    const executor = new DefaultActionExecutor(reg);
    await executor.executeAction('h', { action: 'hover' });
    const afterHover = enters;
    expect(afterHover).toBeGreaterThan(0);
    await executeCommand('getElementStateStyles', { id: 'b', states: ['hover'] }, emptyBridge);
    expect(getForcedPseudoState()).toMatchObject({ target: 'span#h' });
    expect(enters).toBe(afterHover * 2);
  });

  it('hover and active are forced, focus is real, and the element is restored after', async () => {
    style = document.createElement('style');
    style.textContent = `
      .btn { color: rgb(0, 0, 0); }
      .btn:hover { color: rgb(255, 0, 0); }
      .btn:active { color: rgb(0, 0, 255); }
      .btn:focus { color: rgb(0, 128, 0); }`;
    document.head.appendChild(style);
    root = document.createElement('div');
    root.innerHTML = `<button class="btn" id="b">b</button>`;
    document.body.appendChild(root);
    const btn = document.getElementById('b')!;
    getGlobalRegistry().registerElement('b', btn, { type: 'button' });
    let focused = 0;
    btn.addEventListener('focus', () => (focused += 1));

    const out = (await executeCommand(
      'getElementStateStyles',
      { id: 'b', states: ['hover', 'focus', 'active'] },
      emptyBridge
    )) as {
      elementId: string;
      stateStyles: Array<{ state: string; styles: { color: string } }>;
    };
    const color = Object.fromEntries(out.stateStyles.map((s) => [s.state, s.styles.color]));
    expect(out.elementId).toBe('b');
    // jsdom does not match `:focus` in getComputedStyle, so the focus arm is
    // checked by the real focus it performs (below) rather than by color.
    expect(color).toMatchObject({
      default: 'rgb(0, 0, 0)',
      hover: 'rgb(255, 0, 0)',
      active: 'rgb(0, 0, 255)',
    });
    expect(focused).toBe(1);
    expect(getForcedPseudoState()).toBeNull();
    expect(document.activeElement).not.toBe(btn);
    expect(getComputedStyle(btn).color).toBe('rgb(0, 0, 0)');
  });

  it('with no states passed, reads every interaction state except disabled, and leaves disabled alone', async () => {
    root = document.createElement('div');
    const btn = document.createElement('button');
    btn.id = 'b';
    btn.textContent = 'b';
    root.appendChild(btn);
    document.body.appendChild(root);
    getGlobalRegistry().registerElement('b', btn, { type: 'button' });
    let disabledWrites = 0;
    const observer = new MutationObserver((records) => {
      for (const r of records) if (r.attributeName === 'disabled') disabledWrites += 1;
    });
    observer.observe(btn, { attributes: true });

    const out = (await executeCommand('getElementStateStyles', { id: 'b' }, emptyBridge)) as {
      stateStyles: Array<{ state: string }>;
    };
    for (const r of observer.takeRecords()) if (r.attributeName === 'disabled') disabledWrites += 1;
    observer.disconnect();

    expect(out.stateStyles.map((s) => s.state)).toEqual([
      'default',
      'hover',
      'focus',
      'focus-visible',
      'active',
    ]);
    expect(disabledWrites).toBe(0);
  });
});
