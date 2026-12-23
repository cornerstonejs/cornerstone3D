import {
  displaySetRegistry,
  eventTarget,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import { annotation, segmentation } from '../src';
import { resetDisplay } from '../src/display';
import { Events } from '../src/enums';
import { setReadOnly } from '../src/stateManagement/records';
import { copySegment } from '../src/stateManagement/segmentation/copySegment';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

// Copying one time point of a contour segment, as for a labelmap. The phase of
// a contour is where it was drawn, by its number or by its image.

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const SLICES = 3;
const imageIds = [1, 2, 3].flatMap((phase) =>
  Array.from({ length: SLICES }, (_, z) => `pet:${phase}:${z}`)
);
const ct = Array.from({ length: SLICES }, (_, z) => `ct:1:${z}`);
function provider(type, imageId) {
  const [name, phase, z] = String(imageId).split(':');
  if (name !== 'pet' && name !== 'ct') return;
  if (type === 'imagePlaneModule')
    return {
      imagePositionPatient: [0, 0, Number(z)],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      pixelSpacing: [1, 1],
      rows: 8,
      columns: 8,
      frameOfReferenceUID: 'frame',
    };
  if (type === 'TemporalPositionIdentifier' && name === 'pet')
    return Number(phase);
}

const changed = jest.fn();
const from = { segmentationId: 'seg', segmentIndex: 1 };
const to = { segmentationId: 'seg', segmentIndex: 2 };
beforeAll(() => metaData.addProvider(provider, 100000));
afterAll(() => metaData.removeProvider(provider));
beforeEach(() => {
  displaySetRegistry.add('pet', { imageIds });
  displaySetRegistry.add('ct', { imageIds: ct });
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: { 1: {}, 2: {} },
      representation: { type: 'Contour' },
      source: { displaySetId: 'pet' },
    },
  ]);
  eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
});
afterEach(() => {
  eventTarget.removeEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  annotation.state.removeAllAnnotations();
  resetDisplay();
  masks.resetState();
  displaySetRegistry.remove('pet');
  displaySetRegistry.remove('ct');
  history.clear();
  changed.mockClear();
});

/** A contour of segment 1. `x` tells one from another after a copy. */
function contour(annotationUID, metadata, { x = 0, ...rest } = {}) {
  return {
    annotationUID,
    invalidated: false,
    highlighted: false,
    metadata: {
      toolName: 'PlanarFreehandContourSegmentation',
      FrameOfReferenceUID: 'frame',
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, -1, 0],
      displaySetId: 'pet',
      ...metadata,
    },
    data: {
      handles: { points: [] },
      cachedStats: {},
      segmentation: from,
      contour: {
        closed: true,
        polyline: [
          [x, 0, 0],
          [x + 1, 0, 0],
          [x + 1, 1, 0],
        ],
      },
    },
    ...rest,
  };
}
/** Contours of all three phases. The third names only its image. */
function draw() {
  annotation.state.addAnnotations([
    contour(
      'one',
      {
        dimensionGroupNumber: 1,
        referencedImageId: 'pet:1:0',
      },
      { x: 1 }
    ),
    contour('two', { dimensionGroupNumber: 2 }, { x: 2 }),
    contour('three', { referencedImageId: 'pet:3:1' }, { x: 3 }),
  ]);
}
const contoursOf = (index) =>
  annotation.state
    .getAllAnnotations()
    .filter(({ data }) => data.segmentation?.segmentIndex === index)
    .map(({ data }) => data.contour.polyline[0][0])
    .sort();
const copy = (options) =>
  copySegment({ from, to, recordHistory: true, ...options });

it.each([
  [1, 'by its number', [1]],
  [2, 'by its number, without an image', [2]],
  [3, 'by its image', [3]],
])('copies phase %i, known %s', (dimensionGroupNumber, _, expected) => {
  draw();
  changed.mockClear();
  expect(copy({ dimensionGroupNumber })).toBe(2);
  expect(contoursOf(2)).toEqual(expected);
  expect(contoursOf(1)).toEqual([1, 2, 3]);
  // One event, for the phase that changed.
  const own = changed.mock.calls.filter(
    ([{ detail }]) => detail.segmentIndex === 2
  );
  expect(own.map(([{ detail }]) => detail.dimensionGroupNumber)).toEqual([
    dimensionGroupNumber,
  ]);
});

it('copies every phase without the option', () => {
  draw();
  expect(copy()).toBe(2);
  expect(contoursOf(2)).toEqual([1, 2, 3]);
  const phases = annotation.state
    .getAllAnnotations()
    .filter(({ data }) => data.segmentation.segmentIndex === 2)
    .map(({ metadata }) => [
      metadata.dimensionGroupNumber,
      metadata.referencedImageId,
    ]);
  expect(phases).toEqual([
    [1, 'pet:1:0'],
    [2, undefined],
    [undefined, 'pet:3:1'],
  ]);
});

it('undoes and redoes one phase after another', () => {
  draw();
  const states = [contoursOf(2)];
  for (const dimensionGroupNumber of [1, 3]) {
    expect(copy({ dimensionGroupNumber })).toBe(2);
    states.push(contoursOf(2));
  }
  expect(states).toEqual([[], [1], [1, 3]]);
  for (const n of [1, 0]) {
    expect(history.undo()).toBe(true);
    expect(contoursOf(2)).toEqual(states[n]);
  }
  for (const n of [1, 2]) {
    expect(history.redo()).toBe(true);
    expect(contoursOf(2)).toEqual(states[n]);
  }
  expect(contoursOf(1)).toEqual([1, 2, 3]);
});

it('makes a new segment for one phase, and takes it back', () => {
  draw();
  const rows = () => Object.keys(masks.getSegmentation('seg').segments);
  expect(copy({ to: { segmentationId: 'seg' }, dimensionGroupNumber: 3 })).toBe(
    3
  );
  expect(contoursOf(3)).toEqual([3]);
  expect(history.undo()).toBe(true);
  expect(rows()).toEqual(['1', '2']);
  expect(contoursOf(3)).toEqual([]);
  expect(history.redo()).toBe(true);
  expect(contoursOf(3)).toEqual([3]);
});

it('keeps the holes of a contour with it', () => {
  const outer = contour('outer', { dimensionGroupNumber: 1 });
  const square = (from, to) => [
    [from, from, 0],
    [to, from, 0],
    [to, to, 0],
    [from, to, 0],
  ];
  outer.data.contour.polyline = square(0, 9);
  outer.data.contour.holes = [{ polyline: square(3, 5) }];
  annotation.state.addAnnotations([
    outer,
    contour('other', { dimensionGroupNumber: 2 }, { x: 3 }),
  ]);
  expect(copy({ dimensionGroupNumber: 1 })).toBe(2);
  const [copied, ...rest] = annotation.state
    .getAllAnnotations()
    .filter(({ data }) => data.segmentation.segmentIndex === 2);
  expect(rest).toEqual([]);
  expect(copied.data.contour.holes.map(({ polyline }) => polyline)).toEqual(
    outer.data.contour.holes.map(({ polyline }) => polyline)
  );
});

it('copies a contour of a 3D series with every phase, as panes show it', () => {
  annotation.state.addAnnotations([
    contour(
      'static',
      { displaySetId: 'ct', referencedImageId: 'ct:1:0' },
      { x: 5 }
    ),
    contour('one', { dimensionGroupNumber: 1 }, { x: 1 }),
    contour('two', { dimensionGroupNumber: 2 }, { x: 2 }),
  ]);
  expect(copy({ dimensionGroupNumber: 2 })).toBe(2);
  expect(contoursOf(2)).toEqual([2, 5]);
});

describe('a phase without contours', () => {
  beforeEach(() =>
    annotation.state.addAnnotations([
      contour('one', { dimensionGroupNumber: 1 }, { x: 1 }),
    ])
  );

  it('changes nothing', () => {
    changed.mockClear();
    expect(copy({ dimensionGroupNumber: 2 })).toBe(2);
    expect(
      copy({ to: { segmentationId: 'seg' }, dimensionGroupNumber: 2 })
    ).toBe(false);
    expect(Object.keys(masks.getSegmentation('seg').segments)).toEqual([
      '1',
      '2',
    ]);
    expect(changed).not.toHaveBeenCalled();
    expect(history.canUndo).toBe(false);
  });

  it('is an error when the series has no such phase, as for a labelmap', () => {
    expect(() => copy({ dimensionGroupNumber: 4 })).toThrow(
      'Unknown dimension group'
    );
    expect(contoursOf(2)).toEqual([]);
  });
});

it('writes no phase into a read-only segment', () => {
  draw();
  setReadOnly(to, true);
  expect(copy({ dimensionGroupNumber: 1 })).toBe(false);
  expect(contoursOf(2)).toEqual([]);
});
