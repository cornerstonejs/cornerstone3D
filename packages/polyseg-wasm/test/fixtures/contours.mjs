// ICR .dat files hold a contour count, a point count per contour, then XYZ
// triples. Counts and coordinates are all little-endian Float32 values.
export function readContours(buffer) {
  const values = new Float32Array(buffer);
  const size = values[0];
  const counts = values.subarray(1, 1 + size);
  const points = values.subarray(1 + size);
  if (
    !Number.isInteger(size) ||
    size < 1 ||
    counts.length !== size ||
    !counts.every((count) => Number.isInteger(count) && count >= 3) ||
    counts.reduce((total, count) => total + count, 0) * 3 !== points.length
  ) {
    throw new Error('Invalid ICR contour fixture');
  }
  return { counts, points };
}
