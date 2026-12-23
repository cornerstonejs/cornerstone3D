// Stands in for a segmentation model. It finds the lungs and the bones of a CT by
// their intensity, off the main thread, and takes about a second.

export type ModelInput = {
  /** Hounsfield units, x fastest, then y, then the slice. */
  voxels: ArrayLike<number>;
  dimensions: [number, number, number];
  /** In mm. */
  spacing: [number, number, number];
};
export type ModelResult = { lungs: Uint8Array; bones: Uint8Array };

const AIR = 0;
const TISSUE = 1;
const PATIENT = 2;
const OUTSIDE = 3;
const DONE = 4;

/** Give all voxels that connect to `start` and have its value the value `to`. */
function flood(
  parts: Uint8Array,
  start: number,
  to: number,
  steps: readonly number[]
) {
  const from = parts[start];
  const found = [start];
  parts[start] = to;
  for (let n = 0; n < found.length; n++) {
    for (const step of steps) {
      const next = found[n] + step;
      if (parts[next] !== from) continue;
      parts[next] = to;
      found.push(next);
    }
  }
  return found;
}

export function findLungsAndBones({
  voxels,
  dimensions: [width, height, depth],
  spacing,
}: ModelInput): ModelResult {
  const slice = width * height;
  const inPlane = [1, -1, width, -width];
  const everywhere = [...inPlane, slice, -slice];
  const parts = new Uint8Array(slice * depth);
  for (let i = 0; i < parts.length; i++)
    parts[i] = voxels[i] > -400 ? TISSUE : AIR;

  // The patient is the tissue at the center of the scan. The table and the
  // clothes around it count as air.
  const center = ((depth >> 1) * height + (height >> 1)) * width + (width >> 1);
  flood(parts, parts.indexOf(TISSUE, center), PATIENT, everywhere);
  for (let i = 0; i < parts.length; i++)
    if (parts[i] === TISSUE) parts[i] = AIR;

  // The air outside reaches the border of its slice. Air at the edges of the
  // slices is outside too, so that no step below leaves a slice.
  for (let z = 0; z < depth; z++) {
    const first = z * slice;
    for (let x = 0; x < width; x++) {
      for (const i of [first + x, first + slice - width + x])
        if (parts[i] === AIR) parts[i] = OUTSIDE;
    }
    for (let y = 1; y < height - 1; y++) {
      for (const i of [first + y * width, first + (y + 1) * width - 1])
        if (parts[i] === AIR) flood(parts, i, OUTSIDE, inPlane);
    }
  }

  const lungs = new Uint8Array(parts.length);
  const bones = new Uint8Array(parts.length);
  const voxelVolume = spacing[0] * spacing[1] * spacing[2];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === PATIENT && voxels[i] > 250) bones[i] = 1;
    if (parts[i] !== AIR) continue;
    // Less than 200 ml is gas in the bowel.
    const air = flood(parts, i, DONE, everywhere);
    if (air.length * voxelVolume > 200_000)
      for (const voxel of air) lungs[voxel] = 1;
  }
  return { lungs, bones };
}

addEventListener('message', ({ data }: MessageEvent<ModelInput>) => {
  const result = findLungsAndBones(data);
  postMessage(result, {
    transfer: [result.lungs.buffer, result.bones.buffer],
  });
});
