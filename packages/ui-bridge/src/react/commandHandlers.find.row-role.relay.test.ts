/**
 * The relay `find` / `discover` rows (`elementToFindResult`) report the
 * registered row role — `registeredRowRole` (`core/a11y`): an explicit
 * recognised role, then the tag's implicit W3C role, then the registration
 * hint, then an unrecognised computed role, then the raw hint — the same value
 * `/control/elements` and `serializeRegisteredElement` report. There is no kind
 * fallback: a role-less element registered with no hint reports no role.
 *
 * The rows used to echo the raw `role` attribute, so an unrecognised token
 * (`x-a`) hid the registered role and a tag's implicit role was never reported.
 * Each case enters through `createRelayHandlers` (server half), crosses JSON,
 * and lands in the listener's `executeCommand`.
 *
 * Plan: 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561
 * (Phase 2, item 8).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { relayIntoListener } from './__tests__/relay-into-listener';

async function relayRowRoles(
  action: 'find' | 'discover'
): Promise<Record<string, string | undefined>> {
  const handlers = relayIntoListener();
  const res = (await handlers[action]({ skipSettle: true } as never, {} as never)) as {
    success: boolean;
    data?: { elements?: Array<{ id: string; role?: string }> };
  };
  expect(res.success).toBe(true);
  return Object.fromEntries((res.data?.elements ?? []).map((r) => [r.id, r.role]));
}

beforeEach(() => {
  resetGlobalRegistry();
  const reg = getGlobalRegistry();

  const div = document.createElement('div');
  div.setAttribute('role', 'x-a');
  div.textContent = 'Div action';
  document.body.appendChild(div);
  reg.registerElement('xdiv', div, {
    type: 'custom' as never,
    label: 'Div action',
    role: 'button',
  });

  const link = document.createElement('a');
  link.setAttribute('href', '#docs');
  link.textContent = 'Docs';
  document.body.appendChild(link);
  reg.registerElement('alink', link, { type: 'button', label: 'Docs', role: 'button' });
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

describe('relay find rows carry the registered row role', () => {
  it('a <div role="x-a"> registered with role button reports button', async () => {
    expect((await relayRowRoles('find')).xdiv).toBe('button');
  });

  it('an <a href> registered with role button reports link', async () => {
    expect((await relayRowRoles('find')).alink).toBe('link');
  });

  it('discover reports the same roles', async () => {
    const roles = await relayRowRoles('discover');
    expect(roles.xdiv).toBe('button');
    expect(roles.alink).toBe('link');
  });
});
