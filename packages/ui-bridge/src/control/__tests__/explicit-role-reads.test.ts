/**
 * The control-layer role reads decide by ARIA's token rule (`explicitAriaRole`:
 * case-insensitive, first recognised token wins) — never an exact,
 * case-sensitive `getAttribute('role')` comparison or `[role="x"]` selector —
 * through the entry points their callers use.
 *
 * jsdom's selector engine matches `[role="x"]` case-INSENSITIVELY (browsers
 * compare `role` case-sensitively), so a mixed-case role alone passes the old
 * selector here; the token-list form (`role="x-custom …"`), which no exact
 * `[role="x"]` match accepts anywhere, is what fails without the change.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (Phases 2-3).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { UIBridgeRegistry } from '../../core/registry';
import { inferActions, inferElementType } from '../../core/element-kind';
import { DefaultActionExecutor } from '../action-executor';
import { findOpenDropdown, isComboboxLike } from '../combobox-select';
import type { UIStateSnapshot } from '../../debug/error-impact';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('isComboboxLike reads the role by the ARIA token rule', () => {
  it('a role="Combobox" trigger is combobox-like and offers select', () => {
    document.body.innerHTML = '<button id="trigger" role="Combobox">status</button>';
    const trigger = document.getElementById('trigger') as HTMLElement;
    expect(isComboboxLike(trigger)).toBe(true);
    expect(inferActions(inferElementType(trigger), trigger)).toContain('select');
  });
});

describe('findOpenDropdown finds a listbox by the ARIA token rule', () => {
  it.each(['Listbox', 'x-custom Listbox'])('finds a role="%s" open dropdown', (role) => {
    document.body.innerHTML = `
      <button id="trigger">status</button>
      <div data-state="open"><ul id="dropdown" role="${role}"><li>a</li></ul></div>`;
    const trigger = document.getElementById('trigger') as HTMLElement;
    expect(findOpenDropdown(trigger)).toBe(document.getElementById('dropdown'));
  });
});

describe('the action executor detects an error boundary by the ARIA token rule', () => {
  it('counts a registered role="Alert" element as an error boundary', () => {
    document.body.innerHTML = '<div id="boom" role="Alert">Something went wrong</div>';
    const registry = new UIBridgeRegistry();
    registry.registerElement('boom', document.getElementById('boom') as HTMLElement, {
      type: 'generic',
      label: 'Boom',
    });
    const executor = new DefaultActionExecutor(registry);
    // The snapshot the error-impact assessor diffs before/after an action.
    const snapshot = (
      executor as unknown as { captureUIStateSnapshot(): UIStateSnapshot }
    ).captureUIStateSnapshot();
    expect(snapshot.errorBoundaryElements.has('boom')).toBe(true);
  });
});
