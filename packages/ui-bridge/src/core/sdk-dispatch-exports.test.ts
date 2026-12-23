/**
 * Public-entry contract for the SDK-dispatch check.
 *
 * A host that tells a person's event from one the SDK caused (the
 * qontinui-runner's terminal gesture trust) needs `isSdkDispatching`. While no
 * public entry exported it, that host read the counter off `globalThis` by
 * name, so a rename here would have broken it with nothing in this repo failing: the
 * trusted events the browser fires for the SDK would have read as a person's.
 *
 * Only the check is public. `sdkDispatch` opens the scope, and a host that
 * could call it could mark its own events as the SDK's.
 *
 * Plan: 2026-12-11-operator-touch-record-follow-ups-from-runner-3589, Phase 2
 */

import { describe, expect, it } from 'vitest';
import * as root from '../index';
import * as core from './index';
import { isSdkDispatching, sdkDispatch } from './sdk-dispatch';

describe('the SDK-dispatch check on the public entries', () => {
  it.each([
    ['@qontinui/ui-bridge', root],
    ['@qontinui/ui-bridge/core', core],
  ])('%s exports isSdkDispatching itself, and it reads the live scope', (_entry, mod) => {
    expect(mod.isSdkDispatching).toBe(isSdkDispatching);
    expect(mod.isSdkDispatching()).toBe(false);
    expect(sdkDispatch(() => mod.isSdkDispatching())).toBe(true);
    expect(mod.isSdkDispatching()).toBe(false);
  });

  it.each([
    ['@qontinui/ui-bridge', root],
    ['@qontinui/ui-bridge/core', core],
  ])('%s does not export the scope itself', (_entry, mod) => {
    expect(Object.keys(mod)).not.toContain('sdkDispatch');
  });
});
