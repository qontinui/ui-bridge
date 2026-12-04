/**
 * One rule for every role QUERY surface (`roleForMatching`): an element's role
 * for matching a requested role is its first recognised ARIA token (any case),
 * else the attribute as written, lower-cased, so an author's custom role stays
 * matchable; a site's implicit role comes after. Exercised through each
 * surface's entry point: `UIQuery.withRole`, `UIBridgeRegistry.searchElements`,
 * and `SearchEngine.search` (which scores by the rule but REPORTS the role as
 * written).
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (review round 1).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requestedRole, roleAttrForMatching, roleForMatching } from '../aria-role';
import { applyCanonicalFindFilter } from '../find-filter';
import { UIQuery } from '../query-builder';
import { UIBridgeRegistry } from '../registry';
import { SearchEngine } from '../../ai/search-engine';

let registry: UIBridgeRegistry;

beforeEach(() => {
  registry = new UIBridgeRegistry();
});

afterEach(() => {
  document.body.innerHTML = '';
});

function registerDiv(id: string, role: string, text = id): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', role);
  el.textContent = text;
  document.body.appendChild(el);
  registry.registerElement(id, el, { type: 'generic' });
  return el;
}

describe('roleAttrForMatching / roleForMatching', () => {
  it('reads the first recognised token, else the value as written, lower-cased', () => {
    expect(roleAttrForMatching('x-custom Button')).toBe('button');
    expect(roleAttrForMatching(' X-Custom ')).toBe('x-custom');
    expect(roleAttrForMatching('')).toBe(null);
    expect(roleAttrForMatching(null)).toBe(null);
    const el = document.createElement('div');
    el.setAttribute('role', 'Navigation');
    expect(roleForMatching(el)).toBe('navigation');
  });
});

describe('requestedRole: one normalization for the role a caller asks for', () => {
  it('reads a request by the element-side rule; blank is no role', () => {
    expect(requestedRole(' Button ')).toBe('button');
    expect(requestedRole('x-custom button')).toBe('button');
    expect(requestedRole(' X-Custom ')).toBe('x-custom');
    expect(requestedRole('   ')).toBe(null);
    expect(requestedRole(undefined)).toBe(null);
  });

  it('the find filter matches a button for a requested role of " button"', () => {
    const elements = [
      { id: 'save', type: 'button' as const, role: 'button', state: {} },
      { id: 'nav', type: 'generic' as const, role: 'navigation', state: {} },
    ];
    expect(applyCanonicalFindFilter(elements, { role: ' button' }).map((e) => e.id)).toEqual([
      'save',
    ]);
  });

  it('withRole, registry search and SearchEngine trim the requested role too', () => {
    const el = registerDiv('btn', 'button', 'Go');
    registerDiv('other', 'region');
    expect(UIQuery.from(registry).withRole(' Button ').allDom()).toEqual([el]);
    const hits = registry.searchElements({ role: ' button ', fuzzy: true });
    expect(hits.map((r) => r.element.id)).toEqual(['btn']);
    const engine = new SearchEngine({ includeHidden: true });
    engine.updateElements(registry.getAllElements());
    expect(engine.search({ role: ' BUTTON ' }).bestMatch?.scores.role).toBe(1);
  });
});

describe('UIQuery.withRole uses the one role-query rule', () => {
  it('withRole(\'x-custom\') matches a role="x-custom" element', () => {
    const el = registerDiv('custom', 'x-custom');
    expect(UIQuery.from(registry).withRole('x-custom').allDom()).toEqual([el]);
  });

  it('withRole(\'button\') matches a role="x-custom Button" element', () => {
    const el = registerDiv('btn', 'x-custom Button');
    registerDiv('other', 'x-custom');
    expect(UIQuery.from(registry).withRole('button').allDom()).toEqual([el]);
  });
});

describe('UIBridgeRegistry.searchElements scores role by the one rule', () => {
  it('finds a role="x-custom" element by role x-custom', () => {
    registerDiv('custom', 'x-custom');
    registerDiv('plain', 'region');
    // `fuzzy` keeps jsdom's zero-rect (not visible) elements in the search.
    const results = registry.searchElements({ role: 'x-custom', fuzzy: true });
    expect(results.map((r) => r.element.id)).toEqual(['custom']);
    expect(results[0].scores.role).toBe(1);
  });
});

describe('UIBridgeRegistry.searchElements reads the registered row role', () => {
  it('an <a href> registered as a button matches and reports link, not button', () => {
    const a = document.createElement('a');
    a.setAttribute('href', '/next');
    a.textContent = 'Next';
    document.body.appendChild(a);
    registry.registerElement('next', a, { type: 'button' });

    const links = registry.searchElements({ role: 'link', fuzzy: true });
    expect(links.map((r) => r.element.id)).toEqual(['next']);
    expect(links[0].element.role).toBe('link');
    expect(registry.searchElements({ role: 'button', fuzzy: true })).toEqual([]);
  });
});

describe('SearchEngine.search over registered elements', () => {
  let engine: SearchEngine;

  beforeEach(() => {
    // `includeHidden` — jsdom reports a zero rect for everything.
    engine = new SearchEngine({ includeHidden: true });
  });

  it('matches a role="x-custom" element by role x-custom', () => {
    registerDiv('custom', 'x-custom', 'Custom');
    registerDiv('plain', 'region', 'Plain');
    engine.updateElements(registry.getAllElements());

    const response = engine.search({ role: 'x-custom' });

    expect(response.bestMatch?.element.id).toBe('custom');
    expect(response.bestMatch?.scores.role).toBe(1);
  });

  it('scores role="x-custom Button" as a button and reports the role as written', () => {
    registerDiv('custom-btn', 'x-custom Button', 'Go');
    engine.updateElements(registry.getAllElements());

    const response = engine.search({ role: 'button' });

    expect(response.bestMatch?.element.id).toBe('custom-btn');
    expect(response.bestMatch?.scores.role).toBe(1);
    expect(response.bestMatch?.element.role).toBe('x-custom Button');
  });
});

describe('a role a result reports finds its own element again', () => {
  it('withRole, registry search, SearchEngine and the find filter round-trip role="x-custom Button"', () => {
    const el = registerDiv('custom-btn', 'x-custom Button', 'Go');
    registerDiv('other', 'region', 'Other');
    const engine = new SearchEngine({ includeHidden: true });
    engine.updateElements(registry.getAllElements());
    const reported = engine.search({ role: 'button' }).bestMatch?.element.role;
    expect(reported).toBe('x-custom Button');

    expect(UIQuery.from(registry).withRole(reported!).allDom()).toEqual([el]);
    const hits = registry.searchElements({ role: reported!, fuzzy: true });
    expect(hits.map((r) => r.element.id)).toEqual(['custom-btn']);
    expect(engine.search({ role: reported! }).bestMatch?.scores.role).toBe(1);
    const rows = [{ id: 'custom-btn', type: 'generic' as const, role: reported!, state: {} }];
    expect(applyCanonicalFindFilter(rows, { role: reported! }).map((e) => e.id)).toEqual([
      'custom-btn',
    ]);
  });
});

// A blank requested role names no role, so it constrains nothing — on the find
// filter and on `withRole` alike. NBSP is not ASCII whitespace: a value of one
// NBSP is a (custom) role that no element here has, so it filters to nothing.
describe('a blank requested role constrains nothing', () => {
  const BLANKS = ['', '   ', '\t\n'];
  const NBSP = '\u00A0';

  const rows = [
    { id: 'save', type: 'button' as const, role: 'button', state: {} },
    { id: 'box', type: 'generic' as const, state: {} },
    { id: 'custom', type: 'generic' as const, role: 'x-custom', state: {} },
  ];

  function registerMixed(): HTMLElement[] {
    const button = document.createElement('button');
    button.textContent = 'Save';
    document.body.appendChild(button);
    registry.registerElement('save', button, { type: 'button' });
    const plain = document.createElement('div');
    plain.textContent = 'Box';
    document.body.appendChild(plain);
    registry.registerElement('box', plain, { type: 'generic' });
    const custom = registerDiv('custom', 'x-custom');
    return [button, plain, custom];
  }

  it.each(BLANKS)('the find filter returns every row for role %j', (role) => {
    const unfiltered = applyCanonicalFindFilter(rows, {}).map((e) => e.id);
    expect(unfiltered).toEqual(['save', 'box', 'custom']);
    expect(applyCanonicalFindFilter(rows, { role }).map((e) => e.id)).toEqual(unfiltered);
  });

  it.each(BLANKS)('withRole(%j) returns every registered element', (role) => {
    const all = registerMixed();
    expect(UIQuery.from(registry).withRole(role).allDom()).toEqual(UIQuery.from(registry).allDom());
    expect(UIQuery.from(registry).withRole(role).allDom()).toHaveLength(all.length);
  });

  it('an NBSP role is a role: the find filter matches nothing', () => {
    expect(applyCanonicalFindFilter(rows, { role: NBSP })).toEqual([]);
  });

  it('an NBSP role is a role: withRole matches nothing', () => {
    registerMixed();
    expect(UIQuery.from(registry).withRole(NBSP).allDom()).toEqual([]);
  });
});
