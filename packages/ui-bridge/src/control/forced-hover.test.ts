/**
 * jsdom unit tests for the forced pseudo-state primitive: the selector
 * rewrite grammar and the hold bookkeeping (in-place selector rewrite and
 * restore, chain marking, one-hold-at-a-time, TTL, `releaseAfter`).
 *
 * jsdom has no `:hover`, no CSS nesting, no `@layer` and no transitions, so
 * whether the rewritten selectors make a real browser DRAW the hovered state is proven in
 * `forced-hover.smoke.test.ts` (real Chromium). jsdom does cascade plain
 * top-level rules in `getComputedStyle`, which is enough to check the
 * bookkeeping against computed style here.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  forcePseudoState,
  getForcedPseudoState,
  releaseAfter,
  releaseForcedPseudoState,
  releaseForcedPseudoStateIfOwner,
  releasesForcedPseudoState,
  reapplyIfIdle,
  snapshotForcedPseudoState,
  FORCED_PSEUDO_STATE_VERSION,
  rewritePseudoSelector,
  selectorHasPseudo,
  revealSourceOf,
  RESCAN_TIMEOUT_MS,
  __resetForcedPseudoStateForTest,
  type ForcedPseudoElementSource,
} from './forced-hover';
import { composedAncestry } from '../core/composed-tree';
import { track } from '../core/__tests__/tracked-run';
import { readField } from '../server/__fixtures__/read-field';

const ATTR = 'data-ui-bridge-pseudo-hover';
/** What every forceable `:hover` becomes. */
const H = `:is(:hover,[${ATTR}])`;

/**
 * How long, in real time, a test's reset may take before it is called stuck.
 * Generous on purpose. A reset that releases a hold waits at most for that
 * hold's animations, bounded by its settle timeout (at most
 * MAX_SETTLE_TIMEOUT_MS, 5 s), then one frame capped at 100 ms, so a reset
 * that runs past this is behind a stranded call or on a stalled worker. It
 * stays well under the 30 s hookTimeout in vitest.config.ts.
 */
const RESET_DEADLINE_MS = 10_000;
// Captured at load, before any test installs a fake clock, so the reset's
// deadline below is real time even when a fake clock is still installed.
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;
/**
 * Set once a reset misses its deadline: from then on every test in this file
 * fails at once. Cleared again if that reset finishes cleanly after all; if it
 * finishes by failing, it stays set, to an error that carries that failure.
 */
let resetStuck: Error | undefined;
/** The reset that missed its deadline, until the next test has waited on it once. */
let lateReset: Promise<void> | undefined;

/**
 * `__resetForcedPseudoStateForTest`, bounded in real time. The reset runs
 * through the module's serialized queue, so a call stranded on a promise that
 * never settles (a rescan with no budget at all) holds the queue for good,
 * and the reset, and every later forcePseudoState in this file, would wait
 * behind it until each one timed out. After RESET_DEADLINE_MS this gives up
 * and says what it measured, and the `beforeEach` below fails every later test
 * at once instead of letting each one hang. A reset that was only slow and
 * finishes cleanly later clears the latch; one that finishes by failing keeps
 * it, with that failure added. The next test waits one more deadline for
 * either, since every later test would otherwise fail within milliseconds,
 * long before a late reset could finish. This cannot free the queue: that
 * would take a production-side hard reset, which these tests do not add.
 */
async function resetForcedPseudoState(): Promise<void> {
  if (resetStuck) return;
  const reset = __resetForcedPseudoStateForTest();
  let deadline: ReturnType<typeof realSetTimeout> | undefined;
  try {
    await Promise.race([
      reset,
      new Promise<never>((_, reject) => {
        deadline = realSetTimeout(() => {
          const stuck = new Error(
            `forced-hover reset did not finish within ${RESET_DEADLINE_MS} ms of real time (a call stranded in the queue, or a stalled worker)`
          );
          resetStuck = stuck;
          // Slow, not stranded: if it finishes cleanly after all, un-latch. If
          // it finishes by failing, keep the latch but say so, on a new error.
          // Amending `stuck` would print nowhere: vitest has already reported
          // it, with its stack fixed under the first message, and it merges
          // every later failure with that same stack into that one report.
          lateReset = reset.then(
            () => {
              if (resetStuck === stuck) resetStuck = undefined;
            },
            (error: unknown) => {
              if (resetStuck !== stuck) return;
              const failed = new Error(
                `${stuck.message}; it then finished, and failed: ${error instanceof Error ? error.message : String(error)}`
              );
              (failed as { cause?: unknown }).cause = error;
              resetStuck = failed;
            }
          );
          reject(stuck);
        }, RESET_DEADLINE_MS);
      }),
    ]);
  } finally {
    realClearTimeout(deadline);
  }
}

beforeEach(async () => {
  // Once only: a stranded call costs one more deadline, then every later
  // test fails at once again.
  if (lateReset) {
    const late = lateReset;
    lateReset = undefined;
    let grace: ReturnType<typeof realSetTimeout> | undefined;
    await Promise.race([
      late,
      new Promise<void>((done) => {
        grace = realSetTimeout(done, RESET_DEADLINE_MS);
      }),
    ]);
    realClearTimeout(grace);
  }
  if (resetStuck) throw resetStuck;
});

describe('rewritePseudoSelector — the rewrite grammar', () => {
  const table: Array<[string, string | null]> = [
    ['.a:hover', `.a${H}`],
    ['.a:hover .b', `.a${H} .b`],
    ['.x:is(:where(.group):hover *)', `.x:is(:where(.group)${H} *)`],
    ['&:hover', `&${H}`],
    ['.c:not(:hover)', `.c:not(${H})`],
    ['.a:has(.b:hover)', `.a:has(.b${H})`],
    [':host(:hover) .x', `:host(${H}) .x`],
    ['.a:hover, .b:hover::after', `.a${H}, .b${H}::after`],
    // Escaped colons are class-name characters, never the pseudo-class.
    [String.raw`.hover\:bg-x:hover`, String.raw`.hover\:bg-x` + H],
    [String.raw`.\[\&\:hover\]\:underline:hover`, String.raw`.\[\&\:hover\]\:underline` + H],
    [String.raw`.hover\:only-a-name`, String.raw`.hover\:only-a-name`],
    // Not the pseudo-class at all.
    ['.a:hover-intent', '.a:hover-intent'],
    ['.a:hovered', '.a:hovered'],
    ['.a:focus', '.a:focus'],
    // Scoped to a pseudo-element: cannot take an :is(), nothing to force.
    ['::-webkit-scrollbar-thumb:hover', null],
    ['.x::part(thumb):hover', null],
    ['::slotted(.y):hover', null],
    // ...but a sibling compound in the same selector list still is forceable.
    ['.a:hover, ::-webkit-scrollbar-thumb:hover', `.a${H}, ::-webkit-scrollbar-thumb:hover`],
    ['.a:hover::-webkit-scrollbar-thumb', `.a${H}::-webkit-scrollbar-thumb`],
  ];
  for (const [input, output] of table) {
    it(`${input} -> ${output}`, () => {
      expect(rewritePseudoSelector(input, 'hover')).toBe(output);
      expect(selectorHasPseudo(input, 'hover')).toBe(input !== output);
    });
  }

  it(':active rewrites to its own attribute and leaves :hover alone', () => {
    expect(rewritePseudoSelector('.a:active:hover', 'active')).toBe(
      '.a:is(:active,[data-ui-bridge-pseudo-active]):hover'
    );
  });

  it(':focus-visible rewrites to its own attribute, inside :not() too, and leaves :focus and escaped names alone', () => {
    expect(rewritePseudoSelector('.a:focus:not(:focus-visible)', 'focus-visible')).toBe(
      '.a:focus:not(:is(:focus-visible,[data-ui-bridge-pseudo-focus-visible]))'
    );
    expect(rewritePseudoSelector('.a:focus-visible', 'focus-visible')).toBe(
      '.a:is(:focus-visible,[data-ui-bridge-pseudo-focus-visible])'
    );
    expect(selectorHasPseudo('.a:focus', 'focus-visible')).toBe(false);
    expect(selectorHasPseudo('.a:focus-visible-ish', 'focus-visible')).toBe(false);
    expect(selectorHasPseudo(String.raw`.focus-visible\:ring:focus`, 'focus-visible')).toBe(false);
    expect(selectorHasPseudo(String.raw`.focus-visible\:ring:focus-visible`, 'focus-visible')).toBe(
      true
    );
  });

  it('is stateless across calls (a global regex lastIndex never leaks)', () => {
    for (let i = 0; i < 3; i++) expect(selectorHasPseudo('.a:hover', 'hover')).toBe(true);
  });
});

describe('releasesForcedPseudoState — the effect class decides', () => {
  it('write-class verbs release; read-class and unknown verbs keep the hold', () => {
    for (const a of ['click', 'type', 'hoverClick', 'sendKeys', 'drag', 'submit']) {
      expect(releasesForcedPseudoState(a)).toBe(true);
    }
    for (const a of [
      'hover',
      'unhover',
      'scroll',
      'scrollIntoView',
      'focus',
      'blur',
      'rightClick',
      'myCustomVerb',
    ]) {
      expect(releasesForcedPseudoState(a)).toBe(false);
    }
  });
});

describe('forcePseudoState — bookkeeping (jsdom)', () => {
  let style: HTMLStyleElement | null = null;
  let root: HTMLDivElement | null = null;

  function setup(css: string): { group: HTMLElement; header: HTMLElement; tool: HTMLElement } {
    style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    root = document.createElement('div');
    root.innerHTML = `<div class="group" id="g"><span id="header">h</span><button id="tool" class="tool">t</button></div>`;
    document.body.appendChild(root);
    return {
      group: document.getElementById('g')!,
      header: document.getElementById('header')!,
      tool: document.getElementById('tool')!,
    };
  }

  const registry = {
    getAllElements: () =>
      ['header', 'tool'].map((id) => ({ id, element: document.getElementById(id) })),
  };

  afterEach(async () => {
    vi.useRealTimers();
    try {
      await resetForcedPseudoState();
    } finally {
      // Even when the reset fails: a later test may run after a late reset
      // clears the latch, and must not find this test's nodes still there.
      style?.remove();
      root?.remove();
      style = null;
      root = null;
    }
  });

  const sheetText = (): string =>
    Array.from((style!.sheet as CSSStyleSheet).cssRules)
      .map((r) => r.cssText)
      .join('\n');

  it('rewrites the :hover rule in place, marks the target and every ancestor, and reveals the group-hover child', async () => {
    const { group, header, tool } = setup(
      `.tool { pointer-events: none; } .group:hover .tool { pointer-events: auto; } .other { color: red; }`
    );
    expect(getComputedStyle(tool).pointerEvents).toBe('none');

    const report = await forcePseudoState(header, 'hover', { registry });

    expect(report.rulesRewritten).toBe(1);
    expect(report.unreadableSheets).toBe(0);
    expect(report.settled).toBe('frame-only');
    expect(report.complete).toBe(true);
    const rules = Array.from((style!.sheet as CSSStyleSheet).cssRules).map(
      (r) => (r as CSSStyleRule).selectorText
    );
    // In place: no rule inserted, nothing shifted.
    expect(rules).toEqual(['.tool', `.group${H} .tool`, '.other']);
    // Ancestor marking is what makes the group rule fire.
    for (const el of [header, group, document.body, document.documentElement]) {
      expect(el.hasAttribute(ATTR)).toBe(true);
    }
    expect(report.markedElements).toBe(composedAncestry(header).length);
    expect(getComputedStyle(tool).pointerEvents).toBe('auto');
    expect(report.revealed).toEqual([
      expect.objectContaining({
        id: 'tool',
        appeared: false,
        changes: [{ property: 'pointer-events', before: 'none', after: 'auto' }],
      }),
    ]);
    expect(getForcedPseudoState()).toMatchObject({ state: 'hover', target: 'span#header' });

    const release = await releaseForcedPseudoState('explicit');
    expect(release).toMatchObject({
      released: true,
      reason: 'explicit',
      rulesRestored: 1,
      rulesAlreadyGone: 0,
      restore: 'verified',
      drift: [],
    });
    expect(sheetText()).not.toContain(ATTR);
    expect(((style!.sheet as CSSStyleSheet).cssRules[1] as CSSStyleRule).selectorText).toBe(
      '.group:hover .tool'
    );
    expect(document.querySelectorAll(`[${ATTR}]`)).toHaveLength(0);
    expect(getComputedStyle(tool).pointerEvents).toBe('none');
    expect(getForcedPseudoState()).toBeNull();
  });

  it('never changes a sheet rule count or indices: an app inserting by index during the hold is unaffected', async () => {
    const { header } = setup(`.a { color: red; } .group:hover .tool { color: blue; }`);
    const sheet = style!.sheet as CSSStyleSheet;
    await forcePseudoState(header, 'hover');
    expect(sheet.cssRules).toHaveLength(2);
    sheet.insertRule('.inserted-first { color: green; }', 0);
    const release = await releaseForcedPseudoState();
    expect(release.rulesRestored).toBe(1);
    expect(sheetText()).not.toContain(ATTR);
    expect(Array.from(sheet.cssRules).map((r) => (r as CSSStyleRule).selectorText)).toEqual([
      '.inserted-first',
      '.a',
      '.group:hover .tool',
    ]);
  });

  it('a rewritten rule the app deleted during the hold is counted as already gone, not as an error', async () => {
    const { header } = setup(`.group:hover .tool { color: blue; }`);
    await forcePseudoState(header, 'hover');
    (style!.sheet as CSSStyleSheet).deleteRule(0);
    const release = await releaseForcedPseudoState();
    expect(release).toMatchObject({ released: true, rulesRestored: 0, rulesAlreadyGone: 1 });
  });

  it('a selector the app changed during the hold is left as the app set it and reported as drift', async () => {
    const { header } = setup(`.group:hover .tool { color: blue; }`);
    await forcePseudoState(header, 'hover');
    const rule = (style!.sheet as CSSStyleSheet).cssRules[0] as CSSStyleRule;
    rule.selectorText = '.app-changed';
    const release = await releaseForcedPseudoState();
    expect(release.restore).toBe('restored_with_drift');
    expect(release.selectorDrift).toEqual([
      { selector: '.app-changed', original: '.group:hover .tool' },
    ]);
    expect(rule.selectorText).toBe('.app-changed');
  });

  it('a pseudo-element-scoped :hover is not applicable, and does not make the reveal incomplete', async () => {
    const { header } = setup(
      `::-webkit-scrollbar-thumb:hover { color: red; } .group:hover .tool { color: blue; }`
    );
    const report = await forcePseudoState(header, 'hover');
    expect(report).toMatchObject({
      rulesRewritten: 1,
      rulesNotApplicable: 1,
      rulesFailed: 0,
      complete: true,
    });
  });

  it('a scan that throws part-way restores every selector it already rewrote', async () => {
    const { header } = setup(`.group:hover .tool { color: blue; } .b:hover { color: red; }`);
    const rules = (style!.sheet as CSSStyleSheet).cssRules;
    const second = rules[1] as CSSStyleRule;
    Object.defineProperty(second, 'selectorText', {
      configurable: true,
      get: () => '.b:hover',
      set: () => {
        throw new Error('setter blew up');
      },
    });
    await expect(forcePseudoState(header, 'hover')).rejects.toThrow('setter blew up');
    expect((rules[0] as CSSStyleRule).selectorText).toBe('.group:hover .tool');
    expect(getForcedPseudoState()).toBeNull();
  });

  it('sends the leave events a real pointer would on release', async () => {
    const { group, header } = setup(`.group:hover .tool { color: blue; }`);
    const seen: string[] = [];
    group.addEventListener('mouseleave', () => seen.push('group:mouseleave'));
    group.addEventListener('pointerleave', () => seen.push('group:pointerleave'));
    group.addEventListener('mouseout', () => seen.push('group:mouseout(bubbled)'));
    await forcePseudoState(header, 'hover');
    expect(seen).toEqual([]);
    await releaseForcedPseudoState();
    expect(seen).toEqual(['group:mouseout(bubbled)', 'group:pointerleave', 'group:mouseleave']);
  });

  it('one hold at a time: a second apply releases the first and reports it', async () => {
    const { header, tool } = setup(`.group:hover .tool { color: blue; }`);
    await forcePseudoState(header, 'hover');
    const second = await forcePseudoState(tool, 'hover');
    expect(second.replaced).toMatchObject({ released: true, reason: 'replaced', rulesRestored: 1 });
    expect(second.rulesRewritten).toBe(1);
    expect(header.hasAttribute(ATTR)).toBe(false);
    expect(tool.hasAttribute(ATTR)).toBe(true);
    // Rewritten once, never twice.
    expect(sheetText().split(ATTR).length - 1).toBe(1);
  });

  it('release with nothing held is a safe no-op, every time', async () => {
    for (let i = 0; i < 2; i++) {
      expect(await releaseForcedPseudoState()).toEqual({
        released: false,
        reason: 'explicit',
        rulesRestored: 0,
        rulesAlreadyGone: 0,
        selectorDrift: [],
        unmarkedElements: 0,
        restore: 'nothing_held',
        drift: [],
        checked: [],
      });
    }
  });

  it('the TTL releases the hold by itself; holdMs is clamped to the ceiling', async () => {
    const { header } = setup(`.group:hover .tool { color: blue; }`);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const applying = forcePseudoState(header, 'hover', { holdMs: 1_000 });
    await vi.advanceTimersByTimeAsync(10);
    const report = await applying;
    expect(report.holdMs).toBe(1_000);
    expect(getForcedPseudoState()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(getForcedPseudoState()).toBeNull();
    expect(document.querySelectorAll(`[${ATTR}]`)).toHaveLength(0);
    vi.useRealTimers();

    const clamped = await forcePseudoState(header, 'hover', { holdMs: 10_000_000 });
    expect(clamped.holdMs).toBe(300_000);
    const defaulted = await forcePseudoState(header, 'hover', { holdMs: -5 });
    expect(defaulted.holdMs).toBe(30_000);
  });

  it('a stale TTL from a replaced hold never releases its successor', async () => {
    const { header, tool } = setup(`.group:hover .tool { color: blue; }`);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = forcePseudoState(header, 'hover', { holdMs: 500 });
    await vi.advanceTimersByTimeAsync(10);
    await first;
    const second = forcePseudoState(tool, 'hover', { holdMs: 60_000 });
    await vi.advanceTimersByTimeAsync(10);
    await second;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getForcedPseudoState()).toMatchObject({ target: 'button#tool' });
  });

  it('a restore whose page changed during the hold is restored_with_drift, naming the element', async () => {
    const { header, tool } = setup(
      `.tool { pointer-events: none; } .group:hover .tool { pointer-events: auto; }`
    );
    await forcePseudoState(header, 'hover', { registry });
    tool.style.pointerEvents = 'auto';
    const release = await releaseForcedPseudoState();
    expect(release.restore).toBe('restored_with_drift');
    expect(release.drift).toEqual([
      { id: 'tool', property: 'pointer-events', before: 'none', after: 'auto' },
    ]);
  });

  it('a :hover rule nested in @media is rewritten inside the @media block', async () => {
    const { header, tool } = setup(
      `.tool { pointer-events: none; } @media screen { .group:hover .tool { pointer-events: auto; } }`
    );
    const report = await forcePseudoState(header, 'hover');
    expect(report.rulesRewritten).toBe(1);
    const media = (style!.sheet as CSSStyleSheet).cssRules[1] as CSSMediaRule;
    expect(Array.from(media.cssRules).map((r) => (r as CSSStyleRule).selectorText)).toEqual([
      `.group${H} .tool`,
    ]);
    expect(getComputedStyle(tool).pointerEvents).toBe('auto');
  });
});

describe('the hold is one per page, not one per bundle', () => {
  afterEach(async () => {
    await resetForcedPseudoState();
  });

  const KEY = Symbol.for(`ui-bridge.forcedPseudo@v${FORCED_PSEUDO_STATE_VERSION}`);

  it('lives on globalThis under the versioned Symbol.for key, so a second copy of the module shares it', async () => {
    const el = document.createElement('span');
    document.body.appendChild(el);
    try {
      await forcePseudoState(el, 'hover');
      const shared: unknown = Reflect.get(globalThis, KEY);
      expect(shared).toHaveProperty('hold');
      expect(readField(shared, 'hold')).not.toBeNull();
      // A separately bundled entry point is a second evaluation of this module.
      vi.resetModules();
      const second = await import('./forced-hover');
      expect(second.getForcedPseudoState()).toMatchObject({ target: 'span' });
      const released = await second.releaseForcedPseudoState();
      expect(released.released).toBe(true);
      expect(getForcedPseudoState()).toBeNull();
    } finally {
      el.remove();
    }
  });

  it('an older copy of the SDK on the page never sees this state, nor this copy its', async () => {
    const olderKeys = [
      Symbol.for('ui-bridge.forcedPseudo'),
      Symbol.for('ui-bridge.forcedPseudo@v3'),
      Symbol.for('ui-bridge.forcedPseudo@v4'),
    ];
    const saved = olderKeys.map((k): unknown => Reflect.get(globalThis, k));
    const older = olderKeys.map(() => ({ version: 3, hold: 'older-shape' }));
    olderKeys.forEach((k, i) => Reflect.set(globalThis, k, older[i]));
    const el = document.createElement('span');
    document.body.appendChild(el);
    try {
      await forcePseudoState(el, 'hover');
      expect(older.map((o) => o.hold)).toEqual(['older-shape', 'older-shape', 'older-shape']);
      const shared: unknown = Reflect.get(globalThis, KEY);
      expect(shared).toHaveProperty('hold');
      expect(readField(shared, 'hold')).not.toBeNull();
      expect((await releaseForcedPseudoState()).released).toBe(true);
    } finally {
      olderKeys.forEach((k, i) => {
        if (saved[i] === undefined) Reflect.deleteProperty(globalThis, k);
        else Reflect.set(globalThis, k, saved[i]);
      });
      el.remove();
    }
  });

  it('reapplyIfIdle: a pointer someone else moved since the snapshot is never overridden', async () => {
    const a = document.createElement('span');
    const b = document.createElement('i');
    document.body.append(a, b);
    try {
      await forcePseudoState(a, 'hover', { holdMs: 60_000 });
      const snap = snapshotForcedPseudoState()!;
      // Another caller hovers b and then releases it: the pointer is idle
      // again, but it is not the pointer the snapshot describes.
      await forcePseudoState(b, 'hover');
      await releaseForcedPseudoState();
      expect(getForcedPseudoState()).toBeNull();
      expect(await reapplyIfIdle(snap)).toBeNull();
      expect(getForcedPseudoState()).toBeNull();
    } finally {
      a.remove();
      b.remove();
    }
  });

  it('reapplyIfIdle: a borrower gets the snapshot back, with its original deadline and JS half', async () => {
    const a = document.createElement('span');
    const b = document.createElement('i');
    document.body.append(a, b);
    try {
      let replays = 0;
      await forcePseudoState(a, 'hover', { holdMs: 60_000, afterMark: () => (replays += 1) });
      const snap = snapshotForcedPseudoState()!;
      expect(snap).toMatchObject({ target: a, state: 'hover' });
      // Borrow: suspend the agent's hold, use the pointer, give it back.
      await releaseForcedPseudoStateIfOwner(snap.holdId, 'replaced', { borrowedFrom: snap });
      const own = await forcePseudoState(b, 'hover', { borrowedFrom: snap });
      await releaseForcedPseudoStateIfOwner(own.holdId);
      const back = await reapplyIfIdle(snap);
      expect(back).not.toBeNull();
      expect(getForcedPseudoState()).toMatchObject({ target: 'span' });
      expect(Math.abs(back!.expiresAt - snap.expiresAt)).toBeLessThanOrEqual(5);
      expect(replays).toBe(2);
    } finally {
      a.remove();
      b.remove();
    }
  });

  it('reapplyIfIdle: a snapshot whose deadline has passed is not re-applied', async () => {
    const a = document.createElement('span');
    document.body.append(a);
    try {
      await forcePseudoState(a, 'hover', { holdMs: 60_000 });
      const snap = snapshotForcedPseudoState()!;
      await releaseForcedPseudoStateIfOwner(snap.holdId, 'replaced', { borrowedFrom: snap });
      expect(await reapplyIfIdle({ ...snap, expiresAt: Date.now() + 1 })).toBeNull();
      expect(await reapplyIfIdle({ ...snap, expiresAt: Date.now() - 10 })).toBeNull();
      expect(getForcedPseudoState()).toBeNull();
    } finally {
      a.remove();
    }
  });

  it('releaseForcedPseudoStateIfOwner releases only the hold it names', async () => {
    const a = document.createElement('span');
    const b = document.createElement('i');
    document.body.append(a, b);
    try {
      const first = await forcePseudoState(a, 'hover');
      const second = await forcePseudoState(b, 'hover');
      expect((await releaseForcedPseudoStateIfOwner(first.holdId)).released).toBe(false);
      expect(getForcedPseudoState()).toMatchObject({ holdId: second.holdId });
      expect((await releaseForcedPseudoStateIfOwner(second.holdId)).released).toBe(true);
    } finally {
      a.remove();
      b.remove();
    }
  });
});

describe('releaseAfter — which dispatches release the hold', () => {
  let root: HTMLDivElement | null = null;
  afterEach(async () => {
    try {
      await resetForcedPseudoState();
    } finally {
      root?.remove();
      root = null;
    }
  });

  async function held(): Promise<void> {
    root = document.createElement('div');
    root.innerHTML = `<span id="t">t</span>`;
    document.body.appendChild(root);
    await forcePseudoState(document.getElementById('t')!, 'hover');
  }

  it('a write-class action releases after it completes and reports the release', async () => {
    await held();
    let during: unknown = 'unset';
    const onRelease = vi.fn();
    const out = await releaseAfter(
      'click',
      () => {
        during = getForcedPseudoState();
        return 42;
      },
      { onRelease }
    );
    expect(out).toBe(42);
    expect(during).not.toBeNull(); // held while the click ran
    expect(getForcedPseudoState()).toBeNull();
    expect(onRelease).toHaveBeenCalledWith(
      expect.objectContaining({ released: true, reason: 'next-action' })
    );
  });

  it('a write-class action that threw after dispatch still releases', async () => {
    await held();
    await expect(
      releaseAfter('type', () => {
        throw new Error('handler blew up');
      })
    ).rejects.toThrow('handler blew up');
    expect(getForcedPseudoState()).toBeNull();
  });

  it('a refusal classified as not-dispatched keeps the hold', async () => {
    await held();
    class Refused extends Error {}
    await expect(
      releaseAfter(
        'click',
        () => {
          throw new Refused('pointer-events:none');
        },
        { notDispatched: (e) => e instanceof Refused }
      )
    ).rejects.toThrow();
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('read-class actions keep the hold', async () => {
    await held();
    for (const a of ['scroll', 'scrollIntoView', 'focus', 'blur', 'hover']) {
      await releaseAfter(a, () => undefined);
    }
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('a dispatch that was never reached (dispatched() false) keeps the hold', async () => {
    await held();
    await releaseAfter('click', () => undefined, { dispatched: () => false });
    expect(getForcedPseudoState()).not.toBeNull();
    await releaseAfter('click', () => undefined, { dispatched: () => true });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('with nothing held, a write action reports no release', async () => {
    const onRelease = vi.fn();
    await releaseAfter('click', () => undefined, { onRelease });
    expect(onRelease).not.toHaveBeenCalled();
  });
});

describe('forcePseudoState — the discovery rescan (Phase 5a, jsdom)', () => {
  let style: HTMLStyleElement | null = null;
  let root: HTMLDivElement | null = null;

  // `.late` is an own-`opacity-0 group-hover:opacity-100` control: hidden by its
  // OWN style at rest, so discovery never admits it until the hover is forced.
  // `.ghost` never draws. `#rest` draws at rest but is not registered.
  function setup(): void {
    style = document.createElement('style');
    style.textContent = `.late { opacity: 0; } .group:hover .late { opacity: 1; } .ghost { opacity: 0; }`;
    document.head.appendChild(style);
    root = document.createElement('div');
    root.innerHTML = `<div class="group" id="g"><span id="header">h</span><button id="late" class="late">l</button><button id="ghost" class="ghost">g</button><button id="rest">r</button></div>`;
    document.body.appendChild(root);
  }

  /**
   * Freeze the clock each rescan is judged against {@link RESCAN_TIMEOUT_MS} by,
   * for a test whose subject is not the budget: on a loaded machine a rescan can
   * overrun it, and `rescan-timeout` then replaces the outcome under test.
   */
  const freezeRescanClock = (): void => {
    vi.useFakeTimers({ toFake: ['performance'] });
  };

  const el = (id: string): HTMLElement => document.getElementById(id)!;
  const draws = (e: Element): boolean => {
    const cs = getComputedStyle(e);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) !== 0;
  };

  /**
   * A registry whose discovery is modelled on `useAutoRegister`: every `rescan`
   * registers each candidate that draws right now. `log` records every read and
   * every rescan, in order.
   */
  function discovery(candidates: string[], initial: string[] = ['header']) {
    const registered = new Map<string, Element>(initial.map((id) => [id, el(id)]));
    const log: string[] = [];
    const source: ForcedPseudoElementSource = {
      getAllElements: () => {
        log.push('getAllElements');
        return Array.from(registered, ([id, element]) => ({ id, element }));
      },
      rescan: () => {
        log.push('rescan');
        for (const id of candidates) {
          if (!registered.has(id) && draws(el(id))) registered.set(id, el(id));
        }
        return { rescanners: 1 };
      },
    };
    return { registered, log, source };
  }

  afterEach(async () => {
    // Run the fake clock out BEFORE restoring real timers. A fake-clock test
    // that fails mid-call leaves its forcePseudoState waiting on a fake timer
    // while it holds the module's serialized queue; restoring real timers
    // would discard that timer, and the reset below would wait behind the
    // stranded call for good. Running every pending fake timer lets the call
    // finish however late its budget runs. A runaway chain makes
    // runAllTimersAsync throw at vitest's loop limit; that error is held, real
    // timers are restored and the reset still runs, so it fails this hook
    // instead of leaking the clock.
    let drainFailed = false;
    let drainError: unknown;
    try {
      if (vi.isFakeTimers()) await vi.runAllTimersAsync();
    } catch (error) {
      // Name the hook: vitest reports a hook's error under the test it ran
      // after, with a stack that points into the timer callback.
      if (error instanceof Error) {
        error.message = `discovery-rescan afterEach, running the fake clock out: ${error.message}`;
      }
      drainFailed = true;
      drainError = error;
    }
    vi.useRealTimers();
    try {
      await resetForcedPseudoState();
    } catch (resetError) {
      // A runaway inside the stranded call itself leaves the queue held, so
      // the reset fails too. Keep the drain's cause on its error: that error
      // is the latched `resetStuck`, so every later test that fails on it
      // names the real cause as well.
      if (drainFailed && resetError instanceof Error) {
        resetError.message += ` (after ${drainError instanceof Error ? drainError.message : String(drainError)})`;
        // vitest prints a `cause`, so the drain's stack (the runaway timer's
        // callback) is kept as well as its message.
        (resetError as { cause?: unknown }).cause ??= drainError;
      }
      throw resetError;
    } finally {
      style?.remove();
      root?.remove();
      style = null;
      root = null;
    }
    if (drainFailed) throw drainError;
  });

  it('rescans once before the `before` snapshot and once after the settle, and never on release', async () => {
    setup();
    const d = discovery(['late']);
    await forcePseudoState(el('header'), 'hover', {
      registry: d.source,
      afterMark: () => {
        d.log.push('afterMark');
        // Fires during the settle's frame wait: the second rescan must come after it.
        setTimeout(() => d.log.push('settle-tick'), 0);
      },
    });
    expect(d.log).toEqual([
      'rescan',
      'getAllElements',
      'afterMark',
      'settle-tick',
      'rescan',
      'getAllElements',
    ]);
    await releaseForcedPseudoState();
    expect(d.log.filter((e) => e === 'rescan')).toHaveLength(2);
  });

  it('an element the post-settle rescan registers is revealed with appeared: true; a non-drawing one is dropped', async () => {
    freezeRescanClock();
    setup();
    const registered = new Map<string, Element>([['header', el('header')]]);
    let calls = 0;
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => Array.from(registered, ([id, element]) => ({ id, element })),
        rescan: () => {
          calls += 1;
          // The post-settle call: a discovery that admits hidden elements too
          // (`persistWhileMounted`) registers both.
          if (calls === 2) {
            registered.set('late', el('late'));
            registered.set('ghost', el('ghost'));
          }
          return { rescanners: 1 };
        },
      },
    });
    expect(report.revealed).toEqual([
      expect.objectContaining({
        id: 'late',
        appeared: true,
        changes: expect.arrayContaining([{ property: 'opacity', before: null, after: '1' }]),
      }),
    ]);
    expect(report).toMatchObject({ rescanners: 1, revealedComplete: true });
    expect(report.revealedIncompleteReason).toBeUndefined();
    expect(Number.isFinite(report.rescanMs)).toBe(true);
    expect(report.rescanMs).toBeGreaterThanOrEqual(0);
  });

  it('an element that draws at rest but was never registered is NOT reported as revealed (the baseline rescan)', async () => {
    setup();
    const d = discovery(['rest', 'late']);
    const report = await forcePseudoState(el('header'), 'hover', { registry: d.source });
    // `#rest` was registered by the baseline call, so it is in `before` and
    // unchanged. Only the control the hover revealed is reported.
    expect(report.revealed.map((r) => r.id)).toEqual(['late']);
    expect(report.revealed[0].appeared).toBe(true);
    expect(d.registered.has('rest')).toBe(true);
    const release = await releaseForcedPseudoState();
    expect(release.restore).toBe('verified');
    expect(release.drift).toEqual([]);
  });

  it('release verifies an appeared element: it passes once it stops drawing, and `checked` names it', async () => {
    setup();
    const d = discovery(['late']);
    await forcePseudoState(el('header'), 'hover', { registry: d.source });
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('verified');
    expect(release.checked).toEqual(
      expect.arrayContaining([
        { id: 'late', appeared: true, verdict: 'pass' },
        { id: 'header', appeared: false, verdict: 'pass' },
      ])
    );
    // It stays registered: a later hover reports it with real before values.
    expect(d.registered.has('late')).toBe(true);
    const again = await forcePseudoState(el('header'), 'hover', { registry: d.source });
    expect(again.revealed).toEqual([
      expect.objectContaining({
        id: 'late',
        appeared: false,
        changes: [
          { property: 'opacity', before: '0', after: '1' },
          { property: 'effective-opacity', before: '0', after: '1' },
        ],
      }),
    ]);
  });

  it('an appeared element that still draws after release is restored_with_drift, with checked verdict drift', async () => {
    setup();
    const d = discovery(['late']);
    await forcePseudoState(el('header'), 'hover', { registry: d.source });
    // The app pins it visible during the hold; jsdom has no layout, so give it a box.
    const late = el('late');
    late.style.opacity = '1';
    late.getBoundingClientRect = () => new DOMRect(0, 0, 40, 20);
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('restored_with_drift');
    expect(release.checked).toEqual(
      expect.arrayContaining([{ id: 'late', appeared: true, verdict: 'drift' }])
    );
    expect(release.drift).toEqual(
      expect.arrayContaining([{ id: 'late', property: 'opacity', before: null, after: '1' }])
    );
  });

  it('an appeared element unmounted during the hold is disconnected, which still verifies', async () => {
    setup();
    const d = discovery(['late']);
    await forcePseudoState(el('header'), 'hover', { registry: d.source });
    el('late').remove();
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('verified');
    expect(release.checked).toEqual(
      expect.arrayContaining([{ id: 'late', appeared: true, verdict: 'disconnected' }])
    );
  });

  it('a throwing rescan makes revealed incomplete (rescan-threw) and never fails the hover', async () => {
    setup();
    const registered = [{ id: 'header', element: el('header') }];
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => registered,
        rescan: () => {
          throw new Error('discovery blew up');
        },
      },
    });
    expect(report.rulesRewritten).toBe(1);
    expect(report).toMatchObject({
      rescanners: 0,
      revealedComplete: false,
      revealedIncompleteReason: 'rescan-threw',
    });
  });

  it('a rejecting rescan, or one that fails only after the settle, is rescan-threw too', async () => {
    freezeRescanClock();
    setup();
    const rejecting = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => [],
        rescan: () => Promise.reject(new Error('async blew up')),
      },
    });
    expect(rejecting).toMatchObject({
      revealedComplete: false,
      revealedIncompleteReason: 'rescan-threw',
    });
    let calls = 0;
    const late = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => [],
        rescan: () => {
          calls += 1;
          if (calls === 2) throw new Error('post-settle blew up');
          return { rescanners: 1 };
        },
      },
    });
    // The baseline call's count is what is known.
    expect(late).toMatchObject({
      rescanners: 1,
      revealedComplete: false,
      revealedIncompleteReason: 'rescan-threw',
    });
  });

  it('a hanging rescan is bounded and reported as rescan-timeout', async () => {
    setup();
    // Fake time, not wall-clock time: each rescan's budget is a `setTimeout`
    // measured with `performance.now()`, and the settle between the two calls
    // waits one animation frame. Faking exactly those makes every reported
    // duration exact.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'],
    });
    const run = track(
      forcePseudoState(el('header'), 'hover', {
        registry: {
          getAllElements: () => [{ id: 'header', element: el('header') }],
          rescan: () => new Promise<{ rescanners: number }>(() => undefined),
        },
      })
    );
    // Two bounded calls, not an unbounded wait: the baseline call is abandoned
    // at its 250ms budget, the settle then waits one frame (fake frames fall on
    // a 16ms grid, so the next one is at 256ms), and the post-settle call is
    // abandoned at its own budget, 506ms in. Still pending 1ms before that ...
    const settleFrameMs = 16 - (RESCAN_TIMEOUT_MS % 16); // fake rAF fires on a 16 ms grid
    await vi.advanceTimersByTimeAsync(2 * RESCAN_TIMEOUT_MS + settleFrameMs - 1);
    expect(run.state, run.why).toBe('pending');
    // ... and settled at it.
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const report = await run.result;
    expect(report).toMatchObject({
      revealedComplete: false,
      revealedIncompleteReason: 'rescan-timeout',
      rescanMs: 2 * RESCAN_TIMEOUT_MS,
      settleMs: settleFrameMs,
    });
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('a rescan whose SYNCHRONOUS scan overruns the budget is rescan-timeout, though its registrations landed', async () => {
    // This test busy-waits on `performance.now()`. On a fake clock leaked from
    // an earlier test that clock never advances, and the loop below would spin
    // past every timeout: refuse to start instead.
    expect(
      vi.isFakeTimers(),
      'a fake clock leaked into this busy-wait test, whose loop would never end'
    ).toBe(false);
    setup();
    const registered = new Map<string, Element>([['header', el('header')]]);
    let calls = 0;
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => Array.from(registered, ([id, element]) => ({ id, element })),
        // The shape of `UIBridgeRegistry.requestDiscoveryRescan`: all the work
        // is synchronous and the promise is already settled when it returns.
        rescan: () => {
          calls += 1;
          if (calls === 2) {
            const end = performance.now() + RESCAN_TIMEOUT_MS + 50;
            while (performance.now() < end) {
              // a slow synchronous scan
            }
            registered.set('late', el('late'));
          }
          return Promise.resolve({ rescanners: 1 });
        },
      },
    });
    expect(report).toMatchObject({
      rescanners: 1,
      revealedComplete: false,
      revealedIncompleteReason: 'rescan-timeout',
    });
    // A lower bound on real time, and it stays: the busy loop above spins on the
    // same `performance.now()` clock `runRescan` measures with, so the call is
    // at least RESCAN_TIMEOUT_MS + 50 long by construction. Load can only
    // lengthen it, never push it under.
    expect(report.rescanMs).toBeGreaterThanOrEqual(RESCAN_TIMEOUT_MS + 50);
    // Late, not lost: what it registered is still reported.
    expect(report.revealed).toEqual([expect.objectContaining({ id: 'late', appeared: true })]);
  });

  it('a baseline that ran no rescanner is never a complete reveal, even when the post-settle call ran one', async () => {
    freezeRescanClock();
    setup();
    const d = discovery(['rest', 'late']);
    let calls = 0;
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: d.source.getAllElements,
        // No discovery installed for the baseline; one installed by the
        // post-settle call (a provider that mounted in between).
        rescan: () => {
          calls += 1;
          if (calls === 1) return { rescanners: 0 };
          return d.source.rescan!();
        },
      },
    });
    expect(report).toMatchObject({
      rescanners: 1,
      revealedComplete: false,
      revealedIncompleteReason: 'no-baseline-rescanner',
    });
    // Exactly the false `appeared` the flag exists for: `#rest` drew at rest.
    expect(report.revealed.map((r) => r.id).sort()).toEqual(['late', 'rest']);
  });

  it('after a replaced release the baseline rescan runs, so it never sees the old hold', async () => {
    setup();
    const d = discovery(['late']);
    const marks = (): number => document.querySelectorAll(`[${ATTR}]`).length;
    const source: ForcedPseudoElementSource = {
      getAllElements: d.source.getAllElements,
      rescan: () => {
        d.log.push(`rescan:marks=${marks()}`);
        return d.source.rescan!();
      },
    };
    // The replaced release sends the leave events a real pointer would.
    el('g').addEventListener('mouseleave', () => d.log.push('release:leave'));
    await forcePseudoState(el('header'), 'hover', { registry: source });
    const chain = composedAncestry(el('header')).length;
    const second = await forcePseudoState(el('header'), 'hover', { registry: source });
    expect(second.replaced).toMatchObject({ released: true, reason: 'replaced' });
    const calls = d.log.filter((e) => e !== 'getAllElements' && e !== 'rescan');
    expect(calls).toEqual([
      'rescan:marks=0',
      `rescan:marks=${chain}`,
      'release:leave',
      'rescan:marks=0',
      `rescan:marks=${chain}`,
    ]);
  });

  it('rescanners: 0 is reported as is, and never as a complete reveal', async () => {
    freezeRescanClock();
    setup();
    const none = await forcePseudoState(el('header'), 'hover', {
      registry: { getAllElements: () => [], rescan: () => ({ rescanners: 0 }) },
    });
    expect(none).toMatchObject({
      rescanners: 0,
      revealedComplete: false,
      revealedIncompleteReason: 'no-rescanner',
    });
    // A source without `rescan` computes `revealed` exactly as before, and says
    // no discovery ran.
    const plain = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => [
          { id: 'header', element: el('header') },
          { id: 'late', element: el('late') },
        ],
      },
    });
    expect(plain.revealed).toEqual([
      expect.objectContaining({
        id: 'late',
        appeared: false,
        changes: [
          { property: 'opacity', before: '0', after: '1' },
          { property: 'effective-opacity', before: '0', after: '1' },
        ],
      }),
    ]);
    expect(plain).toMatchObject({
      rescanners: 0,
      revealedComplete: false,
      revealedIncompleteReason: 'no-rescanner',
    });
  });

  it('revealSourceOf adapts a registry, and degrades to no rescan when the registry has none', async () => {
    let rescans = 0;
    const withRescan = revealSourceOf({
      getAllElements: () => [],
      requestDiscoveryRescan: async () => {
        rescans += 1;
        return { rescanners: 2 };
      },
    });
    expect(await withRescan.rescan!()).toEqual({ rescanners: 2 });
    expect(rescans).toBe(1);
    // A registry from an SDK copy that predates the method.
    const older = revealSourceOf({ getAllElements: () => [] });
    expect(older.rescan).toBeUndefined();
  });
});

describe('forcePseudoState — a reveal through an ancestor opacity (Phase 5d, jsdom)', () => {
  let style: HTMLStyleElement | null = null;
  let root: HTMLDivElement | null = null;

  // `#kid` has its OWN opacity at 1; its container `.fade` is at `opacity: 0`
  // until the group is hovered. `#stuckKid` is in a container the hover never
  // reveals. `#nestedKid` sits under `.fade` and a half-opacity inner wrapper.
  function setup(kids = 1): void {
    style = document.createElement('style');
    style.textContent = `.fade { opacity: 0; } .group:hover .fade { opacity: 1; } .stuck { opacity: 0; }`;
    document.head.appendChild(style);
    root = document.createElement('div');
    const extra = Array.from(
      { length: kids - 1 },
      (_, i) => `<button id="kid${i + 2}">k</button>`
    ).join('');
    root.innerHTML =
      `<div class="group" id="g"><span id="header">h</span>` +
      `<div class="fade" id="fade"><button id="kid">k</button>${extra}` +
      `<div id="half" style="opacity: 0.5"><button id="nestedKid">n</button></div></div>` +
      `<div class="stuck" id="stuck"><button id="stuckKid">s</button></div></div>`;
    document.body.appendChild(root);
  }

  const el = (id: string): HTMLElement => document.getElementById(id)!;
  const registryOf = (ids: string[]): ForcedPseudoElementSource => ({
    getAllElements: () => ids.map((id) => ({ id, element: el(id) })),
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    try {
      await resetForcedPseudoState();
    } finally {
      style?.remove();
      root?.remove();
      style = null;
      root = null;
    }
  });

  it('a registered child whose container fades in is revealed through effective-opacity alone (appeared: false)', async () => {
    setup();
    // jsdom serves an unset opacity as ''; the child's own value never reads 0.
    expect(getComputedStyle(el('kid')).opacity).not.toBe('0');
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: registryOf(['header', 'kid']),
    });
    expect(report.revealed).toEqual([
      expect.objectContaining({
        id: 'kid',
        appeared: false,
        // Its own four computed values never change.
        changes: [{ property: 'effective-opacity', before: '0', after: '1' }],
      }),
    ]);
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('verified');
    expect(release.drift).toEqual([]);
    expect(release.checked).toEqual(
      expect.arrayContaining([
        { id: 'kid', appeared: false, verdict: 'pass' },
        { id: 'header', appeared: false, verdict: 'pass' },
      ])
    );
  });

  it('the value is the PRODUCT over the chain: 0 -> 0.5 under a half-opacity wrapper', async () => {
    setup();
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: registryOf(['header', 'nestedKid']),
    });
    expect(report.revealed).toEqual([
      expect.objectContaining({
        id: 'nestedKid',
        changes: [{ property: 'effective-opacity', before: '0', after: '0.5' }],
      }),
    ]);
  });

  it('a child under a container the hover does not reveal is not reported, while its revealed sibling is', async () => {
    setup();
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: registryOf(['header', 'kid', 'stuckKid']),
    });
    // `#kid` reveals in the same pass; `#stuckKid` stays under `.stuck`.
    expect(report.revealed.map((r) => r.id)).toEqual(['kid']);
  });

  it('a newly registered child is dropped while an ancestor still draws nothing, and kept (null -> 1) once it draws', async () => {
    setup();
    const registered = new Map<string, Element>([['header', el('header')]]);
    let calls = 0;
    const report = await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => Array.from(registered, ([id, element]) => ({ id, element })),
        rescan: () => {
          calls += 1;
          if (calls === 2) {
            registered.set('kid', el('kid'));
            registered.set('stuckKid', el('stuckKid'));
          }
          return { rescanners: 1 };
        },
      },
    });
    // `#stuckKid`'s own opacity is 1 but its container paints nothing.
    expect(report.revealed.map((r) => r.id)).toEqual(['kid']);
    expect(report.revealed[0]).toMatchObject({
      appeared: true,
      changes: expect.arrayContaining([
        { property: 'effective-opacity', before: null, after: '1' },
      ]),
    });
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('verified');
    expect(release.checked).toEqual(
      expect.arrayContaining([{ id: 'kid', appeared: true, verdict: 'pass' }])
    );
  });

  it('release verifies effective-opacity: a container pinned open during the hold is restored_with_drift', async () => {
    setup();
    await forcePseudoState(el('header'), 'hover', { registry: registryOf(['header', 'kid']) });
    // The page pins the container open for good: the child draws after release.
    el('fade').style.opacity = '1';
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('restored_with_drift');
    expect(release.drift).toEqual([
      { id: 'kid', property: 'effective-opacity', before: '0', after: '1' },
    ]);
    expect(release.checked).toEqual(
      expect.arrayContaining([{ id: 'kid', appeared: false, verdict: 'drift' }])
    );
  });

  it('an appeared child still drawing through its ancestor after release is drift on effective-opacity', async () => {
    setup();
    const registered = new Map<string, Element>([['header', el('header')]]);
    let calls = 0;
    await forcePseudoState(el('header'), 'hover', {
      registry: {
        getAllElements: () => Array.from(registered, ([id, element]) => ({ id, element })),
        rescan: () => {
          calls += 1;
          if (calls === 2) registered.set('kid', el('kid'));
          return { rescanners: 1 };
        },
      },
    });
    el('fade').style.opacity = '1';
    el('kid').getBoundingClientRect = () => new DOMRect(0, 0, 40, 20);
    const release = await releaseForcedPseudoState('explicit');
    expect(release.restore).toBe('restored_with_drift');
    expect(release.drift).toEqual(
      expect.arrayContaining([
        { id: 'kid', property: 'effective-opacity', before: null, after: '1' },
      ])
    );
  });

  it('getComputedStyle cost grows with registered elements, not with registered x ancestors (one memo per pass)', async () => {
    const countFor = async (kids: number): Promise<number> => {
      setup(kids);
      const ids = ['header', 'kid', ...Array.from({ length: kids - 1 }, (_, i) => `kid${i + 2}`)];
      const spy = vi.spyOn(window, 'getComputedStyle');
      await forcePseudoState(el('header'), 'hover', { registry: registryOf(ids) });
      await releaseForcedPseudoState('explicit');
      const n = spy.mock.calls.length;
      spy.mockRestore();
      await __resetForcedPseudoStateForTest();
      style?.remove();
      root?.remove();
      return n;
    };
    const small = await countFor(2);
    const large = await countFor(12);
    const passes = 3; // before, after, verify: three separate memos
    const perElementPerPass = 2; // its own style, and its own link in the chain
    // Each extra child adds its own two reads per pass; its ancestors are cached.
    expect(large - small).toBeLessThanOrEqual(10 * passes * perElementPerPass);
  });
});
