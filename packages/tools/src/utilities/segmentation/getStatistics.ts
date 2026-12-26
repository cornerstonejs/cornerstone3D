import {
  utilities,
  getWebWorkerManager,
  Enums,
  type VideoViewport,
  type Types,
} from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import {
  triggerWorkerProgress,
  getSegmentationDataForWorker,
  getStatisticsImages,
  getMeasuredSpacing,
  prepareVolumeStrategyDataForWorker,
  prepareStackDataForWorker,
  prepareVideoFrameDataForWorker,
  getVideoViewportOfSegmentation,
  getImageReferenceInfo,
  getReferencedImageIdsOfLabelmap,
  getUnitOfImage,
  getUnitOfImages,
} from './utilsForWorker';
import {
  copySlices,
  getSliceImageIds,
  hasImages,
  hasSegments,
  loadImage,
  loadSlices,
} from './volumeSlices';
import VolumetricCalculator from './VolumetricCalculator';
import { WorkerTypes } from '../../enums';
import type { NamedStatistics } from '../../types';
import { registerComputeWorker } from '../registerComputeWorker';
import type { MeasuredSlices } from './sourceSlices';

const cs3dLogger = utilities.logger.toolsLog.getLogger(
  'utilities.segmentation.getStatistics'
);

// Radius for a volume of 10, eg 1 cm^3 = 1000 mm^3
const radiusForVol1 = Math.pow((3 * 1000) / (4 * Math.PI), 1 / 3);

type MaxLocation = NamedStatistics['maxIJKs'][number];
/** The mean of the 1 cm^3 sphere around a maximum, undefined without voxels. */
type GetSphereMean = (
  testMax: MaxLocation
) => number | undefined | Promise<number | undefined>;
type Peak = { value: number; testMax: MaxLocation };
/** Finds the SUV peak of a segment from its hottest voxels. */
type FindPeak = (maxima: MaxLocation[]) => Promise<Peak | undefined>;

/**
 * Get statistics for a segmentation.
 *
 * @param segmentationId - The segmentation ID.
 * @param segmentIndices - The segment indices to get statistics for.
 *   - If a single number is provided, it retrieves statistics for that specific segment.
 *   - If an array is provided:
 *     - In `collective` mode (default), it retrieves statistics for all voxels that belong to any of the specified segment indices (OR operation).
 *     - In `individual` mode, it retrieves statistics separately for each segment index.
 * @param mode - The computation mode (optional, defaults to `'collective'`).
 *   - `'collective'` (default): Treats the segment indices as a group, computing combined statistics.
 *   - `'individual'`: Treats each segment index separately, computing statistics for each one independently.
 *
 * @returns The statistics, either as a single aggregated result (if `collective` mode)
 * or an object with segment indices as keys and statistics as values (if `individual` mode).
 *
 * A labelmap over a video viewport gives the statistics of the frame on
 * display of the video viewport that shows the segmentation: the pixels of
 * that frame under the labelmap image of that frame, red, green and blue
 * apart as for a colour image of a stack, and `frameNumber` says which frame
 * it was. The other frames are not read: show a frame to get its statistics.
 *
 * The volume of a segment takes the depth of each slice from the positions of
 * the acquired images, so a missing slice is not filled in. A series of one
 * image uses the slice thickness of its file. When the images state no depth or
 * no pixel spacing (US, MG, DX, video), the volume is a number of `voxels`.
 *
 * A PET is in SUV when the loader applied a factor to it, or when the `scaling`
 * of a volume that an application made says so. Only then the result has
 * `peakValue`, `peakPoint` and `lesionGlycolysis`. Else the values have the unit
 * of their file, `raw` when nobody states one, or `unknown` when the slices
 * under the segment differ.
 *
 * The SUV peak of a PET is the mean of the voxels in a sphere of 1 cm³. In a
 * regular volume it is the highest mean of the spheres around the ten hottest
 * voxels, as in 5.x. When no volume can be built (a missing slice, uneven
 * spacing, masks for only some slices), it is the mean around the hottest
 * voxel, over the slices that exist, each at its real position.
 *
 * Images under the segment that have not arrived are loaded, and the promise
 * rejects when one does not load.
 *
 * Over a 4D series, a phase without masks has no statistics: the result is
 * undefined. A slice that the phase does not have is left out.
 */
async function getStatistics({
  segmentationId,
  segmentIndices,
  viewport,
  mode = 'collective',
}: {
  segmentationId: string;
  segmentIndices: number[] | number;
  /** Samples the selected group or video frame of this viewport. */
  viewport?: Types.IViewport;
  mode?: 'collective' | 'individual';
}): Promise<
  NamedStatistics | { [segmentIndex: number]: NamedStatistics } | undefined
> {
  registerComputeWorker();

  const tasks = getSegmentationDataForWorker(
    segmentationId,
    segmentIndices,
    viewport,
    mode
  );
  if (!tasks?.length) return;
  triggerWorkerProgress(WorkerTypes.COMPUTE_STATISTICS, 0);
  try {
    const results = await Promise.all(
      tasks.map((task) => measureLayer(task, mode, viewport))
    );
    return results.length === 1 ? results[0] : Object.assign({}, ...results);
  } finally {
    triggerWorkerProgress(WorkerTypes.COMPUTE_STATISTICS, 100);
  }
}

async function measureLayer(segData, mode, viewport?: Types.IViewport) {
  const { segmentationId } = segData.operationData;
  const { operationData, segVolumeId, segImageIds, indices } = segData;

  const referencedImageIds =
    !segVolumeId && segImageIds?.length
      ? (operationData.referencedImageIds ??
        getReferencedImageIdsOfLabelmap(segmentationId, segImageIds))
      : undefined;

  const { refImageId } = getImageReferenceInfo(
    segVolumeId,
    segImageIds,
    referencedImageIds,
    operationData.referencedVolumeId,
    viewport
  );
  const unit = getUnitOfImage(refImageId);
  const videoViewport = viewport
    ? viewport.type === Enums.ViewportType.VIDEO
      ? (viewport as VideoViewport)
      : undefined
    : getVideoViewportOfSegmentation(segmentationId);

  if (videoViewport) {
    return calculateVideoFrameStatistics({
      selection: operationData.selection,
      segmentationId,
      videoViewport,
      segImageIds,
      indices,
      unit,
      mode,
    });
  }

  const images = getStatisticsImages(segData, referencedImageIds, viewport);
  return images
    ? calculateStackStatistics({
        selection: operationData.selection,
        segImageIds: images.segImageIds,
        indices,
        unit,
        mode,
        referencedImageIds: images.imageIds,
        slices: images.slices,
        fitsVolume: images.fitsVolume,
      })
    : calculateVolumeStatistics({ segData, unit, mode, viewport });
}

/**
 * Calculate statistics for a reconstructable volume
 */
async function calculateVolumeStatistics({ segData, unit, mode, viewport }) {
  const { operationData, indices } = segData;
  // Get the strategy data
  const strategyData = prepareVolumeStrategyDataForWorker(operationData);

  if (!strategyData) {
    return;
  }

  const {
    segmentationVoxelManager,
    imageVoxelManager,
    segmentationImageData,
    imageData,
    imageVolume,
  } = strategyData;

  if (!segmentationVoxelManager || !segmentationImageData) {
    return;
  }

  const { spacing, hasPixelSize, hasSize, voxelVolume } = getMeasuredSpacing(
    segData,
    strategyData,
    viewport
  );

  const { boundsIJK: boundsOrig } = segmentationVoxelManager;
  if (!boundsOrig) {
    return VolumetricCalculator.getStatistics({
      spacing,
      hasPixelSpacing: hasSize,
    });
  }

  // The background is no segment, and it has voxels on every slice.
  if (indices.includes(0)) {
    throw new Error('Segment index is required for stats calculation');
  }

  // Copies of this moment. The mask can change while an image loads.
  const masks = operationData.selection.maskedSlices(
    segmentationVoxelManager,
    segmentationImageData
  );

  if (!masks) {
    return;
  }

  const dimensions = segmentationImageData.getDimensions();
  const imageIds = getSliceImageIds(imageVolume);
  const measured = await loadSlices(imageVoxelManager, imageIds, [
    ...masks.keys(),
  ]);
  const measuredIds = measured.map((k) => imageIds[k]).filter(Boolean);
  unit = getUnitOfImages(measuredIds, unit);

  if (!measured.length && !hasImages(imageVoxelManager)) {
    return;
  }

  const segmentationInfo = {
    slices: new Map(measured.map((k) => [k, masks.get(k)])),
    dimensions,
    spacing,
    origin: segmentationImageData.getOrigin(),
    direction: segmentationImageData.getDirection(),
  };

  const imageInfo = {
    // A pixel in colour has several values. Such a volume is sent as a whole.
    ...(imageVoxelManager.numberOfComponents > 1
      ? { scalarData: imageVoxelManager.getCompleteScalarDataArray() }
      : { slices: copySlices(imageVoxelManager, imageIds, measured) }),
    dimensions: imageData.getDimensions(),
    spacing: imageData.getSpacing(),
    origin: imageData.getOrigin(),
    direction: imageData.getDirection(),
  };

  const stats = await getWebWorkerManager().executeTask(
    'compute',
    'calculateSegmentsStatisticsVolume',
    {
      segmentationInfo,
      imageInfo,
      indices,
      unit,
      mode,
      hasPixelSpacing: hasSize,
      voxelVolume,
    }
  );

  const radiusIJK = getSphereRadiusIJK(spacing);
  const getSphereMean: GetSphereMean = async (testMax) => {
    // Without a pixel size nobody knows which voxels lie in the sphere.
    if (!hasPixelSize) return;
    const [, , k] = testMax.pointIJK;
    const around = Array.from(
      { length: 2 * radiusIJK[2] + 1 },
      (_, i) => k - radiusIJK[2] + i
    ).filter((slice) => slice >= 0 && slice < dimensions[2]);
    await loadSlices(imageVoxelManager, imageIds, around);
    return getSphereStats(
      testMax,
      radiusIJK,
      segmentationImageData,
      imageVoxelManager,
      spacing
    )?.mean.value as number;
  };
  return processStatistics(stats, mode, unit, (maxima) =>
    findHottestSphere(maxima, getSphereMean)
  );
}

/** Finishes the statistics of the union, or of each segment. */
async function processStatistics(
  stats,
  mode: 'collective' | 'individual',
  unit: string,
  findPeak: FindPeak
) {
  if (mode === 'collective') {
    return processSegmentationStatistics({ stats, unit, findPeak });
  }
  const finalStats: { [segmentIndex: string]: NamedStatistics } = {};
  for (const [segmentIndex, stat] of Object.entries(stats)) {
    finalStats[segmentIndex] = await processSegmentationStatistics({
      stats: stat,
      unit,
      findPeak,
    });
  }
  return finalStats;
}

const updateStatsArray = (stats, newStat) => {
  if (!stats.array) {
    return;
  }

  const existingIndex = stats.array.findIndex(
    (stat) => stat.name === newStat.name
  );

  if (existingIndex !== -1) {
    stats.array[existingIndex] = newStat;
  } else {
    stats.array.push(newStat);
  }
};

/**
 * The IJK rounded radius of the 1 cm^3 sphere, not less than 1, for a spacing
 * in mm. Adds 10% to the radius to account for whole pixel in/out issues.
 */
const getSphereRadiusIJK = (spacing: number[]) =>
  spacing.map((s) => Math.max(1, Math.round((1.1 * radiusForVol1) / s)));

/** The hottest 1 cm^3 sphere, of those around the maxima of a segment. */
async function findHottestSphere(
  maxima: MaxLocation[],
  getSphereMean: GetSphereMean
) {
  let peak: Peak;
  for (const testMax of maxima) {
    const value = await getSphereMean(testMax);
    if (Number.isFinite(value) && (!peak || peak.value <= value)) {
      peak = { value, testMax };
    }
  }
  return peak;
}

/** The hottest voxel of a segment. Several voxels can be equally hot. */
function getHottest(maxima: MaxLocation[]) {
  const hottest = Math.max(...maxima.map(({ value }) => value));
  return maxima.filter(({ value }) => value === hottest);
}

const processSegmentationStatistics = async ({ stats, unit, findPeak }) => {
  const { integral } = stats;
  delete stats.integral;
  for (const name of ['mean', 'max', 'min', 'stdDev', 'median']) {
    stats[name].unit = unit;
  }

  if (unit !== 'SUV') {
    return stats;
  }

  // The peak needs images around the segment. The other statistics do not, so
  // they never fail with it.
  const peak = await findPeak(stats.maxIJKs).catch((error) => {
    cs3dLogger.warn('getStatistics: no SUV peak:', error);
  });
  if (peak) {
    const { value, testMax } = peak;
    stats.peakValue = {
      name: 'peakValue',
      label: 'Peak Value',
      value,
      unit,
    };

    // Store the LPS point coordinates for peak SUV
    stats.peakPoint = {
      name: 'peakLPS',
      label: 'Peak SUV Point',
      value: [...testMax.pointLPS],
      unit: null,
    };

    updateStatsArray(stats, stats.peakValue);
    updateStatsArray(stats, stats.peakPoint);
  }

  if (stats.volume && stats.mean) {
    const mtv = stats.volume.value;
    const suvMean = stats.mean.value;

    stats.lesionGlycolysis = {
      name: 'lesionGlycolysis',
      label: 'Lesion Glycolysis',
      // Slices of different depths do not count alike.
      value: integral ?? mtv * suvMean,
      unit: `${stats.volume.unit}·${unit}`,
    };

    updateStatsArray(stats, stats.lesionGlycolysis);
  }

  return stats;
};

/**
 * Calculates the statistics of the labelmap image of the frame on display of
 * a video viewport over the pixels of that frame, in the worker of the stack
 * statistics, and says which frame they are of. While the browser seeks a
 * frame it waits for that frame.
 */
async function calculateVideoFrameStatistics({
  selection,
  segmentationId,
  videoViewport,
  segImageIds,
  indices,
  unit,
  mode,
}) {
  // The browser may still seek the frame that was asked for last. Its pixels
  // and its labelmap image show when it has.
  await videoViewport.seek(videoViewport.getCurrentTime());

  const { segmentationInfo, imageInfo, frameNumber, frameSegImageIds } =
    prepareVideoFrameDataForWorker(segmentationId, videoViewport, segImageIds);
  const stats = await calculateStackStatistics({
    selection,
    segImageIds: frameSegImageIds,
    indices,
    unit,
    mode,
    stackData: { segmentationInfo, imageInfo },
  });

  if (mode === 'collective') {
    return { ...stats, frameNumber };
  }

  return Object.fromEntries(
    Object.entries(stats as Record<string, NamedStatistics>).map(
      ([segmentIndex, stat]) => [segmentIndex, { ...stat, frameNumber }]
    )
  );
}

/**
 * Calculate statistics for a stack of images
 */
async function calculateStackStatistics({
  selection,
  segImageIds,
  indices,
  unit,
  mode,
  stackData = undefined,
  referencedImageIds = undefined,
  slices = undefined,
  fitsVolume = false,
}) {
  // A pane loads the images that it shows, so a mask can lie on others. An
  // image that fails to load is reported below.
  await Promise.allSettled((referencedImageIds ?? []).map(loadImage));
  slices = await slices?.withFiles();

  // Get segmentation and image info for each image in the stack
  const { segmentationInfo, imageInfo } =
    stackData ??
    prepareStackDataForWorker(segImageIds, referencedImageIds, slices);
  segmentationInfo.forEach((frame, i) => {
    frame.scalarData = selection.slice(frame.scalarData, segImageIds[i]);
  });
  const measuredIds = (referencedImageIds ?? []).filter((_, i) =>
    hasSegments(segmentationInfo[i].scalarData, indices)
  );
  unit = getUnitOfImages(measuredIds, unit);

  const stats = await getWebWorkerManager().executeTask(
    'compute',
    'calculateSegmentsStatisticsStack',
    {
      segmentationInfo,
      imageInfo,
      indices,
      mode,
    }
  );

  const getSphereMean =
    slices && getStackSphereMean(referencedImageIds, slices);
  return processStatistics(stats, mode, unit, (maxima) =>
    findHottestSphere(fitsVolume ? maxima : getHottest(maxima), getSphereMean)
  );
}

// Positions are rounded in the files. The outermost voxels lie on the sphere.
const SPHERE_EDGE = 1.001;

/**
 * The sphere means of a labelmap that is measured image by image. The sphere
 * has the size of the sphere in a volume. It holds the voxels of every slice of
 * the series that lie in it, masked or not, each at its real position.
 */
function getStackSphereMean(
  imageIds: string[],
  slices: MeasuredSlices
): GetSphereMean {
  let located: Promise<MeasuredSlices>;
  return async ({ sliceIndex, pointLPS }) => {
    // Some loaders know the position of an image only once its file is loaded.
    located ??= Promise.all(slices.unknown.map(loadImage)).then((images) =>
      images.length ? slices.measureAgain() : slices
    );
    const { depthOf, sliceOf, slicesNear } = await located;
    const imageId = imageIds[sliceIndex];
    const center = sliceOf(imageId);
    if (!center?.pixelSpacing) return;

    // The depth of a single slice does not matter: it has no neighbours.
    const spacing = [...center.pixelSpacing, depthOf(imageId) ?? 1];
    const radius = getSphereRadiusIJK(spacing).map((n, i) => n * spacing[i]);
    let sum = 0;
    let count = 0;
    for (const slice of slicesNear(imageId, radius[2] * SPHERE_EDGE)) {
      const { origin, row, column, normal, pixelSpacing } = slice;
      if (!pixelSpacing) return;
      const image = await loadImage(slice.imageId);
      const pixels = image.getPixelData();
      const offset = vec3.sub(vec3.create(), pointLPS, origin);
      const x = vec3.dot(offset, row) / pixelSpacing[0];
      const y = vec3.dot(offset, column) / pixelSpacing[1];
      const z = vec3.dot(offset, normal) / radius[2];
      const [rx, ry] = [0, 1].map((axis) => radius[axis] / pixelSpacing[axis]);
      const lastRow = Math.min(image.rows - 1, Math.ceil(y + ry));
      const lastColumn = Math.min(image.columns - 1, Math.ceil(x + rx));
      for (let j = Math.max(0, Math.floor(y - ry)); j <= lastRow; j++) {
        for (let i = Math.max(0, Math.floor(x - rx)); i <= lastColumn; i++) {
          const distance = ((i - x) / rx) ** 2 + ((j - y) / ry) ** 2 + z * z;
          if (distance > SPHERE_EDGE) continue;
          sum += pixels[j * image.columns + i];
          count++;
        }
      }
    }
    return count ? sum / count : undefined;
  };
}

/**
 * Gets the statistics for a 1 cm^3 sphere centered on radiusIJK.
 * Assumes the segmentation and pixel data are co-incident.
 */
function getSphereStats(testMax, radiusIJK, segData, imageVoxels, spacing) {
  const { pointIJK: centerIJK, pointLPS: centerLPS } = testMax;

  if (!centerIJK) {
    return;
  }

  // Keep the sphere inside the image: the voxel manager reads a flat index,
  // so a column or row outside the image reads the neighbouring row or slice.
  const { dimensions } = imageVoxels;
  const boundsIJK = centerIJK.map((ijk, idx) => [
    Math.max(0, ijk - radiusIJK[idx]),
    Math.min(dimensions[idx] - 1, ijk + radiusIJK[idx]),
  ]);
  const testFunction = (_pointLPS, pointIJK) => {
    const i = (pointIJK[0] - centerIJK[0]) / radiusIJK[0];
    const j = (pointIJK[1] - centerIJK[1]) / radiusIJK[1];
    const k = (pointIJK[2] - centerIJK[2]) / radiusIJK[2];
    const radius = i * i + j * j + k * k;
    return radius <= 1;
  };
  const statsFunction = ({ pointIJK, pointLPS }) => {
    const value = imageVoxels.getAtIJKPoint(pointIJK);
    if (value === undefined || value === null) {
      return;
    }
    VolumetricCalculator.statsCallback({ value, pointLPS, pointIJK });
  };
  VolumetricCalculator.statsInit({ storePointData: false });

  utilities.pointInShapeCallback(segData, {
    pointInShapeFn: testFunction,
    callback: statsFunction,
    boundsIJK,
  });

  return VolumetricCalculator.getStatistics({ spacing });
}

export default getStatistics;
