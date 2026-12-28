import {
  metaData,
  registerDefaultProviders,
  registerDisplaySetMetadata,
} from '@cornerstonejs/metadata';
import {
  cache,
  eventTarget,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';
import { getToolCandidates } from '../src/stateManagement/annotation/toolAnnotations';
import { Events } from '../src/enums';
import CircleROITool from '../src/tools/annotation/CircleROITool';
import RectangleROITool from '../src/tools/annotation/RectangleROITool';
import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';
import SplineROITool from '../src/tools/annotation/SplineROITool';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';
import LengthTool from '../src/tools/annotation/LengthTool';
import HeightTool from '../src/tools/annotation/HeightTool';
import AngleTool from '../src/tools/annotation/AngleTool';
import BidirectionalTool from '../src/tools/annotation/BidirectionalTool';
import AnnotationTool from '../src/tools/base/AnnotationTool';
import BaseTool from '../src/tools/base/BaseTool';
import measurementTargetFilters from '../src/tools/base/measurementTargetFilters';
import {
  addAnnotation,
  removeAllAnnotations,
} from '../src/stateManagement/annotation/annotationState';
import {
  isOutdated,
  markMeasured,
  startStatsPass,
} from '../src/stateManagement/annotation/resultFreshness';

// Lets renderAnnotation run its stats gate without a rendering engine, and
// stop before the SVG drawing.
jest.mock('../src/stateManagement/annotation/toolAnnotations', () => ({
  ...jest.requireActual('../src/stateManagement/annotation/toolAnnotations'),
  getToolCandidates: jest.fn(),
}));
jest.mock('../src/drawingSvg', () => ({
  ...jest.requireActual('../src/drawingSvg'),
  drawHandles: jest.fn(),
  drawEllipseByCoordinates: jest.fn(),
  drawCircle: jest.fn(),
}));

class TestBaseTool extends BaseTool {
  static getViewportDisplaySetsForTest(viewport) {
    return super.getViewportDisplaySets(viewport);
  }

  static findCachedStatsTargetIdForTest(data, referencedId) {
    return super.findCachedStatsTargetId(data, referencedId);
  }
}

class TestAnnotationTool extends AnnotationTool {
  static toolName = 'TestAnnotation';
}

function createImage(dimensions) {
  return {
    dimensions,
    imageData: {
      worldToIndex: (point) => [...point],
    },
    metadata: {
      Modality: 'CT',
    },
    spacing: [1, 1, 1],
  };
}

function createViewport() {
  return {
    getViewReference: () => ({ viewUp: [0, 1, 0], viewPlaneNormal: [0, 0, 1] }),
    canvasToWorld: ([x, y]) => [x, y, 0],
    element: document.createElement('div'),
    worldToCanvas: ([x, y]) => [x, y],
  };
}

/**
 * A fusion viewport displaying a CT volume first and a PT volume second, as
 * the StartEndThreshold tools see it: the CT is the viewport default, so
 * measuring the PT requires a configured target filter.
 */
function createFusionViewport() {
  return {
    element: document.createElement('div'),
    getActors: () => [
      { referencedId: 'ct-volume' },
      { referencedId: 'pt-volume' },
    ],
    getViewReferenceId: ({ volumeId } = {}) =>
      `volumeId:${volumeId ?? 'ct-volume'}?sliceIndex=0&viewPlaneNormal=0,0,1`,
  };
}

function mockFusionVolumes() {
  const volumes = {
    'ct-volume': { metadata: { Modality: 'CT' } },
    'pt-volume': { metadata: { Modality: 'PT' } },
  };
  jest.spyOn(cache, 'getVolume').mockImplementation((id) => volumes[id]);
  return volumes;
}

function createStatsCalculator() {
  return {
    getStatistics: jest.fn(() => ({
      array: [],
    })),
    statsCallback: jest.fn(),
  };
}

function completeStats() {
  return {
    area: 12.5,
    areaUnit: 'mm²',
    mean: 40,
    max: 90,
    stdDev: 5,
    statsArray: [],
  };
}

/** Runs fn and returns the change types of the annotation modified events. */
function collectModifiedEvents(fn) {
  const changeTypes = [];
  const onModified = (evt) => changeTypes.push(evt.detail.changeType);
  eventTarget.addEventListener(Events.ANNOTATION_MODIFIED, onModified);
  try {
    fn();
  } finally {
    eventTarget.removeEventListener(Events.ANNOTATION_MODIFIED, onModified);
  }
  return changeTypes;
}

/**
 * Runs the stats gate of CircleROITool.renderAnnotation for one annotation on
 * the image 'imageId:ct'.  The ROI is outside the image, so the tool
 * computes only the geometry.
 */
function renderCircleROI(tool, annotation) {
  const viewport = { ...createViewport(), getRenderingEngine: () => ({}) };
  getToolCandidates.mockReturnValue([annotation]);
  tool.filterInteractableAnnotationsForElement = (_element, list) => list;
  tool.getAnnotationStyle = () => ({});
  tool.renderLinkedTextBoxAnnotation = jest.fn();
  tool.getMeasurementTargets = () => ['imageId:ct'];
  tool.getTargetImageData = () => createImage([3, 3, 1]);
  return collectModifiedEvents(() => tool.renderAnnotation({ viewport }, {}));
}

describe('measurement target regressions', () => {
  beforeAll(() => {
    registerDefaultProviders();
  });

  afterEach(() => {
    metaData.clear('displaySetModule');
    displaySetRegistry.clear();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('resolves typed display-set metadata through registered image ids', () => {
    const instance = {
      imageId: 'frame:ct',
      Modality: 'CT',
    };
    const displaySet = {
      displaySetId: 'typed-display-set',
      imageIds: ['frame:ct'],
      instances: [instance],
      isClip: true,
      isDisplayable: true,
      splitNumber: 2,
      underlyingImageIds: ['series:ct'],
    };

    registerDisplaySetMetadata(['series:ct'], displaySet);
    displaySetRegistry.add('generic-display-set', {
      imageIds: ['series:ct'],
      volumeId: 'volume:ct',
    });

    const resolved = TestBaseTool.getViewportDisplaySetsForTest({
      getDisplaySets: () => [{ displaySetId: 'generic-display-set' }],
    });

    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toEqual(
      expect.objectContaining({
        displaySet,
        displaySetUID: 'typed-display-set',
        imageIds: ['frame:ct'],
        instance,
        modality: 'CT',
        volumeId: 'volume:ct',
      })
    );
  });

  describe('display sets that share images', () => {
    const images = ['f:0', 'f:1', 'f:2', 'f:3'];
    const typed = (displaySetId, imageIds, Modality = 'CT') =>
      registerDisplaySetMetadata(imageIds, {
        displaySetId,
        imageIds,
        underlyingImageIds: imageIds,
        instances: imageIds.map(() => ({ Modality })),
        isDisplayable: true,
      });
    /** A pane that draws the images of the first display set, the source. */
    const stackPane = (...ids) => ({
      getDisplaySets: () =>
        ids.map((displaySetId, i) => ({
          displaySetId,
          options: { role: i ? 'overlay' : 'source' },
        })),
      getViewReferenceId: () => 'imageId:f:0',
    });
    const targetsOf = (viewport, id) => {
      const tool = new TestBaseTool();

      Object.assign(tool.configuration, {
        targetsFilter: measurementTargetFilters.allPixelData,
        targetPredicate: id && measurementTargetFilters.forId(id),
      });

      return tool.getMeasurementTargets(viewport);
    };
    const shown = (viewport) =>
      TestBaseTool.getViewportDisplaySetsForTest(viewport)[0];

    it.each([
      ['A, then B with some of its images', ['A', 'B']],
      ['B with some of its images, then A', ['B', 'A']],
    ])('measures the one on the pane: %s', (_name, order) => {
      order.forEach((id) =>
        typed(id, id === 'A' ? images : images.slice(0, 2))
      );

      expect(shown(stackPane('A'))).toMatchObject({
        displaySetUID: 'A',
        imageIds: images,
      });
      expect(shown(stackPane('B')).imageIds).toHaveLength(2);
      expect(targetsOf(stackPane('A'), 'A')).toEqual(['imageId:f:0']);
      expect(targetsOf(stackPane('A'), 'B')).toEqual([]);
      expect(targetsOf(stackPane('B'), 'B')).toEqual(['imageId:f:0']);
    });

    it('tells two display sets of the same images apart', () => {
      typed('A', images);
      typed('twin', images);

      for (const id of ['A', 'twin']) {
        expect(shown(stackPane(id)).displaySetUID).toBe(id);
        expect(targetsOf(stackPane(id), id)).toEqual(['imageId:f:0']);
      }
      expect(targetsOf(stackPane('A'), 'twin')).toEqual([]);
    });

    it('keeps the values beside a key object note over the same images', () => {
      typed('A', images);
      typed('KO', images.slice(0, 2), 'KO');

      expect(targetsOf(stackPane('A'))).toEqual(['imageId:f:0']);
      expect(targetsOf(stackPane('KO'))).toEqual([]);
    });

    it('finds a plain registration by its own id and by the display set of all its images', () => {
      typed('longer', [...images, 'f:4']);
      typed('A', images);
      typed('B', images.slice(0, 2));
      displaySetRegistry.add('mpr', { imageIds: images });

      expect(shown(stackPane('mpr'))).toMatchObject({
        displaySetId: 'mpr',
        displaySetUID: 'A',
        imageIds: images,
      });
      expect(targetsOf(stackPane('mpr'), 'mpr')).toEqual(['imageId:f:0']);
      expect(targetsOf(stackPane('mpr'), 'A')).toEqual(['imageId:f:0']);
      expect(targetsOf(stackPane('mpr'), 'B')).toEqual([]);
    });

    it('takes no display set that lacks an image of the registration', () => {
      typed('B', images.slice(0, 2));
      displaySetRegistry.add('mpr', { imageIds: images });

      expect(shown(stackPane('mpr'))).toMatchObject({
        displaySetUID: 'mpr',
        imageIds: images,
      });
    });

    it('takes the source of a pane, wherever it is in the list', () => {
      typed('A', images);
      typed('PET', ['p:0'], 'PT');

      const { getDisplaySets, ...rest } = stackPane('A', 'PET');
      const viewport = {
        ...rest,
        getDisplaySets: () => [...getDisplaySets()].reverse(),
      };

      expect(targetsOf(viewport, 'A')).toEqual(['imageId:f:0']);
      expect(targetsOf(viewport, 'PET')).toEqual([]);
    });
  });

  describe('volumes without a registered volume id', () => {
    const reference = (volumeId) =>
      `volumeId:${volumeId}?sliceIndex=0&viewPlaneNormal=0,0,1`;
    const tool = new TestBaseTool();
    const candidatesOf = (viewport) =>
      tool
        .getMeasurementTargetCandidates({
          getViewReferenceId: ({ volumeId }) => reference(volumeId),
          getDisplaySets: () => [
            { displaySetId: 'before' },
            { displaySetId: 'after' },
          ],
          ...viewport,
        })
        .map(({ displaySetId, displaySetUID, targetId }) => [
          displaySetId,
          displaySetUID,
          targetId,
        ]);

    beforeEach(() => {
      jest
        .spyOn(cache, 'getVolume')
        .mockReturnValue({ metadata: { Modality: 'CT' } });
      displaySetRegistry.add('before', { imageIds: ['b:0'] });
      displaySetRegistry.add('after', { imageIds: ['a:0'] });
    });

    const expected = [
      ['before', 'before', reference('loader:1')],
      ['after', 'after', reference('loader:2')],
    ];

    it('match by the display set that the actor names', () => {
      expect(
        candidatesOf({
          getActors: () => [
            { referencedId: 'loader:1', displaySetId: 'before' },
            { referencedId: 'loader:2', displaySetId: 'after' },
          ],
        })
      ).toEqual(expected);
    });

    it('match by the display set that the viewport finds for the volume', () => {
      expect(
        candidatesOf({
          getActors: () => [
            { referencedId: 'loader:1' },
            { referencedId: 'loader:2' },
          ],
          getDisplaySetIdForVolumeId: (id) =>
            id === 'loader:1' ? 'before' : 'after',
        })
      ).toEqual(expected);
    });

    it('match by the registered volume id on a viewport that cannot tell', () => {
      displaySetRegistry.add('after', {
        imageIds: ['a:0'],
        volumeId: 'loader:2',
      });

      expect(
        candidatesOf({ getActors: () => [{ referencedId: 'loader:2' }] })
      ).toEqual([expected[1]]);
    });

    it('leave a mask without a display set', () => {
      expect(
        candidatesOf({
          getActors: () => [
            { referencedId: 'mask', displaySetId: 'seg-overlay' },
          ],
        })
      ).toEqual([[undefined, undefined, reference('mask')]]);
    });
  });

  it('matches cached-stat volume ids exactly when ids have query variants', () => {
    const variantTarget =
      'volumeId:foo?variant=1&sliceIndex=3&viewPlaneNormal=0,0,1';
    const baseTarget = 'volumeId:foo?sliceIndex=3&viewPlaneNormal=0,0,1';
    const data = {
      cachedStats: {
        [variantTarget]: {},
        [baseTarget]: {},
      },
    };

    expect(TestBaseTool.findCachedStatsTargetIdForTest(data, 'foo')).toBe(
      baseTarget
    );
    expect(
      TestBaseTool.findCachedStatsTargetIdForTest(data, 'foo?variant=1')
    ).toBe(variantTarget);
  });

  it('initializes cached stats before seeding measurement targets', () => {
    const tool = new TestBaseTool();
    const data = {};

    expect(tool.ensureCachedStatsTargets(data, ['volumeId:ct'])).toBe(true);
    expect(data.cachedStats).toEqual({ 'volumeId:ct': {} });
  });

  it('recomputes an SR ROI only when its stored stats are incomplete', () => {
    const tool = new TestBaseTool();
    const complete = {
      area: 12,
      areaUnit: 'mm²',
      mean: 40,
      max: 90,
      stdDev: 5,
    };

    expect(tool.statsNeedUpdate(undefined)).toBe(true);
    expect(tool.statsNeedUpdate(complete)).toBe(false);
    // An SR written before the intensity statistics were stored.
    expect(tool.statsNeedUpdate({ area: 12, areaUnit: 'mm²' })).toBe(true);
    expect(tool.statsNeedUpdate({ ...complete, stdDev: undefined })).toBe(true);
    expect(tool.statsNeedUpdate({ ...complete, areaUnit: undefined })).toBe(
      true
    );
    // A computed entry without a mean (eg outside the image) is not redone.
    expect(
      tool.statsNeedUpdate({ area: 12, areaUnit: 'mm²', statsArray: [] })
    ).toBe(false);
  });

  it.each([false, true])(
    'renders an incomplete SR Circle ROI with computed stats only (invalidated: %s)',
    (invalidated) => {
      const tool = new CircleROITool();
      // An SR written before the intensity statistics were stored.
      const annotation = {
        annotationUID: 'sr-circle',
        data: {
          cachedStats: {
            'imageId:ct': {
              area: 12,
              areaUnit: 'mm²',
              radius: 2,
              modalityUnit: '',
            },
          },
          handles: {
            points: [
              [5, 5, 0],
              [6, 5, 0],
            ],
          },
        },
        invalidated,
        metadata: {},
      };

      const changeTypes = renderCircleROI(tool, annotation);

      const stats = annotation.data.cachedStats['imageId:ct'];
      expect(stats.area).toBeCloseTo(Math.PI);
      expect(stats.radius).toBe(1);
      expect(stats.statsArray).toBeDefined();
      expect(changeTypes).toEqual(['StatsUpdated']);
    }
  );

  it('renders a complete SR Circle ROI with the stored stats', () => {
    const tool = new CircleROITool();
    const entry = {
      area: 12,
      areaUnit: 'mm²',
      radius: 2,
      mean: 40,
      max: 90,
      stdDev: 5,
    };
    const annotation = {
      annotationUID: 'sr-circle',
      data: {
        cachedStats: { 'imageId:ct': entry },
        handles: {
          points: [
            [5, 5, 0],
            [6, 5, 0],
          ],
        },
      },
      metadata: {},
    };

    const changeTypes = renderCircleROI(tool, annotation);

    expect(annotation.data.cachedStats['imageId:ct']).toBe(entry);
    expect(entry.area).toBe(12);
    expect(changeTypes).toEqual([]);
  });

  it('computes a closed SR freehand ROI without intensity stats', () => {
    const tool = new PlanarFreehandROITool();
    const annotation = {
      annotationUID: 'sr-freehand',
      data: {
        contour: { closed: true },
        cachedStats: {
          'imageId:ct': { area: 12, areaUnit: 'mm²', unit: 'mm' },
        },
      },
    };
    const computed = { ...completeStats(), unit: 'mm' };
    tool._calculateCachedStats = jest.fn((ann) => {
      ann.data.cachedStats['imageId:ct'] = computed;
    });

    const changeTypes = collectModifiedEvents(() =>
      tool._calculateStatsIfActive(annotation, 'imageId:ct', createViewport())
    );

    expect(tool._calculateCachedStats).toHaveBeenCalledTimes(1);
    expect(annotation.data.cachedStats['imageId:ct']).toBe(computed);
    expect(changeTypes).toEqual(['StatsUpdated']);

    // Complete now: the next render does not recompute.
    tool._calculateStatsIfActive(annotation, 'imageId:ct', createViewport());
    expect(tool._calculateCachedStats).toHaveBeenCalledTimes(1);
  });

  it('computes an SR spline ROI without an area', () => {
    const tool = new SplineROITool();
    const annotation = {
      annotationUID: 'sr-spline',
      data: { cachedStats: { 'imageId:ct': { areaUnit: 'mm²' } } },
    };
    const computed = { Modality: 'CT', area: 12.5, areaUnit: 'mm²' };
    tool._calculateCachedStats = jest.fn((ann) => {
      ann.data.cachedStats['imageId:ct'] = computed;
    });

    const changeTypes = collectModifiedEvents(() =>
      tool.updateCachedStats(annotation, 'imageId:ct', {
        viewport: createViewport(),
      })
    );

    expect(tool._calculateCachedStats).toHaveBeenCalledTimes(1);
    expect(annotation.data.cachedStats['imageId:ct']).toBe(computed);
    expect(changeTypes).toEqual(['StatsUpdated']);

    // Complete now: the next render does not recompute.
    tool.updateCachedStats(annotation, 'imageId:ct', {
      viewport: createViewport(),
    });
    expect(tool._calculateCachedStats).toHaveBeenCalledTimes(1);
  });

  it('keeps referenced images while making created annotations FOR-wide', () => {
    const viewport = {
      getViewReference: jest.fn((specifier) =>
        specifier?.forFrameOfReference
          ? { FrameOfReferenceUID: 'for-1' }
          : {
              FrameOfReferenceUID: 'for-1',
              referencedImageId: 'image:closest',
              volumeId: 'volume:ct',
            }
      ),
    };

    const annotation = TestAnnotationTool.createAnnotationForViewport(viewport);

    expect(annotation.metadata).toEqual(
      expect.objectContaining({
        FrameOfReferenceUID: 'for-1',
        referencedImageId: 'image:closest',
      })
    );
    expect(annotation.metadata.volumeId).toBeUndefined();
  });

  it('uses cached volume SUV scaling for Planar viewport targets', () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      scaling: { PT: { suvbw: 1 } },
    });

    expect(
      TestAnnotationTool.isSuvScaled(
        {},
        'volumeId:pt-volume?sliceIndex=3&viewPlaneNormal=0,0,1',
        'image:ct'
      )
    ).toBe(true);
    expect(cache.getVolume).toHaveBeenCalledWith('pt-volume');
  });

  it('aggregates Circle ROI outside-image state across every target', () => {
    const tool = new CircleROITool();
    const images = {
      outside: createImage([3, 3, 1]),
      inside: createImage([10, 10, 1]),
    };
    const annotation = {
      data: {
        cachedStats: {
          outside: {},
          inside: {},
        },
        handles: {
          points: [
            [5, 5, 0],
            [6, 5, 0],
          ],
        },
      },
      invalidated: false,
      metadata: {},
    };

    tool.configuration.statsCalculator = createStatsCalculator();
    tool.getTargetImageData = (targetId) => images[targetId];
    tool._calculateCachedStats(annotation, createViewport());

    expect(tool.isHandleOutsideImage).toBe(true);
  });

  it('aggregates Rectangle ROI outside-image state across every target', () => {
    const tool = new RectangleROITool();
    const images = {
      outside: createImage([3, 3, 1]),
      inside: createImage([10, 10, 1]),
    };
    const annotation = {
      data: {
        cachedStats: {
          outside: {},
          inside: {},
        },
        handles: {
          points: [
            [4, 4, 0],
            [6, 4, 0],
            [4, 6, 0],
            [6, 6, 0],
          ],
        },
      },
      invalidated: false,
      metadata: {},
    };

    tool.configuration.statsCalculator = createStatsCalculator();
    tool.getTargetImageData = (targetId) => images[targetId];
    tool._calculateCachedStats(annotation, [0, 0, 1], [0, 1, 0], {
      viewport: createViewport(),
    });

    expect(tool.isHandleOutsideImage).toBe(true);
  });

  describe.each([
    ['Rectangle', RectangleROIStartEndThresholdTool],
    ['Circle', CircleROIStartEndThresholdTool],
  ])('%s ROI start/end threshold target selection', (_name, ToolClass) => {
    it('measures the viewport default volume when no filter is configured', () => {
      const volumes = mockFusionVolumes();
      const tool = new ToolClass();

      expect(tool.getTargetVolume(createFusionViewport())).toEqual({
        targetId: 'volumeId:ct-volume?sliceIndex=0&viewPlaneNormal=0,0,1',
        imageVolume: volumes['ct-volume'],
      });
    });

    it('measures the PT volume of a fusion viewport when filtered by modality', () => {
      const volumes = mockFusionVolumes();
      const tool = new ToolClass();
      tool.configuration.targetsFilter =
        measurementTargetFilters.firstPixelData;
      tool.configuration.targetPredicate =
        measurementTargetFilters.forModality('PT');

      expect(tool.getTargetVolume(createFusionViewport())).toEqual({
        targetId: 'volumeId:pt-volume?sliceIndex=0&viewPlaneNormal=0,0,1',
        imageVolume: volumes['pt-volume'],
      });
    });

    it('resolves no target when the filter selects nothing on the viewport', () => {
      mockFusionVolumes();
      const tool = new ToolClass();
      tool.configuration.targetsFilter =
        measurementTargetFilters.firstPixelData;
      tool.configuration.targetPredicate =
        measurementTargetFilters.forModality('MG');

      expect(tool.getTargetVolume(createFusionViewport())).toBeNull();
    });
  });
});

describe('a Length on a target that cannot be measured again', () => {
  const image = {
    hasPixelSpacing: true,
    spacing: [1, 1, 1],
    dimensions: [100, 100, 1],
    imageData: { worldToIndex: (point) => [...point] },
  };
  const triangle = (scale) => [
    [0, 0, 0],
    [3 * scale, 4 * scale, 0],
  ];

  /** Runs one calculation pass with images for the given targets only. */
  function measure(tool, line, available) {
    tool.getTargetImageData = (targetId) =>
      available.includes(targetId) ? image : undefined;
    tool._calculateCachedStats(line, undefined, {
      viewport: { element: document.createElement('div') },
    });
  }

  function addLength(annotationUID, cachedStats, extra = {}) {
    const line = {
      annotationUID,
      metadata: { toolName: 'Length', FrameOfReferenceUID: 'frame' },
      data: { handles: { points: triangle(1) }, cachedStats },
      ...extra,
    };
    addAnnotation(line);
    return line;
  }

  afterEach(() => removeAllAnnotations());

  it('drops the result of older handles instead of keeping it', () => {
    const tool = new LengthTool();
    const line = addLength('stale-length', {
      'imageId:a': { length: null, unit: null },
      'imageId:b': { length: null, unit: null },
    });
    measure(tool, line, ['imageId:a', 'imageId:b']);
    expect(line.data.cachedStats['imageId:b'].length).toBe(5);

    // The endpoints change while target B is not on display.
    line.data.handles.points = triangle(2);
    line.invalidated = true;
    measure(tool, line, ['imageId:a']);

    expect(line.data.cachedStats['imageId:a'].length).toBe(10);
    expect(Object.keys(line.data.cachedStats)).toEqual(['imageId:a']);
    expect(line.invalidated).toBe(false);

    // A pass that cannot see B again does not bring the old value back.
    measure(tool, line, ['imageId:a']);
    expect(Object.keys(line.data.cachedStats)).toEqual(['imageId:a']);
  });

  it('keeps an imported result while its handles are unchanged', () => {
    const tool = new LengthTool();
    // The report importer marks the annotation for recalculation.
    const line = addLength(
      'reported-length',
      { 'imageId:report': { length: 5, unit: 'mm' } },
      { invalidated: true }
    );
    // A pane that shows another image seeds and measures its own target.
    line.data.cachedStats['volumeId:ct'] = { length: null, unit: null };
    measure(tool, line, ['volumeId:ct']);

    expect(line.data.cachedStats['imageId:report']).toEqual({
      length: 5,
      unit: 'mm',
    });
    expect(line.data.cachedStats['volumeId:ct'].length).toBe(5);

    line.data.handles.points = triangle(2);
    line.invalidated = true;
    measure(tool, line, ['volumeId:ct']);

    expect(line.data.cachedStats).not.toHaveProperty(['imageId:report']);
    expect(line.data.cachedStats['volumeId:ct'].length).toBe(10);
  });

  it('keeps a result of the same handles after a change of the label', () => {
    const tool = new LengthTool();
    const line = addLength('labelled-length', {
      'imageId:a': { length: null, unit: null },
      'imageId:b': { length: null, unit: null },
    });
    measure(tool, line, ['imageId:a', 'imageId:b']);
    const kept = line.data.cachedStats['imageId:b'];

    line.data.label = 'Lesion 1';
    line.invalidated = true;
    measure(tool, line, ['imageId:a']);

    expect(line.data.cachedStats['imageId:b']).toBe(kept);
  });

  it.each([
    ['Height', HeightTool, 'height', 2],
    ['Angle', AngleTool, 'angle', 3],
    ['Bidirectional', BidirectionalTool, 'length', 4],
  ])(
    'drops an outdated %s result on a target that is not available',
    (_name, ToolClass, field, count) => {
      const tool = new ToolClass();
      const points = () =>
        Array.from({ length: count }, (_, i) => [i * 3, (i % 2) * 4, 0]);
      const record = {
        annotationUID: 'outdated-' + field + count,
        metadata: {
          toolName: ToolClass.toolName,
          FrameOfReferenceUID: 'f',
          viewPlaneNormal: [0, 0, 1],
        },
        data: {
          handles: { points: points() },
          cachedStats: { 'imageId:a': {}, 'imageId:b': {} },
        },
      };
      addAnnotation(record);
      measure(tool, record, ['imageId:a', 'imageId:b']);
      expect(record.data.cachedStats['imageId:b'][field]).toEqual(
        expect.any(Number)
      );

      record.data.handles.points[0] = [1, 1, 0];
      record.invalidated = true;
      measure(tool, record, ['imageId:a']);

      expect(Object.keys(record.data.cachedStats)).toEqual(['imageId:a']);
    }
  );
});

describe('the pass that recalculates stored results', () => {
  const record = (cachedStats) => ({
    data: { handles: { points: [[0, 0, 0]] }, cachedStats },
  });

  it('marks what it writes as measured with the current handles', () => {
    const annotation = record({ 'imageId:a': {} });
    const finish = startStatsPass(annotation);
    const written = { value: 1 };
    annotation.data.cachedStats['imageId:a'] = written;
    finish();

    expect(isOutdated(annotation, written)).toBe(false);
    annotation.data.handles.points = [[1, 0, 0]];
    expect(isOutdated(annotation, written)).toBe(true);
  });

  it('removes only an untouched target result of other handles', () => {
    const annotation = record({});
    const outdated = { value: 1 };
    const unknown = { value: 2 };
    const toolData = { value: 3 };
    markMeasured(annotation, outdated);
    Object.assign(annotation.data.cachedStats, {
      'volumeId:a?sliceIndex=1&viewPlaneNormal=0,0,1': outdated,
      'imageId:b': unknown,
      statistics: toolData,
    });
    markMeasured(annotation, toolData);
    annotation.data.handles.points = [[2, 0, 0]];

    const finish = startStatsPass(annotation);
    finish();

    expect(annotation.data.cachedStats).toEqual({
      'imageId:b': unknown,
      statistics: toolData,
    });
    expect(isOutdated(annotation, unknown)).toBeUndefined();
  });

  it('records the handles a result arrives with', () => {
    const report = { length: 5, unit: 'mm' };
    const line = {
      annotationUID: 'arrives-with-result',
      metadata: { toolName: 'Length', FrameOfReferenceUID: 'frame' },
      data: {
        handles: { points: [[0, 0, 0]] },
        cachedStats: { 'imageId:report': report },
      },
    };
    addAnnotation(line);
    try {
      expect(isOutdated(line, report)).toBe(false);
      line.data.handles.points = [[0, 1, 0]];
      expect(isOutdated(line, report)).toBe(true);
    } finally {
      removeAllAnnotations();
    }
  });
});

describe('hydrate with a viewport id', () => {
  const log = utilities.logger.toolsLog.getLogger('tools.base.AnnotationTool');
  const points = [
    [0, 0, 0],
    [3, 4, 0],
  ];

  it('warns when no single enabled viewport has the id', () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    expect(LengthTool.hydrate('missing-viewport', points)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"missing-viewport"');

    // Both ID components name one viewport, so this form needs no warning.
    warn.mockClear();
    expect(
      LengthTool.hydrate(
        { viewportId: 'missing-viewport', renderingEngineId: 'engine' },
        points
      )
    ).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
