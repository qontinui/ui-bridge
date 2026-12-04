/**
 * Drift guard for `registeredRowRole`'s implicit-role probe (`a11y.ts`
 * `tagImplicitRole`, module-private). An element whose `role` attribute names
 * no recognised token reads the TAG's implicit role, which the probe computes
 * from a fresh element carrying only the attributes dom-accessibility-api's
 * `getRole` reads for an implicit role. If an upgrade of dom-accessibility-api
 * (pinned at 0.5.16 when this was written) starts reading an attribute the
 * probe does not copy, the probe answers a different role than `getRole` on
 * the real element — this test catches that.
 *
 * Over a fixture of tags x attributes: with `role="x-a"` added, the recognised
 * role `registeredRowRole` reads must equal the recognised role `getRole`
 * gives on the same element without `role`.
 *
 * Plan: 2026-12-02-ui-bridge-remaining-role-surface-divergences-after-561
 * (Phase 3, item 6).
 */

import { describe, expect, it } from 'vitest';
import { getRole } from 'dom-accessibility-api';
import { registeredRowRole } from '../a11y';
import { ariaRoleFromAttr } from '../aria-role';

type Fixture = { tag: string; attrs?: Record<string, string> };

const INPUT_TYPES = [
  'text',
  'email',
  'tel',
  'url',
  'search',
  'number',
  'password',
  'button',
  'image',
  'reset',
  'submit',
  'checkbox',
  'radio',
  'range',
  'hidden',
  'date',
  'color',
  'file',
];

const FIXTURES: Fixture[] = [
  { tag: 'a', attrs: { href: '/x' } },
  { tag: 'a' },
  { tag: 'area', attrs: { href: '/x' } },
  { tag: 'area' },
  { tag: 'link', attrs: { href: '/x' } },
  { tag: 'link' },
  { tag: 'img', attrs: { alt: '' } },
  { tag: 'img', attrs: { alt: '', 'aria-label': 'Logo' } },
  { tag: 'img', attrs: { alt: '', 'aria-describedby': 'd' } },
  { tag: 'img', attrs: { alt: 'Logo' } },
  { tag: 'img' },
  { tag: 'input' },
  ...INPUT_TYPES.map((type) => ({ tag: 'input', attrs: { type } })),
  ...['text', 'email', 'tel', 'url', 'search'].map((type) => ({
    tag: 'input',
    attrs: { type, list: 'options' },
  })),
  { tag: 'input', attrs: { list: 'options' } },
  { tag: 'select' },
  { tag: 'select', attrs: { multiple: '' } },
  { tag: 'select', attrs: { size: '1' } },
  { tag: 'select', attrs: { size: '4' } },
  { tag: 'select', attrs: { multiple: '', size: '1' } },
  { tag: 'button' },
  { tag: 'textarea' },
  { tag: 'nav' },
  { tag: 'li' },
  { tag: 'h2' },
  { tag: 'section', attrs: { 'aria-label': 'Main' } },
  { tag: 'div' },
  { tag: 'span' },
];

function build({ tag, attrs }: Fixture): HTMLElement {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) el.setAttribute(name, value);
  return el;
}

function describeFixture({ tag, attrs }: Fixture): string {
  const parts = Object.entries(attrs ?? {}).map(([n, v]) => (v === '' ? n : `${n}="${v}"`));
  return `<${[tag, ...parts].join(' ')}>`;
}

describe('registeredRowRole reads the tag implicit role getRole reads', () => {
  it.each(FIXTURES.map((f) => [describeFixture(f), f] as const))(
    '%s with role="x-a" reads getRole of the same element without role',
    (_name, fixture) => {
      const expected = ariaRoleFromAttr(getRole(build(fixture)));
      const withCustomRole = build(fixture);
      withCustomRole.setAttribute('role', 'x-a');
      expect(ariaRoleFromAttr(registeredRowRole(withCustomRole, undefined))).toBe(expected);
    }
  );

  it('the fixture exercises recognised implicit roles, not only none', () => {
    const recognised = FIXTURES.filter((f) => ariaRoleFromAttr(getRole(build(f))) !== null);
    expect(recognised.length).toBeGreaterThan(30);
  });
});
