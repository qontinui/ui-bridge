/**
 * The page's error reads: exported from the debug entry, and sharing baselines
 * and session history between two copies of the module.
 *
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserEventCapture } from './browser-capture';
import { attachErrorSnapshots } from './error-state';

const HOLDER = Symbol.for('@qontinui/ui-bridge.pageErrorReads.v1');
const realError = console.error;
const captures: BrowserEventCapture[] = [];

function installCapture(): BrowserEventCapture {
  const capture = new BrowserEventCapture({ network: false });
  captures.push(capture);
  capture.install();
  attachErrorSnapshots(capture, {
    getRegistry: () => ({ getAllElements: () => [] }),
    getRecentActions: () => undefined,
  });
  return capture;
}

/** A fresh instance of the module, as a second bundle would hold. */
async function loadCopy() {
  vi.resetModules();
  return import('./page-error-reads');
}

beforeEach(() => {
  Reflect.deleteProperty(globalThis, HOLDER);
});

afterEach(() => {
  for (const capture of captures.splice(0).reverse()) capture.uninstall();
  console.error = realError;
  Reflect.deleteProperty(globalThis, HOLDER);
});

describe('two copies of the page error reads', () => {
  it('compare against a baseline the other captured', async () => {
    const first = await loadCopy();
    const second = await loadCopy();
    expect(second.pageCompareBaseline).not.toBe(first.pageCompareBaseline);
    const capture = installCapture();

    expect(first.pageCaptureBaseline(capture, 'before')).toMatchObject({ label: 'before' });

    const answer = second.pageCompareBaseline(capture, 'before');
    expect(answer).not.toMatchObject({ success: false });
    expect(answer).toHaveProperty('newErrors');
  });

  it('list and end a session the other started on a replaced capture', async () => {
    const first = await loadCopy();
    const second = await loadCopy();

    const started = first.pageStartErrorSession(installCapture(), 'flow') as { sessionId: string };
    const replacement = installCapture();
    console.error('boom');

    expect(second.pageErrorSessions(replacement)).toMatchObject([{ id: started.sessionId }]);
    expect(second.pageEndErrorSession(replacement)).toMatchObject({ id: started.sessionId });
  });
});

describe('the debug entry', () => {
  it('exports the eight page error reads', async () => {
    const entry: Record<string, unknown> = await import('./index');
    const reads: Record<string, unknown> = await import('./page-error-reads');
    for (const name of [
      'pageHealthReport',
      'pageErrorSnapshots',
      'pageErrorReport',
      'pageStartErrorSession',
      'pageEndErrorSession',
      'pageErrorSessions',
      'pageCaptureBaseline',
      'pageCompareBaseline',
    ]) {
      expect(entry[name], name).toBeTypeOf('function');
      expect(entry[name], name).toBe(reads[name]);
    }
  });
});
