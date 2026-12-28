import { describe, it, expect } from '@jest/globals';
import { GET_UNDERLYING_CONTEXT } from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow/ContextProxy';
import {
  padVertexBufferUploads,
  VERTEX_BUFFER_PADDING_BYTES,
} from '../src/RenderingEngine/vtkClasses/vertexBufferPadding';

const ARRAY_BUFFER = 0x8892;
const ELEMENT_ARRAY_BUFFER = 0x8893;
const STATIC_DRAW = 0x88e4;

/** A context that records the buffer calls it gets. */
function fakeContext() {
  const calls = [];

  return {
    calls,
    ARRAY_BUFFER,
    ELEMENT_ARRAY_BUFFER,
    bufferData(...args) {
      calls.push(['bufferData', ...args]);
    },
    bufferSubData(...args) {
      calls.push(['bufferSubData', ...args]);
    },
  };
}

describe('padVertexBufferUploads', () => {
  it('allocates the padding after the data of a vertex buffer', () => {
    const gl = fakeContext();
    // One quad as vtk.js packs it: six vertices of position and coordinate.
    const quad = new Float32Array(30);

    padVertexBufferUploads(gl);
    gl.bufferData(ARRAY_BUFFER, quad, STATIC_DRAW);

    expect(gl.calls).toEqual([
      [
        'bufferData',
        ARRAY_BUFFER,
        120 + VERTEX_BUFFER_PADDING_BYTES,
        STATIC_DRAW,
      ],
      ['bufferSubData', ARRAY_BUFFER, 0, quad, 0, 30],
    ]);
  });

  it('uploads only the range that the call names', () => {
    const gl = fakeContext();
    const data = new Uint16Array(10);

    padVertexBufferUploads(gl);
    gl.bufferData(ARRAY_BUFFER, data, STATIC_DRAW, 2, 4);

    expect(gl.calls).toEqual([
      [
        'bufferData',
        ARRAY_BUFFER,
        8 + VERTEX_BUFFER_PADDING_BYTES,
        STATIC_DRAW,
      ],
      ['bufferSubData', ARRAY_BUFFER, 0, data, 2, 4],
    ]);
  });

  it('leaves index buffers and allocations by size as they are', () => {
    const gl = fakeContext();
    const indices = new Uint16Array(6);

    padVertexBufferUploads(gl);
    gl.bufferData(ELEMENT_ARRAY_BUFFER, indices, STATIC_DRAW);
    gl.bufferData(ARRAY_BUFFER, 64, STATIC_DRAW);

    expect(gl.calls).toEqual([
      ['bufferData', ELEMENT_ARRAY_BUFFER, indices, STATIC_DRAW],
      ['bufferData', ARRAY_BUFFER, 64, STATIC_DRAW],
    ]);
  });

  it('pads once, also through the Proxy of vtk.js', () => {
    const gl = fakeContext();
    const proxy = new Proxy(gl, {
      get(target, property) {
        if (property === GET_UNDERLYING_CONTEXT) return () => target;
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    expect(padVertexBufferUploads(proxy)).toBe(proxy);
    padVertexBufferUploads(proxy);
    proxy.bufferData(ARRAY_BUFFER, new Float32Array(5), STATIC_DRAW);

    expect(gl.calls[0]).toEqual([
      'bufferData',
      ARRAY_BUFFER,
      20 + VERTEX_BUFFER_PADDING_BYTES,
      STATIC_DRAW,
    ]);
    expect(gl.calls).toHaveLength(2);
  });

  it('gives back a missing context', () => {
    expect(padVertexBufferUploads(null)).toBe(null);
  });
});
