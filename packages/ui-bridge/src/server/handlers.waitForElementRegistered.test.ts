/**
 * Server-side `waitForElementRegistered` — the `selector` arm of the registry
 * match.
 *
 * Regression for a selector-only predicate matching the FIRST registered
 * element whatever it was, because `predicateMatches` ignored `selector`
 * (measured 2026-11-17 against qontinui.io; coord finding 9610b171). The
 * browser-side twin is covered in `../react/commandHandlers.waitForElement.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers } from './handlers';
import type { WaitForElementPredicate, WaitForElementRequest } from './types';
import { makeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';

function makeHandlers() {
  return createHandlers(
    makeRegistryLike(),
    makeActionExecutorLike({
      executeAction: async () => ({ success: true }),
      executeComponentAction: async () => ({ success: true }),
    })
  );
}

type WaitData = { element?: { id?: string }; reason?: string };

describe('waitForElementRegistered (server-side) · selector arm', () => {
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

  function register(id: string, el: HTMLElement, label: string) {
    container.appendChild(el);
    getGlobalRegistry().registerElement(id, el, { label });
  }

  it('does not satisfy a selector-only predicate with an unrelated registered element', async () => {
    register('button-give-feedback-0', document.createElement('button'), 'Give Feedback');

    const resp = await makeHandlers().waitForElementRegistered({
      predicate: { selector: '[data-testid="doc-row-x"]' },
      timeoutMs: 150,
    });

    const data = resp.data as WaitData;
    expect(data.element).toBeUndefined();
    expect(data.reason).toBe('timeout');
  });

  it('returns the registered element a selector-only predicate matches, by its registry id', async () => {
    register('unrelated-btn', document.createElement('button'), 'Other');
    const row = document.createElement('div');
    row.setAttribute('data-testid', 'doc-row-x');
    register('doc-row-x', row, 'Doc row');

    const resp = await makeHandlers().waitForElementRegistered({
      predicate: { selector: '[data-testid="doc-row-x"]' },
      timeoutMs: 500,
    });

    const data = resp.data as WaitData;
    expect(data.reason).toBeUndefined();
    expect(data.element?.id).toBe('doc-row-x');
  });

  it('reports an unregistered selector match as a materialized row: role and the scrubbed label', async () => {
    // Plan 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561,
    // Phase 3 item 7: the DOM-selector row is built by `materializeElements`.
    const boundary = document.createElement('div');
    boundary.setAttribute('data-bridge-redact', 'true');
    const card = document.createElement('button');
    card.setAttribute('data-third-party', 'pay');
    card.textContent = '4111 1111 1111 1111';
    boundary.appendChild(card);
    container.appendChild(boundary);

    const resp = await makeHandlers().waitForElementRegistered({
      predicate: { selector: '[data-third-party="pay"]' },
      timeoutMs: 500,
    });

    const element = (resp.data as { element?: Record<string, unknown> }).element;
    expect(element?.id).toBe('dom-[data-third-party="pay"]');
    expect(element?.role).toBe('button');
    expect(element?.label).toBe('[REDACTED]');
    expect(JSON.stringify(element)).not.toContain('4111 1111');
  });

  it('keeps selector as a fallback beside id: a descendant selector still resolves the registered element', async () => {
    const row = document.createElement('div');
    row.setAttribute('data-testid', 'row-1');
    const title = document.createElement('span');
    title.className = 'title';
    row.appendChild(title);
    register('row-1', row, 'Row one');

    const resp = await makeHandlers().waitForElementRegistered({
      predicate: { id: 'row-1', selector: '[data-testid="row-1"] .title' },
      timeoutMs: 500,
    });

    const data = resp.data as WaitData;
    expect(data.reason).toBeUndefined();
    expect(data.element?.id).toBe('row-1');
  });

  it('treats an invalid selector as matching no registered element', async () => {
    register('any-btn', document.createElement('button'), 'Any');

    const resp = await makeHandlers().waitForElementRegistered({
      predicate: { selector: '[[[not-a-selector' },
      timeoutMs: 150,
    });

    const data = resp.data as WaitData;
    expect(data.element).toBeUndefined();
    expect(data.reason).toBe('timeout');
  });

  it.each<[string, WaitForElementPredicate | undefined]>([
    ['no predicate', undefined],
    ['an empty predicate', {}],
    ['a predicate of empty strings', { id: '', label: '', testId: '', selector: '' }],
    ['a whitespace-only predicate', { label: ' ', selector: '  ' }],
  ])(
    'refuses %s instead of returning an arbitrary registered element',
    async (_name, predicate) => {
      // An empty predicate constrained nothing, so the FIRST registered element
      // was returned as a success — the selector-only bug's twin.
      register('button-give-feedback-0', document.createElement('button'), 'Give Feedback');

      // 'no predicate' is a body with the key absent, as an HTTP caller can send it.
      // type-boundary: the subject is a body with no predicate, which WaitForElementRequest requires
      const noPredicate: WaitForElementRequest = { timeoutMs: 150 } as never;
      const request: WaitForElementRequest =
        predicate === undefined ? noPredicate : { predicate, timeoutMs: 150 };
      const resp = await makeHandlers().waitForElementRegistered(request);

      expect(resp.success).toBe(false);
      expect(resp.code).toBe('UB-VALIDATION-ERROR');
      expect(resp.data).toBeUndefined();
    }
  );
});

describe('waitForElementRegistered (server-side) · the DOM-selector fallback row', () => {
  let boundary: HTMLDivElement;

  beforeEach(() => {
    resetGlobalRegistry();
    boundary = document.createElement('div');
    boundary.setAttribute('data-bridge-redact', 'true');
    document.body.appendChild(boundary);
  });

  afterEach(() => {
    boundary.remove();
    resetGlobalRegistry();
  });

  it('scrubs the label and ariaLabel of an unregistered node inside a redaction boundary', async () => {
    const card = document.createElement('span');
    card.setAttribute('data-testid', 'card-number');
    card.setAttribute('aria-label', 'Card 4111 1111 1111 1111');
    boundary.appendChild(card);

    const res = await makeHandlers().waitForElementRegistered({
      predicate: { selector: '[data-testid="card-number"]' },
      timeoutMs: 200,
    });

    const element = (res.data as { element?: Record<string, unknown> }).element;
    expect([res.success, element?.label, element?.ariaLabel, element?.type]).toEqual([
      true,
      '[REDACTED]',
      '[REDACTED]',
      'generic', // the materializer's inferred kind (materializeSelectorMatch)
    ]);
  });

  it('keeps the label of an unregistered node outside any boundary', async () => {
    const plain = document.createElement('span');
    plain.setAttribute('data-testid', 'greeting');
    plain.setAttribute('aria-label', 'Hello');
    document.body.appendChild(plain);
    try {
      const res = await makeHandlers().waitForElementRegistered({
        predicate: { selector: '[data-testid="greeting"]' },
        timeoutMs: 200,
      });
      const element = (res.data as { element?: Record<string, unknown> }).element;
      expect([element?.label, element?.ariaLabel]).toEqual(['Hello', 'Hello']);
    } finally {
      plain.remove();
    }
  });
});
