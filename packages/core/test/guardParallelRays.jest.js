import { describe, it, expect, jest } from '@jest/globals';
import vtkVolumeFS from '@kitware/vtk.js/Rendering/OpenGL/glsl/vtkVolumeFS.glsl';
import macro from '@kitware/vtk.js/macros';

import guardParallelRays, {
  guardParallelRaysInShader,
} from '../src/RenderingEngine/vtkClasses/guardParallelRays';
import { extend as extendLedger } from '../src/RenderingEngine/vtkClasses/vtkLedgerOpenGLVolumeMapper';
import { extend as extendStreaming } from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLVolumeMapper';

const UNGUARDED = '1.0 / rayDirIS;';

function extendedMapper(extend) {
  const publicAPI = {};
  const model = {};
  macro.obj(publicAPI, model);
  extend(publicAPI, model);
  return publicAPI;
}

describe('guardParallelRaysInShader', () => {
  it('leaves no unguarded inverse in the real vtk.js fragment shader', () => {
    // vtk.js >= 38.0.3 ships the guard itself (Kitware/vtk-js#3701); the
    // backport then changes nothing and can be removed.
    const alreadyGuarded = !vtkVolumeFS.includes(UNGUARDED);
    if (alreadyGuarded) {
      expect(guardParallelRaysInShader(vtkVolumeFS)).toBe(vtkVolumeFS);
    }

    const guarded = guardParallelRaysInShader(vtkVolumeFS);

    expect(guarded).not.toContain(UNGUARDED);
    expect(guarded).toContain('isParallel');
    expect(guarded).toMatch(
      /vec3 isParallel = [^\n]*\n\s*vec3 invDir = [^\n]*isParallel/
    );
  });

  it('uses an infinity constant that the template declares', () => {
    expect(vtkVolumeFS).toMatch(/float infinity = [0-9.e+]+;/);
    expect(guardParallelRaysInShader(vtkVolumeFS)).toContain('vec3(infinity)');
  });

  it('is idempotent', () => {
    const once = guardParallelRaysInShader(vtkVolumeFS);

    expect(guardParallelRaysInShader(once)).toBe(once);
  });

  it('returns a source without the unguarded line unchanged', () => {
    const source = 'void main() { vec3 invDir = vec3(1.0); }';

    expect(guardParallelRaysInShader(source)).toBe(source);
  });
});

describe('guardParallelRays', () => {
  it('rewrites the fragment shader of the wrapped template only', () => {
    const superGetShaderTemplate = jest.fn((shaders) => {
      shaders.Vertex = `vertex ${UNGUARDED}`;
      shaders.Fragment = `vec3 invDir = ${UNGUARDED}`;
    });
    const publicAPI = { getShaderTemplate: superGetShaderTemplate };
    const shaders = {};

    guardParallelRays(publicAPI);
    publicAPI.getShaderTemplate(shaders, 'ren', 'actor');

    expect(superGetShaderTemplate).toHaveBeenCalledWith(
      shaders,
      'ren',
      'actor'
    );
    expect(shaders.Vertex).toBe(`vertex ${UNGUARDED}`);
    expect(shaders.Fragment).toContain('isParallel');
    expect(shaders.Fragment).not.toContain(UNGUARDED);
  });
});

describe.each([
  ['vtkLedgerOpenGLVolumeMapper', extendLedger],
  ['vtkStreamingOpenGLVolumeMapper', extendStreaming],
])('%s', (_name, extend) => {
  it('builds a guarded fragment shader', () => {
    const publicAPI = extendedMapper(extend);
    const shaders = {};

    publicAPI.getShaderTemplate(shaders, null, null);

    expect(shaders.Fragment).toContain('isParallel');
    expect(shaders.Fragment).not.toContain(UNGUARDED);
    expect(shaders.Vertex).toBeTruthy();
  });
});
