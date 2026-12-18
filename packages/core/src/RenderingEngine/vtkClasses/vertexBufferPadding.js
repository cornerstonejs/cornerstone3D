import { GET_UNDERLYING_CONTEXT } from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow/ContextProxy';

/**
 * The bytes that each vertex buffer holds after its data. A vertex that
 * vtk.js packs is at most 36 bytes (position, normal, texture coordinate and
 * colour), so this is more than one whole vertex of any of them.
 */
export const VERTEX_BUFFER_PADDING_BYTES = 256;

const PADDED = Symbol('cs3dPaddedVertexBuffers');

/**
 * Makes every vertex buffer upload of a WebGL2 context allocate
 * {@link VERTEX_BUFFER_PADDING_BYTES} more than its data. No draw reads the
 * padding.
 *
 * vtk.js packs all vertices of a mapper in one buffer, each one position and
 * then the other attributes, and the buffer ends with the last vertex. With
 * Vulkan robust buffer access a driver may count only the whole strides after
 * the offset of an attribute, so the last vertex reads zeros for every
 * attribute after the position. Samsung's ANGLE on Vulkan on Xclipse GPUs
 * (Galaxy S24 with Exynos) does: one triangle of each image quad and of the
 * translucent copy quad then samples the texels on its diagonal. With one
 * more stride in the buffer, the last vertex is a whole stride there too.
 *
 * The context may be the Proxy of vtk.js: the method goes on the context
 * under it, which that Proxy binds and calls. Applying it twice does nothing.
 *
 * @param context - A WebGL2 context, or the vtk.js Proxy of one
 * @returns The context that was given
 */
export function padVertexBufferUploads(context) {
  const gl = context?.[GET_UNDERLYING_CONTEXT]?.() ?? context;

  if (!gl || typeof gl.bufferData !== 'function' || gl[PADDED]) {
    return context;
  }

  const bufferData = gl.bufferData;

  gl[PADDED] = true;
  gl.bufferData = function paddedBufferData(
    target,
    data,
    usage,
    srcOffset,
    length
  ) {
    if (
      target !== gl.ARRAY_BUFFER ||
      !ArrayBuffer.isView(data) ||
      data instanceof DataView
    ) {
      return bufferData.apply(gl, arguments);
    }

    const first = srcOffset ?? 0;
    // A length of 0 means up to the end of the array, as in WebGL2.
    const count = length || data.length - first;

    bufferData.call(
      gl,
      target,
      count * data.BYTES_PER_ELEMENT + VERTEX_BUFFER_PADDING_BYTES,
      usage
    );
    if (count > 0) {
      gl.bufferSubData(target, 0, data, first, count);
    }
  };

  return context;
}
