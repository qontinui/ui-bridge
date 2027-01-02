/**
 * `POST /control/fill` answers the same over the relay and in process: the
 * field lookup, the verdict on the envelope, the refusals, and the redaction
 * of a validation message.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { relayIntoListener } from '../react/__tests__/relay-into-listener';
import { __resetRelayForTest } from '../react/commandHandlers';
import { getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { fillFormFields } from '../control/fill-form';
import type { FillFormRequest } from '../control/types';
import { createHandlers } from './handlers';
import type { UIBridgeServerHandlers } from './types';

const DOORS: Record<string, () => UIBridgeServerHandlers> = {
  relay: relayIntoListener,
  'in-process': () =>
    createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()), {
      idleDetection: false,
    }),
};

beforeEach(() => {
  document.body.innerHTML = `
    <form id="one">
      <input name="email">
      <select name="country"><option value="no" selected>N</option><option value="de">D</option></select>
      <input type="radio" name="plan" value="free" checked><input type="radio" name="plan" value="pro">
    </form>
    <form id="two"><input name="email"></form>
    <section data-bridge-redact="true"><input id="member"></section>`;
});

afterEach(() => {
  __resetRelayForTest();
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
});

const control = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;

/** A validation message that quotes what the private field holds. */
function makePrivateFieldInvalid(): void {
  control('#member').setCustomValidity('Member SECRET77 is unknown');
}

describe.each(Object.entries(DOORS))('%s · fillForm', (_door, open) => {
  const fill = (request: FillFormRequest) => open().fillForm(request);

  it('finds a field by its name, and a radio of a group by its value', async () => {
    const answer = await fill({ fields: { email: 'a@b.c', plan: 'pro' } });
    expect(answer).toMatchObject({ success: true, data: { filledCount: 2, errorCount: 0 } });
    expect(control('#one [name=email]').value).toBe('a@b.c');
    expect(control('[value=pro]').checked).toBe(true);
  });

  it('stays inside the form that formId names', async () => {
    expect((await fill({ formId: 'two', fields: { email: 'x' } })).success).toBe(true);
    expect(control('#two [name=email]').value).toBe('x');
    expect(control('#one [name=email]').value).toBe('');
    expect(await fill({ formId: 'nope', fields: { email: 'x' } })).toMatchObject({
      success: false,
      code: 'UB-ELEM-NOT-FOUND',
    });
  });

  it('keeps what a text field holds when clearFirst is false', async () => {
    control('#two [name=email]').value = 'ab';
    const request = { formId: 'two', fields: { email: 'cd' } };
    expect((await fill({ ...request, clearFirst: false })).success).toBe(true);
    expect(control('#two [name=email]').value).toBe('abcd');
    expect((await fill(request)).success).toBe(true);
    expect(control('#two [name=email]').value).toBe('cd');
  });

  it('takes a registered id before a name', async () => {
    getGlobalRegistry().registerElement('email', control('#two [name=email]'), { type: 'input' });
    expect((await fill({ fields: { email: 'x' } })).success).toBe(true);
    expect(control('#two [name=email]').value).toBe('x');
  });

  it('fills a registered radio group inside a shadow root', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<form><input type="radio" name="tier" value="a"><input type="radio" name="tier" value="b"></form>`;
    const [first, second] = root.querySelectorAll('input');
    getGlobalRegistry().registerElement('tier', first, { type: 'radio' });
    expect(await fill({ fields: { tier: 'b' } })).toMatchObject({ success: true });
    expect([first.checked, second.checked]).toEqual([false, true]);
  });

  it('is a failure, with a code, when one field could not be filled', async () => {
    const answer = await fill({ fields: { email: 'x', missing: 'y' } });
    expect(answer).toMatchObject({
      success: false,
      code: 'UB-ACTION-FAILED',
      data: { success: false, filledCount: 1, errorCount: 1, fields: { email: { success: true } } },
    });
    expect(answer.error).toContain('missing');
  });

  it('refuses an empty map of fields', async () => {
    expect(await fill({ fields: {} })).toMatchObject({
      success: false,
      code: 'UB-VALIDATION-ERROR',
    });
  });

  it.each([[['no', 'de']], [[]]])('a single select refuses the list %j', async (value) => {
    const answer = await fill({ fields: { country: value } });
    expect(answer.success).toBe(false);
    expect(control('[name=country]').value).toBe('no');
    expect((await fill({ fields: { country: ['de'] } })).success).toBe(true);
    expect(control('[name=country]').value).toBe('de');
  });

  it('a registered radio outside any form leaves the group of a form alone', async () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<input type="radio" name="plan" value="free" id="own" checked>
       <input type="radio" name="plan" value="pro" id="own-pro">`
    );
    getGlobalRegistry().registerElement('plan', control('#own'), { type: 'input' });
    expect((await fill({ fields: { plan: 'pro' } })).success).toBe(true);
    expect(control('#own-pro').checked).toBe(true);
    expect(control('#one [value=free]').checked).toBe(true);
  });

  it.each([[['a', 'b']], [['a']], [[]]])('a text field refuses the list %j', async (email) => {
    control('#one [name=email]').value = 'kept';
    expect(await fill({ fields: { email } })).toMatchObject({
      success: false,
      code: 'UB-ACTION-FAILED',
    });
    expect(control('#one [name=email]').value).toBe('kept');
  });

  it('redacts the validation message of a private field', async () => {
    makePrivateFieldInvalid();
    const answer = await fill({ fields: { member: '77' } });
    expect(answer.data!.fields.member).toMatchObject({
      success: true,
      validationError: '[REDACTED]',
    });
    expect(JSON.stringify(answer)).not.toContain('SECRET77');
  });
});

it('fillFormFields keeps what a field holds when clearFirst is false', () => {
  control('#one [name=email]').value = 'ab';
  fillFormFields({ '#one [name=email]': 'cd' }, { clearFirst: false });
  expect(control('#one [name=email]').value).toBe('abcd');
});

it.each([
  ['date', '2026-01-01', '2026-02-02'],
  ['number', '5', '-3'],
  ['range', '50', '60'],
])('fillFormFields replaces a %s value even when clearFirst is false', (type, held, next) => {
  document.body.innerHTML = `<input id="one-value" type="${type}" value="${held}">`;
  expect(fillFormFields({ 'one-value': next }, { clearFirst: false }).success).toBe(true);
  expect(control('#one-value').value).toBe(next);
});

it('fillFormFields redacts the validation message of a private field', () => {
  makePrivateFieldInvalid();
  expect(fillFormFields({ member: '77' }).fields.member.validationError).toBe('[REDACTED]');
});
