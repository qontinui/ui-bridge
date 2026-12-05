/**
 * Test helpers: mount a scene in @react-three/test-renderer against a fresh
 * registry, with in-process bridge handlers over it.
 */
import type { ReactElement } from 'react';
import { create } from '@react-three/test-renderer';
import { UIBridgeRegistry, createActionExecutor } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import type { SceneEntry } from '../types';
import { CANVAS } from '../fixtures/ten-boxes';

export type Renderer = Awaited<ReturnType<typeof create>>;

export interface Mounted {
  registry: UIBridgeRegistry;
  handlers: ReturnType<typeof createHandlers>;
  renderer: Renderer;
  /** The `scenes` key of a fresh snapshot, read straight off the registry. */
  scenes(): SceneEntry[];
  /** One scene's entry. */
  scene(sceneId?: string): SceneEntry;
}

export interface MountOptions {
  width?: number;
  height?: number;
  dpr?: number;
  registry?: UIBridgeRegistry;
  /** Called with the canvas before the first render (e.g. to stub its rect). */
  beforeReturn?: (canvas: HTMLCanvasElement) => void;
  /** Further R3F root options (`orthographic`, `camera` …). */
  r3f?: Record<string, unknown>;
}

export async function mount(
  build: (registry: UIBridgeRegistry) => ReactElement,
  options: MountOptions = {}
): Promise<Mounted> {
  const registry = options.registry ?? new UIBridgeRegistry();
  const renderer = await create(build(registry), {
    width: options.width ?? CANVAS.width,
    height: options.height ?? CANVAS.height,
    ...(options.dpr !== undefined ? { dpr: options.dpr } : {}),
    ...(options.beforeReturn
      ? { beforeReturn: options.beforeReturn as (canvas: unknown) => void }
      : {}),
    ...options.r3f,
  } as Parameters<typeof create>[1]);
  const handlers = createHandlers(registry, createActionExecutor(registry));
  const scenes = () =>
    (registry.createSnapshot() as unknown as { scenes?: SceneEntry[] }).scenes ?? [];
  return {
    registry,
    handlers,
    renderer,
    scenes,
    scene: (sceneId = 'city') => {
      const found = scenes().find((s) => s.sceneId === sceneId);
      if (!found) throw new Error(`no scene "${sceneId}" in the snapshot`);
      return found;
    },
  };
}

/** Entity ids grouped by visibility, each list sorted. */
export function byVisibility(entry: SceneEntry): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of entry.entities) (out[e.visibility] ??= []).push(e.id);
  for (const list of Object.values(out)) list.sort();
  return out;
}

/** A DOMRect-shaped rect for stubbing `getBoundingClientRect`. */
export function rectAt(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** The executor's answer to a component action, as `invokeComponentAction` returns it. */
export interface ActionAnswer {
  success: boolean;
  result?: unknown;
  error?: string;
  /** A refusal's typed code, hoisted by core from the handler's throw. */
  code?: string;
  failureDetails?: { errorCode?: string; context?: Record<string, unknown> };
}

/** Invoke a component action through the in-process bridge handlers. */
export async function invoke(
  m: Mounted,
  componentId: string,
  actionId: string,
  body?: Record<string, unknown>
): Promise<ActionAnswer> {
  const response = (await m.handlers.invokeComponentAction(componentId, actionId, body)) as {
    success: boolean;
    data?: ActionAnswer;
    error?: string;
  };
  if (!response.success || !response.data) {
    throw new Error(`invokeComponentAction failed at the route: ${response.error ?? 'no data'}`);
  }
  return response.data;
}
