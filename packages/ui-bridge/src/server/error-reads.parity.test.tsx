/**
 * ARMING: a relayed `getErrorSnapshots` answers `snapshots[].recentActions`, and
 * the three error reads and three session commands answer the same shapes over
 * both transports — ui-bridge#831 follow-up 4639b54d.
 *
 * One capture feeds `createHandlers` (the HTTP transport) and carries the page's
 * own state; the page side is entered through the real relay handlers answered
 * by the real in-page dispatcher (`relayIntoListener`).
 *
 * @vitest-environment jsdom
 */

import React, { Activity } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import { relayIntoListener } from '../react/__tests__/relay-into-listener';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { UIBridgeProvider } from '../react/UIBridgeProvider';
import { BrowserEventCapture } from '../debug/browser-capture';
import { MetricsCollector } from '../debug/metrics';
import { recentActionsOf } from '../debug/metrics-source';
import { attachErrorSnapshots, errorStateOf } from '../debug/error-state';
import { publishInjectedCapture, retireInjectedCapture } from '../debug/injected-capture';
import { setBridgeGlobal, bridgeGlobal } from '../core/__fixtures__/bridge-global';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

type Data = Record<string, unknown>;
type Envelope = { success: boolean; code?: string; error?: string; data?: unknown };

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

const registry: RegistryLike = fakeRegistryLike();
const realError = console.error;
const captures: BrowserEventCapture[] = [];

function installCapture(): BrowserEventCapture {
  const capture = new BrowserEventCapture({ network: false });
  captures.push(capture);
  capture.install();
  return capture;
}

function metricsWithOneClick(): MetricsCollector {
  const metrics = new MetricsCollector();
  metrics.recordElementAction('save', 'click', {
    success: true,
    timestamp: 1000,
    durationMs: 5,
    requestId: 'r1',
  });
  return metrics;
}

/** The capture, fed to both transports, as the page's own. */
function bothTransports(metrics: MetricsCollector | undefined) {
  const capture = installCapture();
  attachErrorSnapshots(capture, {
    getRegistry: () => registry,
    getRecentActions: () => recentActionsOf(metrics?.getHistory()),
  });
  setBridgeGlobal({ browserCapture: capture });
  const direct = createHandlers(registry, makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture: capture,
    ...(metrics ? { metrics } : {}),
  });
  return { capture, direct, relayed: relayIntoListener() };
}

async function data(answer: Promise<unknown>): Promise<unknown> {
  const envelope = (await answer) as Envelope;
  expect(envelope).toMatchObject({ success: true });
  return JSON.parse(JSON.stringify(envelope.data ?? null));
}

/** Drop what differs from one reading to the next: ids and clock readings. */
function stable(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v) =>
      ['id', 'sessionId', 'timestamp', 'capturedAt', 'startedAt', 'endedAt', 'stack'].includes(
        key
      ) || key === 'sourceLocation'
        ? `<${key}>`
        : v
    )
  );
}

beforeEach(() => {
  console.error = () => undefined;
  document.body.innerHTML = `
    <div role="alert">Disk full</div>
    <div data-bridge-redact="true"><div role="alert">secret token</div></div>`;
});

afterEach(() => {
  cleanup();
  retireInjectedCapture();
  captures.splice(0).forEach((c) => c.uninstall());
  console.error = realError;
  setBridgeGlobal(undefined);
  document.body.innerHTML = '';
});

describe('relayed error reads answer the declared shapes', () => {
  it('getErrorSnapshots, getHealthReport and getErrorReport match createHandlers', async () => {
    const { direct, relayed } = bothTransports(metricsWithOneClick());
    console.error('boom went the fixture');

    const snapshots = (await data(relayed.getErrorSnapshots!({}))) as {
      snapshots: Data[];
      count: number;
    };
    expect(Object.keys(snapshots).sort()).toEqual(['count', 'snapshots']);
    expect(snapshots.count).toBe(1);
    expect(snapshots.snapshots[0]).toMatchObject({
      error: { message: 'boom went the fixture' },
      pageState: { visibleErrors: ['Disk full'] },
      recentActions: [{ type: 'element', target: 'save', action: 'click', success: true }],
    });
    expect(JSON.stringify(snapshots)).not.toContain('secret token');
    expect(stable(snapshots)).toEqual(stable(await data(direct.getErrorSnapshots!({}))));

    const health = (await data(relayed.getHealthReport!({ windowMs: 60_000 }))) as Data;
    expect(Object.keys(health).sort()).toEqual(
      Object.keys((await data(direct.getHealthReport!({ windowMs: 60_000 }))) as Data).sort()
    );
    expect(health).toMatchObject({ status: 'healthy', score: 90, windowMs: 60_000 });
    expect(health).not.toHaveProperty('healthy');
    expect(health).not.toHaveProperty('errorCount');
    expect(stable(health)).toEqual(
      stable(await data(direct.getHealthReport!({ windowMs: 60_000 })))
    );

    const report = (await data(relayed.getErrorReport!())) as Data;
    expect(Object.keys(report).sort()).toEqual([
      'activeSession',
      'health',
      'recentErrors',
      'snapshots',
    ]);
    expect(report.activeSession).toBeNull();
    expect((report.recentErrors as Data[])[0]).toMatchObject({ message: 'boom went the fixture' });
    expect(stable(report)).toEqual(stable(await data(direct.getErrorReport!())));
  });

  it('the three session commands match createHandlers, and a clear leaves the snapshots', async () => {
    const { direct, relayed } = bothTransports(metricsWithOneClick());

    for (const transport of [relayed, direct]) {
      const started = (await data(transport.startErrorSession!({ label: 'run' }))) as Data;
      expect(Object.keys(started)).toEqual(['sessionId']);
      console.error(`during the session`);
      const report = (await data(transport.getErrorReport!())) as { activeSession: Data };
      expect(report.activeSession).toMatchObject({ label: 'run', totalEventCount: 1 });
      const ended = (await data(transport.endErrorSession!())) as Data;
      expect(ended).toMatchObject({
        id: started.sessionId,
        label: 'run',
        totalEventCount: 1,
        uniqueErrorCount: 1,
        hasCrashes: false,
      });
      expect(await data(transport.endErrorSession!())).toBeNull();
      const list = (await data(transport.getErrorSessions!())) as Data[];
      expect(Array.isArray(list)).toBe(true);
      expect(list.at(-1)).toMatchObject({ label: 'run', totalEventCount: 1 });
    }

    await data(relayed.clearConsoleErrors!());
    expect(await data(relayed.getErrorSnapshots!({}))).toMatchObject({ count: 1 });
  });

  it('a visible framework overlay makes the health broken in both, and in the report', async () => {
    const { capture, direct, relayed } = bothTransports(undefined);
    capture.getFrameworkOverlays = () => [{ framework: 'vite', visible: true }];

    for (const transport of [relayed, direct]) {
      const broken = { status: 'broken', summary: expect.stringContaining('vite error overlay') };
      expect(await data(transport.getHealthReport!({}))).toMatchObject(broken);
      expect(await data(transport.getErrorReport!())).toMatchObject({ health: broken });
    }
  });

  it('the baseline commands answer the declared shapes and match createHandlers', async () => {
    const { direct, relayed } = bothTransports(undefined);
    console.error('known before the baseline');

    const answers: unknown[] = [];
    for (const transport of [relayed, direct]) {
      const taken = (await data(transport.captureErrorBaseline!({ label: 'clean' }))) as Data;
      expect(Object.keys(taken).sort()).toEqual(['capturedAt', 'fingerprintCount', 'label']);
      expect(taken).toMatchObject({ label: 'clean', fingerprintCount: 1 });
    }
    console.error('new since the baseline');
    for (const transport of [relayed, direct]) {
      const compared = (await data(transport.compareErrorBaseline!({ label: 'clean' }))) as Data;
      expect(Object.keys(compared).sort()).toEqual([
        'delta',
        'fixedErrors',
        'isRegression',
        'knownErrors',
        'newErrors',
      ]);
      expect(compared).toMatchObject({
        newErrors: [{ event: { message: 'new since the baseline' } }],
        knownErrors: [{ event: { message: 'known before the baseline' } }],
        isRegression: true,
        delta: 1,
      });
      answers.push(stable(compared));
    }
    expect(answers[0]).toEqual(answers[1]);

    // With a session open, both compare what the session saw.
    for (const transport of [relayed, direct]) {
      await data(transport.startErrorSession!({}));
      expect(await data(transport.compareErrorBaseline!({ label: 'clean' }))).toMatchObject({
        newErrors: [],
        knownErrors: [],
        fixedErrors: [expect.anything()],
      });
      await data(transport.endErrorSession!());
    }
  });

  it('with no collector a snapshot says its recent actions are unknown', async () => {
    const { relayed } = bothTransports(undefined);
    console.error('no collector');
    const { snapshots } = (await data(relayed.getErrorSnapshots!({}))) as { snapshots: Data[] };
    expect(snapshots[0]).toMatchObject({ recentActions: null });
    expect(snapshots[0].recentActionsUnavailable).toMatch(/^METRICS_UNAVAILABLE: /);
  });
});

const READS = [
  'getErrorSnapshots',
  'getErrorReport',
  'startErrorSession',
  'endErrorSession',
  'getErrorSessions',
] as const;

describe('a page with nothing to answer from refuses', () => {
  it.each([...READS, 'getHealthReport'] as const)('%s with no capture', async (action) => {
    setBridgeGlobal({});
    const answer = (await executeCommand(action, {}, emptyBridge)) as Envelope;
    expect(answer.success).toBe(false);
    expect(answer.error).toMatch(/^CAPTURE_UNAVAILABLE: No browser capture is installed/);
  });

  it.each(READS)('%s with a capture that has no buffer', async (action) => {
    setBridgeGlobal({ browserCapture: installCapture() });
    console.error('unbuffered');
    const answer = (await executeCommand(action, {}, emptyBridge)) as Envelope;
    expect(answer.success).toBe(false);
    expect(answer.error).toMatch(
      /^CAPTURE_UNAVAILABLE: No browser capture feeding error sessions and snapshots is installed/
    );
  });
});

/** The capture the provider published, which the page's commands read. */
function published(): BrowserEventCapture {
  return (bridgeGlobal() as { browserCapture: BrowserEventCapture }).browserCapture;
}

async function snapshotMessages(): Promise<string[]> {
  const answer = (await executeCommand('getErrorSnapshots', {}, emptyBridge)) as {
    snapshots: Array<{ error: { message: string } }>;
  };
  return answer.snapshots.map((s) => s.error.message);
}

describe('the provider holds the page state on its own capture', () => {
  it('still answers snapshots after mounting over an injected capture', async () => {
    const injected = installCapture();
    attachErrorSnapshots(injected, {
      getRegistry: () => registry,
      getRecentActions: () => undefined,
    });
    setBridgeGlobal({ browserCapture: injected, injectedBrowserCapture: injected });
    publishInjectedCapture(injected);

    render(
      <UIBridgeProvider features={{ debug: true }}>
        <div />
      </UIBridgeProvider>
    );

    expect(errorStateOf(injected)).toBeUndefined();
    expect(published()).not.toBe(injected);
    console.error('after the provider mounted');
    expect(await snapshotMessages()).toEqual(['after the provider mounted']);
  });

  it('still answers snapshots after an Activity hides and shows it', async () => {
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <UIBridgeProvider features={{ debug: true }}>
          <div />
        </UIBridgeProvider>
      </Activity>
    );
    const view = render(tree('visible'));
    await act(async () => view.rerender(tree('hidden')));
    await act(async () => view.rerender(tree('visible')));
    console.error('after it was shown again');
    expect(await snapshotMessages()).toEqual(['after it was shown again']);
  });
});

describe('a capture that has stopped', () => {
  afterEach(() => vi.restoreAllMocks());

  it('serves the health and report of an error it holds, never as "no errors"', async () => {
    const { capture, direct, relayed } = bothTransports(undefined);
    console.error('the one error');
    capture.uninstall();

    for (const transport of [relayed, direct]) {
      const notHealthy = {
        status: 'degraded',
        summary: expect.not.stringMatching(/no errors|^Healthy/),
        breakdown: { errors: 1 },
      };
      expect(await data(transport.getHealthReport!({}))).toMatchObject({
        ...notHealthy,
        recording: false,
      });
      expect(await data(transport.getErrorReport!())).toMatchObject({
        health: notHealthy,
        recentErrors: [{ message: 'the one error' }],
        recording: false,
      });
    }
  });

  it('serves a report that holds only an older snapshot, and refuses the empty health', async () => {
    const { capture, direct, relayed } = bothTransports(undefined);
    console.error('long ago');
    capture.uninstall();
    const later = Date.now() + 120_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);

    for (const transport of [relayed, direct]) {
      expect(await data(transport.getErrorReport!())).toMatchObject({
        health: { status: 'degraded', summary: expect.not.stringMatching(/no errors|^Healthy/) },
        recentErrors: [],
        snapshots: [{ error: { message: 'long ago' } }],
        recording: false,
      });
      expect(await transport.getHealthReport!({})).toMatchObject({ success: false });
    }
  });

  it('refuses both where it holds nothing', async () => {
    const { capture, direct, relayed } = bothTransports(undefined);
    capture.uninstall();

    for (const transport of [relayed, direct]) {
      for (const read of [transport.getHealthReport!({}), transport.getErrorReport!()]) {
        expect(await read).toMatchObject({ success: false, code: 'UB-OBS-PRODUCER-NOT-RUN' });
      }
    }
  });

  it('a recording capture with one error does not summarise it as "no errors"', async () => {
    const { direct, relayed } = bothTransports(undefined);
    console.error('just one');

    for (const transport of [relayed, direct]) {
      expect(await data(transport.getHealthReport!({}))).toMatchObject({
        status: 'healthy',
        summary: 'Healthy: 1 error in the last 1m',
      });
    }
  });
});

describe('a replaced capture', () => {
  it('keeps the finished sessions, and leaves out the one ended across the replacement', async () => {
    const first = bothTransports(undefined);
    await data(first.relayed.startErrorSession!({ label: 'finished' }));
    console.error('seen in the finished session');
    await data(first.relayed.endErrorSession!());
    await data(first.relayed.startErrorSession!({ label: 'across' }));
    console.error('seen before the replacement');
    first.capture.uninstall();

    const { relayed } = bothTransports(undefined);
    const labels = async () =>
      ((await data(relayed.getErrorSessions!())) as Data[]).map((session) => session.label);
    expect(await labels()).toContain('finished');
    expect(await data(relayed.endErrorSession!())).toMatchObject({
      label: 'across',
      recording: false,
    });
    expect(await labels()).toContain('finished');
    expect(await labels()).not.toContain('across');
  });

  it('lists a session on the capture’s store that this module did not start', async () => {
    const { capture, relayed } = bothTransports(undefined);
    // As the other bundle's commands would: straight onto the capture's state.
    errorStateOf(capture)!.sessions.start('from the other bundle');

    const listed = (await data(relayed.getErrorSessions!())) as Data[];
    expect(listed.map((session) => session.label)).toContain('from the other bundle');
  });

  it('carries the retired injected capture’s snapshots into the provider’s, once each', async () => {
    const injected = bothTransports(undefined).capture;
    publishInjectedCapture(injected);
    console.error('only before the provider mounted');
    console.error('on both sides of the mount');

    render(
      <UIBridgeProvider features={{ debug: true }}>
        <div />
      </UIBridgeProvider>
    );
    const own = published();
    captures.push(own);
    expect(own).not.toBe(injected);
    console.error('on both sides of the mount');
    console.error('after the provider mounted');

    const answer = (await executeCommand('getErrorSnapshots', {}, emptyBridge)) as {
      snapshots: Array<{ error: { message: string } }>;
    };
    expect(answer.snapshots.map((snapshot) => snapshot.error.message)).toEqual([
      'only before the provider mounted',
      'on both sides of the mount',
      'after the provider mounted',
    ]);
    retireInjectedCapture();
  });
});
