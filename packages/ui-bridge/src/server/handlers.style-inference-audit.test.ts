/**
 * The direct server transport (`createHandlers`) with a DOM: an empty
 * registry answers UNKNOWN on both inference routes, and `/design/audit`
 * resolves `rem` against the page's measured root font size — the figure
 * drift uses — rather than a fixed 16px. Plan:
 * 2026-11-13-ui-bridge-infers-a-draft-style-guide-and-token-drift-from-computed-styles.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeDOMRectList } from './__fixtures__/dom-rect-list';
import { STYLE_GUIDE_VERSION, type StyleGuideConfig } from '../specs/style-types';
import type { DesignAuditResponse, StyleGuideDesignAuditReport } from '../specs/design-audit-core';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

/** The style-guide report a guided audit answers; any other answer fails the test. */
function styleGuideReport(data: DesignAuditResponse | undefined): StyleGuideDesignAuditReport {
  if (data?.mode !== 'style-guide') {
    throw new Error(`expected a style-guide audit report, got ${String(data?.mode)}`);
  }
  return data;
}

function registryOf(elements: Array<{ id: string; element: HTMLElement }>): RegistryLike {
  return fakeRegistryLike({
    getAllElements: () => elements.map((e) => ({ ...e, type: 'div', label: e.id })),
  });
}

const guide: StyleGuideConfig = {
  version: STYLE_GUIDE_VERSION,
  name: 'rem',
  tokens: {
    colors: {},
    typography: {
      fontFamilies: {},
      fontSizes: {},
      fontWeights: {},
      lineHeights: {},
      letterSpacings: {},
    },
    spacing: { md: '1rem' },
    borderRadius: {},
    shadows: {},
    breakpoints: {},
  },
  rules: [
    {
      id: 'pad',
      constraints: [{ type: 'tokenRef', property: 'paddingTop', tokenPath: 'spacing.md' }],
    },
  ],
};

afterEach(() => {
  document.documentElement.style.fontSize = '';
  document.body.innerHTML = '';
});

describe('createHandlers style routes', () => {
  it('an empty registry answers status empty and verdict unknown', async () => {
    const handlers = createHandlers(registryOf([]), makeActionExecutorLike());
    const inferred = await handlers.inferStyleGuide!({});
    expect(inferred.success).toBe(true);
    expect((inferred.data as { status: string }).status).toBe('empty');
    const drift = await handlers.diffDesignTokens!({ tokens: { colors: { a: '#000000' } } });
    expect(drift.success).toBe(true);
    expect((drift.data as { verdict: string }).verdict).toBe('unknown');
  });

  it('the audit resolves rem at the measured root font size', async () => {
    document.documentElement.style.fontSize = '20px';
    const div = document.createElement('div');
    div.style.paddingTop = '20px';
    document.body.appendChild(div);
    const handlers = createHandlers(
      registryOf([{ id: 'a', element: div }]),
      makeActionExecutorLike()
    );
    const report = await handlers.runDesignAudit!({ guide });
    expect(report.success).toBe(true);
    expect(styleGuideReport(report.data).outcome).toBe('passed');
    expect(styleGuideReport(report.data).outcomeCounts).toEqual({
      passed: 1,
      failed: 0,
      unknown: 0,
    });
  });

  it('a caller-supplied rootFontSizePx wins over the measured one', async () => {
    document.documentElement.style.fontSize = '20px';
    const div = document.createElement('div');
    div.style.paddingTop = '20px';
    document.body.appendChild(div);
    const handlers = createHandlers(
      registryOf([{ id: 'a', element: div }]),
      makeActionExecutorLike()
    );
    const report = await handlers.runDesignAudit!({ guide, rootFontSizePx: 16 });
    expect(styleGuideReport(report.data).outcome).toBe('failed');
  });
});

describe('createHandlers heuristic audit coverage', () => {
  function styled<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    style: Partial<CSSStyleDeclaration>
  ): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    Object.assign(el.style, { fontSize: '16px', ...style });
    document.body.appendChild(el);
    return el;
  }

  /** Give `el` a laid-out box of `width` x `height` (jsdom lays nothing out). */
  function laidOut(el: HTMLElement, width: number, height: number): void {
    const box: DOMRect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      width,
      height,
      right: width,
      bottom: height,
      toJSON: () => ({}),
    };
    el.getBoundingClientRect = () => box;
    el.getClientRects = () => makeDOMRectList([box]);
  }

  function registryOfTyped(rows: Array<[string, HTMLElement, string]>): RegistryLike {
    return fakeRegistryLike({
      getAllElements: () => rows.map(([id, element, type]) => ({ id, element, type, label: id })),
    });
  }

  it('reports one measured row per heuristic, and counts what it could not judge', async () => {
    const see = styled('div', { color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' });
    const through = styled('div', { color: 'rgb(0, 0, 0)', backgroundColor: 'transparent' });
    const pick = styled('select', { color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' });
    const tick = styled('input', { color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' });
    laidOut(tick, 30, 30);
    const registry = registryOfTyped([
      ['see', see, 'div'],
      ['through', through, 'div'],
      ['pick', pick, 'select'],
      ['tick', tick, 'checkbox'],
    ]);
    const res = await createHandlers(registry, makeActionExecutorLike()).runDesignAudit!({});
    expect(res.success).toBe(true);
    const report = res.data!;
    if (report.mode !== 'heuristic') throw new Error('expected heuristic mode');
    expect(report.heuristicCoverage).toEqual([
      { heuristic: 'contrast', status: 'measured', checked: 3, notMeasured: 1 },
      { heuristic: 'select-dark-mode', status: 'measured', checked: 1, notMeasured: 0 },
      { heuristic: 'font-size', status: 'measured', checked: 4, notMeasured: 0 },
      { heuristic: 'touch-target', status: 'measured', checked: 1, notMeasured: 0 },
    ]);
    // The transparent background produced no contrast finding; the checkbox,
    // a touch target since the web adapter widened past button/link, is
    // laid out at 30x30 and is reported.
    expect(report.issues).toEqual([
      expect.objectContaining({
        element: 'tick',
        issue: 'Touch target too small: 30x30px (min 44x44)',
      }),
    ]);
  });

  it('a touch target with no box (hidden, not laid out) is not measured, never 0x0', async () => {
    const hidden = styled('button', {
      color: 'rgb(0, 0, 0)',
      backgroundColor: 'rgb(255, 255, 255)',
      display: 'none',
    });
    const unlaid = styled('button', {
      color: 'rgb(0, 0, 0)',
      backgroundColor: 'rgb(255, 255, 255)',
    });
    const zero = styled('button', { color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' });
    laidOut(zero, 0, 0);
    // A box with no client rects (as `display: contents` has) is no box either.
    const boxless = styled('button', {
      color: 'rgb(0, 0, 0)',
      backgroundColor: 'rgb(255, 255, 255)',
    });
    boxless.getBoundingClientRect = () => new DOMRect(0, 0, 30, 30);
    boxless.getClientRects = () => makeDOMRectList([]);
    const res = await createHandlers(
      registryOfTyped([
        ['hidden', hidden, 'button'],
        ['unlaid', unlaid, 'button'],
        ['zero', zero, 'button'],
        ['boxless', boxless, 'button'],
      ]),
      makeActionExecutorLike()
    ).runDesignAudit!({});
    const report = res.data!;
    if (report.mode !== 'heuristic') throw new Error('expected heuristic mode');
    expect(report.issues).toEqual([]);
    expect(report.heuristicCoverage[3]).toEqual({
      heuristic: 'touch-target',
      status: 'measured',
      checked: 0,
      notMeasured: 4,
    });
  });

  it('a <select> whose colours cannot be judged is select-dark-mode not measured', async () => {
    const pick = styled('select', { color: 'rgb(255, 255, 255)', backgroundColor: 'transparent' });
    const res = await createHandlers(
      registryOfTyped([['pick', pick, 'select']]),
      makeActionExecutorLike()
    ).runDesignAudit!({});
    const report = res.data!;
    if (report.mode !== 'heuristic') throw new Error('expected heuristic mode');
    expect(report.heuristicCoverage[1]).toEqual({
      heuristic: 'select-dark-mode',
      status: 'measured',
      checked: 0,
      notMeasured: 1,
    });
    expect(report.issues).toEqual([]);
  });
});
