/**
 * Two form snapshots compared, through the relay and in process: a field is
 * addressed by its form and its name or id, else its position, and a radio
 * group is one field.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { relayIntoListener } from '../react/__tests__/relay-into-listener';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import type { FormSnapshot } from './form-diff';

afterEach(() => {
  document.body.innerHTML = '';
});

const registry = new UIBridgeRegistry();
const DOORS = {
  relay: relayIntoListener,
  'in-process': () =>
    createHandlers(registry, new DefaultActionExecutor(registry), { idleDetection: false }),
};

interface Change {
  form: string;
  field: string;
  before: unknown;
  after: unknown;
}

/** Each door's diff as one list: the relay answers `changes`, the server `changedFields`. */
function changesOf(data: unknown): Change[] {
  const relay = (data as { changes?: Array<Omit<Change, 'form'> & { formId: string }> }).changes;
  if (relay) return relay.map(({ formId, ...change }) => ({ form: formId, ...change }));
  return (
    data as {
      changedFields: Array<{
        formId: string;
        fieldId: string;
        changes: Record<string, { before: unknown; after: unknown }>;
      }>;
    }
  ).changedFields.flatMap(({ formId, fieldId, changes }) =>
    ['value', 'checked']
      .filter((kind) => changes[kind])
      .map((kind) => ({ form: formId, field: fieldId, ...changes[kind] }))
  );
}

describe.each(Object.entries(DOORS))('%s · forms snapshot and diff', (_door, open) => {
  const handlers = open();
  async function changesAfter(html: string, act: () => void): Promise<Change[]> {
    document.body.innerHTML = html;
    const before = (await handlers.snapshotForms()).data as FormSnapshot;
    act();
    const after = (await handlers.snapshotForms()).data as FormSnapshot;
    const diff = await handlers.diffForms({ before, after });
    expect(diff.success).toBe(true);
    return changesOf(diff.data);
  }
  const inputs = () => document.querySelectorAll('input');

  it('a ticked box is a change', async () => {
    const changes = await changesAfter(
      '<form id="f"><input type="checkbox" name="terms" value="yes"></form>',
      () => void (inputs()[0].checked = true)
    );
    expect(changes).toEqual([{ form: 'f', field: 'terms', before: false, after: true }]);
  });

  it('fields without a name or an id are told apart by position', async () => {
    const changes = await changesAfter('<form id="f"><input><input><input></form>', () => {
      inputs()[1].value = 'two';
    });
    expect(changes).toEqual([{ form: 'f', field: 'field-1', before: '', after: 'two' }]);
  });

  it('two forms with a field of the same name are told apart', async () => {
    const changes = await changesAfter(
      '<form id="a"><input name="email"></form><form id="b"><input name="email"></form>',
      () => void (inputs()[0].value = 'x@y.z')
    );
    expect(changes).toEqual([{ form: 'a', field: 'email', before: '', after: 'x@y.z' }]);
  });

  it('a radio group is one field, holding the chosen value', async () => {
    const changes = await changesAfter(
      `<form id="f"><input type="radio" name="plan" id="r1" value="free" checked>
       <input type="radio" name="plan" id="r2" value="pro"></form>`,
      () => void (inputs()[1].checked = true)
    );
    expect(changes).toEqual([{ form: 'f', field: 'plan', before: 'free', after: 'pro' }]);
  });

  it('boxes that share a name are each compared', async () => {
    const changes = await changesAfter(
      `<form id="f"><input type="checkbox" name="tag" value="a">
       <input type="checkbox" name="tag" value="b"></form>`,
      () => void (inputs()[0].checked = true)
    );
    expect(changes).toEqual([{ form: 'f', field: 'tag', before: false, after: true }]);
  });

  it('a radio group in a private region shows neither its name nor its choice', async () => {
    document.body.innerHTML = `<form id="f" data-bridge-redact="true">
      <input type="radio" name="illness" value="x"><input type="radio" name="illness" value="y"></form>`;
    const before = await handlers.snapshotForms();
    inputs()[1].checked = true;
    const after = await handlers.snapshotForms();
    expect(JSON.stringify([before.data, after.data])).not.toMatch(/illness|"[xy]"/);
    const diff = await handlers.diffForms({ before: before.data!, after: after.data! });
    expect(changesOf(diff.data)).toEqual([]);
  });

  it('two forms with the same id are told apart', async () => {
    const html = '<form id="x"><input name="email"></form><form id="x"><input name="email"></form>';
    expect(await changesAfter(html, () => void (inputs()[0].value = '1'))).toEqual([
      { form: 'x', field: 'email', before: '', after: '1' },
    ]);
    expect(await changesAfter(html, () => void (inputs()[1].value = '2'))).toEqual([
      { form: 'x#2', field: 'email', before: '', after: '2' },
    ]);
  });

  it('a box in a private region does not show whether it is ticked', async () => {
    const html = `<form id="f" data-bridge-redact="true">
      <input type="checkbox" id="b" value="yes"></form>`;
    expect(await changesAfter(html, () => void (inputs()[0].checked = true))).toEqual([]);
    const ticked = JSON.stringify((await handlers.snapshotForms()).data);
    expect(ticked).not.toContain('"checked"');
  });

  it('a snapshot that does not say whether a box is ticked gives no change', async () => {
    document.body.innerHTML = '<form id="f"><input type="checkbox" name="a"></form>';
    const after = (await handlers.snapshotForms()).data as FormSnapshot;
    const before = JSON.parse(
      JSON.stringify(after, (key, value: unknown) => (key === 'checked' ? undefined : value))
    );
    expect(changesOf((await handlers.diffForms({ before, after })).data)).toEqual([]);
  });

  it('nothing changed is no change', async () => {
    expect(
      await changesAfter('<form><input><input type="radio" name="r" value="1"></form>', () => {})
    ).toEqual([]);
  });
});
