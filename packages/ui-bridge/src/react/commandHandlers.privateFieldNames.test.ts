/**
 * The `name` of a form, or of a field, inside a `data-bridge-redact` boundary
 * is content like the field's label: no answer that reports forms carries it.
 * An element's `id` is still sent, as the docs say.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { REDACTED_VALUE } from '../core/redaction';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import { FormMutationDetector } from '../idle/form-mutation';
import { FormikAdapter } from '../adapters/formik';
import { ReactHookFormAdapter } from '../adapters/react-hook-form';

const PRIVATE_FIELD = 'diagnosis_code_private';
const PRIVATE_NUMBERED = 'member_no_private';
const PRIVATE_FORM = 'claim_form_private';
const PUBLIC_FIELD = 'city_public';
const PUBLIC_FORM = 'contact_form_public';
const PRIVATE_NAMES = [PRIVATE_FIELD, PRIVATE_NUMBERED, PRIVATE_FORM];

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

beforeEach(() => {
  document.body.innerHTML = `
    <form name="${PUBLIC_FORM}"><input name="${PUBLIC_FIELD}" value="Oslo" /></form>
    <section data-bridge-redact="true">
      <form name="${PRIVATE_FORM}">
        <input name="${PRIVATE_FIELD}" value="A10" required />
        <input id="member" name="${PRIVATE_NUMBERED}" value="77" />
        <button type="submit">Send</button>
      </form>
    </section>`;
});

afterEach(() => {
  document.body.innerHTML = '';
  delete window.__UI_BRIDGE_FORMIK_FORMS__;
  delete window.__UI_BRIDGE_RHF_FORMS__;
  delete window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
});

function expectNoPrivateName(answer: unknown): void {
  const json = JSON.stringify(answer);
  for (const name of PRIVATE_NAMES) expect(json).not.toContain(name);
}

/** Every element of the page registered, and the server handlers over them. */
function serverHandlers() {
  const registry = new UIBridgeRegistry();
  document.querySelectorAll<HTMLElement>('form, input').forEach((el, i) => {
    registry.registerElement(`el-${i}`, el, { type: el.tagName === 'FORM' ? 'form' : 'input' });
  });
  return createHandlers(registry, new DefaultActionExecutor(registry), { idleDetection: false });
}

describe('the page commands that report forms', () => {
  it('analyzePageData sends the sentinel as the name, and keeps the type', async () => {
    const answer = (await executeCommand('analyzePageData', {}, emptyBridge)) as {
      forms: Array<{ fields: Array<{ name: string; type: string; value: string }> }>;
    };
    expectNoPrivateName(answer);
    expect(answer.forms[1].fields[0]).toEqual({
      name: REDACTED_VALUE,
      type: 'text',
      value: REDACTED_VALUE,
    });
    expect(answer.forms[0].fields[0].name).toBe(PUBLIC_FIELD);
  });

  it('getForms', async () => {
    const answer = await executeCommand('getForms', {}, emptyBridge);
    expectNoPrivateName(answer);
    expect(JSON.stringify(answer)).toContain(PUBLIC_FIELD);
  });

  it('snapshotForms keys a private field by its id, else its position', async () => {
    const answer = (await executeCommand('snapshotForms', {}, emptyBridge)) as {
      forms: Array<{ fields: Record<string, unknown> }>;
    };
    expectNoPrivateName(answer);
    expect(Object.keys(answer.forms[0].fields)).toEqual([PUBLIC_FIELD]);
    expect(Object.keys(answer.forms[1].fields)).toEqual(['field-0', 'member']);
  });
});

describe('the server handlers that report forms', () => {
  it('snapshotForms uses the id, else the position', async () => {
    const answer = await serverHandlers().snapshotForms();
    expectNoPrivateName(answer);
    const [open, hidden] = answer.data!.forms;
    expect(open.name).toBe(PUBLIC_FORM);
    expect(open.fields.map((f) => f.id)).toEqual([PUBLIC_FIELD]);
    expect(hidden.name).toBe(REDACTED_VALUE);
    expect(hidden.fields.map((f) => f.id)).toEqual(['field-0', 'member']);
  });

  it('getForms', async () => {
    const answer = await serverHandlers().getForms();
    expectNoPrivateName(answer);
    expect(answer.data!.forms.map((f) => f.name)).toEqual([PUBLIC_FORM, REDACTED_VALUE]);
  });

  it('getForms infers no purpose from a private name', async () => {
    document.querySelector(`[name="${PRIVATE_FIELD}"]`)!.setAttribute('name', 'card_private');
    const answer = await serverHandlers().getForms();
    expect(answer.data!.forms.map((f) => f.purpose)).toEqual(['Address', 'Form']);
  });

  it('getSemanticSnapshot with forms, and the page summary', async () => {
    const handlers = serverHandlers();
    const snapshot = await handlers.getSemanticSnapshot({ includeForms: true });
    expect(snapshot.data!.formsDetail!.forms).toHaveLength(2);
    expectNoPrivateName(snapshot);
    expectNoPrivateName(await handlers.getPageSummary());
  });
});

describe('the other readers of a field or form name', () => {
  it('the idle status names the focused private field by the sentinel', () => {
    const detector = new FormMutationDetector();
    detector.install();
    try {
      const focus = (selector: string) => {
        const el = document.querySelector(selector)!;
        el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        return detector.getStatus().activeFieldId;
      };
      expect(focus(`[name="${PRIVATE_FIELD}"]`)).toBe(REDACTED_VALUE);
      expect(focus('#member')).toBe('member');
      expect(focus(`[name="${PUBLIC_FIELD}"]`)).toBe(PUBLIC_FIELD);
    } finally {
      detector.destroy();
    }
  });

  it('a submit refused by validation does not name the private field', async () => {
    const field = document.querySelector<HTMLInputElement>(`[name="${PRIVATE_FIELD}"]`)!;
    field.value = '';
    const registry = new UIBridgeRegistry();
    registry.registerElement('claim', field.form!, { type: 'form' });
    const answer = await new DefaultActionExecutor(registry).executeAction('claim', {
      action: 'submit',
    });
    expect(answer.success).toBe(false);
    expect(answer.error).toContain(`constraint validation (input)`);
  });

  const formik = {
    values: { [PUBLIC_FIELD]: 'Oslo', [PRIVATE_FIELD]: 'A10', [PRIVATE_NUMBERED]: '77' },
    errors: {},
    touched: {},
    dirty: false,
    isValid: true,
    initialValues: {},
  };
  const rhf = {
    formState: { errors: {}, touchedFields: {}, dirtyFields: {}, isValid: true, isDirty: false },
    getValues: () => formik.values,
  };

  it.each([
    ['formik', formik, () => new FormikAdapter(), 'formik-form-1'],
    ['react-hook-form', rhf, () => new ReactHookFormAdapter(), 'rhf-form-1'],
  ])('the %s adapter', (_library, instance, create, privateFormId) => {
    // The library's state hangs off each form's fiber, as in a React page.
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map([
        [1, { findFiberByHostInstance: () => ({ memoizedState: { memoizedState: instance } }) }],
      ]),
    } as unknown as typeof window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const forms = create().extractForms();
    expectNoPrivateName(forms);
    expect(forms.map((f) => f.id)).toEqual([PUBLIC_FORM, privateFormId]);
    expect(forms[1].fields.map((f) => f.id)).toEqual([PUBLIC_FIELD, 'field-1', 'member']);
  });
});
