/**
 * The ONE param gate (`core/param-gate.ts`) as a function — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 3 (D8). The doors
 * that call it are pinned in `param-gate.doors.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { gateActionParams } from './param-gate';

/** Takes exactly `{ amount: integer }` and nothing else. */
const AMOUNT_SCHEMA = {
  type: 'object',
  properties: { amount: { type: 'integer' } },
  required: ['amount'],
  additionalProperties: false,
} as const satisfies Record<string, unknown>;

/** Invalid against {@link AMOUNT_SCHEMA}: wrong type, plus an extra key. */
const BAD_PARAMS = { amount: 'lots', bogus: true };

describe('gateActionParams', () => {
  const subject = { action: 'go', ownerKind: 'element', ownerId: 'el-1' } as const;

  it('passes without a schema walk when the mode is off or no schema is published', () => {
    expect(gateActionParams(AMOUNT_SCHEMA, BAD_PARAMS, 'off', subject)).toEqual({ ok: true });
    expect(gateActionParams(undefined, BAD_PARAMS, 'enforce', subject)).toEqual({ ok: true });
  });

  it('passes valid params under enforce', () => {
    expect(gateActionParams(AMOUNT_SCHEMA, { amount: 3 }, 'enforce', subject)).toEqual({
      ok: true,
    });
  });

  it('refuses invalid params under enforce as UB-ACTION-REJECTED, naming each param', () => {
    const verdict = gateActionParams(AMOUNT_SCHEMA, BAD_PARAMS, 'enforce', subject);
    expect(verdict.ok).toBe(false);
    if (verdict.ok || verdict.errorCode !== 'UB-ACTION-REJECTED') throw new Error('wrong arm');
    expect(verdict.invalidParams.map((i) => i.path).sort()).toEqual(['amount', 'bogus']);
    expect(verdict.message).toMatch(/^Action "go" on element "el-1" was rejected:/);
  });

  it('keeps the component wording byte-identical', () => {
    const verdict = gateActionParams(AMOUNT_SCHEMA, {}, 'enforce', {
      action: 'go',
      ownerKind: 'component',
      ownerId: 'cmp',
    });
    if (verdict.ok) throw new Error('expected a refusal');
    expect(verdict.message).toMatch(
      /^Action "go" on component "cmp" was rejected: params do not match the action's declared paramSchema\./
    );
  });
});
