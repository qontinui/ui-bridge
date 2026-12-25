/**
 * The `metrics` transport option (and `ui-bridge-inject --no-metrics`, which
 * sets it) reaches the config injected ahead of the bundle.
 */

import { describe, it, expect } from 'vitest';
import { InjectedTransport } from '../src/transports/injected.js';
import { buildTransportOptions, parseArgs } from '../src/inject-cli.js';

function injectedConfig(options: Record<string, unknown>): Record<string, unknown> | null {
  const t = new InjectedTransport({
    kind: 'injected',
    options: { targetUrl: 'https://app.example/login', ...options },
  });
  return t['injectedConfig']();
}

describe('InjectedTransport · metrics', () => {
  it('leaves the runtime default (on) unless told', () => {
    expect(injectedConfig({})).toBeNull();
  });

  it('carries metrics:false', () => {
    expect(injectedConfig({ metrics: false })).toEqual({ metrics: false });
  });

  it('carries --no-metrics from the command line into the config', () => {
    const argv = ['--url', 'https://app.example', '--exec', 'find {}', '--no-metrics'];
    expect(injectedConfig(buildTransportOptions(parseArgs(argv)))).toEqual({ metrics: false });
  });
});
