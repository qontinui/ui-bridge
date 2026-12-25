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

function stopped(recorded?: string, times = 1): H {
  capture.clear();
  capture.install();
  const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture: capture,
  });
  if (recorded) for (let i = 0; i < times; i++) console.error(recorded);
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
    // Ten, so that the health reads them as worse than `healthy`.
    const res = (await read(stopped('boom', 10))) as Envelope;
    expect(res.success).toBe(true);
    expect(res.data?.recording).toBe(false);
  });
});

describe('a stopped capture and the present', () => {
  it.each(['getHealthReport', 'getErrorReport'] as const)(
    '%s serves an error that alone would score `healthy`, marked and not as `healthy`',
    async (read) => {
      const res = (await stopped('boom')[read]!()) as Envelope;
      expect(res.success).toBe(true);
      expect(res.data?.recording).toBe(false);
      const health = read === 'getErrorReport' ? res.data?.health : res.data;
      expect(health).toMatchObject({ status: 'degraded', breakdown: { errors: 1 } });
    }
  );

  it('once the held error is older than the window, refuses the health but serves the report', async () => {
    vi.useFakeTimers();
    try {
      const handlers = stopped('boom');
      vi.advanceTimersByTime(10 * 60_000);
      const health = (await handlers.getHealthReport!()) as Envelope;
      expect(health.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
      const report = (await handlers.getErrorReport!()) as Envelope;
      expect(report.data).toMatchObject({
        health: { status: 'degraded' },
        snapshots: [{ error: { message: 'boom' } }],
        recording: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the control snapshot no error summary', async () => {
    const res = await stopped('boom').getControlSnapshot!();
    expect(res.success).toBe(true);
    expect((res.data as { errorSummary?: unknown }).errorSummary).toBeUndefined();
  });

  it('leaves `hasErrors` unmeasured in the state summary when it holds nothing', async () => {
    const res = await stopped().getStateSummary!();
    expect(res.data?.hasErrors).toBeNull();
    expect(res.data?.hasErrorsUnmeasuredReason).toContain('CAPTURE_UNAVAILABLE');
  });

  it.each(['endErrorSession', 'getErrorSessions'] as const)(
    '%s is UNKNOWN for a session that saw nothing before the stop',
    async (read) => {
      capture.clear();
      capture.install();
      const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
        networkMonitoring: false,
        idleDetection: false,
        consoleCapture: capture,
      });
      await handlers.startErrorSession!({});
      capture.uninstall();
      const res = (await handlers[read]!()) as Envelope;
      expect(res.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
    }
  );
});

it('lists the ended error sessions beside an open one that the stop cut off', async () => {
  capture.clear();
  capture.install();
  const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture: capture,
  });
  await handlers.startErrorSession!({ label: 'one' });
  console.error('boom');
  await handlers.endErrorSession!();
  await handlers.startErrorSession!({ label: 'two' });
  console.error('boom');
  capture.uninstall();
  const listed = async () =>
    (await handlers.getErrorSessions!()).data?.map((session) => session.label);
  expect(await listed()).toEqual(['one']);
  // Ending the cut-off session does not make its counts complete.
  expect((await handlers.endErrorSession!()).success).toBe(true);
  expect(await listed()).toEqual(['one']);
});

it('does not count a session as complete when the capture stopped and started during it', async () => {
  capture.clear();
  capture.install();
  const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture: capture,
  });
  await handlers.captureErrorBaseline!({ label: 'a' });
  await handlers.startErrorSession!({ label: 'gap' });
  capture.uninstall();
  console.error('missed');
  capture.install();
  const compared = (await handlers.compareErrorBaseline!({ label: 'a' })) as Envelope;
  expect(compared.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
  const ended = (await handlers.endErrorSession!()) as Envelope;
  expect(ended.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
  const listed = (await handlers.getErrorSessions!()) as Envelope;
  expect(listed.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
});

it('marks what it serves of a session that a stop cut off', async () => {
  capture.clear();
  capture.install();
  const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture: capture,
  });
  await handlers.startErrorSession!({});
  console.error('seen');
  capture.uninstall();
  console.error('missed');
  capture.install();
  const report = await handlers.getErrorReport!();
  expect(report.data?.activeSession).toMatchObject({ totalEventCount: 1, recording: false });
  const ended = await handlers.endErrorSession!();
  expect(ended.data).toMatchObject({ totalEventCount: 1, recording: false });
});
