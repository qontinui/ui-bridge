/**
 * Media Snapshot
 *
 * On-demand visual snapshot capture and pixel-level comparison for media elements.
 * Never called during discovery — only when a caller asks: ui-bridge-auto's
 * screenshot assertions (`captureMediaSnapshot`, `captureElementScreenshot`,
 * `compareVisualRegression`) and the runner's `POST /ui-bridge/ai/image-diff`,
 * whose frontend half runs `compareVisualRegression`.
 */

/**
 * Captured media snapshot
 */
export interface MediaSnapshotData {
  /** Base64-encoded image data */
  data: string;
  /** Width of the captured image */
  width: number;
  /** Height of the captured image */
  height: number;
  /** MIME type */
  mediaType: 'image/png' | 'image/svg+xml';
  /** Element ID this snapshot was taken from */
  elementId: string;
  /** Timestamp of capture */
  timestamp: number;
}

/**
 * Capture a visual snapshot of a media element as a base64 PNG.
 *
 * - For <img>: draws the image onto a canvas
 * - For <video>: draws the current frame onto a canvas
 * - For <canvas>: reads directly via toDataURL
 * - For <svg>: serializes to XML and renders via Image
 *
 * @param element The media DOM element to capture
 * @param maxSize Maximum dimension (width or height) to resize to (default: 512)
 * @returns Base64 PNG data or null if capture fails
 */
export function captureMediaSnapshot(
  element: HTMLElement | SVGElement,
  elementId: string,
  maxSize: number = 512
): MediaSnapshotData | null {
  try {
    const tag = element.tagName.toLowerCase();
    let canvas: HTMLCanvasElement;
    let width: number;
    let height: number;

    if (tag === 'canvas') {
      const sourceCanvas = element as HTMLCanvasElement;
      width = sourceCanvas.width;
      height = sourceCanvas.height;
      // Scale down if needed
      const scale = Math.min(1, maxSize / Math.max(width, height));
      const scaledW = Math.round(width * scale);
      const scaledH = Math.round(height * scale);
      canvas = document.createElement('canvas');
      canvas.width = scaledW;
      canvas.height = scaledH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(sourceCanvas, 0, 0, scaledW, scaledH);
      width = scaledW;
      height = scaledH;
    } else if (tag === 'img') {
      const img = element as HTMLImageElement;
      if (!img.complete || img.naturalWidth === 0) return null;
      width = img.naturalWidth;
      height = img.naturalHeight;
      const scale = Math.min(1, maxSize / Math.max(width, height));
      const scaledW = Math.round(width * scale);
      const scaledH = Math.round(height * scale);
      canvas = document.createElement('canvas');
      canvas.width = scaledW;
      canvas.height = scaledH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, scaledW, scaledH);
      width = scaledW;
      height = scaledH;
    } else if (tag === 'video') {
      const video = element as HTMLVideoElement;
      if (video.readyState < 2) return null;
      width = video.videoWidth;
      height = video.videoHeight;
      const scale = Math.min(1, maxSize / Math.max(width, height));
      const scaledW = Math.round(width * scale);
      const scaledH = Math.round(height * scale);
      canvas = document.createElement('canvas');
      canvas.width = scaledW;
      canvas.height = scaledH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, scaledW, scaledH);
      width = scaledW;
      height = scaledH;
    } else if (tag === 'svg' && 'ownerSVGElement' in element) {
      // Realm-safe narrowing: only an SVG node carries `ownerSVGElement`.
      return captureSvgSnapshot(element, elementId, maxSize);
    } else {
      return null;
    }

    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');

    return {
      data: base64,
      width,
      height,
      mediaType: 'image/png',
      elementId,
      timestamp: Date.now(),
    };
  } catch {
    return null;
  }
}

/**
 * Capture SVG as a rasterized PNG snapshot
 */
function captureSvgSnapshot(
  svg: SVGElement,
  elementId: string,
  maxSize: number
): MediaSnapshotData | null {
  try {
    const serializer = new XMLSerializer();
    const svgString = serializer.serializeToString(svg);

    const rect = svg.getBoundingClientRect();
    let width = rect.width || 100;
    let height = rect.height || 100;
    const scale = Math.min(1, maxSize / Math.max(width, height));
    width = Math.round(width * scale);
    height = Math.round(height * scale);

    // Return the SVG as base64 — the caller (AI model) can interpret SVG directly
    return {
      data: btoa(unescape(encodeURIComponent(svgString))),
      width,
      height,
      mediaType: 'image/svg+xml',
      elementId,
      timestamp: Date.now(),
    };
  } catch {
    return null;
  }
}

/**
 * Load a base64-encoded image into an HTMLImageElement
 */
function loadBase64Image(base64: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `data:image/png;base64,${base64}`;
  });
}

// =============================================================================
// Element-level visual capture
// =============================================================================

/**
 * Options for capturing an arbitrary DOM element as an image.
 */
export interface ElementCaptureOptions {
  /** Maximum dimension (width or height) to scale to (default: 1024) */
  maxSize?: number;
  /** Background color to render behind the element (default: 'white') */
  background?: string;
  /** Padding in pixels around the element (default: 0) */
  padding?: number;
}

/**
 * Capture any DOM element as a base64 PNG screenshot using a foreign-object SVG approach.
 *
 * This works for arbitrary elements (divs, sections, forms, etc.) — not just media elements.
 * It serializes the element's outer HTML into an SVG foreignObject, renders it to a canvas,
 * and returns the result as a base64 PNG.
 *
 * Limitations:
 * - External images may not render (tainted canvas / CORS)
 * - Some CSS features (backdrop-filter, clip-path) may not render correctly
 * - iframes and cross-origin content are excluded
 *
 * @param element The DOM element to capture
 * @param elementId The element's identifier string
 * @param options Capture options
 */
export async function captureElementScreenshot(
  element: HTMLElement,
  elementId: string,
  options: ElementCaptureOptions = {}
): Promise<MediaSnapshotData | null> {
  const { maxSize = 1024, background = 'white', padding = 0 } = options;

  try {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    const captureW = Math.ceil(rect.width) + padding * 2;
    const captureH = Math.ceil(rect.height) + padding * 2;

    // Scale to fit within maxSize
    const scale = Math.min(1, maxSize / Math.max(captureW, captureH));
    const scaledW = Math.round(captureW * scale);
    const scaledH = Math.round(captureH * scale);

    // Clone and inline computed styles for accurate rendering
    const clone = element.cloneNode(true) as HTMLElement;
    inlineComputedStyles(element, clone);

    // Build SVG foreignObject
    const serialized = new XMLSerializer().serializeToString(clone);
    const svgMarkup = `
      <svg xmlns="http://www.w3.org/2000/svg" width="${captureW}" height="${captureH}">
        <foreignObject width="100%" height="100%">
          <div xmlns="http://www.w3.org/1999/xhtml" style="
            width: ${captureW}px;
            height: ${captureH}px;
            padding: ${padding}px;
            background: ${background};
            overflow: hidden;
          ">${serialized}</div>
        </foreignObject>
      </svg>
    `;

    const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = url;
      });

      const canvas = document.createElement('canvas');
      canvas.width = scaledW;
      canvas.height = scaledH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, scaledW, scaledH);
      ctx.drawImage(img, 0, 0, scaledW, scaledH);

      const data = canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
      return {
        data,
        width: scaledW,
        height: scaledH,
        mediaType: 'image/png',
        elementId,
        timestamp: Date.now(),
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/**
 * Deep-copy computed styles from a source element to a cloned element,
 * ensuring visual fidelity when rendered outside the live DOM.
 */
function inlineComputedStyles(source: HTMLElement, target: HTMLElement): void {
  const computed = window.getComputedStyle(source);
  for (let i = 0; i < computed.length; i++) {
    const prop = computed[i];
    target.style.setProperty(prop, computed.getPropertyValue(prop));
  }

  // Recurse into children
  const sourceChildren = source.children;
  const targetChildren = target.children;
  for (let i = 0; i < sourceChildren.length && i < targetChildren.length; i++) {
    if (sourceChildren[i] instanceof HTMLElement && targetChildren[i] instanceof HTMLElement) {
      inlineComputedStyles(sourceChildren[i] as HTMLElement, targetChildren[i] as HTMLElement);
    }
  }
}

// =============================================================================
// Visual regression comparison
// =============================================================================

/**
 * Options for visual regression comparison.
 * Inspired by jest-image-snapshot's dual-threshold model.
 */
export interface VisualRegressionOptions {
  /** Per-pixel color difference threshold (0-255). Differences below this are ignored.
   *  Helps with antialiasing and subpixel rendering. Default: 10 */
  pixelThreshold?: number;
  /** Maximum allowed percentage of differing pixels (0-100). Default: 0.1 (0.1%) */
  failureThreshold?: number;
  /** Whether failure threshold is a 'percent' of total pixels or an absolute 'pixel' count.
   *  Default: 'percent' */
  failureThresholdType?: 'percent' | 'pixel';
  /** Apply a Gaussian-like blur to both images before comparison to reduce
   *  noise from antialiasing. Radius in pixels. Default: 0 (disabled) */
  blur?: number;
}

/**
 * Result of a visual regression comparison.
 */
export interface VisualRegressionResult {
  /** Whether the images pass the regression check (within thresholds) */
  pass: boolean;
  /** Number of pixels that differ beyond the pixel threshold */
  diffPixelCount: number;
  /** Percentage of pixels that differ (0-100) */
  diffPercentage: number;
  /** Total number of pixels compared */
  totalPixels: number;
  /** Bounding box of the diff region */
  diffRegion?: { x: number; y: number; width: number; height: number };
  /** Base64-encoded diff image (red = different, dimmed = same) */
  diffImage?: string;
  /** Dimensions used for comparison */
  dimensions: { width: number; height: number };
}

/**
 * Compare two snapshots for visual regression with configurable thresholds.
 *
 * Uses a dual-threshold model inspired by jest-image-snapshot:
 * - pixelThreshold: per-pixel color tolerance (handles antialiasing/subpixel)
 * - failureThreshold: overall tolerance for total differing pixels
 *
 * @param baseline The reference/expected snapshot
 * @param current The current/actual snapshot
 * @param options Comparison options
 */
export async function compareVisualRegression(
  baseline: MediaSnapshotData,
  current: MediaSnapshotData,
  options: VisualRegressionOptions = {}
): Promise<VisualRegressionResult> {
  const {
    pixelThreshold = 10,
    failureThreshold = 0.1,
    failureThresholdType = 'percent',
    blur = 0,
  } = options;

  try {
    const imgA = await loadBase64Image(baseline.data);
    const imgB = await loadBase64Image(current.data);

    const width = Math.max(imgA.width, imgB.width);
    const height = Math.max(imgA.height, imgB.height);
    const totalPixels = width * height;

    const canvasA = document.createElement('canvas');
    canvasA.width = width;
    canvasA.height = height;
    const ctxA = canvasA.getContext('2d');
    if (!ctxA) {
      return {
        pass: false,
        diffPixelCount: 0,
        diffPercentage: 100,
        totalPixels: 0,
        dimensions: { width: 0, height: 0 },
      };
    }
    if (blur > 0) ctxA.filter = `blur(${blur}px)`;
    ctxA.drawImage(imgA, 0, 0);
    const dataA = ctxA.getImageData(0, 0, width, height);

    const canvasB = document.createElement('canvas');
    canvasB.width = width;
    canvasB.height = height;
    const ctxB = canvasB.getContext('2d');
    if (!ctxB) {
      return {
        pass: false,
        diffPixelCount: 0,
        diffPercentage: 100,
        totalPixels: 0,
        dimensions: { width: 0, height: 0 },
      };
    }
    if (blur > 0) ctxB.filter = `blur(${blur}px)`;
    ctxB.drawImage(imgB, 0, 0);
    const dataB = ctxB.getImageData(0, 0, width, height);

    // Diff canvas for visualization
    const diffCanvas = document.createElement('canvas');
    diffCanvas.width = width;
    diffCanvas.height = height;
    const diffCtx = diffCanvas.getContext('2d');
    if (!diffCtx) {
      return {
        pass: false,
        diffPixelCount: 0,
        diffPercentage: 100,
        totalPixels: 0,
        dimensions: { width: 0, height: 0 },
      };
    }
    const diffData = diffCtx.createImageData(width, height);

    let diffCount = 0;
    let minX = width,
      minY = height,
      maxX = 0,
      maxY = 0;

    for (let i = 0; i < dataA.data.length; i += 4) {
      const rDiff = Math.abs(dataA.data[i] - dataB.data[i]);
      const gDiff = Math.abs(dataA.data[i + 1] - dataB.data[i + 1]);
      const bDiff = Math.abs(dataA.data[i + 2] - dataB.data[i + 2]);

      if (rDiff > pixelThreshold || gDiff > pixelThreshold || bDiff > pixelThreshold) {
        diffCount++;
        const px = (i / 4) % width;
        const py = Math.floor(i / 4 / width);
        minX = Math.min(minX, px);
        minY = Math.min(minY, py);
        maxX = Math.max(maxX, px);
        maxY = Math.max(maxY, py);

        // Red highlight
        diffData.data[i] = 255;
        diffData.data[i + 1] = 0;
        diffData.data[i + 2] = 0;
        diffData.data[i + 3] = 200;
      } else {
        // Dimmed original
        diffData.data[i] = dataA.data[i];
        diffData.data[i + 1] = dataA.data[i + 1];
        diffData.data[i + 2] = dataA.data[i + 2];
        diffData.data[i + 3] = 80;
      }
    }

    diffCtx.putImageData(diffData, 0, 0);
    const diffPercentage = (diffCount / totalPixels) * 100;

    // Check against failure threshold
    let pass: boolean;
    if (failureThresholdType === 'percent') {
      pass = diffPercentage <= failureThreshold;
    } else {
      pass = diffCount <= failureThreshold;
    }

    return {
      pass,
      diffPixelCount: diffCount,
      diffPercentage: Math.round(diffPercentage * 100) / 100,
      totalPixels,
      diffRegion:
        diffCount > 0
          ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
          : undefined,
      diffImage:
        diffCount > 0
          ? diffCanvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '')
          : undefined,
      dimensions: { width, height },
    };
  } catch {
    // Return a failing result if comparison could not be performed
    return {
      pass: false,
      diffPixelCount: 0,
      diffPercentage: 100,
      totalPixels: 0,
      dimensions: { width: 0, height: 0 },
    };
  }
}

// ============================================================================
// Exact pixel-region hashing
// ============================================================================

/**
 * A raw RGBA pixel buffer, as {@link hashPixelRegion} reads it: a WebGL
 * `readPixels` readback, a WebGPU texture readback, or an `ImageData`.
 */
export interface PixelSource {
  /** Width in pixels: a positive integer. */
  width: number;
  /** Height in pixels: a positive integer. */
  height: number;
  /** Exactly `width * height * 4` bytes, four (R, G, B, A) per pixel, row by row. */
  data: Uint8Array | Uint8ClampedArray;
  /**
   * Which row of the image `data` stores FIRST. `'top-left'`: rows run top to
   * bottom (`ImageData`, a WebGPU readback). `'bottom-left'`: rows run bottom
   * to top (WebGL `readPixels`).
   */
  origin: 'top-left' | 'bottom-left';
}

/**
 * A rectangle of a {@link PixelSource}, in whole source pixels. Its
 * coordinates are image coordinates with the origin at the TOP-LEFT corner,
 * whatever the source's `origin` (which only says how `data` stores its
 * rows): the same region names the same pixels of either storage. A CSS rect
 * becomes one by multiplying by the device pixel ratio and rounding.
 */
export interface PixelRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What {@link hashPixelRegion} answers. */
export interface PixelRegionHash {
  /**
   * Lowercase hex SHA-256 of the region's raw RGBA bytes, rows top to bottom,
   * four bytes per pixel and nothing else: byte-comparable with any other
   * SHA-256 of the same RGBA rows.
   */
  sha256: string;
  /** The region that was hashed. */
  region: PixelRegion;
  /** The pixels hashed: `region.width * region.height`. */
  pixelCount: number;
}

/** Why {@link hashPixelRegion} refused. */
export type PixelRegionHashRefusal =
  /** `width` / `height` are not positive integers, `data` is not RGBA bytes of that size, or `origin` is not one of the two. */
  | 'invalid_source'
  /** A region coordinate or size is not a whole number of pixels. */
  | 'invalid_region'
  /** The region has no pixels (a zero or negative width or height). */
  | 'empty_region'
  /** The region does not lie inside the source. It is refused, never clamped. */
  | 'region_out_of_bounds'
  /** No SHA-256 here (`crypto.subtle` is absent, as in an insecure context). No other hash stands in. */
  | 'sha256_unavailable';

/** The typed refusal {@link hashPixelRegion} rejects with; `code` says why. */
export class PixelRegionHashError extends Error {
  readonly code: PixelRegionHashRefusal;

  constructor(code: PixelRegionHashRefusal, message: string) {
    super(message);
    this.name = 'PixelRegionHashError';
    this.code = code;
  }
}

/** Whether `data` is a `Uint8Array` or `Uint8ClampedArray`, from any realm. */
function isRgbaByteArray(data: unknown): data is Uint8Array | Uint8ClampedArray {
  const tag = Object.prototype.toString.call(data);
  return tag === '[object Uint8Array]' || tag === '[object Uint8ClampedArray]';
}

function isPositiveInteger(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0;
}

/**
 * The SHA-256 of one region of a raw RGBA pixel buffer — an exact identity of
 * those pixels, for asserting that a rendered region did or did not change.
 *
 * The digest covers the region's RGBA bytes, rows TOP TO BOTTOM whatever the
 * source's `origin`, so a WebGL readback (`'bottom-left'`) and a top-down copy
 * of the same image hash equal. It is computed with
 * `crypto.subtle.digest('SHA-256')` and nothing else.
 *
 * Rejects with a {@link PixelRegionHashError} rather than guessing: a source
 * that is not `width * height` RGBA pixels (`invalid_source`), a region that
 * is not whole pixels (`invalid_region`), has no pixels (`empty_region`) or
 * leaves the source (`region_out_of_bounds` — never clamped), and an
 * environment with no SHA-256 (`sha256_unavailable` — there is no fallback
 * hash).
 *
 * @example
 * ```ts
 * import { hashPixelRegion, PixelRegionHashError } from '@qontinui/ui-bridge';
 *
 * // A 2x1 image, read back bottom row first (WebGL `readPixels`).
 * const source = {
 *   width: 2,
 *   height: 1,
 *   data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]),
 *   origin: 'bottom-left' as const,
 * };
 * try {
 *   const { sha256, pixelCount } = await hashPixelRegion(source, {
 *     x: 0,
 *     y: 0,
 *     width: 1,
 *     height: 1,
 *   });
 *   console.log(sha256, pixelCount); // e3820096…, 1
 * } catch (err) {
 *   if (err instanceof PixelRegionHashError) console.log(err.code);
 * }
 * ```
 */
export async function hashPixelRegion(
  source: PixelSource,
  region: PixelRegion
): Promise<PixelRegionHash> {
  const { width, height, data, origin } = source;
  if (!isPositiveInteger(width) || !isPositiveInteger(height)) {
    throw new PixelRegionHashError(
      'invalid_source',
      `source width and height must be positive integers (got ${String(width)} x ${String(height)})`
    );
  }
  if (!isRgbaByteArray(data)) {
    throw new PixelRegionHashError(
      'invalid_source',
      'source data must be a Uint8Array or Uint8ClampedArray of RGBA bytes'
    );
  }
  if (data.length !== width * height * 4) {
    throw new PixelRegionHashError(
      'invalid_source',
      `source data holds ${data.length} bytes; a ${width} x ${height} RGBA image holds ${width * height * 4}`
    );
  }
  if (origin !== 'top-left' && origin !== 'bottom-left') {
    throw new PixelRegionHashError(
      'invalid_source',
      `source origin must be 'top-left' or 'bottom-left' (got ${String(origin)})`
    );
  }

  const { x, y, width: w, height: h } = region;
  if (![x, y, w, h].every((n) => typeof n === 'number' && Number.isInteger(n))) {
    throw new PixelRegionHashError(
      'invalid_region',
      `region must be whole source pixels (got x=${String(x)}, y=${String(y)}, ` +
        `width=${String(w)}, height=${String(h)})`
    );
  }
  if (w <= 0 || h <= 0) {
    throw new PixelRegionHashError('empty_region', `region ${w} x ${h} holds no pixels`);
  }
  if (x < 0 || y < 0 || x + w > width || y + h > height) {
    throw new PixelRegionHashError(
      'region_out_of_bounds',
      `region at (${x}, ${y}) sized ${w} x ${h} does not lie inside the ${width} x ${height} ` +
        'source; it is refused, never clamped'
    );
  }

  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new PixelRegionHashError(
      'sha256_unavailable',
      'SHA-256 is unavailable here (no crypto.subtle), so the region is not hashed; ' +
        'no other hash stands in for it'
    );
  }

  const rowBytes = w * 4;
  const bytes = new Uint8Array(rowBytes * h);
  for (let row = 0; row < h; row++) {
    // Image row `y + row`, counted from the top; where `data` stores it.
    const imageRow = y + row;
    const storedRow = origin === 'top-left' ? imageRow : height - 1 - imageRow;
    const start = (storedRow * width + x) * 4;
    bytes.set(data.subarray(start, start + rowBytes), row * rowBytes);
  }
  const digest = await subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(
    ''
  );
  return { sha256, region: { x, y, width: w, height: h }, pixelCount: w * h };
}
