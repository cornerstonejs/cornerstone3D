/**
 * A WebGL2 stand-in whose 3D textures keep what is written into them. A test
 * can then compare the texture that a pane draws from with the voxels, and count
 * the slices that were sent.
 */
import { createWebGL2StandIn } from './webglStandIn';

/** Every upload into a 3D texture, of any context, in order. */
const uploads = [];

/** Makes the stand-in for a canvas, for a mock of `getContext`. */
export function createTextureMemory(canvas) {
  const gl = createWebGL2StandIn(canvas);
  const boundByUnit = new Map();
  let unit;
  let lost = false;
  const bound = () => boundByUnit.get(unit);
  // New storage reads 0.
  const allocate = (width, height, depth) => {
    bound().slices = Array.from({ length: depth }, () =>
      new Array(width * height).fill(0)
    );
  };

  Object.assign(gl, {
    createTexture: () => ({ gl }),
    deleteTexture: (texture) => {
      if (texture) {
        texture.slices = undefined;
      }
    },
    activeTexture: (next) => {
      unit = next;
    },
    bindTexture: (target, texture) => {
      if (target === gl.TEXTURE_3D) {
        boundByUnit.set(unit, texture);
      }
    },
    texStorage3D: (_target, _levels, _format, width, height, depth) =>
      allocate(width, height, depth),
    texImage3D: (_target, _level, _format, width, height, depth) =>
      allocate(width, height, depth),
    texSubImage3D: (_target, _level, _x, _y, z, width, height, ...rest) => {
      const data = rest.at(-1);

      if (lost) {
        return;
      }

      // WebGL has read the data when it returns, and the caller reuses it.
      bound().slices[z] = Array.from(data.subarray(0, width * height));
      uploads.push(z);
    },
    isContextLost: () => lost,
  });

  canvas.loseContext = () => {
    lost = true;
    canvas.dispatchEvent(new Event('webglcontextlost'));
  };
  canvas.restoreContext = () => {
    lost = false;
    boundByUnit.clear();
    canvas.dispatchEvent(new Event('webglcontextrestored'));
  };

  return gl;
}

/** The slices that were sent since the last call, by their number. */
export function takeUploads() {
  return uploads.splice(0);
}

/**
 * What the 3D texture that the mapper of a layer holds has now, for each slice.
 * Undefined when the texture is in no context.
 */
export function readTexels(viewport, layer = 0) {
  const mapper = viewport.getActors()[layer]?.actor.getMapper();
  const slices = mapper?.getScalarTexture()?.getHandle()?.slices;

  return slices && [...slices];
}
