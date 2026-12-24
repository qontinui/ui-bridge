/**
 * An action's answer says when nobody watched what the action caused in the
 * browser. Without that, a caller reads "no console errors" off an answer that
 * could not have held any.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { BrowserEventCapture } from '../debug/browser-capture';
import { DefaultActionExecutor } from './action-executor';

let registry: UIBridgeRegistry;
let button: HTMLButtonElement;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  registry = new UIBridgeRegistry();
  button = document.createElement('button');
  button.addEventListener('click', () => console.error('the click failed'));
  document.body.append(button);
  registry.registerElement('save', button, { type: 'button', label: 'Save' });
});

afterEach(() => {
  button.remove();
  vi.restoreAllMocks();
});

const click = (capture?: BrowserEventCapture) =>
  new DefaultActionExecutor(registry, capture).executeAction('save', { action: 'click' });

it('with a capture that records, the answer holds what the click caused', async () => {
  const capture = new BrowserEventCapture();
  capture.install();
  try {
    const result = await click(capture);
    expect(result).toMatchObject({
      success: true,
      consoleErrors: [{ message: 'the click failed' }],
    });
    expect(result).not.toHaveProperty('browserEventsMeasured');
  } finally {
    capture.uninstall();
  }
});

it.each<[string, () => BrowserEventCapture | undefined]>([
  ['without a capture', () => undefined],
  [
    'with a capture that has stopped',
    () => {
      const capture = new BrowserEventCapture();
      capture.install();
      capture.uninstall();
      return capture;
    },
  ],
])('%s, the answer says that nobody watched', async (_with, capture) => {
  expect(await click(capture())).toMatchObject({ success: true, browserEventsMeasured: false });
});
