// Only the three fixed, little-endian uint8 fixtures use this reader.
// Use the source spacing and voxel axes without applying a patient transform.
export async function readVolume(response) {
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  const header = new DataView(buffer);
  if (
    header.getInt32(0, true) !== 348 ||
    header.getInt16(70, true) !== 2 ||
    header.getInt16(72, true) !== 8
  ) {
    throw new Error('Expected a little-endian NIfTI-1 uint8 fixture');
  }
  const dimensions = [42, 44, 46].map((i) => header.getInt16(i, true));
  const spacing = [80, 84, 88].map((i) => header.getFloat32(i, true));
  const data = new Uint8Array(
    buffer,
    header.getFloat32(108, true),
    dimensions.reduce((a, b) => a * b)
  );
  return {
    data,
    dimensions,
    spacing,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    origin: [0, 0, 0],
  };
}
