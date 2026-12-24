/**
 * The direct transport answers a capture that has STOPPED as the relay does: it
 * serves what was recorded, marked `recording: false`, and where nothing was
 * recorded the answer is UNKNOWN, never "no errors" or "healthy".
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandlers } from './handlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

type Envelope = {
  success: boolean;
  code?: string;
  data?: Record<string, unknown> & { failureDetails?: { errorCode?: string } };
};
type H = ReturnType<typeof createHandlers>;

const capture = new BrowserEventCapture();
afterEach(() => capture.uninstall());

function stopped(recorded?: string): H {
  capture.clear();
  capture.install();
  const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture: capture,
  });
  if (recorded) console.error(recorded);
  capture.uninstall();
  return handlers;
}

vi.spyOn(console, 'error').mockImplementation(() => {});

const READS: Array<[string, (h: H) => Promise<unknown>]> = [
  ['getConsoleErrors (flat)', (h) => h.getConsoleErrors!({})],
  ['getConsoleErrors (cursor)', (h) => h.getConsoleErrors!({ sinceId: 0 })],
  ['getConsoleErrors (grouped)', (h) => h.getConsoleErrors!({ group: true })],
  ['getBrowserEvents', (h) => h.getBrowserEvents!({})],
  ['getTimeline', (h) => h.getTimeline!({})],
  ['getHealthReport', (h) => h.getHealthReport!({})],
  ['getErrorReport', (h) => h.getErrorReport!()],
];

describe('a stopped capture that holds nothing', () => {
  it.each([
    ...READS,
    ['startErrorSession', (h: H) => h.startErrorSession!({})],
    ['captureErrorBaseline', (h: H) => h.captureErrorBaseline!({ label: 'a' })],
    ['compareErrorBaseline', (h: H) => h.compareErrorBaseline!({ label: 'a' })],
    ['getErrorSnapshots', (h: H) => h.getErrorSnapshots!({})],
  ] as Array<[string, (h: H) => Promise<unknown>]>)('%s answers UNKNOWN', async (_name, read) => {
    const res = (await read(stopped())) as Envelope;
    expect(res.success).toBe(false);
    expect(res.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
  });

  it('is not a console capture to the diagnostics', async () => {
    const handlers = stopped();
    expect((await handlers.getDiagnostics!()).data?.capabilities).not.toContain('debug');
    capture.install();
    expect((await handlers.getDiagnostics!()).data?.capabilities).toContain('debug');
  });
});

describe('a stopped capture that holds an error', () => {
  it.each(READS)('%s serves it, marked `recording: false`', async (_name, read) => {
    const res = (await read(stopped('boom'))) as Envelope;
    expect(res.success).toBe(true);
    expect(res.data?.recording).toBe(false);
  });
});
