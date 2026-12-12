/**
 * `aiSemanticSearch` filters by role through the one role-query rule
 * (`requestedRole` / `roleAttrForMatching` in `core/aria-role`): the first
 * recognised token, ASCII case-insensitive, and a blank requested role names
 * no role, so it leaves the results unfiltered.
 *
 * Plan: 2026-12-01-ui-bridge-559-role-rule-review-follow-ups (item 5).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import type { ElementType } from '../core/types';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

function makeHandlers() {
  const reg = getGlobalRegistry();
  const registryLike: RegistryLike = {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    getComponentState: (id) => reg.getComponentState?.(id) ?? null,
    createSnapshot: () => reg.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
  return createHandlers(
    registryLike,
    makeActionExecutorLike({ executeAction: async () => ({ success: true }) }),
    { idleDetection: false }
  );
}

function register(id: string, tag: string, role: string, label: string): void {
  const el = document.createElement(tag);
  el.setAttribute('role', role);
  el.textContent = label;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, {
    type: tag === 'a' ? 'link' : 'button',
    label,
    role,
  });
}

async function searchRows(role: string): Promise<Array<{ id: string; role?: string }>> {
  const res = (await makeHandlers().aiSemanticSearch!({ query: 'item', threshold: 0, role })) as {
    success: boolean;
    data?: { results: Array<{ element: { id: string; role?: string } }> };
  };
  expect(res.success).toBe(true);
  return res.data!.results.map((r) => ({ id: r.element.id, role: r.element.role }));
}

async function searchIds(role: string): Promise<string[]> {
  return (await searchRows(role)).map((r) => r.id).sort();
}

beforeEach(() => {
  resetGlobalRegistry();
  register('save', 'button', 'button', 'Save item');
  register('docs', 'a', 'link', 'Docs item');
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

describe('aiSemanticSearch role filter uses the one role rule', () => {
  it('a token-list role finds its first recognised token', async () => {
    expect(await searchIds('x-custom button')).toEqual(['save']);
  });

  it('a whitespace-only role leaves the results unfiltered', async () => {
    expect(await searchIds('   ')).toEqual(['docs', 'save']);
  });

  it('a KELVIN SIGN is not folded to k, so LIN\\u212A finds no link', async () => {
    expect(await searchIds('LIN\u212A')).toEqual([]);
    // Control: the ASCII spelling does find it.
    expect(await searchIds('LINK')).toEqual(['docs']);
  });

  // The element side is read by the same rule: an element whose role is a
  // mixed-case token list is found by the role its first recognised token names.
  // A <div> with no `role` attribute computes no role and `custom` implies
  // none, so the registration `role` option, which holds the token list alone,
  // is the only source of the row role.
  it('an element role token list is matched by its first recognised token', async () => {
    const el = document.createElement('div');
    el.textContent = 'Mixed item';
    document.body.appendChild(el);
    getGlobalRegistry().registerElement('mixed', el, {
      type: 'custom',
      label: 'Mixed item',
      role: 'x-custom Button',
    });
    expect(await searchIds('button')).toEqual(['mixed', 'save']);
  });
});

// Plan 2026-12-01-ui-bridge-role-rule-reaches-every-role-surface (Phase 2): the
// filter reads `semanticRole` of the row role and the kind — not the
// registration hint alone — and the result reports that same role. The row
// role's order: `registeredRowRole`'s docstring (`core/a11y`).
describe('aiSemanticSearch finds an element by its live or implicit role', () => {
  function registerBare(id: string, el: HTMLElement, type: ElementType, label: string): void {
    el.textContent = label;
    document.body.appendChild(el);
    getGlobalRegistry().registerElement(id, el, { type, label });
  }

  it('a native <button> and a <div role="button">, registered without the role option, are found by button', async () => {
    registerBare('native', document.createElement('button'), 'button', 'Native item');
    const div = document.createElement('div');
    div.setAttribute('role', 'button');
    // `custom` implies no role, so only the live attribute can make it a button.
    registerBare('divbutton', div, 'custom', 'Div item');
    expect(await searchIds('button')).toEqual(['divbutton', 'native', 'save']);
  });

  it('a native <button> registered as type custom is found by button', async () => {
    // `custom` implies no role and there is no `role` attribute, so only the
    // tag's implicit role (the computed role) makes it a button.
    registerBare('nativecustom', document.createElement('button'), 'custom', 'Native item');
    expect(await searchIds('button')).toEqual(['nativecustom', 'save']);
  });

  it('a <button role="x-cta"> registered as button is found by button', async () => {
    // An unrecognised `role` token falls back to the tag's implicit role: the
    // row role is the <button>'s `button` (`registeredRowRole`), so `x-cta`
    // does not hide it.
    const el = document.createElement('button');
    el.setAttribute('role', 'x-cta');
    registerBare('cta', el, 'button', 'Cta item');
    expect(await searchIds('button')).toEqual(['cta', 'save']);
  });

  it('a custom role with no implicit role behind it is found as written', async () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-cta');
    registerBare('ctadiv', el, 'custom', 'Cta item');
    expect(await searchIds('X-CTA')).toEqual(['ctadiv']);
  });

  // Intended (`semanticRole`'s order): a registered kind answers by its kind,
  // and an unrecognised token is not an ARIA role, so it is only the last
  // resort — a custom hint does not override the kind it was registered as.
  it('a custom hint on a registered button answers as the button, not the hint', async () => {
    const el = document.createElement('div');
    el.textContent = 'Hinted item';
    document.body.appendChild(el);
    getGlobalRegistry().registerElement('hinted', el, {
      type: 'button',
      label: 'Hinted item',
      role: 'x-h',
    });
    expect(await searchIds('button')).toEqual(['hinted', 'save']);
    expect(await searchIds('x-h')).toEqual([]);
    expect((await searchRows('button')).find((r) => r.id === 'hinted')?.role).toBe('button');
  });

  it('the live role attribute beats a stale registration hint', async () => {
    const div = document.createElement('div');
    div.setAttribute('role', 'link');
    div.textContent = 'Stale item';
    document.body.appendChild(div);
    getGlobalRegistry().registerElement('stale', div, {
      type: 'custom',
      label: 'Stale item',
      role: 'button',
    });
    expect(await searchIds('link')).toEqual(['docs', 'stale']);
    expect(await searchIds('button')).toEqual(['save']);
    // It reports the role it was found by, not the stale hint.
    expect((await searchRows('link')).find((r) => r.id === 'stale')?.role).toBe('link');
  });

  // A reported role passed back as a query finds its element again
  // (`requestedRole`'s round trip, `core/aria-role`).
  it('the reported role finds its element again', async () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-custom Tab');
    registerBare('tab', el, 'custom', 'Tab item');
    const reported = (await searchRows('tab')).find((r) => r.id === 'tab')?.role;
    expect(reported).toBe('tab');
    expect(await searchIds(reported!)).toEqual(['tab']);
  });
});

// Plan 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561
// (Phase 1, item 4): an element from another realm — an iframe's document —
// fails this realm's `instanceof Element` while being a live element. The
// producer reads it through the realm-safe `isDomElement`, so it reports its
// live role (not its registration hint or kind alone) and its label is
// scrubbed against its own redaction boundary.
describe('aiSemanticSearch reads a cross-realm element live', () => {
  function iframeDocument(): Document {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    return frame.contentDocument!;
  }

  it('an iframe <a href> registered as button reports its live link role', async () => {
    const doc = iframeDocument();
    const link = doc.createElement('a');
    link.setAttribute('href', '#docs');
    link.textContent = 'Frame item';
    doc.body.appendChild(link);
    // The precondition the test rests on: this realm's `instanceof` refuses it.
    expect(link instanceof Element).toBe(false);
    getGlobalRegistry().registerElement('framelink', link, {
      type: 'button',
      label: 'Frame item',
    });

    // W3C first: the tag's implicit role (`link`) beats the registered kind.
    expect(await searchIds('link')).toEqual(['docs', 'framelink']);
    expect(await searchIds('button')).toEqual(['save']);
    expect((await searchRows('link')).find((r) => r.id === 'framelink')?.role).toBe('link');
  });

  it('an iframe element inside a redaction boundary has its label scrubbed', async () => {
    const doc = iframeDocument();
    const boundary = doc.createElement('div');
    boundary.setAttribute('data-bridge-redact', 'true');
    const button = doc.createElement('button');
    button.textContent = 'item';
    boundary.appendChild(button);
    doc.body.appendChild(boundary);
    getGlobalRegistry().registerElement('framesecret', button, {
      type: 'button',
      label: 'item SECRET42',
    });

    const res = (await makeHandlers().aiSemanticSearch!({ query: 'item', threshold: 0 })) as {
      success: boolean;
      data?: { results: Array<{ element: { id: string } }> };
    };
    expect(res.success).toBe(true);
    expect(res.data!.results.some((r) => r.element.id === 'framesecret')).toBe(true);
    expect(JSON.stringify(res.data!.results)).not.toContain('SECRET42');
  });
});
