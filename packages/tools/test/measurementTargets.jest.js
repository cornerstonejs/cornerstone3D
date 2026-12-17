import {
  metaData,
  registerDefaultProviders,
  registerDisplaySetMetadata,
} from '@cornerstonejs/metadata';
import { cache, eventTarget, displaySetRegistry } from '@cornerstonejs/core';
import { getToolCandidates } from '../src/stateManagement/annotation/toolAnnotations';
import { Events } from '../src/enums';
import CircleROITool from '../src/tools/annotation/CircleROITool';
import RectangleROITool from '../src/tools/annotation/RectangleROITool';
import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';
import SplineROITool from '../src/tools/annotation/SplineROITool';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';
import AnnotationTool from '../src/tools/base/AnnotationTool';
import BaseTool from '../src/tools/base/BaseTool';
import measurementTargetFilters from '../src/tools/base/measurementTargetFilters';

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
