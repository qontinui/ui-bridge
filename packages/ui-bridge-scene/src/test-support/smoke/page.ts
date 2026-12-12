/**
 * The node side of the scene smokes: launch a render lane's Chromium, open a
 * leg's page on the fixture app, and read it through `window.SceneSmoke` —
 * the bridge's own routes in the page — and nothing else.
 */
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { expect, type TaskMeta } from 'vitest';
import type { ControlActionRequest } from '@qontinui/ui-bridge';
import type { CameraPose } from '../../fixtures/poses';
import type { SceneEntityEntry, SceneEntry, SceneReadback, ScreenRect } from '../../types';
import { DEVICE_SCALE_FACTOR, PAGE_VIEWPORT } from './fixture-server';
import { laneLaunch, type LaneSpec, type LegSpec, type RenderLaneFile } from './lanes';
import type {
  ActionAnswer,
  ElementActionAnswer,
  ElementStateAnswer,
  GpuProbeChange,
  MountOptions,
  RecordedClick,
  RecordedEvent,
} from './smoke-api';

/** One capture as the smoke report records it (vitest `task.meta.captures`). */
export interface CaptureRecord {
  lane: string;
  leg: string;
  entityId: string;
  renderer: string;
  backend: string;
  verdict: string;
  sha256: string;
  backgroundSha256: string;
  region: { x: number; y: number; width: number; height: number };
}

declare module 'vitest' {
  interface TaskMeta {
    /** Every readback a smoke test took, with the renderer identity it asserted. */
    captures?: CaptureRecord[];
    /** The browser and renderer a leg ran under. */
    identity?: { lane: string; leg: string; browser: string; renderer: string; backend: string };
    /** The `reason` a GPU lost before or inside the readback was refused under. */
    unavailableReason?: string;
  }
}

/** A task whose `meta` a test can write: vitest's test context `task`. */
export interface MetaTask {
  meta: TaskMeta;
}

export interface LaneBrowser {
  browser: Browser;
  /** Chromium's own version, as the browser reports it. */
  version: string;
  close(): Promise<void>;
}

/** Launch `lane`'s Chromium with its switches, stripped defaults and environment. */
export async function launchLane(file: RenderLaneFile, lane: LaneSpec): Promise<LaneBrowser> {
  const launch = laneLaunch(file, lane);
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch(launch.options);
    const opened = browser;
    return {
      browser: opened,
      version: opened.version(),
      close: async () => {
        await opened.close();
        launch.dispose();
      },
    };
  } catch (error) {
    await browser?.close().catch(() => {});
    launch.dispose();
    throw error;
  }
}

/** One leg's page: the fixture mounted on that leg's renderer. */
export class LegPage {
  constructor(
    readonly lane: LaneSpec,
    readonly leg: LegSpec,
    private readonly context: BrowserContext,
    readonly page: Page,
    /** Page errors and console errors, for a failing test's message. */
    readonly errors: string[]
  ) {}

  async close(): Promise<void> {
    await this.context.close();
  }

  scenes(): Promise<SceneEntry[]> {
    return this.page.evaluate(() => window.SceneSmoke.scenes());
  }

  async city(): Promise<SceneEntry> {
    const city = (await this.scenes()).find((s) => s.sceneId === 'city');
    if (!city) throw new Error('the snapshot carries no scene "city"');
    return city;
  }

  async entity(id: string): Promise<SceneEntityEntry> {
    const found = (await this.city()).entities.find((e) => e.id === id);
    if (!found) throw new Error(`entity "${id}" is not in the snapshot`);
    return found;
  }

  /** The ids the snapshot calls visible, sorted. */
  async visibleIds(): Promise<string[]> {
    return (await this.city()).entities
      .filter((e) => e.visibility === 'visible')
      .map((e) => e.id)
      .sort();
  }

  elementState(id: string): Promise<ElementStateAnswer> {
    return this.page.evaluate((elementId) => window.SceneSmoke.elementState(elementId), id);
  }

  invoke(componentId: string, actionId: string, params: Record<string, unknown>) {
    return this.page.evaluate(({ c, a, p }) => window.SceneSmoke.invoke(c, a, p), {
      c: componentId,
      a: actionId,
      p: params,
    }) as Promise<ActionAnswer>;
  }

  async setPose(pose: CameraPose): Promise<void> {
    const answer = await this.invoke('scene:city', 'camera.set', {
      position: [...pose.position],
      target: [...pose.target],
      fov: pose.fov,
    });
    if (!answer.success) throw new Error(`camera.set failed: ${answer.error ?? answer.code}`);
  }

  /** The `readback` action's raw answer: a refusal stays a refusal. */
  readback(entityId: string): Promise<ActionAnswer & { result?: SceneReadback }> {
    return this.invoke('scene:city', 'readback', { entityId }) as Promise<
      ActionAnswer & { result?: SceneReadback }
    >;
  }

  /**
   * A readback that must succeed: asserts the renderer identity and backend
   * against this leg's `render-lane.json` entry, records the capture on the
   * test (`task.meta.captures`) and returns the reading.
   */
  async reading(entityId: string, task: MetaTask): Promise<SceneReadback> {
    const answer = await this.readback(entityId);
    expect(
      answer,
      `readback of ${entityId} on ${this.leg.id}: ${this.errors.join(' | ')}`
    ).toMatchObject({
      success: true,
    });
    const reading = answer.result as SceneReadback;
    expect([reading.renderer, reading.backend]).toEqual([
      this.leg.expect.renderer,
      this.leg.expect.backend,
    ]);
    (task.meta.captures ??= []).push({
      lane: this.lane.id,
      leg: this.leg.id,
      entityId,
      renderer: reading.renderer,
      backend: reading.backend,
      verdict: reading.verdict,
      sha256: reading.sha256,
      backgroundSha256: reading.backgroundSha256,
      region: reading.region,
    });
    return reading;
  }

  /** An element action through the executor door. */
  act(id: string, request: ControlActionRequest): Promise<ElementActionAnswer> {
    return this.page.evaluate(({ i, r }) => window.SceneSmoke.act(i, r), { i: id, r: request });
  }

  /** An element action through the relay door. */
  relay(id: string, request: Record<string, unknown>): Promise<ElementActionAnswer> {
    return this.page.evaluate(({ i, r }) => window.SceneSmoke.relay(i, r), { i: id, r: request });
  }

  /** The R3F pointer events the fixture's meshes received since the last {@link clearEvents}. */
  events(): Promise<RecordedEvent[]> {
    return this.page.evaluate(() => window.SceneSmoke.events());
  }

  clearEvents(): Promise<void> {
    return this.page.evaluate(() => window.SceneSmoke.clearEvents());
  }

  startRecording(): Promise<void> {
    return this.page.evaluate(() => window.SceneSmoke.startRecording());
  }

  stopRecording(): Promise<RecordedClick[]> {
    return this.page.evaluate(() => window.SceneSmoke.stopRecording());
  }

  openPanel(rect: ScreenRect): Promise<void> {
    return this.page.evaluate((r) => window.SceneSmoke.openPanel(r), rect);
  }

  closePanel(): Promise<void> {
    return this.page.evaluate(() => window.SceneSmoke.closePanel());
  }

  flicker(meshName: string | null): Promise<void> {
    return this.page.evaluate((name) => window.SceneSmoke.flicker(name), meshName);
  }

  suppressDraw(meshName: string | null): Promise<void> {
    return this.page.evaluate((name) => window.SceneSmoke.suppressDraw(name), meshName);
  }

  loseGpu(): Promise<string> {
    return this.page.evaluate(() => window.SceneSmoke.loseGpu());
  }

  gpuLossReported(timeoutMs: number): Promise<boolean> {
    return this.page.evaluate((ms) => window.SceneSmoke.gpuLossReported(ms), timeoutMs);
  }

  gpuProbe(change: GpuProbeChange): Promise<void> {
    return this.page.evaluate((c) => window.SceneSmoke.gpuProbe(c), change);
  }

  rafTicks(): Promise<number> {
    return this.page.evaluate(() => window.SceneSmoke.rafTicks());
  }

  loseGpuDuringReadback(entityId: string) {
    return this.page.evaluate((id) => window.SceneSmoke.loseGpuDuringReadback(id), entityId);
  }
}

/** Open `leg`'s page on the fixture app and mount the fixture on its renderer. */
export async function openLeg(
  lane: LaneBrowser,
  laneSpec: LaneSpec,
  leg: LegSpec,
  origin: string,
  options: MountOptions = {}
): Promise<LegPage> {
  const context = await lane.browser.newContext({
    viewport: { ...PAGE_VIEWPORT },
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && errors.length < 50) errors.push(`console.error: ${m.text()}`);
  });
  try {
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => typeof window.SceneSmoke === 'object', null, {
      timeout: 60_000,
    });
    const mounted = await page.evaluate(({ id, o }) => window.SceneSmoke.mount(id, o), {
      id: leg.id,
      o: options,
    });
    if (!mounted.ok) throw new Error(`mounting ${leg.id} failed: ${mounted.error}`);
  } catch (error) {
    await context.close().catch(() => {});
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} | ${errors.join(' | ')}`,
      { cause: error }
    );
  }
  return new LegPage(laneSpec, leg, context, page, errors);
}
