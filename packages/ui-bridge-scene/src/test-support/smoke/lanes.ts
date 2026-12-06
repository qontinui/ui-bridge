/**
 * The render lanes, read from `test-support/render-lane.json` (spike S1's
 * recipes, re-read under ui-bridge's Playwright), and the Playwright launch
 * options that apply one.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LaunchOptions } from 'playwright';
import type { LegId } from './smoke-api';

const HERE = dirname(fileURLToPath(import.meta.url));
export const RENDER_LANE_FILE = resolve(HERE, '../../../test-support/render-lane.json');

export interface LegSpec {
  id: LegId;
  renderer: string;
  /** The identity every capture on this leg must report. */
  expect: { backend: 'webgl2' | 'webgpu'; renderer: string };
  s1Renderer: string;
}

export interface LaneSpec {
  id: string;
  name: string;
  s1Path: string;
  args: string[];
  ignoreDefaultArgs: string[];
  legs: LegSpec[];
}

export interface RenderLaneFile {
  comparison: { method: 'exact-sha256'; threshold: null };
  source: { blob: string; measuredUnder: Record<string, string> };
  readUnder: { playwright: string; browserVersion: string };
  session: {
    envPassThrough: string[];
    env: Record<string, string>;
    fontconfig: 'none';
  };
  lanes: LaneSpec[];
}

export function renderLanes(): RenderLaneFile {
  return JSON.parse(readFileSync(RENDER_LANE_FILE, 'utf8')) as RenderLaneFile;
}

/** A fontconfig with no font directory: the browser sees no font at all (S1's 0 fonts). */
const NO_FONTS = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <cachedir prefix="xdg">fontconfig</cachedir>
</fontconfig>
`;

export interface LaneLaunch {
  options: LaunchOptions;
  /** Remove the session's scratch directory (fontconfig and cache). */
  dispose(): void;
}

/**
 * Launch options for `lane`: its switches, the Playwright defaults it strips,
 * and an environment built from the file's whitelist alone, as S1's harness
 * builds it, with a fontconfig of no fonts and a cache in a fresh scratch dir.
 */
export function laneLaunch(file: RenderLaneFile, lane: LaneSpec): LaneLaunch {
  const scratch = mkdtempSync(join(tmpdir(), `ui-bridge-scene-lane-${lane.id}-`));
  const cache = join(scratch, 'xdg-cache');
  mkdirSync(cache);
  const fonts = join(scratch, 'fonts.conf');
  if (file.session.fontconfig !== 'none') {
    throw new Error(`render-lane.json: unknown fontconfig "${String(file.session.fontconfig)}"`);
  }
  writeFileSync(fonts, NO_FONTS);
  const env: Record<string, string> = {};
  for (const name of file.session.envPassThrough) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, file.session.env, { FONTCONFIG_FILE: fonts, XDG_CACHE_HOME: cache });
  return {
    options: {
      args: lane.args,
      ignoreDefaultArgs: lane.ignoreDefaultArgs,
      env,
      timeout: 120_000,
    },
    dispose: () => rmSync(scratch, { recursive: true, force: true }),
  };
}

/** Every lane and leg, flattened: one row per leg, for the smoke tables. */
export function laneLegs(file: RenderLaneFile): Array<{ lane: LaneSpec; leg: LegSpec }> {
  return file.lanes.flatMap((lane) => lane.legs.map((leg) => ({ lane, leg })));
}
