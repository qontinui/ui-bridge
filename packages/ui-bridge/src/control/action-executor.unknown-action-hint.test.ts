/**
 * Unknown-action refusals name the element's verbs and a "did you mean"
 * (plan 2026-10-22-runner-ui-bridge-makes-an-agent-guess-its-own-vocabulary,
 * Phase 8), on both web dispatch paths: the HTTP/SDK executor
 * (`DefaultActionExecutor.executeAction`) and the relay/injected path
 * (`react/commandHandlers.ts` `executeElementAction`). Before, the executor
 * answered with the GLOBAL verb list and the relay with a bare
 * `Unknown action: <verb>`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { UIBridgeRegistry, getGlobalRegistry } from '../core/registry';
import type { StandardAction } from '../core/types';
import { DefaultActionExecutor } from './action-executor';
import { getGlobalCtr, resetGlobalCtr } from '../ctr/registry';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';

describe('DefaultActionExecutor — unknown action', () => {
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
    container.remove();
  });

  function register(id: string, actions: StandardAction[]): void {
    const el = document.createElement('input');
    el.setAttribute('data-testid', id);
    container.appendChild(el);
    registry.registerElement(id, el, { type: 'input', label: id, actions });
  }

  it("`press` on a text input lists the input's verbs and suggests `sendKeys`", async () => {
    register('terminal.command-bar-input', ['focus', 'blur', 'type', 'sendKeys']);
    const res = await executor.executeAction('terminal.command-bar-input', { action: 'press' });

    expect(res.success).toBe(false);
    expect(res.error).toBe(
      "Unknown action 'press' for element 'terminal.command-bar-input'. " +
        "This element accepts: focus, blur, type, sendKeys. Did you mean 'sendKeys'?"
    );
    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context).toMatchObject({
      action: 'press',
      didYouMean: 'sendKeys',
      supportedActions: ['focus', 'blur', 'type', 'sendKeys'],
    });
  });

  it('`press` on a button suggests `click`', async () => {
    register('save', ['focus', 'blur', 'click']);
    const res = await executor.executeAction('save', { action: 'press' });
    expect(res.failureDetails?.context).toMatchObject({ didYouMean: 'click' });
  });

  it('never suggests a verb the element does not advertise', async () => {
    register('name', ['click']);
    const res = await executor.executeAction('name', { action: 'fill' });
    expect(res.error).toBe(
      "Unknown action 'fill' for element 'name'. This element accepts: click."
    );
    expect(res.failureDetails?.context).toEqual({ action: 'fill', supportedActions: ['click'] });
    expect('didYouMean' in (res.failureDetails?.context ?? {})).toBe(false);
  });

  // Phase 4 of plan 2026-11-09-an-elements-advertised-verbs-depend-on-which-path-found-it:
  // an id the registry does not hold but that RESOLVES — a find()/discover()
  // row, or a node the DOM finds by identifier — gets its own verbs, as its
  // scanned row advertised them, not the global list. Every element accepts
  // `sendKeys`, so the global list answered `press` on a button with it.
  it('`press` on a SCANNED button suggests `click`, from the row it was found by', async () => {
    const button = document.createElement('button');
    button.setAttribute('data-testid', 'scanned-save');
    button.textContent = 'Save';
    container.appendChild(button);
    const found = await executor.find({ selector: '[data-testid="scanned-save"]' });
    const row = found.elements[0];
    expect(row.registered).toBe(false);
    expect(row.actions).toContain('sendKeys');

    const res = await executor.executeAction(row.id, { action: 'press' });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context).toEqual({
      action: 'press',
      didYouMean: 'click',
      supportedActions: row.actions,
    });
    expect(res.error).toBe(
      `Unknown action 'press' for element '${row.id}'. ` +
        `This element accepts: ${row.actions.join(', ')}. Did you mean 'click'?`
    );
  });

  it('`press` on a scanned text input suggests `sendKeys`, resolved from the DOM', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-testid', 'scanned-name');
    container.appendChild(input);

    // Never found or registered: the gate resolves it by identifier.
    const res = await executor.executeAction('scanned-name', { action: 'press' });

    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context).toMatchObject({ didYouMean: 'sendKeys' });
    expect(res.failureDetails?.context?.supportedActions).toContain('type');
    expect(res.error).toMatch(
      /^Unknown action 'press' for element 'scanned-name'\. This element accepts: /
    );
  });

  // The gate resolves an unregistered id in executeAction's own order — the DOM
  // by identifier before the discovery cache — so the refusal lists the verbs
  // of the node the action would actually have run on.
  it('the gate resolves an unregistered id by identifier before the discovery cache', async () => {
    const button = document.createElement('button');
    button.className = 'gate-order-probe';
    button.textContent = 'Save';
    container.appendChild(button);
    const found = await executor.find({ selector: '.gate-order-probe' });
    const row = found.elements[0];
    expect(row.registered).toBe(false);
    expect(row.actions).not.toContain('type');

    // A node the DOM resolves by that same id, which executeAction would pick
    // before the cached row.
    const input = document.createElement('input');
    input.type = 'text';
    input.id = row.id;
    container.appendChild(input);

    const res = await executor.executeAction(row.id, { action: 'press' });

    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context?.supportedActions).toContain('type');
    expect(res.failureDetails?.context).toMatchObject({ didYouMean: 'sendKeys' });
  });

  // D4 on text boxes: an ARIA textbox or a contenteditable advertises no `type`
  // — it is typed into with `sendKeys` — so `press` there is keyboard input.
  it.each([
    [
      'a contenteditable',
      () => {
        const el = document.createElement('div');
        el.setAttribute('contenteditable', 'true');
        return el;
      },
    ],
    [
      'a role="textbox"',
      () => {
        const el = document.createElement('div');
        el.setAttribute('role', 'textbox');
        return el;
      },
    ],
  ])('`press` on %s suggests `sendKeys`, registered or scanned', async (_name, make) => {
    const registeredBox = make();
    container.appendChild(registeredBox);
    const row = registry.registerElement('editor', registeredBox);
    expect(row.type).toBe('textbox');
    expect(row.actions).toEqual(expect.arrayContaining(['click', 'sendKeys']));
    expect(row.actions).not.toContain('type');
    const res = await executor.executeAction('editor', { action: 'press' });
    expect(res.failureDetails?.context).toMatchObject({ didYouMean: 'sendKeys' });

    const scannedBox = make();
    scannedBox.setAttribute('data-testid', 'scanned-editor');
    container.appendChild(scannedBox);
    const scanned = await executor.executeAction('scanned-editor', { action: 'keydown' });
    expect(scanned.failureDetails?.context).toMatchObject({ didYouMean: 'sendKeys' });
  });

  // The gate's id is not the node's registry key, but the node it resolves IS
  // registered (under another id). Its registration decides — its declared
  // verbs and custom actions — exactly as it does once performAction resolves
  // the node, not a re-inference from its tag.
  it("the gate reads the resolved node's own registration before inferring", async () => {
    const button = document.createElement('button');
    button.setAttribute('data-testid', 'alias-save');
    button.textContent = 'Save';
    container.appendChild(button);
    let ran = 0;
    registry.registerElement('save-button', button, {
      type: 'button',
      label: 'Save',
      actions: ['click', 'focus'],
      customActions: { publish: { id: 'publish', handler: () => void ran++ } },
    });

    const res = await executor.executeAction('alias-save', { action: 'press' });
    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context).toEqual({
      action: 'press',
      didYouMean: 'click',
      supportedActions: ['click', 'focus', 'publish'],
    });

    // A custom action of that registration passes the gate and runs.
    const custom = await executor.executeAction('alias-save', { action: 'publish' });
    expect(custom.success).toBe(true);
    expect(ran).toBe(1);
  });

  it('an unregistered target gets the built-in list and still a suggestion', async () => {
    const res = await executor.executeAction('nowhere', { action: 'dblclick' });
    expect(res.error).toMatch(/^Unknown action 'dblclick'\. Supported: click, hoverClick, /);
    expect(res.error).toMatch(/Did you mean 'doubleClick'\?$/);
    expect(res.failureDetails?.context).toMatchObject({ didYouMean: 'doubleClick' });
  });
});

describe('DefaultActionExecutor — unknown action raised inside dispatch', () => {
  // A CTR logical name skips the early gate (the element is not resolved yet),
  // so an unknown verb on it reaches `performAction`'s default arm, which
  // throws `UnknownActionError`. The outer catch must report it under the SAME
  // errorCode as the early gate, with the hint in `context`.
  let container: HTMLDivElement;

  beforeEach(() => {
    resetGlobalCtr();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    resetGlobalCtr();
  });

  it('answers UB-UNSUPPORTED-ACTION with the built-in list and the suggestion', async () => {
    const el = document.createElement('input');
    el.setAttribute('data-testid', 'ctr-search');
    container.appendChild(el);
    getGlobalCtr().register({
      logicalName: 'exec.search',
      selectors: [{ strategy: 'data-testid', value: 'ctr-search', priority: 0, confidence: 1 }],
      version: 1,
    });

    const executor = new DefaultActionExecutor(new UIBridgeRegistry());
    const res = await executor.executeAction('exec.search', { action: 'keyDown' });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/^Unknown action 'keyDown'\. Supported: /);
    expect(res.error).toMatch(/Did you mean 'sendKeys'\?$/);
    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context).toMatchObject({
      action: 'keyDown',
      code: 'UNKNOWN_ACTION',
      didYouMean: 'sendKeys',
    });
  });

  it('refuses a CTR target with no verb at the gate instead of falling through', async () => {
    const el = document.createElement('input');
    el.setAttribute('data-testid', 'ctr-verbless');
    container.appendChild(el);
    getGlobalCtr().register({
      logicalName: 'exec.verbless',
      selectors: [{ strategy: 'data-testid', value: 'ctr-verbless', priority: 0, confidence: 1 }],
      version: 1,
    });

    const executor = new DefaultActionExecutor(new UIBridgeRegistry());
    for (const request of [undefined, {}, { action: 42 }]) {
      // type-boundary: the subject is a request with no string verb (absent, empty, a number), which `ControlActionRequest` forbids
      const res = await executor.executeAction('exec.verbless', request as never);
      expect(res.success).toBe(false);
      expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    }
  });

  it('carries no didYouMean key when there is no suggestion', async () => {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'ctr-pane');
    container.appendChild(el);
    getGlobalCtr().register({
      logicalName: 'exec.pane',
      selectors: [{ strategy: 'data-testid', value: 'ctr-pane', priority: 0, confidence: 1 }],
      version: 1,
    });

    const executor = new DefaultActionExecutor(new UIBridgeRegistry());
    const res = await executor.executeAction('exec.pane', { action: 'frobnicate' });

    expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.failureDetails?.context).toMatchObject({ code: 'UNKNOWN_ACTION' });
    expect('didYouMean' in (res.failureDetails?.context ?? {})).toBe(false);
  });
});

describe('relay executeElementAction — unknown action', () => {
  const emptyBridge: BridgeAccess = {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
  };
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement('div');
    // jsdom has no layout; the relay's visibility gate reads offsetParent.
    Object.defineProperty(host, 'offsetParent', { configurable: true, get: () => document.body });
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    getGlobalRegistry().clear();
  });

  it("lists the element's verbs and suggests one", async () => {
    getGlobalRegistry().registerElement('pane', host, {
      type: 'custom',
      actions: ['focus', 'sendKeys'],
    });
    const res = (await executeCommand(
      'executeElementAction',
      { id: 'pane', request: { action: 'keyDown' } },
      emptyBridge
    )) as { success: boolean; error: string; failureDetails: { context: unknown } };

    expect(res.success).toBe(false);
    expect(res.error).toBe(
      "Unknown action 'keyDown' for element 'pane'. " +
        "This element accepts: focus, sendKeys. Did you mean 'sendKeys'?"
    );
    expect(res.failureDetails.context).toMatchObject({
      action: 'keyDown',
      didYouMean: 'sendKeys',
      supportedActions: ['focus', 'sendKeys'],
    });
  });

  it('`press` on a contenteditable suggests `sendKeys`, not `click`', async () => {
    host.setAttribute('contenteditable', 'true');
    const row = getGlobalRegistry().registerElement('editor', host);
    expect(row.type).toBe('textbox');
    const res = (await executeCommand(
      'executeElementAction',
      { id: 'editor', request: { action: 'press' } },
      emptyBridge
    )) as { success: boolean; failureDetails: { context: unknown } };
    expect(res.success).toBe(false);
    expect(res.failureDetails.context).toMatchObject({ didYouMean: 'sendKeys' });
  });
});
