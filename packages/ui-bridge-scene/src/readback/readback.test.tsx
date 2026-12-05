/**
 * Readback at L0 (1): no GPU renderer, so a refusal, and a capability that
 * says so.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { invoke, mount, type Mounted } from '../test-support/mount';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

describe('readback at L0', () => {
  it('refuses with readback_requires_renderer, and capabilities.readback reads false', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'readback', { entityId: 'plot-3' });
    expect([answer.success, answer.code]).toEqual([false, 'readback_requires_renderer']);
    expect(mounted.scene().capabilities.readback).toBe(false);
  });
});
