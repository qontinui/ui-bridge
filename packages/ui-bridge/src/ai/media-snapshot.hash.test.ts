// @vitest-environment node
/**
 * `hashPixelRegion` — plan `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`,
 * Phase 1: an exact SHA-256 identity of a rendered pixel region.
 *
 * Every digest below was computed OUTSIDE this code (Python `hashlib.sha256`
 * over the same RGBA bytes, rows top to bottom), so a digest of the wrong
 * bytes, the wrong row order or a non-SHA-256 hash fails a literal here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashPixelRegion, PixelRegionHashError, type PixelSource } from './media-snapshot';

const BLACK = [0, 0, 0, 255];
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const WHITE = [255, 255, 255, 255];

/** SHA-256 of `[0, 0, 0, 255]`: one opaque black pixel. */
const ONE_BLACK_PIXEL = 'e3820096cb82366b860b8a4e668453a7aaaf423af03bdf289fa308ea03a79332';
/** SHA-256 of the 2x2 image below, rows top to bottom: black, red / blue, white. */
const FULL_IMAGE = '45b2135470b17eeb772ccc97a88daa47c5582b37cc147323e3a7c932a6a54b28';
/** SHA-256 of the image's bottom row: blue, white. */
const BOTTOM_ROW = '0df26faa23256f168ca98f8fcb1f0d0723b1a73df3dae97bbbc336753b62b0f6';
/** SHA-256 of four opaque black pixels. */
const FOUR_BLACK_PIXELS = 'cc0fa51d4d0a97b664030be5052f3b2b69a1267f89ace4c9bbc65007566725df';

/**
 * The 2x2 image (top row black, red; bottom row blue, white) as `origin`
 * stores it: top row first, or (a WebGL readback) bottom row first.
 */
function image(origin: PixelSource['origin']): PixelSource {
  const rows = origin === 'top-left' ? [BLACK, RED, BLUE, WHITE] : [BLUE, WHITE, BLACK, RED];
  return { width: 2, height: 2, data: new Uint8Array(rows.flat()), origin };
}

/** A `width` x `height` source of one colour, stored top row first. */
function solid(width: number, height: number, pixel: number[]): PixelSource {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(pixel, i * 4);
  return { width, height, data, origin: 'top-left' };
}

describe('hashPixelRegion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('answers the known SHA-256 of one opaque black pixel', async () => {
    const source: PixelSource = {
      width: 1,
      height: 1,
      data: new Uint8Array(BLACK),
      origin: 'top-left',
    };
    expect(await hashPixelRegion(source, { x: 0, y: 0, width: 1, height: 1 })).toEqual({
      sha256: ONE_BLACK_PIXEL,
      region: { x: 0, y: 0, width: 1, height: 1 },
      pixelCount: 1,
    });
  });

  it('hashes equal pixels equal, and a changed pixel in the region differently', async () => {
    const region = { x: 0, y: 0, width: 1, height: 1 };
    const a = image('top-left');
    const b = image('top-left');
    expect((await hashPixelRegion(a, region)).sha256).toBe(ONE_BLACK_PIXEL);
    expect((await hashPixelRegion(b, region)).sha256).toBe(ONE_BLACK_PIXEL);

    // A pixel outside the region changes nothing; one inside changes the hash.
    b.data[4] = 7;
    expect((await hashPixelRegion(b, region)).sha256).toBe(ONE_BLACK_PIXEL);
    b.data[0] = 1;
    expect((await hashPixelRegion(b, region)).sha256).not.toBe(ONE_BLACK_PIXEL);
  });

  it('hashes a bottom-left readback and a top-left copy of the same image equal', async () => {
    const whole = { x: 0, y: 0, width: 2, height: 2 };
    expect((await hashPixelRegion(image('top-left'), whole)).sha256).toBe(FULL_IMAGE);
    expect((await hashPixelRegion(image('bottom-left'), whole)).sha256).toBe(FULL_IMAGE);

    // The region is in image coordinates (top-left origin) for either storage.
    const bottomRow = { x: 0, y: 1, width: 2, height: 1 };
    expect((await hashPixelRegion(image('top-left'), bottomRow)).sha256).toBe(BOTTOM_ROW);
    expect((await hashPixelRegion(image('bottom-left'), bottomRow)).sha256).toBe(BOTTOM_ROW);
    const topLeft = { x: 0, y: 0, width: 1, height: 1 };
    expect((await hashPixelRegion(image('bottom-left'), topLeft)).sha256).toBe(ONE_BLACK_PIXEL);
  });

  it('at a device pixel ratio of 2, a CSS rect covers four times the pixels', async () => {
    const source = solid(4, 4, BLACK);
    // The CSS rect (1, 0) sized 1 x 1, at DPR 1 and at DPR 2.
    const atDpr1 = await hashPixelRegion(source, { x: 1, y: 0, width: 1, height: 1 });
    const atDpr2 = await hashPixelRegion(source, { x: 2, y: 0, width: 2, height: 2 });
    expect([atDpr1.pixelCount, atDpr2.pixelCount]).toEqual([1, 4]);
    expect([atDpr1.sha256, atDpr2.sha256]).toEqual([ONE_BLACK_PIXEL, FOUR_BLACK_PIXELS]);
  });

  it('refuses a region with no pixels, typed', async () => {
    const attempt = hashPixelRegion(image('top-left'), { x: 0, y: 0, width: 0, height: 1 });
    await expect(attempt).rejects.toBeInstanceOf(PixelRegionHashError);
    await expect(attempt).rejects.toMatchObject({
      code: 'empty_region',
      message: 'region 0 x 1 holds no pixels',
    });
  });

  it('refuses a region outside the source, typed, and never clamps it', async () => {
    const attempt = hashPixelRegion(image('top-left'), { x: 1, y: 1, width: 2, height: 2 });
    await expect(attempt).rejects.toBeInstanceOf(PixelRegionHashError);
    await expect(attempt).rejects.toMatchObject({
      code: 'region_out_of_bounds',
      message:
        'region at (1, 1) sized 2 x 2 does not lie inside the 2 x 2 source; it is refused, never clamped',
    });
  });

  it('refuses a source that is not width x height RGBA pixels, and a fractional region', async () => {
    const short: PixelSource = {
      width: 2,
      height: 2,
      data: new Uint8Array(12),
      origin: 'top-left',
    };
    await expect(hashPixelRegion(short, { x: 0, y: 0, width: 1, height: 1 })).rejects.toMatchObject(
      {
        code: 'invalid_source',
        message: 'source data holds 12 bytes; a 2 x 2 RGBA image holds 16',
      }
    );
    await expect(
      hashPixelRegion(image('top-left'), { x: 0.5, y: 0, width: 1, height: 1 })
    ).rejects.toMatchObject({ code: 'invalid_region' });
  });

  it('refuses where there is no SHA-256, and no other hash stands in', async () => {
    vi.stubGlobal('crypto', {});
    const attempt = hashPixelRegion(image('top-left'), { x: 0, y: 0, width: 1, height: 1 });
    await expect(attempt).rejects.toBeInstanceOf(PixelRegionHashError);
    await expect(attempt).rejects.toMatchObject({
      code: 'sha256_unavailable',
      message:
        'SHA-256 is unavailable here (no crypto.subtle), so the region is not hashed; no other hash stands in for it',
    });
  });
});
