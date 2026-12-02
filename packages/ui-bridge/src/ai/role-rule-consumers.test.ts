/**
 * The `ai/` readers of an element's role read it by the one role rule
 * (`core/aria-role`): the first recognised token wins and matching is ASCII
 * case-insensitive, so `x-custom Link` is a link and `LIN\u212A` (KELVIN SIGN)
 * is not. Each of these sites used to fold the raw role with a Unicode
 * `toLowerCase`, which applies no token rule and folds the KELVIN SIGN to `k`.
 *
 * Plan: 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 3).
 */

import { describe, expect, it } from 'vitest';
import type { AIDiscoveredElement } from './types';
import type { DiscoveredElement } from '../control/types';
import { isNavigationElement } from './navigation-map';
import { classifyRegionType } from './region-segmentation';
import { matchElements } from './cross-app-diff';
import { SearchEngine } from './search-engine';
import { extractStructuredData } from './table-extraction';

function aiElement(fields: Partial<AIDiscoveredElement>): AIDiscoveredElement {
  return {
    id: 'el',
    type: 'custom',
    tagName: 'div',
    actions: [],
    registered: true,
    state: {
      visible: true,
      enabled: true,
      focused: false,
      rect: { x: 100, y: 100, width: 80, height: 30 },
    },
    description: '',
    aliases: [],
    suggestedActions: [],
    ...fields,
  } as unknown as AIDiscoveredElement;
}

describe('navigation-map isNavigationElement', () => {
  it('a token-list role is read by its first recognised token', () => {
    expect(isNavigationElement(aiElement({ role: 'x-custom Link' }))).toBe(true);
  });

  it('a KELVIN SIGN is not folded to k, so LIN\\u212A is not a link', () => {
    expect(isNavigationElement(aiElement({ role: 'LIN\u212A' }))).toBe(false);
  });
});

describe('region-segmentation classifyRegionType', () => {
  it('a token-list role is read by its first recognised token', () => {
    expect(classifyRegionType(aiElement({ role: 'x-custom Navigation' }), 0.5, 0.5)).toEqual({
      type: 'navigation',
      confidence: 0.95,
    });
  });

  it('an unrecognised role stays matchable as written (nav)', () => {
    expect(classifyRegionType(aiElement({ role: 'NAV' }), 0.5, 0.5).type).toBe('navigation');
  });
});

describe('cross-app-diff matchElements', () => {
  it('pairs two elements whose roles name the same first recognised token', () => {
    const pairs = matchElements(
      [aiElement({ id: 'src', role: 'Button' })],
      [aiElement({ id: 'tgt', role: 'x-custom button' })]
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({
      sourceId: 'src',
      targetId: 'tgt',
      matchStrategy: 'role-position',
    });
  });
});

describe('search-engine role inference from the kind', () => {
  function row(id: string, type: string, tagName: string): DiscoveredElement {
    return {
      id,
      type,
      label: id,
      tagName,
      actions: ['click'],
      registered: false,
      state: {
        visible: true,
        enabled: true,
        focused: false,
        textContent: '',
        rect: { x: 0, y: 0, width: 100, height: 30 },
        attributes: {},
      },
    } as unknown as DiscoveredElement;
  }

  function roleScore(element: DiscoveredElement, role: string): number | undefined {
    const engine = new SearchEngine();
    const response = engine.search({ role }, [element]);
    return response.results.find((r) => r.element.id === element.id)?.scores.role;
  }

  it('an input kind with no role is inferred a textbox, by the kind map', () => {
    expect(roleScore(row('field', 'input', 'div'), 'textbox')).toBe(0.8);
  });

  // This pins the fallback for a type that is not a kind (`ariaRoleFromAttr`
  // on the type): it fails if the fallback is removed and the kind map alone
  // is read. It is not a regression test of the old fold — the base's
  // `type.toLowerCase()` passed it too.
  it('a type that names an ARIA role itself (a content heading) is inferred that role', () => {
    expect(roleScore(row('title', 'heading', 'div'), 'heading')).toBe(0.8);
  });
});

describe('table-extraction extractStructuredData list candidates', () => {
  it('a token-list role is read by its first recognised token', () => {
    const items = [0, 1, 2].map((i) =>
      aiElement({
        id: `opt${i}`,
        role: 'x-custom Option',
        state: {
          visible: true,
          enabled: true,
          focused: false,
          textContent: `Option ${i}`,
          rect: { x: 10, y: 100 + i * 40, width: 80, height: 30 },
        } as never,
      })
    );
    expect(extractStructuredData(items).lists).toHaveLength(1);
  });
});
