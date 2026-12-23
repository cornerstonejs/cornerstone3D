import {
  cache,
  utilities,
  getWebWorkerManager,
  type Types,
} from '@cornerstonejs/core';
import {
  getMeasuredSpacing,
  getReferencedImageIdsOfLabelmap,
  getSegmentationDataForWorker,
  getStatisticsImages,
  getSourceSlices,
  isPetImage,
  isSuvImage,
  prepareVolumeStrategyDataForWorker,
  triggerWorkerProgress,
} from './utilsForWorker';
import {
  clearSlices,
  getMaskedSlices,
  getSliceImageIds,
  loadImage,
  loadSlices,
} from './volumeSlices';
import { sameList } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { WorkerTypes } from '../../enums';
import { registerComputeWorker } from '../registerComputeWorker';

type Task = ReturnType<typeof getSegmentationDataForWorker>[number];
type Mask = { id: string; task: Task };
type Pixels = ArrayLike<number>;
type VolumeData = ReturnType<typeof prepareVolumeStrategyDataForWorker>;

/** A part of the union with voxels of one size: a slice, or a whole volume. */
type Part = { mask: Pixels; values: Pixels; voxelVolume: number | undefined };
type Union = {
  parts: Part[];
  /** The source images under the union, as far as they are known. */
  imageIds: string[];
};

type Grid = Pick<
  Types.IImageVolume,
  'dimensions' | 'origin' | 'spacing' | 'direction'
>;

function geometry(imageData: Types.IImageVolume['imageData']): Grid {
  return {
    dimensions: imageData.getDimensions(),
    spacing: imageData.getSpacing(),
    origin: imageData.getOrigin(),
    direction: imageData.getDirection(),
  };
}

function sameGrid(a: Grid, b: Grid) {
  return (
    utilities.isEqual(a.dimensions, b.dimensions) &&
    utilities.isEqual(a.direction, b.direction) &&
    utilities.isEqual(a.spacing, b.spacing) &&
    utilities.isEqual(a.origin, b.origin)
  );
}

function sameSource(a: VolumeData, b: VolumeData) {
  const [slices, others] = [a, b].map((data) =>
    getSliceImageIds(data.imageVolume)
  );
  return (
    a.imageVoxelManager === b.imageVoxelManager ||
    (slices.length > 0 && sameList(slices, others))
  );
}

const missingData = (id: string) =>
  new Error('Missing labelmap or source volume for ' + id);
const otherSource = () =>
  new Error(
    'Metabolic statistics require the same source for every mask, with one image for each position'
  );

/**
 * The total metabolic tumor volume in mL and the total lesion glycolysis. It
 * selects the label on its own layer in each mask. Voxels where masks overlap
 * count once.
 *
 * Each slice has the depth that `getStatistics` gives it, from the positions of
 * the acquired images. So the total of masks that do not overlap is the sum of
 * their volumes, also when slices are missing or unevenly spaced, or when a mask
 * has images for some slices only.
 *
 * @param viewport - selects the phase of a 4D series, for the masks and the PET
 * @returns `tlg` is the sum of value times volume, in SUV·mL for a PET. It is
 * undefined for a PET that is not in SUV on every slice under the masks. The
 * images state their modality and scaling, or else the volume that an
 * application made, with `metadata.Modality` and `scaling`. For another or an
 * unknown modality, the values have the unit that the application knows.
 * @throws when the images state no size in mm (no pixel spacing, or a single
 * image without a slice thickness), when an image under a mask does not load,
 * and when the masks lie on different series or phases
 */
export async function computeMetabolicStats({
  segmentationIds,
  segmentIndex,
  viewport,
}: {
  segmentationIds: readonly string[];
  segmentIndex: number;
  viewport?: Types.IViewport;
}): Promise<{ tmtv: number; tlg?: number }> {
  if (
    !segmentationIds.length ||
    !Number.isSafeInteger(segmentIndex) ||
    segmentIndex < 1
  )
    throw new Error('Expected a segmentation and a positive segment index');

  const masks = [...new Set(segmentationIds)].map((id): Mask => {
    const [task] =
      getSegmentationDataForWorker(id, segmentIndex, viewport, 'individual') ??
      [];
    if (!task) throw missingData(id);
    return { id, task };
  });
  // One mask that needs its images is enough to measure all of them that way.
  const { parts, imageIds } = masks.every(
    ({ id, task }) => !imagesOf(id, task, viewport)
  )
    ? await joinVolumes(masks, segmentIndex, viewport)
    : await joinImages(masks, segmentIndex, viewport);

  if (parts.some(({ voxelVolume }) => !voxelVolume))
    throw new Error(
      'Metabolic statistics require images with a pixel spacing and a slice depth in mm'
    );
  const isPet = imageIds.length > 0 && isPetImage(imageIds[0]);
  const hasUnit = !isPet || imageIds.every(isSuvImage);

  // This is worker input, never a registered volume. Concurrent requests can
  // use different dimensions or phases without replacing another job's data.
  registerComputeWorker();
  triggerWorkerProgress(WorkerTypes.COMPUTE_STATISTICS, 0);
  try {
    const { tmtv, tlg } = await getWebWorkerManager().executeTask(
      'compute',
      'computeMetabolicStats',
      { parts }
    );
    return { tmtv, tlg: hasUnit ? tlg : undefined };
  } finally {
    triggerWorkerProgress(WorkerTypes.COMPUTE_STATISTICS, 100);
  }
}

/** The images of a mask, when they have to be measured one by one. */
function imagesOf(
  id: string,
  task: Task,
  viewport?: Types.IViewport,
  asImages = false
) {
  const { segVolumeId, segImageIds, operationData } = task;
  const references = segVolumeId
    ? undefined
    : (operationData.referencedImageIds ??
      getReferencedImageIdsOfLabelmap(id, segImageIds));
  return getStatisticsImages(task, references, viewport, asImages);
}

/** The union of masks that are volumes on the even grid of one source. */
async function joinVolumes(
  masks: Mask[],
  segmentIndex: number,
  viewport?: Types.IViewport
): Promise<Union> {
  let union: Uint8Array;
  let source: VolumeData;
  let voxelVolume: number;
  for (const { id, task } of masks) {
    const data = prepareVolumeStrategyDataForWorker(task.operationData);
    if (
      !data?.segmentationVoxelManager ||
      !data.imageVoxelManager ||
      !data.imageData
    )
      throw missingData(id);
    const grid = geometry(data.segmentationImageData);
    if (
      !sameGrid(grid, geometry(data.imageData)) ||
      (source && !sameGrid(grid, geometry(source.imageData)))
    ) {
      throw new Error(
        'Metabolic statistics require masks and source images on the same grid'
      );
    }
    if (source && !sameSource(source, data)) throw otherSource();
    if (!source) {
      source = data;
      const [columns, rows, count] = grid.dimensions;
      union = new Uint8Array(columns * rows * count);
      const measured = getMeasuredSpacing(task, data, viewport);
      const [x, y, z] = measured.spacing;
      voxelVolume = measured.hasSize
        ? (measured.voxelVolume ?? x * y * z)
        : undefined;
    }
    const selected = task.operationData.selection.volume(
      data.segmentationVoxelManager.getCompleteScalarDataArray(),
      data.segmentationImageData
    );
    if (selected?.length !== union.length)
      throw new Error('Incomplete data for ' + id);
    addTo(union, selected, segmentIndex);
  }
  const { dimensions } = geometry(source.imageData);
  const { imageVoxelManager } = source;
  const sliceIds = getSliceImageIds(source.imageVolume);
  const masked = getMaskedSlices(union, dimensions, [1]);
  const measured = await loadSlices(imageVoxelManager, sliceIds, masked);
  if (!measured.length) return { parts: [], imageIds: [] };
  return {
    parts: [
      {
        mask: clearSlices(
          union,
          dimensions,
          masked.filter((k) => !measured.includes(k))
        ),
        values: imageVoxelManager.getCompleteScalarDataArray(),
        voxelVolume,
      },
    ],
    imageIds: measured.map((k) => sliceIds[k]).filter(Boolean),
  };
}

/** The union of masks slice by slice. The source images join them. */
async function joinImages(
  masks: Mask[],
  segmentIndex: number,
  viewport?: Types.IViewport
): Promise<Union> {
  const unions = new Map<string, Uint8Array>();
  for (const { id, task } of masks) {
    const images = imagesOf(id, task, viewport, true);
    if (!images.imageIds.length || !images.imageIds.every(Boolean))
      throw missingData(id);
    images.imageIds.forEach((imageId, i) => {
      const segImageId = images.segImageIds[i];
      const selected = task.operationData.selection.slice(
        cache.getImage(segImageId).getPixelData(),
        segImageId
      );
      const union = unions.get(imageId) ?? new Uint8Array(selected.length);
      if (union.length !== selected.length)
        throw new Error('Incomplete data for ' + id);
      addTo(union, selected, segmentIndex);
      unions.set(imageId, union);
    });
  }
  let slices = getSourceSlices(
    masks.map(({ id }) => id),
    [...unions.keys()],
    viewport,
    masks.map(({ task }) => task.reference).find(Boolean)
  );
  // Masks on two series or two phases can overlap without a common image.
  if (!slices.isOneSeries()) throw otherSource();

  const imageIds = [...unions.keys()].filter((imageId) =>
    unions.get(imageId).includes(1)
  );
  const images = await Promise.all(imageIds.map(loadImage));
  slices = await slices.withFiles();
  return {
    parts: images.map((image, i) => ({
      mask: unions.get(imageIds[i]),
      values: image.getPixelData(),
      voxelVolume: slices.voxelVolumeOf(imageIds[i]),
    })),
    imageIds,
  };
}

function addTo(union: Uint8Array, pixels: Pixels, segmentIndex: number) {
  for (let i = 0; i < union.length; i++)
    if (pixels[i] === segmentIndex) union[i] = 1;
}
