import {
  cache,
  volumeLoader,
  utilities,
  eventTarget,
} from '@cornerstonejs/core';
import { resetDisplay } from '../src/display';
import { addSegmentations } from '../src/stateManagement/segmentation/addSegmentations';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { Events } from '../src/enums';

const segmentationId = 'threshold';
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const target = { segmentationId, segmentIndex: 7 };
const sibling = { segmentationId, segmentIndex: 1 };
const modified = jest.fn();
const volume = (
  id,
  scalarData,
  dimensions = [4, 2, 1],
  spacing = [1, 1, 1],
  origin = [0, 0, 0],
  direction = [1, 0, 0, 0, 1, 0, 0, 0, 1]
) =>
  volumeLoader.createLocalVolume(id, {
    dimensions,
    spacing,
    origin,
    direction,
    scalarData,
    metadata: { Modality: 'CT', FrameOfReferenceUID: 'roi' },
  });
const ranges = (source) => [{ volume: source, lower: 1, upper: 4 }];

/** `grid` is the spacing, the origin and the direction of the mask. */
function setup(values, dimensions, privateLayer = false, grid = []) {
  const mask = volume('mask', values, dimensions, ...grid);
  const shared = {
    labelmapId: 'shared',
    storageKind: 'volume',
    volumeId: mask.volumeId,
  };
  const labelmaps = { shared };
  if (privateLayer)
    labelmaps.private = {
      labelmapId: 'private',
      storageKind: 'volume',
      volumeId: 'other',
    };
  addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 7: {}, 255: {} },
      representation: {
        type: 'Labelmap',
        data: {
          labelmaps,
          primaryLabelmapId: 'shared',
          segmentBindings: {
            1: { labelmapId: 'shared', labelValue: 2 },
            7: privateLayer
              ? { labelmapId: 'private', labelValue: 1 }
              : { labelmapId: 'shared', labelValue: 1 },
            255: { labelmapId: 'shared', labelValue: 255 },
          },
        },
      },
    },
  ]);
  eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, modified);
  return mask;
}

function close() {
  eventTarget.removeEventListener(Events.SEGMENTATION_DATA_MODIFIED, modified);
  modified.mockClear();
  resetDisplay();
  masks.resetState();
  cache.purgeCache();
}
afterEach(close);

export {
  segmentationId,
  history,
  target,
  sibling,
  modified,
  volume,
  ranges,
  setup,
  close,
};
