/**
 * The volume fragment shader of vtk.js before 38.0.3 inverts the ray direction
 * in index space with `1.0 / rayDirIS`. Cornerstone renders volumes with a
 * parallel projection, so the ray direction is the same for every fragment,
 * and a view along a volume axis (axial, sagittal and coronal MPR of an
 * axis-aligned volume, the default 3D view) gives exact zeros in it. Division
 * by zero is unspecified in GLSL ES. On some drivers, among them the NVIDIA
 * OpenGL driver under ANGLE, `1.0 / 0.0` is infinity but
 * `invDir * (1.0 - origin)` then comes out as NaN (as if the product were
 * distributed into `invDir - invDir * origin`). The ray then misses the volume
 * in every fragment, and the viewport shows only its background, with no
 * WebGL error.
 *
 * A view-specific `OpenGL.FragmentShaderCode` override replaces the template
 * after this guard and so does not get it.
 *
 * This is the vtk.js fix (Kitware/vtk-js#3701): a zero component gets the
 * largest finite float as its inverse. A shader that already has the fix does
 * not contain the unguarded line and is returned unchanged.
 */
const UNGUARDED_INVERSE = 'vec3 invDir = 1.0 / rayDirIS;';

const GUARDED_INVERSE = `vec3 isParallel = vec3(equal(rayDirIS, vec3(0.0)));
  vec3 invDir = mix(1.0 / (rayDirIS + isParallel), vec3(infinity), isParallel);`;

export function guardParallelRaysInShader(fragmentShader) {
  return fragmentShader?.replace(UNGUARDED_INVERSE, GUARDED_INVERSE);
}

/**
 * Make an OpenGL volume mapper build its fragment shader with the guard.
 *
 * @param {object} publicAPI - the public API of a vtkOpenGLVolumeMapper
 */
export default function guardParallelRays(publicAPI) {
  const superGetShaderTemplate = publicAPI.getShaderTemplate;

  publicAPI.getShaderTemplate = (shaders, ren, actor) => {
    superGetShaderTemplate(shaders, ren, actor);
    shaders.Fragment = guardParallelRaysInShader(shaders.Fragment);
  };
}
