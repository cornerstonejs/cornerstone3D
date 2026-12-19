// Emulates a vertex fetch that counts whole strides only, as Vulkan robust
// buffer access allows and as Samsung's ANGLE on Vulkan does on Xclipse GPUs
// (Galaxy S24 with Exynos): for an attribute at byte `offset` of a buffer of
// `size` bytes and `stride`, vertex v reads zeros when
//
//   v >= floor((size - offset) / stride)
//
// even when its bytes lie inside the buffer. Before each drawArrays this
// writes zeros over those bytes, draws, and puts the bytes back.

type Patch = { buffer: WebGLBuffer; start: number; saved: Uint8Array };

function bytesOf(gl: WebGL2RenderingContext, type: number): number {
  switch (type) {
    case gl.BYTE:
    case gl.UNSIGNED_BYTE:
      return 1;
    case gl.SHORT:
    case gl.UNSIGNED_SHORT:
    case gl.HALF_FLOAT:
      return 2;
    default:
      return 4;
  }
}

function zeroUnreadVertices(
  gl: WebGL2RenderingContext,
  first: number,
  count: number
): Patch[] {
  const patches: Patch[] = [];
  const previous = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
  const last = first + count - 1;

  for (let i = 0; i < gl.getParameter(gl.MAX_VERTEX_ATTRIBS); i++) {
    if (
      !gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_ENABLED) ||
      gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_DIVISOR)
    ) {
      continue;
    }
    const buffer = gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING);
    if (!buffer) continue;
    const attributeBytes =
      gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_SIZE) *
      bytesOf(gl, gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_TYPE));
    const stride =
      gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_STRIDE) || attributeBytes;
    const offset = gl.getVertexAttribOffset(i, gl.VERTEX_ATTRIB_ARRAY_POINTER);

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const size = gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE);
    const records = Math.floor((size - offset) / stride);

    for (let v = Math.max(first, records); v <= last; v++) {
      const start = offset + v * stride;
      if (start + attributeBytes > size) continue;
      const saved = new Uint8Array(attributeBytes);
      gl.getBufferSubData(gl.ARRAY_BUFFER, start, saved);
      gl.bufferSubData(gl.ARRAY_BUFFER, start, new Uint8Array(attributeBytes));
      patches.push({ buffer, start, saved });
    }
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, previous);
  return patches;
}

/** Installs the emulation on every WebGL2 context. Returns its removal. */
export function installStrideRoundedVertexFetch(): () => void {
  const proto = WebGL2RenderingContext.prototype;
  const drawArrays = proto.drawArrays;

  proto.drawArrays = function (mode: number, first: number, count: number) {
    const patches = count > 0 ? zeroUnreadVertices(this, first, count) : [];
    drawArrays.call(this, mode, first, count);
    if (!patches.length) return;
    const previous = this.getParameter(this.ARRAY_BUFFER_BINDING);
    for (const { buffer, start, saved } of patches) {
      this.bindBuffer(this.ARRAY_BUFFER, buffer);
      this.bufferSubData(this.ARRAY_BUFFER, start, saved);
    }
    this.bindBuffer(this.ARRAY_BUFFER, previous);
  };

  return () => {
    proto.drawArrays = drawArrays;
  };
}
