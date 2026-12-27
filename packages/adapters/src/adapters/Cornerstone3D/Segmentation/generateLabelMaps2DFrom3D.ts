/**
 * Generates 2D label maps from a 3D label map.
 * @param labelmap3D - The 3D label map object to generate 2D label maps from. It is derived
 * from the volume labelmap.
 * @returns The label map object containing the 2D label maps and segments on label maps.
 */
function generateLabelMaps2DFrom3D(labelmap3D): {
  scalarData: number[];
  dimensions: number[];
  segmentsOnLabelmap: number[];
  labelmaps2D: {
    segmentsOnLabelmap: number[];
    pixelData: number[];
    rows: number;
    columns: number;
  }[];
} {
  // 1. we need to generate labelmaps2D from labelmaps3D, a labelmap2D is for each
  // slice
  const { scalarData, dimensions } = labelmap3D;

  // scalarData is a flat array of all the pixels in the volume.
  const labelmaps2D = [];
  const segmentsOnLabelmap3D = new Set<number>();
  const seen = scalarData instanceof Uint8Array ? new Uint8Array(256) : null;

  // X-Y are the row and column dimensions, Z is the number of slices.
  for (let z = 0; z < dimensions[2]; z++) {
    const pixelData = scalarData.slice(
      z * dimensions[0] * dimensions[1],
      (z + 1) * dimensions[0] * dimensions[1]
    );

    // Use a small lookup table for byte masks. Wider labels can be sparse.
    const segmentsOnLabelmap: number[] = [];
    if (seen) {
      seen.fill(0);
      for (let i = 0; i < pixelData.length; i++) {
        const segment = pixelData[i];
        if (segment !== 0 && !seen[segment]) {
          seen[segment] = 1;
          segmentsOnLabelmap.push(segment);
        }
      }
    } else {
      const labels = new Set<number>();
      for (let i = 0; i < pixelData.length; i++) {
        const segment = pixelData[i];
        if (segment !== 0 && segment !== pixelData[i - 1]) {
          labels.add(segment);
        }
      }
      labels.forEach((label) => segmentsOnLabelmap.push(label));
    }

    if (segmentsOnLabelmap.length === 0) {
      continue;
    }

    segmentsOnLabelmap.forEach((segmentIndex) => {
      segmentsOnLabelmap3D.add(segmentIndex);
    });

    // generateSegmentation pairs labelmaps2D[i] with images[i], and slice z
    // of a volume is its image z
    labelmaps2D[z] = {
      segmentsOnLabelmap,
      pixelData,
      rows: dimensions[1],
      columns: dimensions[0],
    };
  }

  labelmap3D.segmentsOnLabelmap = Array.from(segmentsOnLabelmap3D);

  labelmap3D.labelmaps2D = labelmaps2D;

  return labelmap3D;
}

export { generateLabelMaps2DFrom3D };
