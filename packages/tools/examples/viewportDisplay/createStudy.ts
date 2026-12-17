import {
  cache,
  displaySetRegistry,
  imageLoader,
  metaData,
  StreamingDynamicImageVolume,
  utilities,
  type Types,
} from '@cornerstonejs/core';

/** An offline cine with a moving bright disk. Both panes share this one volume. */
export function createStudy(
  id = utilities.uuidv4(),
  frame = 'frame-' + id,
  depth = 5
) {
  const width = 64;
  // In the deeper reformat demo, center the moving spot on the coronal plane.
  const spotY = depth > 5 ? 32 : 22;
  const series = 'phases-' + id;
  const volumeId = 'cornerstoneStreamingDynamicImageVolume:' + id;
  const dimensions: Types.Point3 = [width, width, depth];
  const direction: Types.Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const imageIdGroups = Array.from({ length: 20 }, (_, n) =>
    Array.from({ length: depth }, (_, z) => `${series}:${n + 1}:${z}`)
  );
  const imageIds = imageIdGroups.flat();
  const phases = new Map<string, number>();
  const provider = (type: string, imageId: string) => {
    if (!phases.has(imageId)) return;
    if (type === 'TemporalPositionIdentifier') return phases.get(imageId);
    if (type === 'generalSeriesModule')
      return { modality: 'MR', seriesInstanceUID: series };
    if (type === 'voiLutModule')
      return { windowWidth: 255, windowCenter: 128, voiLUTFunction: 'LINEAR' };
  };
  metaData.addProvider(provider, 10000);
  for (const [n, group] of imageIdGroups.entries()) {
    for (const [z, imageId] of group.entries()) {
      const phase = n + 1;
      phases.set(imageId, phase);
      const scalarData = new Uint8Array(width * width).fill(phase * 7);
      const dz = z - Math.floor(depth / 2);
      for (let y = 0; y < width; y++) {
        for (let x = 0; x < width; x++) {
          const r = Math.hypot(x - 32, y - 32, depth > 5 ? dz : 0);
          if (r > 30) scalarData[y * width + x] = 0;
          else if (r > 28) scalarData[y * width + x] = 205;
          else if (Math.hypot(x - 12 - n * 2, y - spotY, dz * 2) < 7)
            scalarData[y * width + x] = 250;
        }
      }
      imageLoader.createAndCacheLocalImage(imageId, {
        scalarData,
        dimensions: [width, width],
        spacing: [1, 1],
        origin: [0, 0, z],
        direction,
        frameOfReferenceUID: frame,
      });
    }
  }
  const volume = new StreamingDynamicImageVolume(
    {
      volumeId,
      dimensions,
      origin: [0, 0, 0],
      spacing: [1, 1, 1],
      direction,
      metadata: {
        FrameOfReferenceUID: frame,
        Modality: 'MR',
        SeriesInstanceUID: series,
        BitsAllocated: 8,
        BitsStored: 8,
        HighBit: 7,
        SamplesPerPixel: 1,
        PixelRepresentation: 0,
        PhotometricInterpretation: 'MONOCHROME2',
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        PixelSpacing: [1, 1],
        Rows: width,
        Columns: width,
        VOILUTFunction: 'LINEAR',
        voiLut: [{ windowWidth: 255, windowCenter: 128 }],
      },
      imageIds,
      imageIdGroups,
      splittingTag: 'TemporalPositionIdentifier',
      numberOfComponents: 1,
      dataType: 'Uint8Array',
      voxelManager:
        utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
          dimensions,
          imageIdGroups,
          numberOfComponents: 1,
          dataType: 'Uint8Array',
        }),
    },
    {
      imageIds,
      loadStatus: {
        loaded: true,
        loading: false,
        cancelled: false,
        cachedFrames: [],
        callbacks: [],
      },
    }
  );
  cache.putVolumeSync(volumeId, volume);
  displaySetRegistry.add(series, { imageIds, volumeId });
  return {
    displaySetId: series,
    imageIds,
    volume,
    dispose: () => metaData.removeProvider(provider),
  };
}
