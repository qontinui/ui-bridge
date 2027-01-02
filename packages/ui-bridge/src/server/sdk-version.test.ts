import { describe, it, expect } from 'vitest';
import pkg from '../../package.json';
import { getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from './handlers';
import { createRelayHandlers } from './relay-handlers';
import { CommandRelay } from './command-relay';

describe('the version the server reports', () => {
  it('is the package version from the in-process capabilities door', async () => {
    const registry = getGlobalRegistry();
    const handlers = createHandlers(registry, new DefaultActionExecutor(registry));

    const response = await handlers.getCapabilities();

    expect(response.data?.version).toBe(pkg.version);
  });

  it('is the package version from the relay capabilities door unless one is given', async () => {
    const relay = new CommandRelay();

    const response = await createRelayHandlers(relay).getCapabilities();
    const named = await createRelayHandlers(relay, { version: '9.9.9' }).getCapabilities();

    expect(response.data?.version).toBe(pkg.version);
    expect(named.data?.version).toBe('9.9.9');
  });
});
