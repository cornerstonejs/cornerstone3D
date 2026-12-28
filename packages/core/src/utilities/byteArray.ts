/** Whether an array reads as the bytes behind it. A proxy, a subclass or another
 * buffer that an application puts in the way can give other values. */
export function isPlainBytes(values: ArrayLike<number>): values is Uint8Array {
  return (
    ArrayBuffer.isView(values) &&
    Object.getPrototypeOf(values) === Uint8Array.prototype &&
    !['buffer', 'byteOffset', 'length'].some((name) =>
      Object.prototype.hasOwnProperty.call(values, name)
    )
  );
}

/** Four voxels at a time, when the bytes allow it. */
export function wordsOf(bytes: ArrayLike<number>): Uint32Array | undefined {
  if (isPlainBytes(bytes) && !((bytes.byteOffset | bytes.length) & 3))
    return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}
