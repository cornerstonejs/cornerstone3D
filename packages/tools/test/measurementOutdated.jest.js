import {
  cache,
  Enums,
  eventTarget,
  triggerEvent,
  volumeLoader,
} from '@cornerstonejs/core';
import * as segmentation from '../src/stateManagement/segmentation';
import {
  addAnnotation,
  getAnnotation,
  removeAllAnnotations,
  restore,
  save,
} from '../src/stateManagement/annotation/annotationState';
import { startStatsPass } from '../src/stateManagement/annotation/resultFreshness';
import newImageEventDispatcher from '../src/eventDispatchers/newImageEventDispatcher';

const { FULL_RESOLUTION, LOSSY, SUBRESOLUTION } = Enums.ImageQualityStatus;
const { Events, VoxelStatistics } = Enums;
const FRAME = 'frame';
const IMAGE = 'outdated:image';
const ON_IMAGE = `imageId:${IMAGE}`;
const REPORTED = { mean: 45.6, area: 99, areaUnit: 'mm²' };
const onVolume = (volumeId) =>
  `volumeId:${volumeId}?sliceIndex=3&viewPlaneNormal=0,0,1`;

/** Stores an ROI with results that came with it, as from a report. */
function addRoi(annotationUID, cachedStats = {}, toolName = 'RectangleROI') {
  addAnnotation({
    annotationUID,
    invalidated: false,
    metadata: { toolName, FrameOfReferenceUID: FRAME },
    data: { handles: { points: [[1, 2, 3]] }, cachedStats },
  });

  return getAnnotation(annotationUID);
}

/** Stores results as a tool does that measured the ROI now. */
function measure(roi, targetId, result = { mean: 1, statsArray: [] }) {
  const finish = startStatsPass(roi);

  roi.data.cachedStats[targetId] = result;
  finish();
  roi.invalidated = false;
}

let quality;
const imageOf = (imageQualityStatus, imageId = IMAGE) => ({
  imageId,
  imageQualityStatus,
});

/** Tells the tools that a viewport shows an image. */
function show(cause, image) {
  const element = document.createElement('div');

  newImageEventDispatcher.enable(element);
  triggerEvent(element, Events.NEW_IMAGE, {
    viewportId: 'pane',
    renderingEngineId: 'engine',
    cause,
    image,
  });
}

const volumeChanged = (volumeId) =>
  triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, {
    volumeId,
    FrameOfReferenceUID: FRAME,
  });

beforeEach(() => {
  quality = LOSSY;
  jest
    .spyOn(cache, 'getImage')
    .mockImplementation((imageId) => imageOf(quality, imageId));
});
afterEach(() => {
  jest.restoreAllMocks();
  removeAllAnnotations();
  segmentation.removeAllSegmentations();
  cache.purgeCache();
});

describe('an image that gets better', () => {
  it('makes a result outdated that a tool measured on the stage before', () => {
    const roi = addRoi('roi');
    const probe = addRoi('probe', {}, 'Probe');
    const elsewhere = addRoi('elsewhere');

    measure(roi, ON_IMAGE);
    measure(probe, ON_IMAGE, { value: 7 });
    measure(elsewhere, 'imageId:outdated:other');
    show('betterStage', imageOf(FULL_RESOLUTION));

    expect(roi.invalidated).toBe(true);
    expect(probe.invalidated).toBe(true);
    expect(elsewhere.invalidated).toBe(false);
  });

  it('also when it got better while the viewport showed another image', () => {
    const roi = addRoi('roi');

    measure(roi, ON_IMAGE);
    show('navigation', imageOf(FULL_RESOLUTION, 'outdated:other'));
    expect(roi.invalidated).toBe(false);
    show('navigation', imageOf(FULL_RESOLUTION));
    expect(roi.invalidated).toBe(true);
  });

  it.each([
    ['the same quality', LOSSY, LOSSY],
    ['a worse quality', LOSSY, SUBRESOLUTION],
    ['full quality both times', FULL_RESOLUTION, FULL_RESOLUTION],
    ['a loader that states no quality', undefined, undefined],
  ])('keeps the result for %s', (_name, before, after) => {
    const roi = addRoi('roi');

    quality = before;
    measure(roi, ON_IMAGE);
    show('navigation', imageOf(after));

    expect(roi.invalidated).toBe(false);
  });

  it('keeps what a report says', () => {
    const roi = addRoi('roi', { [ON_IMAGE]: { ...REPORTED } });

    show('mount', imageOf(LOSSY));
    show('betterStage', imageOf(FULL_RESOLUTION));

    expect(roi.invalidated).toBe(false);
    expect(roi.data.cachedStats[ON_IMAGE]).toEqual(REPORTED);
  });

  it('measures a restored copy of an ROI again that a tool had measured', () => {
    measure(addRoi('roi'), ON_IMAGE);

    const saved = save();

    removeAllAnnotations();
    restore(saved);
    show('betterStage', imageOf(FULL_RESOLUTION));

    expect(getAnnotation('roi').invalidated).toBe(true);
  });

  it('leaves the slice of a volume to the volume', () => {
    const roi = addRoi('roi');

    measure(roi, ON_IMAGE);
    show('navigation', undefined);

    expect(roi.invalidated).toBe(false);
  });
});

describe('a volume that changes', () => {
  /** A volume of one voxel, whose voxels are labels of a segmentation or not. */
  function createVolume(volumeId, isTagged = false) {
    const volume = volumeLoader.createLocalVolume(volumeId, {
      dimensions: [1, 1, 1],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      scalarData: new Uint8Array(1),
      metadata: { FrameOfReferenceUID: FRAME },
    });

    if (isTagged) {
      volume.reductionStatistic = VoxelStatistics.ForegroundMajority;
    }
  }

  it('makes the results outdated that a tool measured, not those of a report', () => {
    const measured = addRoi('measured');
    const reported = addRoi('reported', { [ON_IMAGE]: { ...REPORTED } });
    const unmeasured = addRoi('unmeasured');

    measure(measured, onVolume('ct'));
    createVolume('ct');
    volumeChanged('ct');

    expect(measured.invalidated).toBe(true);
    expect(unmeasured.invalidated).toBe(true);
    expect(reported.invalidated).toBe(false);
  });

  it.each([
    ['a volume that the library draws as a mask', true],
    ['the volume of a registered segmentation', false],
  ])('says nothing about measurements when it is %s', (_name, isTagged) => {
    const measured = addRoi('measured');
    const reported = addRoi('reported', { [ON_IMAGE]: { ...REPORTED } });

    measure(measured, onVolume('ct'));
    createVolume('mask', isTagged);
    if (!isTagged) {
      segmentation.addSegmentations([
        {
          segmentationId: 'seg',
          segments: { 1: {} },
          representation: { type: 'Labelmap', data: { volumeId: 'mask' } },
        },
      ]);
    }
    volumeChanged('mask');

    expect(measured.invalidated).toBe(false);
    expect(reported.invalidated).toBe(false);
  });

  it('counts for a tool that is set up to measure the mask', () => {
    const roi = addRoi('roi');

    measure(roi, onVolume('mask'));
    createVolume('mask', true);
    volumeChanged('mask');

    expect(roi.invalidated).toBe(true);
  });
});
