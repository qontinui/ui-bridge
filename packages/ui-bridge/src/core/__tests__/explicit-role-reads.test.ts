/**
 * The core semantic role reads decide by ARIA's token rule (`explicitAriaRole`:
 * case-insensitive, first recognised token wins), through the entry points
 * their callers use — not by an exact, case-sensitive `getAttribute('role')`
 * comparison.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (Phases 2-3).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { inferElementType } from '../element-kind';
import { computeElementFingerprint } from '../element-fingerprint';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('inferElementType reads the role by the ARIA token rule', () => {
  it('infers a role="x-custom Button" element as a button', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'x-custom Button');
    document.body.appendChild(el);
    expect(inferElementType(el)).toBe('button');
  });
});

describe('computeElementFingerprint reads the dialog ancestor by the ARIA token rule', () => {
  it('puts an element inside a role="Dialog" ancestor in the modal zone', () => {
    document.body.innerHTML = '<div role="Dialog"><button id="inside">OK</button></div>';
    const button = document.getElementById('inside') as HTMLElement;
    const fingerprint = computeElementFingerprint(button);
    expect(fingerprint.positionZone).toBe('modal');
  });
});
