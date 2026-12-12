/**
 * Assertions Tests
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { AssertionExecutor, createAssertionExecutor, DEFAULT_ASSERTION_CONFIG } from './assertions';
import type { AIDiscoveredElement, AssertionType } from './types';
import {
  scrubContentRequired,
  scrubValueRequired,
  trustDeveloperContent,
  verdictOf,
} from '../core/redaction';

// DOM-derived fixture fields (text, value, accessible name, label) are minted
// through the real §4.6 scrubbers with the verdict an element outside any
// redaction boundary gets, exactly as production mints them.
const NOT_REDACTED = verdictOf(document.createElement('div'));

/**
 * `el` as a registry row carrying its live node, the way the handlers hand
 * registry elements to the executor: `element` is not a member of
 * `AIDiscoveredElement`, and `updateElements` reads it off the row at run time.
 */
function withLiveNode(el: AIDiscoveredElement, node: Element): AIDiscoveredElement {
  const row = { ...el, element: node };
  return row;
}

// Helper to create mock AI discovered elements
function createMockAIElement(
  id: string,
  options: {
    textContent?: string;
    type?: string;
    visible?: boolean;
    enabled?: boolean;
    focused?: boolean;
    checked?: boolean;
    value?: string;
    description?: string;
    aliases?: string[];
    placeholder?: string;
    title?: string;
  } = {}
): AIDiscoveredElement {
  const {
    textContent = '',
    type = 'button',
    visible = true,
    enabled = true,
    focused = false,
    checked,
    value = '',
    description = `Mock ${type}`,
    aliases = [id],
    placeholder,
    title,
  } = options;

  // DOM-derived text/value fields go through the real scrubbers (NOT_REDACTED);
  // only the developer-authored description/aliases use trustDeveloperContent.
  return {
    id,
    type,
    label: scrubContentRequired(id, NOT_REDACTED),
    tagName: type === 'button' ? 'button' : type === 'input' ? 'input' : 'div',
    description: trustDeveloperContent(description),
    aliases: aliases.map((alias) => trustDeveloperContent(alias)),
    suggestedActions: ['click'],
    actions: ['click'],
    state: {
      visible,
      enabled,
      disabled: !enabled,
      ariaDisabled: false,
      ariaBusy: false,
      focused,
      checked,
      value: scrubValueRequired(value, NOT_REDACTED),
      textContent: scrubContentRequired(textContent, NOT_REDACTED),
      rect: { x: 0, y: 0, width: 100, height: 30, top: 0, right: 100, bottom: 30, left: 0 },
    },
    registered: false,
    placeholder,
    title,
  };
}

describe('AssertionExecutor', () => {
  let executor: AssertionExecutor;

  beforeEach(() => {
    executor = new AssertionExecutor();
  });

  describe('constructor', () => {
    it('should create with default config', () => {
      const executor = new AssertionExecutor();
      expect(executor).toBeDefined();
    });

    it('should accept custom config', () => {
      const executor = new AssertionExecutor({
        defaultTimeout: 10000,
        fuzzyThreshold: 0.8,
      });
      expect(executor).toBeDefined();
    });
  });

  describe('createAssertionExecutor', () => {
    it('should create an assertion executor instance', () => {
      const executor = createAssertionExecutor();
      expect(executor).toBeInstanceOf(AssertionExecutor);
    });

    it('should accept custom config', () => {
      const executor = createAssertionExecutor({ defaultTimeout: 3000 });
      expect(executor).toBeInstanceOf(AssertionExecutor);
    });
  });

  describe('updateElements', () => {
    it('should update available elements', async () => {
      const elements = [
        createMockAIElement('btn-1', { textContent: 'Submit' }),
        createMockAIElement('btn-2', { textContent: 'Cancel' }),
      ];

      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');
      expect(result.passed).toBe(true);
    });
  });

  describe('assertVisible', () => {
    it('should pass when element is visible', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', visible: true })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.passed).toBe(true);
      expect(result.expected).toBe(true);
      expect(result.actual).toBe(true);
    });

    it('should fail when element is hidden', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', visible: false })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.passed).toBe(false);
      expect(result.actual).toBe(false);
      expect(result.failureReason).toBeDefined();
    });

    it('should fail when element is not found', async () => {
      executor.updateElements([]);

      const result = await executor.assertVisible('NonExistent');

      expect(result.passed).toBe(false);
      expect(result.failureReason).toContain('could not be found');
    });

    it('should include suggestion on failure', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', visible: false })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.suggestion).toBeDefined();
    });
  });

  describe('assertHidden', () => {
    it('should pass when element is hidden', async () => {
      const elements = [createMockAIElement('modal', { textContent: 'Modal', visible: false })];
      executor.updateElements(elements);

      const result = await executor.assertHidden('Modal');

      expect(result.passed).toBe(true);
    });

    it('should fail when element is visible', async () => {
      const elements = [createMockAIElement('modal', { textContent: 'Modal', visible: true })];
      executor.updateElements(elements);

      const result = await executor.assertHidden('Modal');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertEnabled', () => {
    it('should pass when element is enabled', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', enabled: true })];
      executor.updateElements(elements);

      const result = await executor.assertEnabled('Submit');

      expect(result.passed).toBe(true);
    });

    it('should fail when element is disabled', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', enabled: false })];
      executor.updateElements(elements);

      const result = await executor.assertEnabled('Submit');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertDisabled', () => {
    it('should pass when element is disabled', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', enabled: false })];
      executor.updateElements(elements);

      const result = await executor.assertDisabled('Submit');

      expect(result.passed).toBe(true);
    });

    it('should fail when element is enabled', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', enabled: true })];
      executor.updateElements(elements);

      const result = await executor.assertDisabled('Submit');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertHasText', () => {
    it('should pass when element has exact text', async () => {
      const elements = [
        createMockAIElement('btn-1', {
          textContent: 'Submit Form',
          aliases: ['btn-1', 'submit form'],
        }),
      ];
      executor.updateElements(elements);

      // Search by text content
      const result = await executor.assertHasText('Submit Form', 'Submit Form');

      expect(result.passed).toBe(true);
    });

    it('should fail when text does not match exactly', async () => {
      const elements = [
        createMockAIElement('btn-1', {
          textContent: 'Submit Form',
          aliases: ['btn-1', 'submit form'],
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertHasText('Submit Form', 'Submit');

      expect(result.passed).toBe(false);
    });

    it('should include expected and actual text', async () => {
      const elements = [
        createMockAIElement('btn-1', {
          textContent: 'Actual Text',
          aliases: ['btn-1', 'actual text'],
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertHasText('Actual Text', 'Expected Text');

      expect(result.expected).toBe('Expected Text');
      expect(result.actual).toBe('Actual Text');
    });
  });

  describe('assertContainsText', () => {
    it('should pass when element contains text', async () => {
      const elements = [
        createMockAIElement('btn-1', {
          textContent: 'Submit Form Now',
          aliases: ['btn-1', 'submit form now'],
        }),
      ];
      executor.updateElements(elements);

      // Search by the full text content
      const result = await executor.assertContainsText('Submit Form Now', 'Form');

      expect(result.passed).toBe(true);
    });

    it('should fail when element does not contain text', async () => {
      const elements = [
        createMockAIElement('btn-1', {
          textContent: 'Submit Form',
          aliases: ['btn-1', 'submit form'],
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertContainsText('Submit Form', 'Cancel');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertHasValue', () => {
    it('should pass when input has expected value', async () => {
      const elements = [
        createMockAIElement('email-input', {
          type: 'input',
          textContent: 'Email',
          value: 'test@example.com',
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertHasValue('Email', 'test@example.com');

      expect(result.passed).toBe(true);
    });

    it('should fail when value does not match', async () => {
      const elements = [
        createMockAIElement('email-input', {
          type: 'input',
          textContent: 'Email',
          value: 'actual@example.com',
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertHasValue('Email', 'expected@example.com');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertExists', () => {
    it('should pass when element exists', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assertExists('Submit');

      expect(result.passed).toBe(true);
    });

    it('should fail when element does not exist', async () => {
      executor.updateElements([]);

      const result = await executor.assertExists('NonExistent');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertNotExists', () => {
    it('should pass when element does not exist', async () => {
      executor.updateElements([]);

      const result = await executor.assertNotExists('NonExistent');

      expect(result.passed).toBe(true);
    });

    it('should fail when element exists', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assertNotExists('Submit');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertChecked', () => {
    it('should pass when checkbox is checked', async () => {
      const elements = [
        createMockAIElement('checkbox-1', {
          type: 'checkbox',
          textContent: 'Accept Terms',
          checked: true,
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertChecked('Accept Terms');

      expect(result.passed).toBe(true);
    });

    it('should fail when checkbox is unchecked', async () => {
      const elements = [
        createMockAIElement('checkbox-1', {
          type: 'checkbox',
          textContent: 'Accept Terms',
          checked: false,
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertChecked('Accept Terms');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertUnchecked', () => {
    it('should pass when checkbox is unchecked', async () => {
      const elements = [
        createMockAIElement('checkbox-1', {
          type: 'checkbox',
          textContent: 'Newsletter',
          checked: false,
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertUnchecked('Newsletter');

      expect(result.passed).toBe(true);
    });

    it('should fail when checkbox is checked', async () => {
      const elements = [
        createMockAIElement('checkbox-1', {
          type: 'checkbox',
          textContent: 'Newsletter',
          checked: true,
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertUnchecked('Newsletter');

      expect(result.passed).toBe(false);
    });
  });

  describe('assertCount', () => {
    it('should pass when element count matches', async () => {
      const elements = [
        createMockAIElement('btn-1', { type: 'button', textContent: 'Button 1' }),
        createMockAIElement('btn-2', { type: 'button', textContent: 'Button 2' }),
        createMockAIElement('btn-3', { type: 'button', textContent: 'Button 3' }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertCount({ type: 'button' }, 3);

      expect(result.passed).toBe(true);
    });

    it('should fail when count does not match', async () => {
      const elements = [
        createMockAIElement('btn-1', { type: 'button', textContent: 'Button 1' }),
        createMockAIElement('btn-2', { type: 'button', textContent: 'Button 2' }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertCount({ type: 'button' }, 5);

      expect(result.passed).toBe(false);
      expect(result.expected).toBe(5);
      expect(result.actual).toBe(2);
    });
  });

  describe('assert with SearchCriteria', () => {
    it('should find element using search criteria', async () => {
      const elements = [
        createMockAIElement('submit-btn', {
          textContent: 'Submit',
          type: 'button',
          aliases: ['submit', 'submit-btn'],
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: { text: 'Submit', type: 'button' },
        type: 'visible',
      });

      expect(result.passed).toBe(true);
    });

    it('should support fuzzy matching in criteria', async () => {
      const elements = [
        createMockAIElement('submit-btn', {
          textContent: 'Submit',
          aliases: ['submit', 'submit-btn'],
        }),
      ];
      executor.updateElements(elements);

      // Use textContains for partial matching which is more lenient
      const result = await executor.assert({
        target: { textContains: 'Sub', fuzzy: true },
        type: 'visible',
      });

      expect(result.passed).toBe(true);
    });
  });

  describe('assertBatch', () => {
    beforeEach(() => {
      const elements = [
        createMockAIElement('submit-btn', { textContent: 'Submit', visible: true, enabled: true }),
        createMockAIElement('cancel-btn', { textContent: 'Cancel', visible: true, enabled: false }),
      ];
      executor.updateElements(elements);
    });

    it('should pass when all assertions pass in "all" mode', async () => {
      const result = await executor.assertBatch({
        assertions: [
          { target: 'Submit', type: 'visible' },
          { target: 'Submit', type: 'enabled' },
        ],
        mode: 'all',
      });

      expect(result.passed).toBe(true);
      expect(result.passedCount).toBe(2);
      expect(result.failedCount).toBe(0);
    });

    it('should fail when any assertion fails in "all" mode', async () => {
      const result = await executor.assertBatch({
        assertions: [
          { target: 'Submit', type: 'visible' },
          { target: 'Cancel', type: 'enabled' }, // Cancel is disabled
        ],
        mode: 'all',
      });

      expect(result.passed).toBe(false);
      expect(result.failedCount).toBeGreaterThan(0);
    });

    it('should pass when any assertion passes in "any" mode', async () => {
      const result = await executor.assertBatch({
        assertions: [
          { target: 'Cancel', type: 'enabled' }, // fails
          { target: 'Submit', type: 'visible' }, // passes
        ],
        mode: 'any',
      });

      expect(result.passed).toBe(true);
      expect(result.passedCount).toBeGreaterThan(0);
    });

    it('should fail when no assertions pass in "any" mode', async () => {
      const result = await executor.assertBatch({
        assertions: [
          { target: 'Cancel', type: 'enabled' }, // fails
          { target: 'NonExistent', type: 'visible' }, // fails
        ],
        mode: 'any',
      });

      expect(result.passed).toBe(false);
    });

    it('counts an unmeasured check in failedCount, and again in the unmeasuredCount subset', async () => {
      // No live node and no computed style for `color`: the check cannot read
      // its value, so it is unmeasured — it did not pass.
      const unmeasured = {
        target: 'Submit',
        type: 'cssProperty' as const,
        propertyName: 'color',
        expected: 'red',
      };
      const failed = { target: 'Submit', type: 'hidden' as const };
      const all = await executor.assertBatch({
        assertions: [{ target: 'Submit', type: 'visible' }, unmeasured, failed],
        mode: 'all',
      });
      expect(all.results.map((r) => r.outcome)).toEqual(['passed', 'unmeasured', 'failed']);
      expect(all).toMatchObject({
        passed: false,
        passedCount: 1,
        failedCount: 2,
        unmeasuredCount: 1,
      });

      const any = await executor.assertBatch({
        assertions: [unmeasured, { target: 'Submit', type: 'visible' }],
        mode: 'any',
      });
      expect(any).toMatchObject({ passed: true, failedCount: 1, unmeasuredCount: 1 });

      // An 'all' batch whose only non-passing check is unmeasured does not pass.
      const onlyUnmeasured = await executor.assertBatch({
        assertions: [{ target: 'Submit', type: 'visible' }, unmeasured],
        mode: 'all',
      });
      expect(onlyUnmeasured).toMatchObject({ passed: false, failedCount: 1, unmeasuredCount: 1 });
    });

    it('should stop on first failure when stopOnFailure is true', async () => {
      const result = await executor.assertBatch({
        assertions: [
          { target: 'Cancel', type: 'enabled' }, // fails first
          { target: 'Submit', type: 'visible' }, // would pass
          { target: 'Submit', type: 'enabled' }, // would pass
        ],
        mode: 'all',
        stopOnFailure: true,
      });

      expect(result.passed).toBe(false);
      expect(result.results.length).toBe(1); // Only first assertion executed
    });

    it('should include duration and timestamp', async () => {
      const result = await executor.assertBatch({
        assertions: [{ target: 'Submit', type: 'visible' }],
        mode: 'all',
      });

      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.timestamp).toBeDefined();
    });
  });

  describe('assertion result properties', () => {
    it('should include target in result', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.target).toBeDefined();
    });

    it('should include targetDescription', async () => {
      const elements = [
        createMockAIElement('btn-1', { textContent: 'Submit', description: 'Submit button' }),
      ];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.targetDescription).toBeDefined();
    });

    it('should include element state', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.elementState).toBeDefined();
      expect(result.elementState?.visible).toBe(true);
    });

    it('should include duration', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('should include timestamp', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assertVisible('Submit');

      expect(result.timestamp).toBeDefined();
    });
  });

  describe('attribute assertions', () => {
    it('should attempt to check placeholder attribute', async () => {
      const elements = [
        createMockAIElement('input-1', {
          type: 'input',
          textContent: 'Email',
          placeholder: 'Enter email',
        }),
      ];
      executor.updateElements(elements);

      // The assertion system attempts to check the attribute
      const result = await executor.assert({
        target: 'Email',
        type: 'attribute',
        attributeName: 'placeholder',
        expected: 'Enter email',
      });

      // The result should be defined (the assertion ran)
      expect(result).toBeDefined();
      expect(result.target).toBeDefined();
      // Note: placeholder checking depends on element discovery finding the property
    });

    it('should attempt to check title attribute', async () => {
      const elements = [
        createMockAIElement('btn-1', {
          textContent: 'Submit',
          title: 'Click to submit',
        }),
      ];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: 'Submit',
        type: 'attribute',
        attributeName: 'title',
        expected: 'Click to submit',
      });

      // The result should be defined
      expect(result).toBeDefined();
      expect(result.target).toBeDefined();
    });

    it('inside a redaction boundary, placeholder and title are UNMEASURED by policy, not failed', async () => {
      // An element that crossed a wire: no live node, its state stamped with the
      // §4.6 verdict. The search projection drops its placeholder and title, so
      // a comparison would read the page as failing with nothing to show.
      const redacted = createMockAIElement('card-input', { type: 'input' });
      redacted.state = { ...redacted.state, redaction: { content: true, value: true } };
      executor.updateElements([redacted]);

      for (const attributeName of ['placeholder', 'title']) {
        const result = await executor.assert({
          target: 'card-input',
          type: 'attribute',
          attributeName,
          expected: 'Card number',
        });
        expect(result, attributeName).toMatchObject({
          outcome: 'unmeasured',
          passed: false,
          failureCode: 'UB-OBS-NOT-ATTEMPTED-BY-POLICY',
          unmeasured: { code: 'not_attempted_by_policy' },
        });
        // No value at all (the wire then carries no `actual` key).
        expect(result.actual, attributeName).toBeUndefined();
      }
    });

    it('placeholder is read off the live node; with no node, or a detached one, it is UNMEASURED', async () => {
      const named = document.createElement('input');
      named.setAttribute('placeholder', 'Order name');
      const bare = document.createElement('input');
      const detached = document.createElement('input');
      detached.setAttribute('placeholder', 'Card 4111');
      const boundary = document.createElement('div');
      boundary.setAttribute('data-bridge-redact', 'true');
      const secret = document.createElement('input');
      secret.setAttribute('placeholder', 'Card 4111');
      boundary.appendChild(secret);
      document.body.append(named, bare, boundary);
      try {
        executor.updateElements([
          withLiveNode(createMockAIElement('name-input', { type: 'input' }), named),
          withLiveNode(createMockAIElement('bare-input', { type: 'input' }), bare),
          withLiveNode(createMockAIElement('gone-input', { type: 'input' }), detached),
          withLiveNode(createMockAIElement('card-input', { type: 'input' }), secret),
          // Crossed a wire: no node. The placeholder handed in here is not what
          // the search projection carries for a DOM-less element.
          createMockAIElement('wire-input', { type: 'input', placeholder: 'Order name' }),
        ]);
        const check = (target: string) =>
          executor.assert({
            target,
            type: 'attribute',
            attributeName: 'placeholder',
            expected: 'Order name',
          });

        expect(await check('name-input')).toMatchObject({
          outcome: 'passed',
          actual: 'Order name',
        });
        expect(await check('bare-input')).toMatchObject({
          outcome: 'failed',
          actual: null,
          failureReason: 'Attribute "placeholder" is absent but expected "Order name"',
        });
        // A detached node can no longer see a boundary it sat in: not read.
        expect(await check('gone-input')).toMatchObject({
          outcome: 'unmeasured',
          failureCode: 'UB-OBS-INPUT-MISSING',
          unmeasured: { code: 'input_missing' },
        });
        expect(await check('card-input')).toMatchObject({
          outcome: 'unmeasured',
          failureCode: 'UB-OBS-NOT-ATTEMPTED-BY-POLICY',
        });
        const wire = await check('wire-input');
        expect(wire).toMatchObject({
          outcome: 'unmeasured',
          passed: false,
          failureCode: 'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
          unmeasured: { code: 'capability_unavailable_in_build' },
        });
        // Never a failure against `undefined`: no value at all.
        expect(wire.actual).toBeUndefined();
      } finally {
        named.remove();
        bare.remove();
        boundary.remove();
      }
    });

    it('should fail for unsupported attributes', async () => {
      const elements = [
        createMockAIElement('btn-1', { textContent: 'Submit', aliases: ['btn-1', 'submit'] }),
      ];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: 'Submit',
        type: 'attribute',
        attributeName: 'data-custom',
        expected: 'value',
      });

      expect(result.passed).toBe(false);
      expect(result.failureReason).toContain('Cannot check attribute');
    });
  });

  describe('hasClass assertion', () => {
    it('reads the class list off the live node: a class it carries passes, one it lacks fails', async () => {
      const node = document.createElement('button');
      node.className = 'btn btn-primary';
      document.body.append(node);
      try {
        // A registry element carries its live node; updateElements reads it at runtime.
        const withNode: AIDiscoveredElement & { element: Element } = {
          ...createMockAIElement('btn-1', { textContent: 'Submit' }),
          element: node,
        };
        executor.updateElements([withNode]);
        expect(
          await executor.assert({ target: 'btn-1', type: 'hasClass', expected: 'btn-primary' })
        ).toMatchObject({ outcome: 'passed', passed: true, actual: 'btn btn-primary' });
        expect(
          await executor.assert({ target: 'btn-1', type: 'hasClass', expected: 'btn-danger' })
        ).toMatchObject({
          outcome: 'failed',
          passed: false,
          actual: 'btn btn-primary',
          failureCode: 'UB-ASSERT-LAYOUT',
        });
      } finally {
        node.remove();
      }
    });
  });

  /**
   * The arms that compared nothing — a hasClass with no node to read, a
   * spatial check whose rect is missing or whose `relatedTarget` was never
   * named, and a type the executor does not know — answer UNMEASURED with
   * the code that says why, never a UB-ASSERT-* failure of the page.
   */
  describe('an arm that compares nothing answers unmeasured', () => {
    const detached = document.createElement('button');
    detached.className = 'btn-primary';

    function rectless(id: string, textContent: string): AIDiscoveredElement {
      const el = createMockAIElement(id, { textContent });
      (el.state as { rect?: unknown }).rect = undefined;
      return el;
    }

    // type-boundary: the subject is a wire request naming an assertion type the union forbids.
    const UNKNOWN_TYPE: AssertionType = 'isPurple' as never;
    const rows: Array<{
      arm: string;
      request: Parameters<AssertionExecutor['assert']>[0];
      failureCode: string;
      code: string;
      detail?: string;
      /** What the suggestion must say, and what it must not (the other refusal's hint). */
      suggests?: string;
      notSuggests?: string;
    }> = [
      {
        arm: 'hasClass on an element with no live node',
        request: { target: 'Submit', type: 'hasClass', expected: 'btn-primary' },
        failureCode: 'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
        code: 'capability_unavailable_in_build',
      },
      {
        arm: 'hasClass on a node no longer in the document',
        request: { target: 'gone-btn', type: 'hasClass', expected: 'btn-primary' },
        failureCode: 'UB-OBS-INPUT-MISSING',
        code: 'input_missing',
      },
      {
        arm: 'hasClass naming no class',
        request: { target: 'Submit', type: 'hasClass' },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`expected`',
      },
      {
        arm: 'noOverlap with a rect missing',
        request: { target: 'Submit', type: 'noOverlap', relatedTarget: 'Footer' },
        failureCode: 'UB-OBS-INPUT-MISSING',
        code: 'input_missing',
        detail: 'no layout rect for the related target',
      },
      {
        arm: 'noOverlap whose target has no rect',
        request: { target: 'Footer', type: 'noOverlap', relatedTarget: 'Submit' },
        failureCode: 'UB-OBS-INPUT-MISSING',
        code: 'input_missing',
        detail: 'no layout rect for the target',
      },
      {
        arm: 'minSpacing with a rect missing',
        request: { target: 'Submit', type: 'minSpacing', relatedTarget: 'Footer', minGap: 8 },
        failureCode: 'UB-OBS-INPUT-MISSING',
        code: 'input_missing',
        detail: 'no layout rect for the related target',
      },
      {
        arm: 'noOverlap naming no relatedTarget',
        request: { target: 'Submit', type: 'noOverlap' },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`relatedTarget`',
        suggests: '`relatedTarget`',
        notSuggests: 'hasClass',
      },
      {
        arm: 'noOverlap whose relatedTarget is empty criteria',
        request: { target: 'Submit', type: 'noOverlap', relatedTarget: {} },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`relatedTarget`',
      },
      {
        arm: 'minSpacing whose relatedTarget only modifies a search',
        request: {
          target: 'Submit',
          type: 'minSpacing',
          relatedTarget: { fuzzy: true },
          minGap: 8,
        },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`relatedTarget`',
      },
      {
        arm: 'minSpacing naming no relatedTarget',
        request: { target: 'Submit', type: 'minSpacing', minGap: 8 },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`relatedTarget`',
      },
      {
        arm: 'an unknown type',
        request: { target: 'Submit', type: UNKNOWN_TYPE },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`type`',
        suggests: 'hasClass',
        notSuggests: '`relatedTarget`',
      },
      {
        arm: 'an unknown type on a target that resolves nothing',
        request: { target: 'nothing-here', type: UNKNOWN_TYPE },
        failureCode: 'UB-VALIDATION-ERROR',
        code: 'no_expectation',
        detail: '`type`',
      },
    ];

    beforeEach(() => {
      executor.updateElements([
        createMockAIElement('btn-1', { textContent: 'Submit' }),
        rectless('footer', 'Footer'),
        withLiveNode(createMockAIElement('gone-btn', { textContent: 'Gone' }), detached),
      ]);
    });

    it.each(rows)('$arm', async ({ request, failureCode, code, detail, suggests, notSuggests }) => {
      const result = await executor.assert(request);
      expect(result).toMatchObject({
        outcome: 'unmeasured',
        passed: false,
        failureCode,
        unmeasured: { code },
      });
      expect(result.actual).toBeUndefined();
      if (detail) expect(result.unmeasured!.detail).toContain(detail);
      if (suggests) expect(result.suggestion).toContain(suggests);
      if (notSuggests) expect(result.suggestion).not.toContain(notSuggests);
    });

    it('a batch holding them all still returns the others, and none passes mode "all"', async () => {
      const passing = { target: 'Submit', type: 'visible' as const };
      const failing = { target: 'Submit', type: 'hasText' as const, expected: 'Cancel' };
      const all = await executor.assertBatch({
        mode: 'all',
        assertions: [passing, ...rows.map((r) => r.request), failing],
      });
      expect(all.results.map((r) => r.outcome)).toEqual([
        'passed',
        ...rows.map(() => 'unmeasured'),
        'failed',
      ]);
      // Main's convention (f67a17d): failedCount counts every non-passing
      // check; unmeasuredCount is the subset that could not be read.
      expect(all).toMatchObject({
        passed: false,
        passedCount: 1,
        failedCount: rows.length + 1,
        unmeasuredCount: rows.length,
      });

      const onlyUnmeasured = await executor.assertBatch({
        mode: 'all',
        assertions: [passing, ...rows.map((r) => r.request)],
      });
      expect(onlyUnmeasured).toMatchObject({ passed: false, unmeasuredCount: rows.length });
    });
  });

  describe('cssProperty assertion', () => {
    it('should fail when computed styles not available', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit' })];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: 'Submit',
        type: 'cssProperty',
        propertyName: 'color',
        expected: 'red',
      });

      expect(result.passed).toBe(false);
      expect(result.failureReason).toContain('not available');
    });
  });

  describe('focused assertion', () => {
    it('should pass when element is focused', async () => {
      const elements = [
        createMockAIElement('input-1', { type: 'input', textContent: 'Email', focused: true }),
      ];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: 'Email',
        type: 'focused',
      });

      expect(result.passed).toBe(true);
    });

    it('should fail when element is not focused', async () => {
      const elements = [
        createMockAIElement('input-1', { type: 'input', textContent: 'Email', focused: false }),
      ];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: 'Email',
        type: 'focused',
      });

      expect(result.passed).toBe(false);
    });
  });

  describe('custom message', () => {
    it('should use custom message on failure', async () => {
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', visible: false })];
      executor.updateElements(elements);

      const result = await executor.assert({
        target: 'Submit',
        type: 'visible',
        message: 'Submit button should be visible after form load',
      });

      expect(result.passed).toBe(false);
      expect(result.failureReason).toBe('Submit button should be visible after form load');
    });
  });

  describe('suggestions disabled', () => {
    it('should not include suggestions when disabled', async () => {
      const executorNoSuggestions = new AssertionExecutor({ includeSuggestions: false });
      const elements = [createMockAIElement('btn-1', { textContent: 'Submit', visible: false })];
      executorNoSuggestions.updateElements(elements);

      const result = await executorNoSuggestions.assertVisible('Submit');

      expect(result.passed).toBe(false);
      expect(result.suggestion).toBeUndefined();
    });
  });

  describe('DEFAULT_ASSERTION_CONFIG', () => {
    it('should have expected default values', () => {
      expect(DEFAULT_ASSERTION_CONFIG.defaultTimeout).toBe(5000);
      expect(DEFAULT_ASSERTION_CONFIG.pollInterval).toBe(100);
      expect(DEFAULT_ASSERTION_CONFIG.fuzzyThreshold).toBe(0.7);
      expect(DEFAULT_ASSERTION_CONFIG.includeSuggestions).toBe(true);
    });
  });
});
