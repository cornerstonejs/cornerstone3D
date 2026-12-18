import { cache, eventTarget, utilities } from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  segmentation,
  AnnotationTool,
  Enums,
  LengthTool,
  ProbeTool,
  RectangleROITool,
  RectangleROIStartEndThresholdTool,
  ToolGroupManager,
  VideoRedactionTool,
  measurementTargetFilters,
} from '../src';
import { resetDisplay } from '../src/display';
import { state } from '../src/store/state';
import getStatistics from '../src/utilities/segmentation/getStatistics';

jest.mock('../src/utilities/segmentation/getStatistics', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const triangle = (scale = 1) => [
  [0, 0, 0],
  [3 * scale, 4 * scale, 0],
];

class DiameterTool extends AnnotationTool {
  static toolName = 'Diameter';
  static readMeasurement(stats) {
    return typeof stats.diameter === 'number'
      ? { diameter: stats.diameter, unit: stats.unit }
      : undefined;
  }
}
class NoteTool extends AnnotationTool {
  static toolName = 'Note';
}
// What addToolInstance registers for a tool instance with its own name.
class ReportLength extends LengthTool {}
ReportLength.toolName = 'ReportLength';

function addRecord(uid, toolName, cachedStats, extra = {}) {
  annotation.state.addAnnotation({
    annotationUID: uid,
    metadata: { toolName, FrameOfReferenceUID: 'frame', ...extra.metadata },
    data: {
      handles: { points: triangle() },
      cachedStats,
      ...extra.data,
    },
    ...extra.record,
  });
  return annotation.get(uid);
}

function volumeTarget(volumeId, slice = 3, group) {
  const suffix = group === undefined ? '' : `&dimensionGroupNumber=${group}`;
  return `volumeId:${volumeId}?sliceIndex=${slice}&viewPlaneNormal=0,0,1${suffix}`;
}

/** A planar viewport that shows the given volumes at one slice. */
function pane(id, volumes, { slice = 3, group } = {}) {
  return {
    id,
    type: 'planar',
    renderingEngineId: 'engine',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => 'frame',
    getViewReference: () => ({ FrameOfReferenceUID: 'frame' }),
    getActors: () => volumes.map((referencedId) => ({ referencedId })),
    getViewReferenceId: ({ volumeId = volumes[0] } = {}) =>
      volumeTarget(volumeId, slice, group),
  };
}

function mockVolumes() {
  const volumes = {
    ct: { volumeId: 'ct', metadata: { Modality: 'CT' } },
    pt: { volumeId: 'pt', metadata: { Modality: 'PT' } },
  };
  jest.spyOn(cache, 'getVolume').mockImplementation((id) => volumes[id]);
}

/** A tool group of the viewports with a configured Rectangle ROI. */
function toolGroupOf(viewports, configuration) {
  const group = ToolGroupManager.createToolGroup('measurements');
  group.addTool(RectangleROITool.toolName, configuration);
  for (const { id, renderingEngineId } of viewports) {
    group.viewportsInfo.push({ viewportId: id, renderingEngineId });
  }
  return group;
}

beforeAll(() => {
  for (const Tool of [
    LengthTool,
    ProbeTool,
    RectangleROITool,
    RectangleROIStartEndThresholdTool,
    DiameterTool,
    NoteTool,
  ]) {
    addTool(Tool);
  }
  state.tools.ReportLength = { toolClass: ReportLength };
});

afterEach(() => {
  ToolGroupManager.destroyToolGroup('measurements');
  resetDisplay();
  jest.restoreAllMocks();
  getStatistics.mockReset();
});

describe('identity and labels', () => {
  it('reads an annotation through the lifetime of its handle', () => {
    const line = addRecord('L1', 'Length', {}, { data: { label: '' } });
    expect(line).toMatchObject({
      annotationUID: 'L1',
      toolName: 'Length',
      label: '',
    });
    expect(addRecord('L2', 'Length', {}).label).toBeUndefined();

    annotation.state.updateAnnotationData(
      'L1',
      { label: 'Lesion 1' },
      { recordHistory: true }
    );
    expect(line.label).toBe('Lesion 1');
    expect(history.undo()).toBe(true);
    expect(line.label).toBe('');

    expect(() => {
      line.label = 'Changed';
    }).toThrow(TypeError);
    expect(() => {
      line.annotationUID = 'other';
    }).toThrow(TypeError);
    expect(annotation.state.getAnnotation('L1').data.label).toBe('');

    expect(
      annotation.state.removeAnnotation('L1', { recordHistory: true })
    ).toBe(true);
    expect(annotation.get('L1')).toBeUndefined();
    expect(line.annotationUID).toBe('L1');
    expect(line.toolName).toBeUndefined();
    expect(line.label).toBeUndefined();
    expect(line.getMeasurements()).toEqual([]);

    expect(history.undo()).toBe(true);
    expect(annotation.get('L1')).toBe(line);
    expect(line.toolName).toBe('Length');

    annotation.state.removeAnnotation('L1');
    const reused = addRecord('L1', 'Length', {}, { data: { label: 'New' } });
    expect(reused).not.toBe(line);
    expect(reused.label).toBe('New');
    expect(line.label).toBeUndefined();
  });

  it('reads a segmentation and its segments without selecting or creating anything', () => {
    segmentation.addSegmentations([
      {
        segmentationId: 'organs',
        label: 'Organs',
        activeSegmentIndex: 1,
        segments: {
          1: { label: 'Liver', segmentUID: 'liver-uid' },
          2: { label: '' },
        },
        source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
        representation: { type: 'Labelmap', data: { imageIds: [] } },
      },
    ]);
    const mask = segmentation.get('organs');
    const liver = mask.segment(1);
    expect(mask).toMatchObject({
      segmentationId: 'organs',
      label: 'Organs',
      activeSegmentIndex: 1,
    });
    expect(liver).toMatchObject({
      segmentationId: 'organs',
      segmentIndex: 1,
      segmentUID: 'liver-uid',
      label: 'Liver',
    });
    expect(mask.segment(2).label).toBe('');

    // A selected index can name a segment that the first stroke creates.
    segmentation.segmentIndex.setActiveSegmentIndex('organs', 5);
    const stored = JSON.stringify(segmentation.state.getSegmentation('organs'));
    const undoable = history.canUndo;
    expect(mask.activeSegmentIndex).toBe(5);
    expect(mask.segment(5)).toBeUndefined();
    expect(JSON.stringify(segmentation.state.getSegmentation('organs'))).toBe(
      stored
    );
    expect(history.canUndo).toBe(undoable);

    // A replaced snapshot is read through the same handle.
    segmentation.updateSegmentations([
      { segmentationId: 'organs', payload: { label: 'Abdomen' } },
    ]);
    expect(mask.label).toBe('Abdomen');
    segmentation.updateSegment(
      { segmentationId: 'organs', segmentIndex: 1 },
      { label: 'Hepar' },
      { recordHistory: true }
    );
    expect(liver.label).toBe('Hepar');
    expect(liver.segmentUID).toBe('liver-uid');
    expect(history.undo()).toBe(true);
    expect(liver.label).toBe('Liver');

    expect(() => {
      liver.segmentUID = 'other';
    }).toThrow(TypeError);
    expect(() => {
      mask.activeSegmentIndex = 2;
    }).toThrow(TypeError);

    expect(
      segmentation.removeSegment('organs', 1, { recordHistory: true })
    ).toBe(true);
    expect(liver).toMatchObject({ segmentationId: 'organs', segmentIndex: 1 });
    expect(liver.label).toBeUndefined();
    expect(liver.segmentUID).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(mask.segment(1)).toBe(liver);
    expect(liver.label).toBe('Liver');

    segmentation.removeSegment('organs', 1);
    segmentation.addSegment('organs', { segmentIndex: 1, label: 'New' });
    expect(liver.label).toBeUndefined();
    expect(mask.segment(1).label).toBe('New');

    segmentation.removeSegmentation('organs');
    expect(mask.segmentationId).toBe('organs');
    expect(mask.label).toBeUndefined();
    expect(mask.activeSegmentIndex).toBeUndefined();
  });

  it('keeps the existing locks', () => {
    const line = addRecord('L1', 'Length', {});
    expect(line.lock()).toBe(true);
    expect(line.isLocked).toBe(true);
    expect(line.unlock()).toBe(true);
    expect(line.isLocked).toBe(false);
  });
});

describe('getMeasurements', () => {
  it('gives an empty list, without an error, for a tool that keeps no measurements', () => {
    addTool(VideoRedactionTool);
    const box = addRecord('VR1', VideoRedactionTool.toolName, {
      'imageId:a': { area: 4, mean: 1, stdDev: 0 },
    });
    const viewport = {
      id: 'video-pane',
      renderingEngineId: 'engine',
      getViewReferenceId: () => 'imageId:a',
    };
    expect(box.getMeasurements()).toEqual([]);
    expect(box.getMeasurements({ viewport })).toEqual([]);
  });

  it('reads one Length, including a length of zero', () => {
    const line = addRecord('L1', 'Length', {
      'imageId:a': { length: 5, unit: 'mm', statsArray: [] },
    });
    const results = line.getMeasurements();
    expect(results).toEqual([
      { toolName: 'Length', targetId: 'imageId:a', length: 5, unit: 'mm' },
    ]);
    expect(Object.isFrozen(results)).toBe(true);
    expect(Object.isFrozen(results[0])).toBe(true);

    const zero = addRecord('L2', 'Length', {
      'imageId:a': { length: 0, unit: 'mm' },
    });
    expect(zero.getMeasurements()[0].length).toBe(0);
  });

  it('leaves out a pending result and an arbitrary cache key', () => {
    const line = addRecord('L1', 'Length', {
      'imageId:a': { length: null, unit: null },
      notATarget: { length: 5, unit: 'mm' },
    });
    expect(line.getMeasurements()).toEqual([]);
  });

  it('leaves out results of older handles and never calculates them', () => {
    const tool = new LengthTool();
    const line = addRecord('L1', 'Length', {
      'imageId:a': { length: null, unit: null },
      'imageId:b': { length: null, unit: null },
    });
    const record = annotation.state.getAnnotation('L1');
    const image = {
      hasPixelSpacing: true,
      spacing: [1, 1, 1],
      imageData: { worldToIndex: (point) => [...point] },
    };
    const measure = (available) => {
      tool.getTargetImageData = (id) =>
        available.includes(id) ? image : undefined;
      tool._calculateCachedStats(record, undefined, {
        viewport: { element: document.createElement('div') },
      });
    };
    measure(['imageId:a', 'imageId:b']);
    expect(line.getMeasurements().map((result) => result.length)).toEqual([
      5, 5,
    ]);

    annotation.state.updateAnnotationData('L1', {
      handles: { points: triangle(2) },
    });
    // Nothing was measured with these handles yet.
    expect(line.getMeasurements()).toEqual([]);

    measure(['imageId:a']);
    const calculate = jest.spyOn(tool, '_calculateCachedStats');
    expect(line.getMeasurements()).toEqual([
      { toolName: 'Length', targetId: 'imageId:a', length: 10, unit: 'mm' },
    ]);
    expect(calculate).not.toHaveBeenCalled();
  });

  it('keeps an imported report result until the handles change', () => {
    const line = addRecord(
      'SR',
      'Length',
      { 'imageId:report': { length: 5, unit: 'mm' } },
      { record: { invalidated: true } }
    );
    expect(line.getMeasurements()).toEqual([
      {
        toolName: 'Length',
        targetId: 'imageId:report',
        length: 5,
        unit: 'mm',
      },
    ]);
    const frame = addRecord(
      'SR3D',
      'Length',
      { 'frameOfReference:frame': { length: 7, unit: 'mm' } },
      { record: { invalidated: true } }
    );
    expect(frame.getMeasurements()[0].targetId).toBe('frameOfReference:frame');

    annotation.state.updateAnnotationData('SR', {
      handles: { points: triangle(2) },
    });
    expect(line.getMeasurements()).toEqual([]);
  });

  it('selects the targets of a viewport with the configured filters', () => {
    mockVolumes();
    const ct = pane('ct-pane', ['ct']);
    const pet = pane('pet-pane', ['pt']);
    const fusion = pane('fusion-pane', ['ct', 'pt']);
    const otherSlice = pane('ct-other-slice', ['ct'], { slice: 9 });
    const roi = addRecord('R1', 'RectangleROI', {
      [volumeTarget('ct')]: {
        area: 12,
        areaUnit: 'mm²',
        mean: 40,
        max: 90,
        modalityUnit: 'HU',
      },
      [volumeTarget('pt')]: {
        area: 12,
        areaUnit: 'mm²',
        mean: 2.5,
        max: 6,
        modalityUnit: 'SUV',
      },
    });

    const all = roi.getMeasurements();
    expect(all.map((result) => result.modalityUnit)).toEqual(['HU', 'SUV']);
    expect(all[0]).toEqual({
      toolName: 'RectangleROI',
      targetId: volumeTarget('ct'),
      area: 12,
      areaUnit: 'mm²',
      mean: 40,
      max: 90,
      modalityUnit: 'HU',
    });
    expect(roi.getMeasurements({ viewport: ct })).toEqual([all[0]]);
    expect(roi.getMeasurements({ viewport: pet })).toEqual([all[1]]);
    expect(roi.getMeasurements({ viewport: fusion })).toEqual(all);
    // Two views of the same volume share its result.
    expect(roi.getMeasurements({ viewport: otherSlice })).toEqual([all[0]]);

    // Hiding the drawing leaves the result available.
    roi.display.forViewport(ct).setVisible(false);
    expect(roi.getMeasurements({ viewport: ct })).toEqual([all[0]]);

    // The tool of the viewport's group applies its own filters.
    toolGroupOf([fusion], {
      targetsFilter: measurementTargetFilters.allPixelData,
      targetPredicate: measurementTargetFilters.forModality('PT'),
    });
    expect(roi.getMeasurements({ viewport: fusion })).toEqual([all[1]]);
    ToolGroupManager.destroyToolGroup('measurements');
    toolGroupOf([fusion], {
      targetsFilter: measurementTargetFilters.allPixelData,
      targetPredicate: measurementTargetFilters.forModality('MG'),
    });
    expect(roi.getMeasurements({ viewport: fusion })).toEqual([]);
  });

  it('selects the dimension group that each viewport shows', () => {
    const left = pane('left', ['dynamic'], { group: 10 });
    const right = pane('right', ['dynamic'], { group: 20 });
    const line = addRecord('L4D', 'Length', {
      [volumeTarget('dynamic', 3, 10)]: { length: 4, unit: 'mm' },
      [volumeTarget('dynamic', 3, 20)]: { length: 6, unit: 'mm' },
    });
    const stored = JSON.stringify(
      annotation.state.getAnnotation('L4D').data.cachedStats
    );
    expect(line.getMeasurements({ viewport: left })).toMatchObject([
      { length: 4 },
    ]);
    expect(line.getMeasurements({ viewport: right })).toMatchObject([
      { length: 6 },
    ]);
    expect(
      JSON.stringify(annotation.state.getAnnotation('L4D').data.cachedStats)
    ).toBe(stored);
  });

  it('copies the values so a consumer cannot change the stored data', () => {
    const probe = addRecord('P1', 'Probe', {
      'imageId:color': {
        index: [1, 2, 0],
        value: [10, 20, 30],
        modalityUnit: ['raw', 'raw', 'raw'],
        Modality: 'XC',
      },
    });
    const [result] = probe.getMeasurements();
    expect(result).toEqual({
      toolName: 'Probe',
      targetId: 'imageId:color',
      index: [1, 2, 0],
      value: [10, 20, 30],
      modalityUnit: ['raw', 'raw', 'raw'],
    });
    expect(() => {
      result.value[0] = 0;
    }).toThrow(TypeError);
    const stats =
      annotation.state.getAnnotation('P1').data.cachedStats['imageId:color'];
    expect(result.value).not.toBe(stats.value);
    expect(stats.value).toEqual([10, 20, 30]);
  });

  it('reads the volume-wide statistics of a start and end threshold region', () => {
    const range = addRecord(
      'RANGE',
      'RectangleROIStartEndThreshold',
      {
        pointsInVolume: [],
        projectionPoints: [triangle()],
        statistics: {
          Modality: 'PT',
          area: 25,
          areaUnit: 'mm²',
          mean: 3,
          max: 7,
          stdDev: 1,
          modalityUnit: 'SUV',
          statsArray: [],
        },
      },
      { metadata: { volumeId: 'pt' } }
    );
    expect(range.getMeasurements()).toEqual([
      {
        toolName: 'RectangleROIStartEndThreshold',
        targetId: 'volumeId:pt',
        area: 25,
        areaUnit: 'mm²',
        mean: 3,
        max: 7,
        stdDev: 1,
        modalityUnit: 'SUV',
      },
    ]);
  });

  it('reads custom tools by their own reader, and an instance as its parent', () => {
    const custom = addRecord('D1', 'Diameter', {
      'imageId:a': { diameter: 3, unit: 'mm' },
    });
    expect(custom.getMeasurements()).toEqual([
      { toolName: 'Diameter', targetId: 'imageId:a', diameter: 3, unit: 'mm' },
    ]);
    // Nothing recorded the handles of a result written after the import.
    const record = annotation.state.getAnnotation('D1');
    record.data.cachedStats['imageId:b'] = { diameter: 4, unit: 'mm' };
    record.invalidated = true;
    expect(custom.getMeasurements()).toHaveLength(1);
    record.invalidated = false;
    expect(custom.getMeasurements()).toHaveLength(2);
    // Without the tool in its tool group, a viewport uses the tool's defaults.
    const viewport = {
      id: 'image-pane',
      renderingEngineId: 'engine',
      getViewReferenceId: () => 'imageId:a',
    };
    expect(custom.getMeasurements({ viewport })).toEqual([
      { toolName: 'Diameter', targetId: 'imageId:a', diameter: 3, unit: 'mm' },
    ]);

    const note = addRecord('N1', 'Note', {
      'imageId:a': { length: 5, unit: 'mm' },
    });
    expect(note.getMeasurements()).toEqual([]);

    const reported = addRecord('RL', 'ReportLength', {
      'imageId:a': { length: 5, unit: 'mm' },
    });
    expect(reported.toolName).toBe('ReportLength');
    expect(reported.getMeasurements()).toEqual([
      { toolName: 'Length', targetId: 'imageId:a', length: 5, unit: 'mm' },
    ]);
  });

  it('reads without events, history entries or other writes', () => {
    mockVolumes();
    const ct = pane('ct-pane', ['ct']);
    const line = addRecord('L1', 'Length', {
      [volumeTarget('ct')]: { length: 5, unit: 'mm' },
    });
    const record = annotation.state.getAnnotation('L1');
    const stored = JSON.stringify(record);
    const events = [];
    const listen = (event) => events.push(event.type);
    for (const type of Object.values(Enums.Events)) {
      eventTarget.addEventListener(type, listen);
    }
    try {
      line.getMeasurements();
      line.getMeasurements({ viewport: ct });
      line.getMeasurements({ viewport: ct });
    } finally {
      for (const type of Object.values(Enums.Events)) {
        eventTarget.removeEventListener(type, listen);
      }
    }
    expect(events).toEqual([]);
    expect(JSON.stringify(record)).toBe(stored);
    expect(history.canUndo).toBe(false);
  });

  it('rejects options other than the viewport', () => {
    const line = addRecord('L1', 'Length', {});
    expect(() => line.getMeasurements({})).toThrow(TypeError);
    expect(() => line.getMeasurements({ viewport: 'ct-pane' })).toThrow(
      TypeError
    );
    expect(() =>
      line.getMeasurements({ viewport: pane('a', []), displaySetId: 'ct' })
    ).toThrow(TypeError);
  });
});

describe('computeStatistics', () => {
  const stats = { mean: { name: 'mean', value: 3 }, array: [] };

  function addMask() {
    segmentation.addSegmentations([
      {
        segmentationId: 'organs',
        activeSegmentIndex: 2,
        segments: { 1: { label: 'Liver' }, 2: { label: 'Kidney' } },
        source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
        representation: { type: 'Labelmap', data: { imageIds: [] } },
      },
    ]);
    return segmentation.get('organs');
  }

  it('delegates to getStatistics for this segment and the viewport', async () => {
    const liver = addMask().segment(1);
    const viewport = pane('ct-pane', ['ct']);
    getStatistics.mockResolvedValue(stats);

    await expect(liver.computeStatistics()).resolves.toBe(stats);
    await expect(liver.computeStatistics({ viewport })).resolves.toBe(stats);
    expect(getStatistics.mock.calls).toEqual([
      [{ segmentationId: 'organs', segmentIndices: 1, viewport: undefined }],
      [{ segmentationId: 'organs', segmentIndices: 1, viewport }],
    ]);
    expect(segmentation.get('organs').activeSegmentIndex).toBe(2);
    expect(history.canUndo).toBe(false);
  });

  it('returns undefined when the utility has no data', async () => {
    const liver = addMask().segment(1);
    getStatistics.mockResolvedValue(undefined);
    await expect(liver.computeStatistics()).resolves.toBeUndefined();
  });

  it('starts nothing for a removed segment', async () => {
    const liver = addMask().segment(1);
    segmentation.removeSegment('organs', 1);
    await expect(liver.computeStatistics()).resolves.toBeUndefined();
    expect(getStatistics).not.toHaveBeenCalled();
  });

  it('drops a result that finishes after the segment was replaced', async () => {
    const liver = addMask().segment(1);
    let finish;
    getStatistics.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const pending = liver.computeStatistics();
    segmentation.removeSegment('organs', 1);
    segmentation.addSegment('organs', { segmentIndex: 1, label: 'New' });
    finish(stats);
    await expect(pending).resolves.toBeUndefined();
  });

  it('rejects options other than the viewport', async () => {
    const liver = addMask().segment(1);
    await expect(
      liver.computeStatistics({ mode: 'individual' })
    ).rejects.toThrow(TypeError);
    expect(getStatistics).not.toHaveBeenCalled();
  });
});
