/**
 * `canExecuteTransition` and `findPath` must say whether the lookup ran.
 *
 * Both error arms once answered without a `success` field, so the relay (and
 * the runner's WS dispatch) reported a lookup that never ran as a success. Each
 * case enters through `createRelayHandlers`, crosses JSON, and lands in the
 * browser listener over a registry stub.
 */

import { describe, it, expect } from 'vitest';
import type { BridgeAccess } from './commandHandlers';
import { createRelayHandlers } from '../server/relay-handlers';
import { listener, overTheWire, relayQueueingInto } from './__tests__/relay-into-listener';

type Registry = BridgeAccess['registry'];

function bridgeWith(registry: Registry): BridgeAccess {
  return {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
    registry,
  };
}

function relayOver(registry: Registry) {
  return createRelayHandlers(
    relayQueueingInto((action, payload) =>
      listener(action, overTheWire(payload), bridgeWith(registry))
    )
  );
}

const canExecute = (registry: Registry) => relayOver(registry).canExecuteTransition('t1');
const findPath = (registry: Registry) => relayOver(registry).findPath({ targetStates: ['done'] });

const boom = (): never => {
  throw new Error('registry exploded');
};

const AT_TARGET = {
  found: true,
  transitions: [],
  totalCost: 0,
  targetStates: ['done'],
  estimatedSteps: 0,
};
const UNREACHABLE = {
  found: false,
  transitions: [],
  totalCost: Number.MAX_SAFE_INTEGER,
  targetStates: ['done'],
  estimatedSteps: 0,
};

describe('canExecuteTransition answers success only when the lookup ran', () => {
  it.each<[string, Registry, string]>([
    ['no registry method', {}, 'Transitions not available'],
    ['the method throws', { canExecuteTransition: boom }, 'registry exploded'],
  ])('canExecuteTransition: %s is a failure', async (_name, registry, message) => {
    const reply = await canExecute(registry);

    expect(reply.success).toBe(false);
    expect(reply.error).toBe(message);
    expect(reply.data).toMatchObject({ success: false, canExecute: false, error: message });
  });

  it.each([true, false])('an answer of %s is a success', async (answer) => {
    const reply = await canExecute({ canExecuteTransition: () => answer });

    expect(reply.success).toBe(true);
    expect(reply.data).toMatchObject({ success: true, canExecute: answer, transitionId: 't1' });
  });
});

describe('findPath answers success only when the lookup ran', () => {
  it.each<[string, Registry, string]>([['no registry method', {}, 'Pathfinding not available']])(
    'findPath: %s is a failure',
    async (_name, registry, message) => {
      const reply = await findPath(registry);

      expect(reply.success).toBe(false);
      expect(reply.error).toBe(message);
      expect(reply.data).toMatchObject({
        success: false,
        found: false,
        transitions: [],
        error: message,
      });
      expect(reply.data).not.toHaveProperty('path');
    }
  );

  it('findPath is a failure when the registry method throws', async () => {
    const relay = createRelayHandlers(
      relayQueueingInto((action, payload) =>
        listener(action, overTheWire(payload), bridgeWith({ findPath: boom }))
      )
    );

    const reply = await relay.findPath({ targetStates: ['done'] });

    expect(reply.success).toBe(false);
    expect(reply.error).toBe('registry exploded');
    expect(reply.data).toMatchObject({ success: false, found: false, transitions: [] });
    expect(reply.data).not.toHaveProperty('path');
  });

  it.each([
    ['already at the target', AT_TARGET],
    ['no route to the target', UNREACHABLE],
  ])('%s is a success carrying the path result', async (_name, result) => {
    const reply = await findPath({ findPath: () => result });

    expect(reply.success).toBe(true);
    expect(reply.data).toEqual({ success: true, ...result });
  });
});
