import { setReadOnly } from '../src/stateManagement/records';
import { eventTarget } from '@cornerstonejs/core';
import { display, segmentation, utilities, Enums } from '../src';
import { resetDisplay } from '../src/display';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { computeAndAddRepresentation } from '../src/utilities/segmentation/computeAndAddRepresentation';

const get = (id) => masks.getSegmentation(id);
const change = (segmentationId, payload) => ({ segmentationId, payload });
const a = { segmentationId: 'a' };
const target = { ...a, segmentIndex: 1 };
const data = { geometryIds: new Map([[1, 'derived']]) };
beforeEach(() => {
  segmentation.addSegmentations(
    ['a', 'b'].map((segmentationId) => ({
      segmentationId,
      label: segmentationId,
      representation: { type: 'Labelmap', data: { imageIds: [] } },
    }))
  );
});
afterEach(() => {
  resetDisplay();
  masks.resetState();
});
it('refuses a missing or protected item before changing the first row of a batch', () => {
  for (const id of ['gone', 'b']) {
    if (id === 'b') setReadOnly({ segmentationId: id }, true);
    expect(
      segmentation.updateSegmentations([
        change('a', { label: 'new' }),
        change(id, { label: 'new' }),
      ])
    ).toBe(false);
    expect(get('a').label).toBe('a');
  }
});
it('does not replace the segmentation or an existing segment through a patch', () => {
  const uid = get('a').segments[1].segmentUID;
  for (const payload of [
    { segments: { 1: { segmentUID: 'other' } } },
    { sourceRepresentation: 'Contour' },
    { collectionId: 'B' },
  ]) {
    expect(() =>
      segmentation.updateSegmentations([
        change('b', { label: 'new' }),
        change('a', payload),
      ])
    ).toThrow();
    expect(get('a').segments[1].segmentUID).toBe(uid);
    expect(get('b').label).toBe('b');
  }
});
it('generates stable identities on insert, publishes once per mask and exposes no intermediate state', () => {
  const states = [];
  const handler = (e) =>
    states.push([e.detail.segmentationId, get('a').label, get('b').label]);
  eventTarget.addEventListener(Enums.Events.SEGMENTATION_MODIFIED, handler);
  try {
    expect(
      segmentation.updateSegmentations([
        change('a', { label: 'first' }),
        change('b', { label: 'second' }),
        change('a', { segments: { 3: { label: 'Lung' } } }),
      ])
    ).toBe(true);
  } finally {
    eventTarget.removeEventListener(
      Enums.Events.SEGMENTATION_MODIFIED,
      handler
    );
  }
  expect(states).toEqual([
    ['a', 'first', 'second'],
    ['b', 'first', 'second'],
  ]);
  const { segmentUID } = get('a').segments[3];
  expect(segmentUID).toEqual(expect.any(String));
  expect(get('a').segments[3]).toMatchObject({
    segmentIndex: 3,
    locked: false,
    label: 'Lung',
  });
  expect(get('a').segmentOrder).toEqual([1, 3]);
  segmentation.updateSegmentations([
    change('a', { segments: { 3: { label: 'Liver' } } }),
  ]);
  expect(get('a').segments[3].segmentUID).toBe(segmentUID);
});
it('keeps the frame lookup on metadata changes and drops it on replacement', () => {
  const invalidate = jest.spyOn(
    masks.labelmapImageReferenceResolver,
    'removeSegmentation'
  );
  try {
    segmentation.updateSegmentations([change('a', { label: 'Kidney' })]);
    segmentation.updateSegmentations([
      change('a', { segments: { 1: { label: 'Cortex' } } }),
    ]);
    expect(invalidate).not.toHaveBeenCalled();
    segmentation.updateSegmentations([
      change('a', {
        representationData: { Labelmap: { imageIds: ['replacement'] } },
      }),
    ]);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith('a');
  } finally {
    invalidate.mockRestore();
  }
});

it('fills gaps around imported label bindings when adding rows in a batch', () => {
  const layer = get('a').representationData.Labelmap;
  const labelmapId = layer.primaryLabelmapId;
  segmentation.updateSegmentations([
    change('a', {
      representationData: {
        Labelmap: {
          ...layer,
          segmentBindings: { 1: { labelmapId, labelValue: 7 } },
        },
      },
    }),
  ]);
  segmentation.updateSegmentations([
    change('a', { segments: { 7: {}, 8: {} } }),
  ]);
  const next = get('a').representationData.Labelmap;
  expect(next.segmentBindings).toEqual({
    1: { labelmapId, labelValue: 7 },
    7: { labelmapId, labelValue: 1 },
    8: { labelmapId, labelValue: 8 },
  });
  expect(next.labelmaps[labelmapId].labelToSegmentIndex).toEqual({
    7: 1,
    1: 7,
    8: 8,
  });
});

it('leaves a loaded segment the label of its own number', () => {
  const layer = get('a').representationData.Labelmap;
  const labelmapId = layer.primaryLabelmapId;
  // The voxels of segment 3 have the value 3, and segment 27 has the value 2.
  segmentation.updateSegmentations([
    change('a', {
      segments: { 2: {}, 3: {}, 27: {} },
      representationData: {
        Labelmap: {
          ...layer,
          segmentBindings: {
            1: { labelmapId, labelValue: 1 },
            27: { labelmapId, labelValue: 2 },
          },
        },
      },
    }),
  ]);
  const { segmentBindings } = get('a').representationData.Labelmap;
  expect(segmentBindings[3].labelValue).toBe(3);
  expect(segmentBindings[2].labelValue).toBe(4);
});

it('rejects duplicate UIDs without partially changing the stored rows', () => {
  const { segmentUID } = get('a').segments[1];
  expect(() =>
    segmentation.updateSegmentations([
      change('b', { label: 'new' }),
      change('a', { segments: { 2: { segmentUID } } }),
    ])
  ).toThrow();
  expect(get('a').segments[2]).toBeUndefined();
  expect(get('b').label).toBe('b');
});
it('protects replacement data but can still cache a derived surface on a signed-off segmentation', async () => {
  setReadOnly(target, true);
  expect(
    segmentation.addRepresentationData({ ...a, type: 'Surface', data })
  ).toBe(false);
  expect(get('a').representationData.Surface).toBeUndefined();
  await computeAndAddRepresentation('a', 'Surface', async () => data);
  expect(get('a').representationData.Surface).toEqual(data);
  setReadOnly(target, false);
  const current = utilities.captureRevision(a);
  expect(
    segmentation.addRepresentationData({
      ...a,
      type: 'Surface',
      data: { geometryIds: new Map() },
    })
  ).toBe(true);
  expect(current()).toBe(false);
});
it('retires an add step once a nonhistorical contour is attached to that row', () => {
  const { utilities: core } = require('@cornerstonejs/core');
  const { annotation } = require('../src');
  segmentation.addSegmentations([
    { segmentationId: 'c', representation: { type: 'Contour' } },
  ]);
  const segmentIndex = segmentation.addSegment(
    'c',
    {},
    { recordHistory: true }
  );
  const segment = { segmentationId: 'c', segmentIndex };
  annotation.state.addAnnotation({
    annotationUID: 'new',
    metadata: {
      toolName: 'PlanarFreehandContourSegmentationTool',
      FrameOfReferenceUID: 'frame',
    },
    data: { segmentation: segment },
  });
  const history = core.HistoryMemo.DefaultHistoryMemo;
  expect(history.undo()).toBe(false);
  expect(get('c').segments[segmentIndex]).toBeDefined();
  expect(annotation.state.getAnnotation('new')).toBeDefined();
  annotation.state.removeAnnotation('new');
});
