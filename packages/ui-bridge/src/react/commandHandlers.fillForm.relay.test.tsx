/**
 * `POST /control/fill` over the relay fills every kind of field, finds a field
 * by its name or its id, and answers the declared `FillResult` with what it
 * could not fill.
 */

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actEnvironment, setActEnvironment } from './__fixtures__/act-environment';
import { listener, overTheWire, relayQueueingInto } from './__tests__/relay-into-listener';
import { getGlobalRegistry } from '../core/registry';
import { createRelayHandlers } from '../server/relay-handlers';
import type { FillFormRequest } from '../control/types';
import type { FillResult } from '../core/types';

beforeEach(() => {
  document.body.innerHTML = `
    <form id="signup">
      <input name="email" />
      <input id="nick" />
      <textarea name="bio"></textarea>
      <select name="country"><option value="no">Norway</option><option value="de">Germany</option></select>
      <select name="langs" multiple><option value="a">A</option><option value="b">B</option><option value="c">C</option></select>
      <input type="checkbox" name="terms" />
      <input type="checkbox" name="news" value="weekly" checked />
      <input type="radio" name="plan" value="free" checked />
      <input type="radio" name="plan" value="pro" />
    </form>
    <form id="other"><input id="elsewhere" /><input id="auto-3" /></form>`;
});

afterEach(() => {
  document.body.innerHTML = '';
  getGlobalRegistry().clear();
});

type Filled = FillResult & { filledFields: string[]; totalFields: number };
async function fill(fields: FillFormRequest['fields'], formId?: string) {
  const request: FillFormRequest & { formId?: string } = { fields, formId };
  const handlers = createRelayHandlers(
    relayQueueingInto((action, payload) => listener(action, overTheWire(payload)))
  );
  const answer = await handlers.fillForm(request);
  return { ...answer, data: answer.data as Filled };
}
const control = <T extends Element = HTMLInputElement>(selector: string) =>
  document.querySelector<T>(selector)!;

describe('fillForm over the relay', () => {
  it('fills every kind of field and answers a FillResult', async () => {
    const answer = await fill({
      email: 'a@b.c',
      nick: 'joe',
      bio: 'hi',
      country: 'de',
      langs: ['a', 'c'],
      terms: true,
      news: false,
      plan: 'pro',
    });
    expect(answer.success).toBe(true);
    expect(answer.data).toMatchObject({
      success: true,
      filledCount: 8,
      errorCount: 0,
      fields: { country: { success: true }, plan: { success: true } },
      filledFields: ['email', 'nick', 'bio', 'country', 'langs', 'terms', 'news', 'plan'],
      totalFields: 8,
    });
    expect(control('[name=email]').value).toBe('a@b.c');
    expect(control('#nick').value).toBe('joe');
    expect(control<HTMLTextAreaElement>('[name=bio]').value).toBe('hi');
    expect(control<HTMLSelectElement>('[name=country]').value).toBe('de');
    expect(
      Array.from(control<HTMLSelectElement>('[name=langs]').selectedOptions).map((o) => o.value)
    ).toEqual(['a', 'c']);
    expect(control('[name=terms]').checked).toBe(true);
    expect(control('[name=news]').checked).toBe(false);
    expect(control('[value=free]').checked).toBe(false);
    expect(control('[value=pro]').checked).toBe(true);
  });

  it('names the fields it could not fill, fills the rest, and is not a success', async () => {
    const answer = await fill({
      country: 'fr',
      langs: ['a', 'z'],
      plan: 'gold',
      news: 'perhaps',
      missing: 'x',
      email: 'a@b.c',
    });
    expect(answer.success).toBe(false);
    expect(answer.error).toMatch(/country.*langs.*plan.*news.*missing/);
    expect(answer.data).toMatchObject({
      filledCount: 1,
      errorCount: 5,
      filledFields: ['email'],
      totalFields: 6,
    });
    for (const name of ['country', 'langs', 'plan', 'news', 'missing']) {
      expect(answer.data.fields[name], name).toMatchObject({ success: false });
      expect(answer.data.fields[name].error, name).toBeTruthy();
    }
    // A refused field keeps what it held.
    expect(control<HTMLSelectElement>('[name=country]').value).toBe('no');
    expect(control('[value=free]').checked).toBe(true);
    expect(control('[name=news]').checked).toBe(true);
  });

  it("takes a checkbox's own value, and a radio by its id", async () => {
    control('[name=news]').checked = false;
    control('[value=pro]').id = 'pro';
    const answer = await fill({ news: 'weekly', pro: true });
    expect(answer.data.errorCount).toBe(0);
    expect(control('[name=news]').checked).toBe(true);
    expect(control('#pro').checked).toBe(true);
  });

  it('finds a field by its registered id', async () => {
    getGlobalRegistry().registerElement('nick-input', control('#nick'), { type: 'input' });
    expect((await fill({ 'nick-input': 'ann' })).success).toBe(true);
    expect(control('#nick').value).toBe('ann');
  });

  it('with a formId, fills no field of another form', async () => {
    const answer = await fill({ elsewhere: 'x' }, 'signup');
    expect(answer.success).toBe(false);
    expect(control('#elsewhere').value).toBe('');
    expect((await fill({ elsewhere: 'x' })).success).toBe(true);
    expect(control('#elsewhere').value).toBe('x');
  });

  it('takes the id the forms listing gives the second of two forms with one id', async () => {
    control('#other').id = 'signup';
    const { forms } = await listener('getForms', {});
    const ids = (forms as Array<{ id: string }>).map((form) => form.id);
    expect(ids).toEqual(['signup', 'signup#2']);
    expect((await fill({ elsewhere: 'x' }, ids[1])).success).toBe(true);
    expect(control('#elsewhere').value).toBe('x');
  });

  it('takes the position id the forms listing gives a form without one', async () => {
    control('#other').removeAttribute('id');
    expect((await fill({ elsewhere: 'x' }, 'form-1')).success).toBe(true);
    expect(control('#elsewhere').value).toBe('x');
  });

  it('ticks the listed boxes of a group, and only those', async () => {
    document.body.innerHTML = `<form>
      <input type="hidden" name="tag" value="0">
      <input type="checkbox" name="tag" value="a" checked>
      <input type="checkbox" name="tag" value="b"></form>`;
    expect((await fill({ tag: ['b'] })).data.errorCount).toBe(0);
    expect(control('[value=a]').checked).toBe(false);
    expect(control('[value=b]').checked).toBe(true);
    expect((await fill({ tag: ['b', 'q'] })).success).toBe(false);
  });

  it('a formId no form has is a failure with a code', async () => {
    expect(await fill({ email: 'x' }, 'nope')).toMatchObject({
      success: false,
      code: 'UB-ELEM-NOT-FOUND',
    });
  });

  it('reports a validation message, unless told not to', async () => {
    control('[name=email]').type = 'email';
    const answer = await fill({ email: 'not-an-address' });
    expect(answer.success).toBe(true);
    expect(answer.data.fields.email.validationError).toBeTruthy();
  });
});

describe('fillForm on fields React controls', () => {
  const saved = actEnvironment();
  let root: Root;

  beforeEach(() => setActEnvironment(true));
  afterEach(() => {
    act(() => root.unmount());
    setActEnvironment(saved);
  });

  function Controlled() {
    const [terms, setTerms] = useState(false);
    const [plan, setPlan] = useState('free');
    const [country, setCountry] = useState('no');
    return (
      <form>
        <input
          type="checkbox"
          name="terms"
          checked={terms}
          onChange={(e) => setTerms(e.target.checked)}
        />
        {['free', 'pro'].map((value) => (
          <input
            key={value}
            type="radio"
            name="plan"
            value={value}
            checked={plan === value}
            onChange={() => setPlan(value)}
          />
        ))}
        <select name="country" value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="no">Norway</option>
          <option value="de">Germany</option>
        </select>
        <output>{JSON.stringify({ terms, plan, country })}</output>
      </form>
    );
  }

  it('the component state follows', async () => {
    document.body.innerHTML = '<div id="app"></div>';
    root = createRoot(document.getElementById('app')!);
    act(() => root.render(<Controlled />));
    await act(async () => {
      expect((await fill({ terms: true, plan: 'pro', country: 'de' })).success).toBe(true);
    });
    expect(JSON.parse(document.querySelector('output')!.textContent!)).toEqual({
      terms: true,
      plan: 'pro',
      country: 'de',
    });
  });
});
