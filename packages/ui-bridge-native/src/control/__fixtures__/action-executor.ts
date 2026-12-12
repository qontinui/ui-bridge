/**
 * A typed `NativeActionExecutor` fake for tests that hand an executor to the
 * server or its handlers without exercising the real one.
 *
 * Stubs are taken as `Partial<NativeActionExecutor>` and spread over defaults
 * that are complete and inert: every action method the test did not stub
 * throws when reached (so a handler that starts using one fails loudly rather
 * than passing on a made-up answer), and `onActionExecuted` subscribes nothing.
 */

import type { NativeFindResponse } from '../../core/types';
import type {
  ComponentActionResponse,
  ControlActionResponse,
  NativeActionExecutor,
} from '../types';

/** A complete executor: `stubs` over methods that throw `unstubbed` when called. */
export function fakeExecutor(
  stubs: Partial<NativeActionExecutor> = {},
  unstubbed = 'this executor method is not stubbed by the test'
): NativeActionExecutor {
  const unused = (method: string) => (): never => {
    throw new Error(`${method}: ${unstubbed}`);
  };
  return {
    executeAction: unused('executeAction'),
    executeComponentAction: unused('executeComponentAction'),
    find: unused('find'),
    waitForElement: unused('waitForElement'),
    onActionExecuted: () => () => {},
    ...stubs,
  };
}

/** A complete action response: success, with zero duration at time zero. */
export function okAction(): ControlActionResponse & ComponentActionResponse {
  return { success: true, durationMs: 0, timestamp: 0 };
}

/** A complete, empty find response. */
export function emptyFind(): NativeFindResponse {
  return { elements: [], total: 0, durationMs: 0, timestamp: 0 };
}
