import {
  cache,
  eventTarget,
  imageLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import { resetDisplay } from '../src/display';
import { Events } from '../src/enums';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

/**
 * A mask with slices of a real size, for what an edit reads of a whole slice.
 * Segments 1 and 2 are on layer A, and segment 3 on layer B. `labelmapScene`
 * has more kinds of storage, and slices of 16 voxels.
 */
export const segmentationId = 'organs';
export const history = utilities.HistoryMemo.DefaultHistoryMemo;
export const changed = jest.fn();
export const refused = jest.fn();
export const segment = (index) =>
  segmentation.get(segmentationId).segment(index);

const AXIAL = [1, 0, 0, 0, 1, 0, 0, 0, 1];
let planes = new Map();
/** What a volume over the images needs to know. */
const MODULES = {
  imagePixelModule: {
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    pixelRepresentation: 0,
    photometricInterpretation: 'MONOCHROME2',
    samplesPerPixel: 1,
  },
  generalSeriesModule: { modality: 'SEG', seriesInstanceUID: 'series' },
};
const provider = (type, imageId) => {
  const plane = planes.get(imageId);
  return plane && (type === 'imagePlaneModule' ? plane : MODULES[type]);
};

/** `fill` writes the voxels of a slice of a layer. The voxels have 1 mm. */
export function openSlices({
  side = 64,
  slices = 2,
  fill = () => {},
  origin = [0, 0, 0],
  direction = AXIAL,
} = {}) {
  metaData.addProvider(provider, 100000);
  const imagesOf = (name) =>
    Array.from({ length: slices }, (_, z) => {
      const scalarData = new Uint8Array(side * side);
      if (name !== 'ct') fill(scalarData, z, name);
      const imageId = `${name}:${z}`;
      const place = origin.map(
        (value, axis) => value + direction[6 + axis] * z
      );
      planes.set(imageId, {
        imagePositionPatient: place,
        imageOrientationPatient: direction.slice(0, 6),
        pixelSpacing: [1, 1],
        rows: side,
        columns: side,
        frameOfReferenceUID: 'frame',
      });
      imageLoader.createAndCacheLocalImage(imageId, {
        dimensions: [side, side],
        spacing: [1, 1],
        origin: place,
        direction,
        frameOfReferenceUID: 'frame',
        referencedImageId: name === 'ct' ? undefined : `ct:${z}`,
        scalarData,
      });
      return imageId;
    });
  const referencedImageIds = imagesOf('ct');
  const layer = (labelmapId) => ({
    labelmapId,
    storageKind: 'stack',
    imageIds: imagesOf(labelmapId),
    referencedImageIds,
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {}, 3: {} },
      representation: {
        type: 'Labelmap',
        data: {
          labelmaps: { A: layer('A'), B: layer('B') },
          primaryLabelmapId: 'A',
          segmentBindings: {
            1: { labelmapId: 'A', labelValue: 1 },
            2: { labelmapId: 'A', labelValue: 2 },
            3: { labelmapId: 'B', labelValue: 1 },
          },
        },
      },
    },
  ]);
  eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  eventTarget.addEventListener(Events.CHANGE_REFUSED, refused);
}

export function closeSlices() {
  eventTarget.removeEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  eventTarget.removeEventListener(Events.CHANGE_REFUSED, refused);
  changed.mockClear();
  refused.mockClear();
  metaData.removeProvider(provider);
  planes = new Map();
  resetDisplay();
  masks.resetState();
  cache.purgeCache();
  history.clear();
}

/** The array behind a mask image. An application can write into it. */
export const pixels = (name, z = 0) =>
  cache.getImage(`${name}:${z}`).voxelManager.getScalarData();
