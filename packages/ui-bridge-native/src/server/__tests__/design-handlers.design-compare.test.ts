import { describe, it, expect } from 'vitest';
import * as specs from '@qontinui/ui-bridge/specs';
import { NativeUIBridgeRegistry } from '../../core/registry';
import { DefaultNativeActionExecutor } from '../../control/action-executor';
import { NativeUIBridgeServer } from '../http-server';
import { createDesignHandlers, type DesignCompareModule } from '../design-handlers';
import type { HandlerContext } from '../types';
import type { NativeElementRef } from '../../core/types';

/**
 * The native mirror of `/design/compare` and `/design/style-fingerprint`.
 *
 * Body validation, the comparison and the fingerprint are the web SDK's pure
 * `@qontinui/ui-bridge/specs` functions, reached at runtime through this
 * package's optional CJS `require`. `vi.mock` cannot intercept that `require`,
 * so these tests inject the same functions (as the workspace build serves
 * them), wrapped to record the snapshot native captured. Plan:
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (§ Tests "Native").
 */

function makeRef(): React.RefObject<NativeElementRef> {
  return { current: {} as NativeElementRef };
}

function ctx(body: unknown): HandlerContext {
  return { params: {}, query: {}, body } as unknown as HandlerContext;
}

/** The real specs functions, recording each snapshot native projects. */
function recordingModule(): { module: DesignCompareModule; snapshots: unknown[] } {
  const snapshots: unknown[] = [];
  const real = specs as unknown as DesignCompareModule;
  const module: DesignCompareModule = {
    ...real,
    toCompareSnapshot: (elements, context) => {
      const s = real.toCompareSnapshot(elements, context);
      snapshots.push(s);
      return s;
    },
  };
  return { module, snapshots };
}

function registry(): NativeUIBridgeRegistry {
  const r = new NativeUIBridgeRegistry();
  const add = (
    id: string,
    type: string,
    label: string | undefined,
    style: Record<string, unknown>,
    layout: [number, number, number, number]
  ): void => {
    r.registerElement(id, makeRef(), { type: type as never, label });
    r.updateElementStyle(id, style as never);
    const [x, y, width, height] = layout;
    r.updateElementState(id, {
      visible: true,
      layout: { x, y, width, height, pageX: x, pageY: y },
    });
  };
  add('screen', 'view', undefined, { backgroundColor: '#ffffff' }, [0, 0, 390, 844]);
  add('header', 'view', undefined, { backgroundColor: '#f5f5f5', padding: 16 }, [0, 0, 390, 96]);
  add(
    'title',
    'text',
    'Settings',
    { color: '#111111', fontSize: 28, fontWeight: '700' },
    [16, 40, 200, 34]
  );
  add(
    'row',
    'pressable',
    'Notifications',
    { color: '#222222', fontSize: 16, padding: 12 },
    [0, 120, 390, 48]
  );
  add(
    'save',
    'button',
    'Save',
    { color: '#ffffff', backgroundColor: '#4a90d9', borderRadius: 8, fontSize: 16 },
    [16, 760, 358, 48]
  );
  return r;
}

const viewport = (): { width: number; height: number } => ({ width: 390, height: 844 });

type CompareData = {
  status: string;
  pairs: Array<{
    structureSource: string;
    matching: { matchedBy: Record<string, number>; pairs: Array<{ pass: string }> };
    dimensions: Record<string, { status: string; reason?: string }>;
  }>;
  capture: { reference: Record<string, unknown>; target: Record<string, unknown> };
  snapshots?: { reference: Array<{ elements: Array<Record<string, unknown>> }> };
};

describe('native design compare', () => {
  it('the published specs entry carries every function native gates on', () => {
    for (const fn of [
      'compareDesignSnapshots',
      'toCompareSnapshot',
      'answerDesignCompare',
      'answerStyleFingerprint',
    ]) {
      expect(typeof (specs as Record<string, unknown>)[fn], fn).toBe('function');
    }
  });

  it('compares a live native capture with a stored snapshot of the same screen', async () => {
    const { module, snapshots } = recordingModule();
    const handlers = createDesignHandlers(registry(), viewport, { designCompare: module });
    const first = await handlers.compareDesigns(
      ctx({ reference: { live: {} }, target: { live: {} } })
    );
    // Two live sides are refused before anything is captured.
    expect(first).toMatchObject({ success: false, code: 'INVALID_REQUEST' });
    expect(snapshots).toHaveLength(0);

    const fp = await handlers.styleFingerprint(ctx({ side: { live: {} } }));
    expect(fp.success, fp.error).toBe(true);
    const stored = snapshots[0] as { elements: Array<Record<string, unknown>> };
    // Native samples: rects from layout, labels from the registry, no parentage.
    expect(stored.elements.map((e) => e.elementId)).toEqual([
      'screen',
      'header',
      'title',
      'row',
      'save',
    ]);
    expect(stored.elements.find((e) => e.elementId === 'save')!.rect).toEqual({
      x: 16,
      y: 760,
      width: 358,
      height: 48,
    });
    expect(stored.elements.find((e) => e.elementId === 'title')!.label).toBe('Settings');

    const res = await handlers.compareDesigns(
      ctx({
        reference: { live: {} },
        target: { snapshot: stored },
        options: { returnSnapshots: true },
      })
    );
    expect(res.success, res.error).toBe(true);
    const data = res.data as CompareData;
    expect(data.status).toBe('compared');
    expect(data.capture.reference).toMatchObject({
      source: 'live',
      scope: 'registered',
      elementsSampled: 5,
    });
    expect(data.capture.target).toEqual({ source: 'stored', snapshots: 1 });
    const pair = data.pairs[0];
    expect(pair.structureSource).toBe('geometric');
    // Registry labels feed matching: every labelled element pairs by text.
    expect(pair.matching.matchedBy.text).toBe(3);
    expect(pair.dimensions.palette.status).toBe('measured');
    expect(pair.dimensions.typeScale.status).toBe('measured');
    // No scroll offset on React Native: bands need document coordinates
    // unless every rect sits within one viewport height, which these do.
    expect(JSON.stringify(data.snapshots)).not.toContain('"label"');
  });

  it('fingerprints native samples, against a stored fingerprint', async () => {
    const { module } = recordingModule();
    const handlers = createDesignHandlers(registry(), viewport, { designCompare: module });
    const first = await handlers.styleFingerprint(ctx({ side: { live: {} } }));
    const fingerprint = (first.data as { fingerprint: { components: unknown[] } }).fingerprint;
    expect(fingerprint.components.length).toBeGreaterThan(10);
    const again = await handlers.styleFingerprint(
      ctx({ side: { live: {} }, against: fingerprint })
    );
    const distance = (
      again.data as { distance: { components: Array<{ status: string; delta: number | null }> } }
    ).distance;
    expect(distance.components.length).toBe(fingerprint.components.length);
    for (const c of distance.components)
      if (c.status === 'measured' && c.delta !== null) expect(c.delta).toBe(0);
    // Area components need a document coordinate space, which native lacks.
    const area = (
      first.data as {
        fingerprint: { components: Array<{ id: string; status: string; reason?: string }> };
      }
    ).fingerprint.components.find((c) => c.id === 'whitespaceShare')!;
    expect(area).toMatchObject({ status: 'unknown', reason: 'page-area-unknown' });
  });

  it('refuses document scope and malformed bodies with INVALID_REQUEST', async () => {
    const handlers = createDesignHandlers(registry(), viewport, {
      designCompare: specs as unknown as DesignCompareModule,
    });
    const stored = { schema: 'ui-bridge/design-snapshot@1', viewport: null, elements: [] };
    for (const body of [
      { reference: { live: { scope: 'document' } }, target: { snapshot: stored } },
      { reference: { snapshot: stored } },
      { reference: { snapshot: stored }, target: { snapshot: stored }, options: { matching: 'x' } },
      { reference: { snapshot: { ...stored, schema: 'nope@1' } }, target: { snapshot: stored } },
    ]) {
      const res = await handlers.compareDesigns(ctx(body));
      expect(res, JSON.stringify(body)).toMatchObject({ success: false, code: 'INVALID_REQUEST' });
    }
    const fp = await handlers.styleFingerprint(ctx({ side: { live: { scope: 'document' } } }));
    expect(fp).toMatchObject({ success: false, code: 'INVALID_REQUEST' });
    for (const components of [
      [null],
      [{ id: 'headingToBody', status: 'measured', value: { score: 99 } }],
    ]) {
      const bad = await handlers.styleFingerprint(
        ctx({
          side: { live: {} },
          against: { version: 'ui-bridge/style-fingerprint@1', components },
        })
      );
      expect(bad, JSON.stringify(components)).toMatchObject({
        success: false,
        code: 'INVALID_REQUEST',
      });
    }
  });

  it('answers COMPARE_NOT_AVAILABLE when the peer lacks the functions', async () => {
    const handlers = createDesignHandlers(registry(), viewport, { designCompare: null });
    for (const r of [
      await handlers.compareDesigns(ctx({})),
      await handlers.styleFingerprint(ctx({})),
    ]) {
      expect(r).toMatchObject({ success: false, code: 'COMPARE_NOT_AVAILABLE' });
    }
  });

  it('routes both endpoints through the server to the peer functions', async () => {
    const r = registry();
    const server = new NativeUIBridgeServer(r, new DefaultNativeActionExecutor(r), {
      viewportProvider: viewport,
    });
    const bodies: Record<string, unknown> = {
      '/ui-bridge/design/compare': {
        reference: { live: {} },
        target: {
          snapshot: { schema: 'ui-bridge/design-snapshot@1', viewport: null, elements: [] },
        },
      },
      '/ui-bridge/design/style-fingerprint': { side: { live: {} } },
    };
    for (const [path, body] of Object.entries(bodies)) {
      const res = await server.handleRequest({
        method: 'POST',
        path,
        headers: { 'content-type': 'application/json' },
        query: {},
        body,
      });
      expect(res.status, path).toBe(200);
      expect((JSON.parse(res.body) as { success: boolean }).success, path).toBe(true);
    }
  });
});
