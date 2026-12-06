/**
 * Renderer identity (`rendererIdentity`): the unmasked WebGL renderer string,
 * or the WebGPU adapter's info in spike S1's spelling, with the backend; kept
 * once read, so a context lost later still names the renderer that drew.
 */
import { describe, expect, it } from 'vitest';
import { rendererIdentity } from './provenance';

const UNMASKED_RENDERER_WEBGL = 0x9246;

/** A WebGL context that names `renderer` until it is lost. */
function webglContext(renderer: string) {
  const ctx = {
    lost: false,
    isContextLost: () => ctx.lost,
    getExtension: (name: string) =>
      !ctx.lost && name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL } : null,
    getParameter: (id: number) => (!ctx.lost && id === UNMASKED_RENDERER_WEBGL ? renderer : null),
  };
  return ctx;
}

const ADAPTER = {
  vendor: 'google',
  architecture: 'swiftshader',
  device: '0xc0de',
  description: 'SwiftShader Device (Subzero)',
};
const S1_WEBGPU =
  'WebGPU: vendor=google; architecture=swiftshader; device=0xc0de; description=SwiftShader Device (Subzero)';

describe('rendererIdentity', () => {
  it("reads a WebGLRenderer's unmasked renderer string", () => {
    const ctx = webglContext('Fake GPU');
    expect(rendererIdentity({ isWebGLRenderer: true, getContext: () => ctx })).toEqual({
      renderer: 'Fake GPU',
      backend: 'webgl2',
    });
  });

  it("spells a WebGPU adapter's info as spike S1 recorded it", () => {
    const gl = { isWebGPURenderer: true, backend: { device: { adapterInfo: { ...ADAPTER } } } };
    expect(rendererIdentity(gl)).toEqual({ renderer: S1_WEBGPU, backend: 'webgpu' });
  });

  it("falls back to the adapter's info when the device carries none", () => {
    const gl = { isWebGPURenderer: true, backend: { adapter: { info: { ...ADAPTER } } } };
    expect(rendererIdentity(gl)).toEqual({ renderer: S1_WEBGPU, backend: 'webgpu' });
  });

  it('reads null with a reason when the adapter says nothing', () => {
    const gl = { isWebGPURenderer: true, backend: { device: { adapterInfo: {} } } };
    expect(rendererIdentity(gl)).toEqual({
      renderer: null,
      rendererReason: 'webgpu-adapter-info-unavailable',
      backend: 'webgpu',
    });
  });

  it('names a WebGPURenderer fallen back to WebGL2 by its WebGL context, backend webgl2', () => {
    const gl = {
      isWebGPURenderer: true,
      backend: { isWebGLBackend: true, gl: webglContext('ANGLE (Fake)') },
    };
    expect(rendererIdentity(gl)).toEqual({ renderer: 'ANGLE (Fake)', backend: 'webgl2' });
  });

  it('keeps naming the renderer after its context is lost', () => {
    const ctx = webglContext('Fake GPU');
    const gl = { isWebGLRenderer: true, getContext: () => ctx };
    expect(rendererIdentity(gl).renderer).toBe('Fake GPU');
    ctx.lost = true;
    expect(rendererIdentity(gl)).toEqual({ renderer: 'Fake GPU', backend: 'webgl2' });
  });

  it('does not keep an unreadable identity: a later read can still name the renderer', () => {
    const ctx = webglContext('Fake GPU');
    ctx.lost = true;
    const gl = { isWebGLRenderer: true, getContext: () => ctx };
    expect(rendererIdentity(gl)).toEqual({
      renderer: null,
      rendererReason: 'webgl-debug-renderer-info-unavailable',
      backend: 'webgl2',
    });
    ctx.lost = false;
    expect(rendererIdentity(gl).renderer).toBe('Fake GPU');
  });

  it('reads null with backend none for something that is not a renderer', () => {
    expect(rendererIdentity({})).toEqual({
      renderer: null,
      rendererReason: 'unrecognised-renderer',
      backend: 'none',
    });
    expect(rendererIdentity(null)).toEqual({
      renderer: null,
      rendererReason: 'no-renderer',
      backend: 'none',
    });
  });
});
