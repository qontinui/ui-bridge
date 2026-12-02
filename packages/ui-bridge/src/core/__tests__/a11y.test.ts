/**
 * Stream-A A.5 — structural-accessibility populate helpers.
 *
 * These tests assert the canonical wire fields the SDK emits on every
 * `UIBridgeElement`: `role`, `tagName`, `ariaLabel`, `accessibleName`,
 * `text`. Spec-Check's matcher (Plan 02) consumes these directly and
 * must read identical values to whatever the runner serializes.
 *
 * Implementation lives in `../a11y.ts` (helpers) and `../registry.ts`
 * (`serializeRegisteredElement` populates from the live DOM node).
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  computeAriaLabel,
  computeAccessibleNameSafe,
  computeRoleSafe,
  computeVisibleText,
  registeredRowRole,
} from '../a11y';
import { getGlobalRegistry, resetGlobalRegistry } from '../registry';

// Plan 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (review
// round 3): the row role is recognised-first across the live element and the
// registration hint, so a recognised hint is not lost behind an unrecognised
// live token, and a live recognised role still beats a stale hint.
describe('registeredRowRole', () => {
  function div(role?: string): HTMLDivElement {
    const el = document.createElement('div');
    if (role !== undefined) el.setAttribute('role', role);
    document.body.appendChild(el);
    return el;
  }
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('a recognised hint beats an unrecognised live token', () => {
    expect(registeredRowRole(div('x-a'), 'button')).toBe('button');
  });

  // Review round 7: the W3C role (explicit, then the tag's implicit role)
  // beats the registration hint, which may come from data-ui-bridge-role.
  function el(tag: string, attrs: Record<string, string> = {}): HTMLElement {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    document.body.appendChild(e);
    return e;
  }

  it('the implicit role of an <a href> beats a hint', () => {
    expect(registeredRowRole(el('a', { href: '#x' }), 'button')).toBe('link');
  });

  it('the implicit role of an <li> beats a hint', () => {
    expect(registeredRowRole(el('li'), 'menuitem')).toBe('listitem');
  });

  it('a data-ui-bridge-role content role does not override an <a href>', () => {
    // As auto-register passes it: the hint is the data-ui-bridge-role value.
    const a = el('a', { href: '#x', 'data-ui-bridge-role': 'generic' });
    expect(registeredRowRole(a, a.getAttribute('data-ui-bridge-role') ?? undefined)).toBe('link');
  });

  it('with no hint an <a href> is its implicit link', () => {
    expect(registeredRowRole(el('a', { href: '#x' }), undefined)).toBe('link');
  });

  it('with no hint a native <button> is its implicit button', () => {
    expect(registeredRowRole(el('button'), undefined)).toBe('button');
  });

  // Review round 6: getRole's presentational-conflict rule is kept.
  it('a presentational role getRole discarded reads as the computed role', () => {
    expect(
      registeredRowRole(el('button', { role: 'presentation', 'aria-describedby': 'd' }), undefined)
    ).toBe('button');
  });

  it('a presentational role with no conflict stays presentation', () => {
    expect(registeredRowRole(el('div', { role: 'presentation' }), undefined)).toBe('presentation');
  });

  // Review round 8.
  it('a discarded presentation with no implicit role leaves the hint to answer', () => {
    expect(
      registeredRowRole(el('div', { role: 'presentation', 'aria-describedby': 'd' }), 'status')
    ).toBe('status');
  });

  it('a discarded presentation with no implicit role and no hint is no role', () => {
    expect(
      registeredRowRole(el('span', { role: 'presentation', 'aria-label': 'x' }), undefined)
    ).toBeUndefined();
  });

  it('an unrecognised role token does not hide the tag implicit role', () => {
    expect(registeredRowRole(el('a', { href: '#x', role: 'x-a' }), 'button')).toBe('link');
    expect(registeredRowRole(el('a', { href: '#x', role: 'x-a' }), undefined)).toBe('link');
    expect(registeredRowRole(el('button', { role: 'x-cta' }), undefined)).toBe('button');
  });

  // Review round 9: the implicit role is read from a fresh probe carrying only
  // the attributes getRole needs, never a clone — a clone of an <img> copies
  // `src` and starts a load even while detached.
  it('reads an <img role="x-a"> as img without creating an element that carries src', () => {
    const img = el('img', { role: 'x-a', src: 'x.png', alt: 'a' });
    const created: Element[] = [];
    const create = document.createElement.bind(document);
    const spy = vi.spyOn(document, 'createElement').mockImplementation(((
      tag: string,
      opts?: ElementCreationOptions
    ) => {
      const made = create(tag, opts);
      created.push(made);
      return made;
    }) as typeof document.createElement);
    const clone = vi.spyOn(img, 'cloneNode');
    try {
      expect(registeredRowRole(img, undefined)).toBe('img');
    } finally {
      spy.mockRestore();
    }
    expect(clone).not.toHaveBeenCalled();
    expect(created.map((e) => e.localName)).toEqual(['img']);
    expect(created.some((e) => e.hasAttribute('src'))).toBe(false);
    expect(created[0].getAttribute('alt')).toBe('a');
  });

  it('an unrecognised role token with no implicit role stays as written', () => {
    expect(registeredRowRole(el('div', { role: 'x-a' }), undefined)).toBe('x-a');
  });

  it('a blank hint is no role; a non-blank one keeps its casing', () => {
    expect(registeredRowRole(el('div'), '   ')).toBeUndefined();
    expect(registeredRowRole(el('div'), '')).toBeUndefined();
    expect(registeredRowRole(el('div'), 'X-Hint')).toBe('X-Hint');
  });

  it('a live recognised role beats a stale hint', () => {
    expect(registeredRowRole(div('link'), 'button')).toBe('link');
  });

  it('a hint token list reads as its first recognised token', () => {
    expect(registeredRowRole(div(), 'x-custom Button')).toBe('button');
  });

  it('an unrecognised live token is kept when the hint names no role', () => {
    expect(registeredRowRole(div('x-a'), undefined)).toBe('x-a');
    expect(registeredRowRole(div(), 'x-hint')).toBe('x-hint');
    expect(registeredRowRole(null, undefined)).toBeUndefined();
  });
});

describe('computeRoleSafe', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    document.body.removeChild(container);
  });

  it('returns explicit role when set', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'tab');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('tab');
  });

  // Plan 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 3):
  // the recognised-role fold is ASCII-only, so the KELVIN SIGN is not `k`.
  it('does not report role="LIN\\u212A" (KELVIN SIGN) as link', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'LIN\u212A');
    container.appendChild(el);
    expect(computeRoleSafe(el)).not.toBe('link');
    // Control: the ASCII upper-case spelling is a link.
    el.setAttribute('role', 'LINK');
    expect(computeRoleSafe(el)).toBe('link');
  });

  it('resolves implicit role for <button>', () => {
    const el = document.createElement('button');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('button');
  });

  it('resolves implicit role for <input type="checkbox">', () => {
    const el = document.createElement('input');
    el.type = 'checkbox';
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('checkbox');
  });

  it('returns undefined for a generic <div>', () => {
    const el = document.createElement('div');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBeUndefined();
  });

  it('takes the first recognised token of a role list (ARIA role fallback)', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-custom heading');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('heading');
  });

  it('keeps the raw token when a role list holds no recognised role', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-custom y-other');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('x-custom');
  });

  it('reports a recognised explicit role lower-cased, whatever its casing', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'Heading');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('heading');
  });

  it('lower-cases a recognised first token of a role list', () => {
    // getRole answers the first token as written (`Tab`); it is recognised, so
    // it is reported in the one spelling consumers compare.
    const el = document.createElement('div');
    el.setAttribute('role', 'Tab x-custom');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('tab');
  });

  it('lower-cases a mixed-case role reached through the fallback (regression guard)', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-custom Tab');
    container.appendChild(el);
    expect(computeRoleSafe(el)).toBe('tab');
  });

  it('known limit: a mixed-case presentation escapes the presentational-conflict rule of getRole', () => {
    // getRole discards `presentation` on an element carrying a global ARIA
    // attribute, comparing case-sensitively.
    const exact = document.createElement('button');
    exact.setAttribute('role', 'presentation');
    exact.setAttribute('aria-label', 'Schließen');
    const cased = document.createElement('button');
    cased.setAttribute('role', 'Presentation');
    cased.setAttribute('aria-label', 'Schließen');
    container.append(exact, cased);
    expect(computeRoleSafe(exact)).toBe('button');
    expect(computeRoleSafe(cased)).toBe('presentation');
  });
});

describe('computeAriaLabel', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    document.body.removeChild(container);
  });

  it('returns explicit aria-label', () => {
    const el = document.createElement('button');
    el.setAttribute('aria-label', 'Close dialog');
    container.appendChild(el);
    expect(computeAriaLabel(el)).toBe('Close dialog');
  });

  it('falls back to aria-labelledby (single id)', () => {
    const label = document.createElement('span');
    label.id = 'lbl';
    label.textContent = 'Username';
    container.appendChild(label);

    const input = document.createElement('input');
    input.setAttribute('aria-labelledby', 'lbl');
    container.appendChild(input);

    expect(computeAriaLabel(input)).toBe('Username');
  });

  it('falls back to aria-labelledby (multiple ids, joined by space)', () => {
    const first = document.createElement('span');
    first.id = 'first';
    first.textContent = 'Account';
    container.appendChild(first);

    const second = document.createElement('span');
    second.id = 'second';
    second.textContent = 'Email';
    container.appendChild(second);

    const input = document.createElement('input');
    input.setAttribute('aria-labelledby', 'first second');
    container.appendChild(input);

    expect(computeAriaLabel(input)).toBe('Account Email');
  });

  it('returns undefined when neither attribute is set', () => {
    const el = document.createElement('button');
    container.appendChild(el);
    expect(computeAriaLabel(el)).toBeUndefined();
  });

  it('collapses whitespace runs in the explicit label', () => {
    const el = document.createElement('button');
    el.setAttribute('aria-label', '  Save   the   file  ');
    container.appendChild(el);
    expect(computeAriaLabel(el)).toBe('Save the file');
  });
});

describe('computeAccessibleNameSafe', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    document.body.removeChild(container);
  });

  it('uses aria-label when present', () => {
    const el = document.createElement('button');
    el.setAttribute('aria-label', 'Submit form');
    el.textContent = 'Submit';
    container.appendChild(el);
    expect(computeAccessibleNameSafe(el)).toBe('Submit form');
  });

  it('falls back to text content for buttons without aria-label', () => {
    const el = document.createElement('button');
    el.textContent = 'OK';
    container.appendChild(el);
    expect(computeAccessibleNameSafe(el)).toBe('OK');
  });

  it('resolves associated <label for> for inputs', () => {
    const lbl = document.createElement('label');
    lbl.setAttribute('for', 'fld');
    lbl.textContent = 'Full name';
    container.appendChild(lbl);

    const input = document.createElement('input');
    input.id = 'fld';
    container.appendChild(input);

    expect(computeAccessibleNameSafe(input)).toBe('Full name');
  });

  it('returns undefined when no accessible name can be computed', () => {
    const el = document.createElement('div');
    container.appendChild(el);
    expect(computeAccessibleNameSafe(el)).toBeUndefined();
  });
});

describe('computeVisibleText', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    document.body.removeChild(container);
  });

  it('returns trimmed text content', () => {
    const el = document.createElement('p');
    el.textContent = '  Hello world  ';
    container.appendChild(el);
    expect(computeVisibleText(el)).toBe('Hello world');
  });

  it('collapses whitespace runs', () => {
    const el = document.createElement('p');
    el.textContent = 'Hello\n\n  world\t\ttoday';
    container.appendChild(el);
    expect(computeVisibleText(el)).toBe('Hello world today');
  });

  it('returns undefined for empty elements', () => {
    const el = document.createElement('span');
    container.appendChild(el);
    expect(computeVisibleText(el)).toBeUndefined();
  });
});

describe('serializeRegisteredElement (A.5 fields populate end-to-end)', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    resetGlobalRegistry();
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    document.body.removeChild(container);
    resetGlobalRegistry();
  });

  it('populates role, tagName, ariaLabel, accessibleName, text on the snapshot entry', () => {
    const registry = getGlobalRegistry();
    const btn = document.createElement('button');
    btn.setAttribute('aria-label', 'Save changes');
    btn.textContent = 'Save';
    container.appendChild(btn);

    registry.registerElement('save-btn', btn, { type: 'button', label: 'Save' });

    const snap = registry.createSnapshot();
    expect(snap.elements).toHaveLength(1);
    const el = snap.elements[0];

    expect(el.tagName).toBe('button');
    expect(el.role).toBe('button');
    expect(el.ariaLabel).toBe('Save changes');
    expect(el.accessibleName).toBe('Save changes');
    expect(el.text).toBe('Save');
  });

  it('emits the implicit role even without role= attribute', () => {
    const registry = getGlobalRegistry();
    const input = document.createElement('input');
    input.type = 'text';
    container.appendChild(input);

    registry.registerElement('email', input, { type: 'input' });

    const snap = registry.createSnapshot();
    expect(snap.elements[0].role).toBe('textbox');
  });

  it('omits ariaLabel / accessibleName / text when there is nothing to emit', () => {
    const registry = getGlobalRegistry();
    const div = document.createElement('div');
    container.appendChild(div);

    registry.registerElement('container', div, { type: 'custom' });

    const snap = registry.createSnapshot();
    const el = snap.elements[0];
    expect(el.ariaLabel).toBeUndefined();
    expect(el.accessibleName).toBeUndefined();
    expect(el.text).toBeUndefined();
  });
});
