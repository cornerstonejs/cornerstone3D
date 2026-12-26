import { context, unload } from '../src';
import { segmentation } from '../src';
import { setReadOnly } from '../src/stateManagement/records';
import { liveSegmentation } from '../src/stateManagement/locking';
import { trackInteraction } from '../src/display/interactions';
import { getEntry } from '../src/stateManagement/records';
import { convertOnce } from '../src/display/conversion';
import { computeAndAddRepresentation } from '../src/utilities/segmentation/computeAndAddRepresentation';
import { addSegment } from '../src/stateManagement/segmentation/addSegment';
import { clearSegmentValue } from '../src/stateManagement/segmentation/helpers/clearSegmentValue';
import { removeSegment } from '../src/stateManagement/segmentation/removeSegment';
import { setActiveSegmentIndex } from '../src/stateManagement/segmentation/segmentIndex';
import {
  getSegmentBinding,
  setSegmentBinding,
} from '../src/stateManagement/segmentation/labelmapModel';
import { cache, utilities, eventTarget } from '@cornerstonejs/core';
import { display, releaseDisplay, resetDisplay } from '../src/display';
import { advanceMask, prepareMask } from '../src/display/maskPreview';
import { setPointerHeld } from '../src/eventListeners/pointerState';
import { installInteractionHistory } from '../src/eventListeners/interactionHistory';
import {
  LabelmapDraft,
  draftFor,
  renderImage,
  renderPixels,
} from '../src/display/draft';
import { addSegmentations } from '../src/stateManagement/segmentation/addSegmentations';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { Events } from '../src/enums';
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const target = { segmentationId: 'mask', segmentIndex: 2 };
const vessel = { ...target, segmentIndex: 1 };
const imageId = 'mask-frame';
let viewport, peer;
const stubViewport = {
  id: 'axial',
  renderingEngineId: 'first',
  getViewReference: () => ({
    FrameOfReferenceUID: 'frame',
    displaySetId: 'image',
    dimensionGroupNumber: 20,
    sliceIndex: 4,
  }),
  setViewReference: jest.fn(),
  isReferenceViewable: () => true,
};
let image, pixels, draft, original, local, other, modified;
/** A normal brush stroke. Its marks are stored on release. */
function strokeOn(segment, marks, options = {}) {
  const stroke = draftFor({
    viewport,
    target: segment,
    imageId,
    pixels,
    direct: true,
    ...options,
  });
  for (const [index, value] of marks) stroke.view.setAtIndex(index, value);
  return stroke;
}
function cacheReference() {
  const { imageLoader } = require('@cornerstonejs/core');
  imageLoader.createAndCacheLocalImage('image', {
    scalarData: new Uint8Array(4),
    dimensions: [2, 2],
    spacing: [1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'frame',
  });
}

beforeEach(() => {
  viewport = { ...stubViewport };
  original = new Uint8Array([1, 0, 2, 255]);
  pixels = utilities.VoxelManager.createImageVoxelManager({
    width: 2,
    height: 2,
    scalarData: original,
    numberOfComponents: 1,
  });
  image = {
    imageId,
    width: 2,
    height: 2,
    voxelManager: pixels,
    sizeInBytes: 4,
    getPixelData: () => original,
  };
  cache.putImageSync(imageId, image);
  addSegmentations([
    {
      segmentationId: 'mask',
      activeSegmentIndex: 2,
      segments: { 1: {}, 2: {}, 255: {} },
      representation: {
        type: 'Labelmap',
        data: { imageIds: [imageId], referencedImageIds: ['image'] },
      },
    },
  ]);
  local = context.forViewport(viewport);
  peer = { ...viewport, renderingEngineId: 'second' };
  other = context.forViewport(peer);
  for (const view of [local, other])
    view.configure({ activeSegmentationId: 'mask' });
  draft = draftFor({ viewport, target, imageId, pixels });
  modified = jest.fn();
  eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, modified);
});

afterEach(() => {
  eventTarget.removeEventListener(Events.SEGMENTATION_DATA_MODIFIED, modified);
  resetDisplay();
  masks.resetState();
  cache.purgeCache();
});

it('composes paint and erase only for rendering and leaves a real 255 untouched', () => {
  expect(!!segmentation.getPreview(viewport)).toBe(false);
  draft.memo.voxelManager.setAtIndex(1, 2);
  draft.memo.voxelManager.setAtIndex(2, 0);
  expect([...renderImage(image).getPixelData()]).toEqual([1, 2, 0, 255]);
  expect(renderPixels(pixels).getAtIndex(2)).toBe(0);
  expect([...cache.getImage(imageId).getPixelData()]).toEqual([1, 0, 2, 255]);
  expect(modified).not.toHaveBeenCalled();
  expect(history.canUndo).toBe(false);
  expect(!!segmentation.getPreview(peer)).toBe(true);
  expect(segmentation.getPreview(peer)?.reject()).toBe(true);
  expect(!!segmentation.getPreview(viewport)).toBe(false);
  expect([...renderImage(image).getPixelData()]).toEqual([1, 0, 2, 255]);
  expect(history.canUndo).toBe(false);
});

it('rechecks protection on acceptance, emits once and reopens the exact draft after undo', () => {
  draft.view.setAtIndex(0, 2);
  draft.view.setAtIndex(1, 2);
  setReadOnly(target, true);
  expect(segmentation.getPreview(viewport)?.accept()).toBe(false);
  expect(!!segmentation.getPreview(viewport)).toBe(true);
  setReadOnly(target, false);
  setReadOnly(vessel, true);
  expect(segmentation.getPreview(peer)?.accept()).toBe(true);
  expect([...original]).toEqual([1, 2, 2, 255]);
  expect(modified).toHaveBeenCalledTimes(1);
  setReadOnly(target, true);
  expect(history.canUndo).toBe(false);
  expect(history.undo()).toBe(false);
  setReadOnly(target, false);
  expect(history.undo()).toBe(true);
  expect([...original]).toEqual([1, 0, 2, 255]);
  expect(!!segmentation.getPreview(viewport)).toBe(true);
  expect([...renderImage(image).getPixelData()]).toEqual([1, 2, 2, 255]);
  expect(viewport.setViewReference).not.toHaveBeenCalled();
  expect(history.redo()).toBe(true);
  expect(!!segmentation.getPreview(viewport)).toBe(false);
  expect([...original]).toEqual([1, 2, 2, 255]);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(viewport)?.reject()).toBe(true);
  expect(history.canRedo).toBe(false);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(peer)).toBeDefined();
  expect(history.redo()).toBe(true);
  expect([...original]).toEqual([1, 0, 2, 255]);
  expect(segmentation.getPreview(viewport)).toBeUndefined();
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(peer)).toBeDefined();
});

it('a closed pane cannot report a preview created in a different pane', () => {
  const closed = { ...viewport, renderingEngineId: 'closed' };
  context.forViewport(closed).configure({ activeSegmentationId: 'mask' });
  draft.view.setAtIndex(1, 2);
  const preview = segmentation.getPreview(closed);
  releaseDisplay(closed);
  expect(segmentation.getPreview(closed)).toBeUndefined();
  expect(preview.accept()).toBe(false);
  expect(preview.reject()).toBe(false);
  expect(!!segmentation.getPreview(viewport)).toBe(true);
});

it('uses the same reach for pending, accept, reject and cancel', () => {
  other.configure({ collections: { B: 'edit' } });
  draft.view.setAtIndex(2, 0);
  expect(!!segmentation.getPreview(peer)).toBe(false);
  expect(segmentation.getPreview(peer)).toBeUndefined();
  expect(other.cancel({ all: true })).toBe(false);
  expect(!!segmentation.getPreview(viewport)).toBe(true);
  expect(local.cancel()).toBe(true);
  expect(!!segmentation.getPreview(viewport)).toBe(false);
  expect([...original]).toEqual([1, 0, 2, 255]);
});

it('accepts a real segment 255 as a paint target', () => {
  const high = draftFor({
    viewport,
    target: { ...target, segmentIndex: 255 },
    imageId,
    pixels,
  });
  high.view.setAtIndex(1, 255);
  expect([...original]).toEqual([1, 0, 2, 255]);
  expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
  expect([...original]).toEqual([1, 255, 2, 255]);
  expect(history.undo()).toBe(true);
  expect([...original]).toEqual([1, 0, 2, 255]);
});

it('binds segment 256 to an available byte without wrapping it to background', () => {
  const segmentIndex = addSegment('mask');
  expect(segmentIndex).toBe(256);
  const mask = masks.getSegmentation('mask');
  const high = { segmentationId: 'mask', segmentIndex };
  const { labelValue } = getSegmentBinding(mask, segmentIndex);
  expect(labelValue).toBe(3);
  const stroke = draftFor({ viewport, target: high, imageId, pixels });
  stroke.view.setAtIndex(1, labelValue);
  expect([...renderImage(image).getPixelData()]).toEqual([1, 3, 2, 255]);
  expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
  expect([...original]).toEqual([1, 3, 2, 255]);
  setReadOnly(high, true);
  expect(history.undo()).toBe(false);
  setReadOnly(high, false);
  expect(history.undo()).toBe(true);
  expect([...original]).toEqual([1, 0, 2, 255]);
  expect(history.redo()).toBe(true);
  expect([...original]).toEqual([1, 3, 2, 255]);
});

it('retains identity labels for a 16-bit mask, including values above 255', () => {
  const values = new Uint16Array([1, 0, 2, 256]);
  const vm = utilities.VoxelManager.createImageVoxelManager({
    width: 2,
    height: 2,
    scalarData: values,
    numberOfComponents: 1,
  });
  cache.putImageSync('large', {
    ...image,
    imageId: 'large',
    voxelManager: vm,
    sizeInBytes: values.byteLength,
    getPixelData: () => values,
  });
  addSegmentations([
    {
      segmentationId: 'large-mask',
      segments: { 1: {}, 2: {}, 256: {} },
      representation: {
        type: 'Labelmap',
        data: { imageIds: ['large'], referencedImageIds: ['image'] },
      },
    },
  ]);
  const mask = masks.getSegmentation('large-mask');
  expect(getSegmentBinding(mask, 256).labelValue).toBe(256);
  expect(addSegment('large-mask')).toBe(257);
  expect(getSegmentBinding(mask, 257).labelValue).toBe(257);
});

it('fails before publishing a segment when a byte layer has no free value', () => {
  addSegmentations([
    {
      segmentationId: 'full',
      segments: Object.fromEntries(
        Array.from({ length: 255 }, (_, i) => [i + 1, {}])
      ),
      representation: {
        type: 'Labelmap',
        data: { imageIds: [imageId], referencedImageIds: ['image'] },
      },
    },
  ]);
  const mask = masks.getSegmentation('full');
  const active = mask.activeSegmentIndex;
  expect(() => addSegment('full')).toThrow(/label/i);
  expect(mask.activeSegmentIndex).toBe(active);
  expect(mask.segments[256]).toBeUndefined();
  expect(getSegmentBinding(mask, 256)).toBeUndefined();
  expect(history.canUndo).toBe(false);
});

it('reject never takes the previous history entry with it', () => {
  liveSegmentation(vessel.segmentationId)?.segment(vessel.segmentIndex)?.lock();
  draft.view.setAtIndex(1, 2);
  expect(segmentation.getPreview(viewport)?.reject()).toBe(true);
  expect(local.inspect(vessel).locked).toBe(true);
  expect(history.undo()).toBe(true);
  expect(local.inspect(vessel).locked).toBe(false);
});

it('drops a draft with a retired target even when the new target has the same name', () => {
  draft.view.setAtIndex(1, 2);
  masks.removeSegmentation('mask');
  addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 2: {} },
      representation: { type: 'Labelmap', data: { imageIds: [imageId] } },
    },
  ]);
  expect(!!segmentation.getPreview(viewport)).toBe(false);
  expect(draft.accept()).toBe(false);
  expect([...original]).toEqual([1, 0, 2, 255]);
});

it('releases a disabled pane without letting a stale preview callback write through it', () => {
  const own = { ...viewport, renderingEngineId: 'aux' };
  const late = draftFor({ viewport: own, target, imageId, pixels });
  late.view.setAtIndex(1, 2);
  releaseDisplay(own);
  late.view.setAtIndex(2, 0);
  expect(!!segmentation.getPreview(viewport)).toBe(false);
  expect([...original]).toEqual([1, 0, 2, 255]);
});

describe('undo order of a preview', () => {
  let stop;
  beforeEach(() => {
    stop = installInteractionHistory();
  });
  afterEach(() => stop());
  const draw = (segment, index, value, owner = viewport) => {
    const next = draftFor({
      viewport: owner,
      target: segment,
      imageId,
      pixels,
    });
    next.view.setAtIndex(index, value);
    next.finishStroke();
    return next;
  };
  const view = () => Array.from(renderImage(image).getPixelData());
  const predict = () =>
    LabelmapDraft.show([
      {
        options: { viewport, target, imageId, pixels },
        changes: new Map([[1, 2]]),
      },
    ]);
  it('restores an erased 144-voxel prediction as exactly 78 editable voxels', () => {
    const data = new Uint8Array(144);
    const vm = utilities.VoxelManager.createImageVoxelManager({
      width: 12,
      height: 12,
      scalarData: data,
      numberOfComponents: 1,
    });
    const before = data.slice();
    const values = () => [...renderPixels(vm).getScalarData()];
    const all = Array.from({ length: 144 }, (_, i) => [i, 2]);
    const corrected = all.map(([i]) => (i < 66 ? 0 : 2));
    expect(
      LabelmapDraft.show([
        { options: { viewport, target, pixels: vm }, changes: new Map(all) },
      ])
    ).toBe(true);
    const eraser = strokeOn(
      target,
      all.slice(0, 66).map(([i]) => [i, 0]),
      {
        imageId: undefined,
        pixels: vm,
      }
    );
    expect(eraser.accept()).toBe(true);
    expect(values()).toEqual(corrected);
    const stale = segmentation.getPreview(viewport);
    expect(stale.reject()).toBe(true);
    releaseDisplay(viewport);
    for (let i = 0; i < 3; i++) {
      expect(values()).toEqual([...before]);
      expect(segmentation.getPreview(peer)).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect(values()).toEqual(corrected);
      expect(stale.accept()).toBe(false);
      const handle = segmentation.getPreview(peer);
      expect(history.redo()).toBe(true);
      expect(handle.reject()).toBe(false);
      expect(data).toEqual(before);
    }
    expect(history.undo()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(values()).toEqual(new Array(144).fill(2));
    expect(history.undo()).toBe(true);
    expect(history.canUndo).toBe(false);
    expect(history.redo(2)).toBe(true);
    expect(values()).toEqual(corrected);
    expect(modified).not.toHaveBeenCalled();
    expect(segmentation.getPreview(peer).accept()).toBe(true);
    expect([...data]).toEqual(corrected);
    expect(history.canRedo).toBe(false);
  });

  it('keeps a mixed eraser stroke together across Reject and replay', () => {
    expect(predict()).toBe(true);
    const eraser = strokeOn(target, [
      [1, 0],
      [2, 0],
    ]);
    expect(eraser.accept()).toBe(true);
    expect(modified).toHaveBeenCalledTimes(1);
    modified.mockClear();
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 0, 0, 255]);
    expect([...original]).toEqual([1, 0, 0, 255]);
    expect(modified).not.toHaveBeenCalled();
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(history.redo(2)).toBe(true);
    expect(segmentation.getPreview(peer)).toBeUndefined();
    expect([...original]).toEqual([1, 0, 0, 255]);
  });

  it('checks access at replay, refuses stale handles and retires only the unloaded mask', () => {
    const restoreMemo = jest.fn();
    history.push({ restoreMemo });
    draw(target, 1, 2);
    const handle = segmentation.getPreview(viewport);
    expect(handle.reject()).toBe(true);
    setReadOnly(target, true);
    expect(history.undo()).toBe(false);
    expect(restoreMemo).not.toHaveBeenCalled();
    setReadOnly(target, false);
    expect(history.undo()).toBe(true);
    expect(handle.reject()).toBe(false);
    setReadOnly(target, true);
    expect(history.redo()).toBe(false);
    setReadOnly(target, false);
    expect(history.redo()).toBe(true);
    expect(unload({ segmentationId: 'mask' })).toBe(true);
    expect(history.undo()).toBe(true);
    expect(restoreMemo).toHaveBeenCalledTimes(1);
    expect(history.canUndo).toBe(false);
  });

  it('keeps a restored mask editable after clear or eviction and honors zero capacity', () => {
    const previous = history.size;
    try {
      history.size = 1;
      expect(predict()).toBe(true);
      expect(segmentation.getPreview(peer).reject()).toBe(true);
      expect(history.undo()).toBe(true);
      history.clear();
      expect(history.canUndo || history.canRedo).toBe(false);
      expect(view()).toEqual([1, 2, 2, 255]);
      draw(target, 2, 0);
      expect(segmentation.getPreview(peer).reject()).toBe(true);
      history.push({ restoreMemo: jest.fn() });
      expect(history.undo()).toBe(true);
      expect(history.canUndo).toBe(false);
      expect(segmentation.getPreview(peer)).toBeUndefined();
      history.size = 0;
      expect(predict()).toBe(true);
      expect(segmentation.getPreview(peer).reject()).toBe(true);
      expect(history.undo()).toBe(false);
      expect(history.redo()).toBe(false);
      expect(view()).toEqual([...original]);
    } finally {
      history.size = previous;
    }
  });

  it.each([
    [0, 1],
    [1, 0],
  ])(
    'replays a partial acceptance with protected and editable strokes in order %i, %i',
    (first, second) => {
      draw(target, first, 2);
      draw(target, second, 2);
      liveSegmentation('mask').segment(1).lock();
      expect(segmentation.getPreview(viewport).accept()).toBe(true);
      for (let i = 0; i < 2; i++) {
        expect([...original]).toEqual([1, 2, 2, 255]);
        expect(history.undo()).toBe(true);
        expect([...original]).toEqual([1, 0, 2, 255]);
        expect(view()).toEqual([1, 2, 2, 255]);
        expect(history.canRedo).toBe(true);
        expect(history.redo()).toBe(true);
        expect(segmentation.getPreview(viewport)).toBeUndefined();
      }
    }
  );

  it('retires an open preview when its pixel buffer is replaced and allows a new stroke', () => {
    expect(predict()).toBe(true);
    const stale = segmentation.getPreview(viewport);
    const next = original.slice();
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData: next,
      numberOfComponents: 1,
    });
    expect(stale.accept()).toBe(false);
    expect(segmentation.getPreview(peer)).toBeUndefined();
    expect(history.canUndo).toBe(false);
    expect(modified).not.toHaveBeenCalled();
    expect([...next]).toEqual([...original]);
    const fresh = draftFor({
      viewport,
      target,
      imageId,
      pixels: image.voxelManager,
    });
    fresh.view.setAtIndex(1, 2);
    fresh.finishStroke();
    expect(stale.reject()).toBe(false);
    expect(segmentation.getPreview(peer).accept()).toBe(true);
    expect([...next]).toEqual([1, 2, 2, 255]);
    expect([...original]).toEqual([1, 0, 2, 255]);
  });

  it('keeps the strokes and history of both segments after moving one to its own layer', () => {
    cacheReference();
    draw(target, 1, 2);
    draw(vessel, 3, 1);
    const stale = segmentation.getPreview(viewport);
    segmentation.helpers.moveSegmentToPrivateLabelmap('mask', 2);
    expect(stale.reject()).toBe(false);
    expect(stale.accept()).toBe(false);
    expect([...original]).toEqual([1, 0, 0, 255]);
    expect(view()).toEqual([1, 0, 0, 1]);
    expect(segmentation.getPreview(peer).reject()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 0, 0, 1]);
    // The application did not record the move, so it belongs to the step that
    // was the latest one. Its Undo brings the segment back to this layer.
    expect(history.undo()).toBe(true);
    expect(segmentation.getPreview(peer)).toBeDefined();
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([...original]);
    expect(history.canUndo).toBe(false);
    expect(history.redo(2)).toBe(true);
    expect(segmentation.getPreview(peer)).toBeDefined();
    expect(view()).toEqual([1, 0, 0, 1]);
  });

  it('retires a rejected draft if the same image gets a replacement voxel manager', () => {
    expect(predict()).toBe(true);
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData: original.slice(),
      numberOfComponents: 1,
    });
    expect(history.undo()).toBe(false);
    expect(segmentation.getPreview(peer)).toBeUndefined();
    expect(view()).toEqual([1, 0, 2, 255]);
  });

  it('never lets an older rejection close a new prediction', () => {
    expect(predict()).toBe(true);
    expect(segmentation.getPreview(peer).reject()).toBe(true);
    expect(history.undo()).toBe(true);
    const old = segmentation.getPreview(viewport);
    expect(predict()).toBe(true);
    expect(old.reject()).toBe(false);
    expect(history.redo()).toBe(false);
    expect(segmentation.getPreview(peer)).toBeDefined();
    expect(view()).toEqual([1, 2, 2, 255]);
  });

  it('discards a request without a result and keeps the previous redo', () => {
    const restoreMemo = jest.fn();
    history.push({ restoreMemo });
    expect(history.undo()).toBe(true);
    const restore = jest.fn();
    const pending = prepareMask(viewport, source, {
      key: 'A',
      annotations: [{ id: 'A' }],
      restore,
      carry: {},
    });
    expect(local.cancel()).toBe(true);
    expect(restore).toHaveBeenLastCalledWith([], [{ id: 'A' }]);
    expect(pending.publish(new Set([1]))).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(restoreMemo).toHaveBeenCalledTimes(2);
  });

  it('preserves a later manual change across a shared preview, acceptance and replay', () => {
    draw(target, 1, 2);
    draw(target, 2, 0);
    expect(strokeOn(vessel, [[1, 1]]).accept()).toBe(true);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 0, 255]);
    expect(history.redo()).toBe(true);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect(segmentation.getPreview(peer).accept()).toBe(true);
    expect([...original]).toEqual([1, 1, 0, 255]);
    expect(history.undo()).toBe(true);
    expect([...original]).toEqual([1, 1, 2, 255]);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect([...original]).toEqual([1, 1, 2, 255]);
    expect(history.undo()).toBe(true);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(view()).toEqual([1, 2, 0, 255]);
  });

  it('a pressed button lets only its own gesture be cancelled', () => {
    const job = jest.fn();
    const gesture = jest.fn();
    const entry = getEntry(target);
    trackInteraction({ viewport, entry, cancel: job });
    trackInteraction({ viewport, entry, cancel: gesture, gesture: true });
    draw(target, 1, 2);
    setPointerHeld('mouse', true);
    expect(local.cancel()).toBe(false);
    expect(other.cancel({ all: true })).toBe(false);
    expect(local.cancel({ all: true })).toBe(true);
    setPointerHeld('mouse', false);
    expect(gesture).toHaveBeenCalledTimes(1);
    expect(job).not.toHaveBeenCalled();
    expect(segmentation.getPreview(viewport)).toBeDefined();
  });

  it('cancels an older background fill before a newer stroke and drops the preview on the second Escape', () => {
    const cancel = jest.fn();
    trackInteraction({ viewport, entry: getEntry(target), cancel });
    draw(target, 1, 2);
    expect(other.cancel()).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(!!segmentation.getPreview(viewport)).toBe(true);
    expect(other.cancel()).toBe(true);
    expect(!!segmentation.getPreview(viewport)).toBe(false);
    expect(other.cancel()).toBe(false);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('undoes strokes independently, redoes the last one, and accepts them as a single change', () => {
    const events = jest.fn();
    eventTarget.addEventListener(Events.HISTORY_UNDO, events);
    try {
      draw(target, 1, 2);
      draw(target, 2, 0);
      expect(view()).toEqual([1, 2, 0, 255]);
      expect(history.undo()).toBe(true);
      expect(view()).toEqual([1, 2, 2, 255]);
      expect(history.undo()).toBe(true);
      expect(!!segmentation.getPreview(viewport)).toBe(false);
      expect(history.redo(2)).toBe(true);
      expect(view()).toEqual([1, 2, 0, 255]);
      expect(events).not.toHaveBeenCalled();
      expect(modified).not.toHaveBeenCalled();
      expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
      expect([...original]).toEqual([1, 2, 0, 255]);
      expect(modified).toHaveBeenCalledTimes(1);
      expect(history.undo()).toBe(true);
      expect(events).toHaveBeenCalledTimes(1);
      expect([...original]).toEqual([1, 0, 2, 255]);
      expect(view()).toEqual([1, 2, 0, 255]);
      expect(history.undo()).toBe(true);
      expect(view()).toEqual([1, 2, 2, 255]);
      expect(history.redo(2)).toBe(true);
      expect(!!segmentation.getPreview(viewport)).toBe(false);
      expect([...original]).toEqual([1, 2, 0, 255]);
      expect(history.undo(3)).toBe(true);
      expect(view()).toEqual([1, 0, 2, 255]);
      expect(history.canUndo).toBe(false);
    } finally {
      eventTarget.removeEventListener(Events.HISTORY_UNDO, events);
    }
  });
  it('orders drags on two segments and two panes with unrelated edits and emits once on acceptance', () => {
    const second = { ...viewport, id: 'right' };
    draw(target, 1, 2);
    const restore = jest.fn();
    history.push({ restoreMemo: restore });
    draw(vessel, 1, 1, second);
    draw(target, 2, 0);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect(history.undo(2)).toBe(true);
    expect(restore).not.toHaveBeenCalled();
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(history.redo(3)).toBe(true);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect(segmentation.getPreview(peer)?.accept()).toBe(true);
    expect(modified).toHaveBeenCalledTimes(1);
    expect([...original]).toEqual([1, 1, 0, 255]);
    expect(history.undo()).toBe(true);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(history.undo(2)).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(other.cancel()).toBe(true);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.redo()).toBe(true);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(segmentation.getPreview(peer)).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(restore).toHaveBeenCalledTimes(3);
  });
  it('never gives hover a step, and gives every prediction one that ends redo', () => {
    const restore = jest.fn();
    history.push({ restoreMemo: restore });
    const hover = draftFor({ viewport, target, pixels, imageId, hover: true });
    hover.view.setAtIndex(1, 2);
    expect(history.undo()).toBe(true);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(!!segmentation.getPreview(viewport)).toBe(false);
    expect(predict()).toBe(true);
    expect(history.canUndo).toBe(true);
    expect(history.canRedo).toBe(false);
    expect(history.redo()).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeDefined();
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    expect(predict()).toBe(true);
    draw(target, 2, 0);
    expect(predict()).toBe(false);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(!!segmentation.getPreview(viewport)).toBe(false);
    expect(restore).toHaveBeenCalledTimes(1);
  });
  it('leaves unrecorded edits under a draft untouched and never redoes a rejected stroke', () => {
    const restore = jest.fn();
    history.push({ restoreMemo: restore });
    history.undo();
    draw(target, 1, 2);
    expect(history.canRedo).toBe(false);
    draw(target, 2, 0);
    history.undo();
    pixels.setAtIndex(1, 255);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(segmentation.getPreview(viewport)?.reject()).toBe(true);
    expect(view()).toEqual([1, 255, 2, 255]);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.redo()).toBe(true);
    expect(view()).toEqual([1, 255, 2, 255]);
  });
  it('keeps every pending step if a lock prevents every write', () => {
    draw(target, 0, 2);
    setReadOnly(vessel, true);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(false);
    expect(!!segmentation.getPreview(viewport)).toBe(true);
    expect(history.undo()).toBe(true);
    expect(!!segmentation.getPreview(viewport)).toBe(false);
    setReadOnly(target, true);
    expect(history.canRedo).toBe(false);
    setReadOnly(target, false);
    expect(history.redo()).toBe(true);
    setReadOnly(vessel, false);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    expect(original[0]).toBe(2);
  });
  const source = () => ({
    draft: draftFor({ viewport, target, pixels, imageId }),
    segmentationImageData: { worldToIndex: (p) => p },
  });
  it('drops a late tool prediction started before a newer result was rejected', () => {
    const earlier = prepareMask(viewport, source);
    const latest = prepareMask(viewport, source);
    expect(segmentation.getPreview(peer)).toBeUndefined();
    expect(latest.publish(new Set([1]))).toBe(true);
    expect(segmentation.getPreview(peer).reject()).toBe(true);
    expect(earlier.publish(new Set([0, 1]))).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
  });

  it('keeps marker inputs with their masks and restores them without a second prediction', () => {
    const restore = jest.fn();
    const marker = (key) =>
      prepareMask(viewport, source, {
        key,
        annotations: [{ id: key }],
        restore,
      });
    const a = marker('A');
    expect(!!segmentation.getPreview(viewport)).toBe(true);
    expect(a.publish(new Set([1, 2]))).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    const b = marker('AB');
    expect(a.publish(new Set([3]))).toBe(false);
    expect(b.publish(new Set([]))).toBe(true);
    expect(view()).toEqual([1, 0, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(restore).toHaveBeenLastCalledWith([{ id: 'A' }], [{ id: 'AB' }]);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 0, 2, 255]);
    expect(restore).toHaveBeenLastCalledWith([], [{ id: 'A' }]);
    expect(history.redo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    expect(restore).toHaveBeenLastCalledWith([], [{ id: 'A' }]);
    expect(history.undo()).toBe(true);
    expect(restore).toHaveBeenLastCalledWith([{ id: 'A' }], []);
    expect(history.undo()).toBe(true);
    expect(!!segmentation.getPreview(viewport)).toBe(false);
    expect(history.redo(2)).toBe(true);
    expect([...original]).toEqual([1, 2, 2, 255]);
    expect(!!segmentation.getPreview(viewport)).toBe(false);
  });
  it.each(['all', 'none'])(
    'an AI mask follows overwriteMode %s when shown and when accepted',
    (overwriteMode) => {
      segmentation.setOverwriteMode(overwriteMode);
      cacheReference();
      try {
        const prediction = prepareMask(viewport, source);
        // With none the other segments keep their voxels, and 2 gets its own
        // layer as soon as it shows.
        const alone = overwriteMode === 'none';
        const own = () => {
          const mask = masks.getSegmentation('mask');
          const { labelmapId } = getSegmentBinding(mask, 2);
          const { labelmaps } = mask.representationData.Labelmap;
          return cache.getImage(labelmaps[labelmapId].imageIds[0]);
        };
        const drawn = () => [...renderImage(own()).getPixelData()];
        const shows = () => {
          expect(view()).toEqual(alone ? [1, 0, 0, 255] : [2, 2, 2, 2]);
          expect(drawn()).toEqual(alone ? [1, 1, 1, 1] : [2, 2, 2, 2]);
        };
        expect(prediction.publish(new Set([0, 1, 2, 3]))).toBe(true);
        shows();
        const stored = [...original];
        expect(stored).toEqual(alone ? [1, 0, 0, 255] : [1, 0, 2, 255]);
        expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
        shows();
        expect([...own().getPixelData()]).toEqual(drawn());
        expect(history.undo()).toBe(true);
        expect([...original]).toEqual(stored);
        shows();
        expect(history.undo()).toBe(true);
        expect([...original]).toEqual([1, 0, 2, 255]);
        expect(view()).toEqual([1, 0, 2, 255]);
        expect(history.redo()).toBe(true);
        shows();
      } finally {
        segmentation.setOverwriteMode('all');
      }
    }
  );
  it('never shows or stores an AI mask on a locked segment', () => {
    setReadOnly(vessel, true);
    const first = prepareMask(viewport, source);
    expect(first.publish(new Set([0, 1]))).toBe(true);
    expect(view()).toEqual([1, 2, 2, 255]);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    expect([...original]).toEqual([1, 2, 2, 255]);
    // Nothing of this proposal can be stored, so it stays open.
    expect(prepareMask(viewport, source).publish(new Set([0]))).toBe(true);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeDefined();
  });
  it('shows an AI mask that a lock held back when the lock goes', () => {
    setReadOnly(vessel, true);
    expect(prepareMask(viewport, source).publish(new Set([0]))).toBe(true);
    expect(view()).toEqual([1, 0, 2, 255]);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(false);
    setReadOnly(vessel, false);
    expect(view()).toEqual([2, 0, 2, 255]);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    expect([...original]).toEqual([2, 0, 2, 255]);
    // Undo gives the proposal back, and then nothing of it is left.
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([2, 0, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect([...original]).toEqual([1, 0, 2, 255]);
  });
  it('makes no segment when Redo of its first AI mask fails', () => {
    setActiveSegmentIndex('mask', 7);
    const first = () => ({
      draft: draftFor({
        viewport,
        target: { ...target, segmentIndex: 7 },
        pixels,
        imageId,
      }),
      segmentationImageData: { worldToIndex: (p) => p },
    });
    expect(prepareMask(viewport, first).publish(new Set([1]))).toBe(true);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    const rows = () => Object.keys(masks.getSegmentation('mask').segments);
    expect(rows()).toContain('7');
    expect(history.undo()).toBe(true);
    expect(rows()).not.toContain('7');
    const write = pixels.setAtIndex;
    pixels.setAtIndex = () => {
      throw new Error('no write');
    };
    try {
      expect(() => history.redo()).toThrow('no write');
    } finally {
      pixels.setAtIndex = write;
    }
    expect(rows()).not.toContain('7');
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(segmentation.getPreview(viewport)).toBeDefined();
  });
  it('gives an AI mask its own layer although a lock holds all of it back', () => {
    segmentation.setOverwriteMode('none');
    cacheReference();
    try {
      setReadOnly(vessel, true);
      expect(prepareMask(viewport, source).publish(new Set([0]))).toBe(true);
      expect(segmentation.getPreview(viewport)?.accept()).toBe(false);
      setReadOnly(vessel, false);
      expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
      const mask = masks.getSegmentation('mask');
      const { labelmapId, labelValue } = getSegmentBinding(mask, 2);
      const { labelmaps } = mask.representationData.Labelmap;
      const own = cache.getImage(labelmaps[labelmapId].imageIds[0]);
      expect(own.voxelManager.getAtIndex(0)).toBe(labelValue);
      // Both have the voxel.
      expect(original[0]).toBe(1);
    } finally {
      segmentation.setOverwriteMode('all');
    }
  });
  it('retries marker work on release, keeps manual fixes above later predictions and cancels late results', () => {
    const restore = jest.fn(),
      retry = jest.fn();
    const marker = (key) =>
      prepareMask(
        viewport,
        source,
        { key, annotations: [{ id: key }], restore },
        retry
      );
    const a = marker('A');
    setPointerHeld('mouse', true);
    try {
      expect(a.publish(new Set([1]))).toBe(false);
      expect(prepareMask(viewport, source)).toBeUndefined();
      expect(retry).not.toHaveBeenCalled();
    } finally {
      setPointerHeld('mouse', false);
    }
    expect(retry).toHaveBeenCalledTimes(1);
    expect(marker('A').publish(new Set([1]))).toBe(true);
    draw(vessel, 1, 1);
    draw(target, 2, 0);
    expect(marker('AB').publish(new Set([1, 2]))).toBe(true);
    expect(view()).toEqual([1, 1, 0, 255]);
    const stale = marker('ABC');
    expect(segmentation.getPreview(viewport)?.reject()).toBe(true);
    expect(stale.publish(new Set([1]))).toBe(false);
    expect(view()).toEqual([1, 0, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(restore).toHaveBeenLastCalledWith([{ id: 'AB' }], []);
    expect(stale.publish(new Set([1]))).toBe(false);
    expect(a.publish(new Set([1]))).toBe(false);
    expect(view()).toEqual([1, 1, 0, 255]);
    expect(history.redo()).toBe(true);
    expect(restore).toHaveBeenLastCalledWith([], [{ id: 'AB' }]);
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it('Redo of the move does not repeat a request that was taken back', () => {
    const first = viewport.getViewReference();
    const second = { ...first, sliceIndex: 5 };
    let shown = first;
    viewport.getViewReference = () => shown;
    viewport.setViewReference = (ref) => {
      shown = ref;
    };
    viewport.isReferenceViewable = (ref, options) =>
      !!options?.withNavigation || ref.sliceIndex === shown.sliceIndex;
    const restore = jest.fn();
    const ask = (key, carry) =>
      prepareMask(viewport, source, {
        key,
        annotations: [{ id: key }],
        restore,
        carry,
      });
    expect(ask('A').publish(new Set([1]))).toBe(true);
    let late;
    const move = jest.fn((show) => {
      if (show) late = ask('B', {});
    });
    expect(advanceMask(viewport, second, move)).toBe(true);
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    for (let n = 0; n < 2; n++) {
      expect(history.undo()).toBe(true);
      expect(shown).toBe(first);
      expect(restore).toHaveBeenLastCalledWith([{ id: 'A' }], []);
      expect(history.redo()).toBe(true);
      expect(shown).toBe(second);
      expect(late.publish(new Set([2]))).toBe(false);
      expect(segmentation.getPreview(viewport)).toBeUndefined();
      expect(history.canRedo).toBe(false);
    }
    expect(move.mock.calls.filter(([show]) => show)).toHaveLength(1);
  });

  it('advances on N once, reuses its mask and keeps the previous markers and pixels on undo', () => {
    const first = viewport.getViewReference();
    const second = { ...first, sliceIndex: 5 };
    let shown = first;
    viewport.getViewReference = () => shown;
    viewport.setViewReference = (ref) => {
      shown = ref;
    };
    viewport.isReferenceViewable = (ref, options) =>
      !!options?.withNavigation || ref.sliceIndex === shown.sliceIndex;
    const restore = jest.fn();
    const originalInput = prepareMask(viewport, source, {
      key: 'A',
      annotations: [{ id: 'A' }],
      restore,
    });
    const carry = {};
    const publish = jest.fn();
    const move = (show) => {
      if (!show) return;
      const next = prepareMask(viewport, source, {
        key: 'next',
        annotations: [{ id: 'B' }],
        restore,
        carry,
      });
      if (next.needsMask) {
        publish();
        expect(next.publish(new Set([2]))).toBe(true);
      }
    };
    const refused = jest.fn();
    eventTarget.addEventListener(Events.CHANGE_REFUSED, refused);
    try {
      expect(advanceMask(viewport, second, move)).toBe(false);
      expect(shown).toBe(first);
      expect(refused.mock.calls[0][0].detail.reason).toBe('maskPending');
      expect(originalInput.publish(new Set([1]))).toBe(true);
      expect(advanceMask(viewport, second, move)).toBe(true);
      expect(shown).toBe(second);
      expect(original[1]).toBe(2);
      expect(!!segmentation.getPreview(viewport)).toBe(true);
      expect(history.undo()).toBe(true);
      expect(shown).toBe(first);
      expect(restore).toHaveBeenLastCalledWith([{ id: 'A' }], []);
      expect(original[1]).toBe(0);
      expect(view()[1]).toBe(2);
      expect(history.redo()).toBe(true);
      expect(shown).toBe(second);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(original[1]).toBe(2);
      expect(history.undo(2)).toBe(true);
      expect(shown).toBe(first);
      expect(!!segmentation.getPreview(viewport)).toBe(false);
      expect(history.canUndo).toBe(false);
    } finally {
      eventTarget.removeEventListener(Events.CHANGE_REFUSED, refused);
    }
  });
  it('restores only the deleted segment’s strokes on undo', () => {
    draw(target, 1, 2);
    draw(vessel, 3, 1);
    removeSegment('mask', 2);
    expect(view()).toEqual([1, 0, 0, 1]);
    expect(history.undo()).toBe(true);
    expect(view()).toEqual([1, 2, 2, 1]);
    expect(history.redo()).toBe(true);
    expect(view()).toEqual([1, 0, 0, 1]);
  });
});

describe('async preview operations', () => {
  const run = (compute, apply) =>
    require('../src/display/runEdit').runEdit(
      viewport,
      target,
      'paint',
      compute,
      apply
    );

  it.each(['undo', 'sign-off', 'replaced', 'cancel', 'disable'])(
    'ignores a late result after %s, even if access has already reopened',
    async (cause) => {
      const apply = jest.fn();
      let signal;
      const job = run(async (abort) => {
        signal = abort;
        return 42;
      }, apply);
      if (cause === 'undo') {
        liveSegmentation(target.segmentationId)
          ?.segment(target.segmentIndex)
          ?.lock();
        history.undo();
      } else if (cause === 'sign-off') {
        setReadOnly({ collectionId: 'default' }, true);
        setReadOnly({ collectionId: 'default' }, false);
      } else if (cause === 'cancel') {
        expect(other.cancel({ all: true })).toBe(true);
        expect(signal.aborted).toBe(true);
      } else if (cause === 'disable') {
        releaseDisplay(viewport);
      } else {
        masks.removeSegmentation('mask');
        addSegmentations([
          {
            segmentationId: 'mask',
            segments: { 2: {} },
            representation: { type: 'Labelmap', data: { imageIds: [imageId] } },
          },
        ]);
      }
      expect(await job).toBe(false);
      expect(apply).not.toHaveBeenCalled();
      expect(other.cancel({ all: true })).toBe(false);
    }
  );

  it('applies once and releases its cancellation handle, including on error', async () => {
    const apply = jest.fn();
    expect(await run(async () => 42, apply)).toBe(true);
    expect(apply).toHaveBeenCalledWith(42);
    expect(apply).toHaveBeenCalledTimes(1);
    await expect(
      run(async () => {
        throw Error('decoder');
      }, apply)
    ).rejects.toThrow('decoder');
    expect(local.cancel()).toBe(false);
  });
});
it('undo restores an accepted preview on its mask after the originating pane closes', () => {
  draft.view.setAtIndex(1, 2);
  expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
  releaseDisplay(viewport);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(peer)).toBeDefined();
  expect(original[1]).toBe(0);
  expect(history.redo()).toBe(true);
  expect(original[1]).toBe(2);
});

describe('committed strokes', () => {
  it('holds the entire stroke for a signed-off overwritten segment, including remapped labels', () => {
    const { labelmapId } = getSegmentBinding(masks.getSegmentation('mask'), 1);
    setSegmentBinding(masks.getSegmentation('mask'), 1, {
      labelmapId,
      labelValue: 9,
    });
    pixels.setAtIndex(0, 9);
    const stroke = strokeOn(target, [
      [0, 2],
      [1, 2],
    ]);
    expect([...original]).toEqual([9, 0, 2, 255]);
    expect(stroke.accept()).toBe(true);
    setReadOnly({ segmentationId: 'mask', segmentIndex: 255 }, true);
    expect(history.canUndo).toBe(true);
    setReadOnly(vessel, true);
    expect(history.undo()).toBe(false);
    expect([...original]).toEqual([2, 2, 2, 255]);
    setReadOnly(vessel, false);
    expect(history.undo()).toBe(true);
    expect([...original]).toEqual([9, 0, 2, 255]);
    setReadOnly(target, true);
    expect(history.redo()).toBe(false);
    setReadOnly(target, false);
    expect(history.redo()).toBe(true);
    expect([...original]).toEqual([2, 2, 2, 255]);
  });

  it.each(['stroke', 'accept', 'clear'])(
    'keeps later edits out of both directions of a %s',
    (operation) => {
      if (operation === 'clear') {
        pixels.setAtIndex(1, 2);
        expect(clearSegmentValue('mask', 2)).toBe(true);
        expect([...original]).toEqual([1, 0, 0, 255]);
      } else {
        const { memo } = operation === 'accept' ? draft : strokeOn(target, []);
        memo.voxelManager.setAtIndex(1, 2);
        memo.voxelManager.setAtIndex(2, 0);
        expect(
          operation === 'accept'
            ? segmentation.getPreview(viewport)?.accept()
            : strokeOn(target, []).accept()
        ).toBe(true);
      }
      pixels.setAtIndex(1, 255);
      expect(history.undo()).toBe(true);
      expect([...original]).toEqual([1, 255, 2, 255]);
      if (operation === 'accept')
        expect([...renderImage(image).getPixelData()]).toEqual([
          1, 255, 0, 255,
        ]);
      // Even returning to the old value does not give history this voxel back.
      const retained = operation === 'clear' ? 2 : 0;
      pixels.setAtIndex(1, retained);
      expect(history.redo()).toBe(true);
      expect([...original]).toEqual([1, retained, 0, 255]);
      expect(history.undo()).toBe(true);
      expect([...original]).toEqual([1, retained, 2, 255]);
    }
  );

  it('never joins an unfinished preview stroke', () => {
    draft.view.setAtIndex(1, 2);
    const stroke = strokeOn(target, [[0, 2]]);
    expect(stroke).not.toBe(draft);
    expect(stroke.accept()).toBe(true);
    expect([...original]).toEqual([2, 0, 2, 255]);
    expect([...renderImage(image).getPixelData()]).toEqual([2, 2, 2, 255]);
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    expect([...original]).toEqual([2, 2, 2, 255]);
  });

  it('is refused when the voxels under it were replaced', () => {
    const refused = jest.fn();
    eventTarget.addEventListener(Events.CHANGE_REFUSED, refused);
    const stroke = strokeOn(target, [[1, 2]]);
    const next = original.slice();
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 2,
      height: 2,
      scalarData: next,
      numberOfComponents: 1,
    });
    expect(stroke.accept()).toBe(false);
    eventTarget.removeEventListener(Events.CHANGE_REFUSED, refused);
    expect(refused.mock.lastCall[0].detail.reason).toBe('changedWhileRunning');
    expect([...next]).toEqual([1, 0, 2, 255]);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(history.canUndo).toBe(false);
  });

  it('does not store a stroke that went back to its initial value', () => {
    const { memo } = strokeOn(target, [[0, 2]]);
    expect(memo.voxelManager.getAtIndex(0)).toBe(1);
    expect(memo.voxelManager.getAtIndex(1)).toBeUndefined();
    memo.voxelManager.setAtIndex(0, null);
    expect(strokeOn(target, []).accept()).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(modified).not.toHaveBeenCalled();
    expect([...renderImage(image).getPixelData()]).toEqual([1, 0, 2, 255]);
  });
});

describe('overlapping paint', () => {
  it.each(['sparse', 'rle'])(
    'lists %s labels by voxel position, independently of insertion order',
    (kind) => {
      const {
        labelRuns,
      } = require('../src/stateManagement/segmentation/labelmapModel/segmentPixels');
      const dimensions = [2, 2, 1];
      const vm =
        kind === 'sparse'
          ? utilities.VoxelManager.createMapVoxelManager({
              dimension: dimensions,
            })
          : utilities.VoxelManager.createRLEVolumeVoxelManager({ dimensions });
      for (const index of [3, 1, 2]) vm.setAtIndex(index, 255);
      expect(labelRuns(vm, 255)).toEqual([1, 4]);
      vm.setAtIndex(0, 1);
      expect(labelRuns(vm, 255)).toEqual([1, 4]);
      vm.setAtIndex(2, 0);
      expect(labelRuns(vm, 255)).toEqual([1, 2, 3, 4]);
    }
  );
  function overlap(test, preview = false) {
    const { getConfig, setConfig } = require('../src/config');
    const {
      getLabelmapForSegment,
    } = require('../src/stateManagement/segmentation/labelmapModel');
    const prior = getConfig();
    setConfig({ ...prior, segmentation: { overwriteMode: 'none' } });
    cacheReference();
    const id = () =>
      getLabelmapForSegment(masks.getSegmentation('mask'), 2).imageIds[0];
    try {
      if (preview) {
        draft.view.setAtIndex(0, 2);
        expect(id()).toBe(imageId);
        expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
      } else expect(strokeOn(target, [[0, 2]]).accept()).toBe(true);
      expect(id()).not.toBe(imageId);
      const {
        getLabelmapImageIdsForImageId,
      } = require('../src/stateManagement/segmentation/getCurrentLabelmapImageIdForViewport');
      expect(getLabelmapImageIdsForImageId('image', 'mask', 2)).toEqual([id()]);
      expect(getLabelmapImageIdsForImageId('image', 'mask', 1)).toEqual([
        imageId,
      ]);
      expect(getLabelmapImageIdsForImageId('image', 'mask', 17)).toEqual([]);
      expect([...original]).toEqual([1, 0, 0, 255]);
      expect([...cache.getImage(id()).getPixelData()]).toEqual([1, 0, 1, 0]);
      test(id, cache.getImage(id()).voxelManager);
    } finally {
      segmentation.setOverwriteMode('all');
    }
  }
  it('moves a segment to a private layer for a reversible stroke', () => {
    overlap((id) => {
      expect(history.undo()).toBe(true);
      expect(id()).toBe(imageId);
      expect([...original]).toEqual([1, 0, 2, 255]);
      expect(history.redo()).toBe(true);
      expect([...cache.getImage(id()).getPixelData()]).toEqual([1, 0, 1, 0]);
    });
  });
  it('shows both segments of a reopened preview, each on its own layer', () => {
    overlap((id) => {
      const view = () => [...renderImage(image).getPixelData()];
      const own = () => [...renderImage(cache.getImage(id())).getPixelData()];
      const { labelmaps } =
        masks.getSegmentation('mask').representationData.Labelmap;
      expect(Object.keys(labelmaps)).toHaveLength(2);
      expect(history.undo()).toBe(true);
      expect(!!segmentation.getPreview(viewport)).toBe(true);
      expect([...cache.getImage(id()).getPixelData()]).toEqual([0, 0, 1, 0]);
      expect(own()).toEqual([1, 0, 1, 0]);
      expect(view()).toEqual([1, 0, 0, 255]);
      // The stroke and the layer that it needed leave together.
      expect(history.undo()).toBe(true);
      expect(id()).toBe(imageId);
      expect(view()).toEqual([1, 0, 2, 255]);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(own()).toEqual([1, 0, 1, 0]);
      expect(history.redo()).toBe(true);
      expect([...cache.getImage(id()).getPixelData()]).toEqual([1, 0, 1, 0]);
    }, true);
  });

  // The stroke painted voxel 0, and the segment had voxel 2 before.
  it.each([
    [
      'a voxel added to the segment',
      (layer) => layer.setAtIndex(1, 1),
      [1, 2, 2, 255],
    ],
    [
      'a voxel removed from the segment',
      (layer) => layer.setAtIndex(2, 0),
      [1, 0, 0, 255],
    ],
  ])('Undo of a stroke with a move keeps %s', (_name, change, primary) => {
    overlap((id, layer) => {
      change(layer);
      const before = [...cache.getImage(id()).getPixelData()];
      expect(history.undo()).toBe(true);
      expect(id()).toBe(imageId);
      expect([...original]).toEqual(primary);
      expect(history.redo()).toBe(true);
      expect([...cache.getImage(id()).getPixelData()]).toEqual(before);
    });
  });

  it.each([
    [
      'another segment took a voxel',
      () => pixels.setAtIndex(2, 255),
      [0, 0, 1, 0],
    ],
    [
      'the new layer got another label',
      (layer) => layer.setAtIndex(1, 9),
      [0, 9, 1, 0],
    ],
    [
      'the old label is in use again',
      () => pixels.setAtIndex(1, 2),
      [0, 0, 1, 0],
    ],
  ])('Undo leaves the segment on its layer when %s', (_name, change, own) => {
    overlap((id, layer) => {
      change(layer);
      const moved = id();
      const primary = [...original];
      const after = [...cache.getImage(moved).getPixelData()];
      expect(history.undo()).toBe(true);
      expect(id()).toBe(moved);
      expect([...original]).toEqual(primary);
      expect([...cache.getImage(moved).getPixelData()]).toEqual(own);
      expect(history.redo()).toBe(true);
      expect(id()).toBe(moved);
      expect([...original]).toEqual(primary);
      expect([...cache.getImage(moved).getPixelData()]).toEqual(after);
    });
  });

  it.each([1, 9])(
    'never reinstalls a detached layer that acquired label %i',
    (value) => {
      overlap((id, layer) => {
        expect(history.undo()).toBe(true);
        layer.setAtIndex(1, value);
        const before = [...original];
        expect(history.redo()).toBe(false);
        expect(id()).toBe(imageId);
        expect([...original]).toEqual(before);
        expect(layer.getAtIndex(1)).toBe(value);
      });
    }
  );

  it.each([
    ['added', () => pixels.setAtIndex(1, 2), [1, 1, 1, 0]],
    ['removed', () => pixels.setAtIndex(2, 0), [1, 0, 0, 0]],
  ])('Redo keeps a voxel that was %s meanwhile', (_name, change, own) => {
    overlap((id) => {
      expect(history.undo()).toBe(true);
      change();
      const between = [...original];
      expect(history.redo()).toBe(true);
      expect(id()).not.toBe(imageId);
      expect([...original]).toEqual([1, 0, 0, 255]);
      expect([...cache.getImage(id()).getPixelData()]).toEqual(own);
      expect(history.undo()).toBe(true);
      expect([...original]).toEqual(between);
    });
  });
});
describe('segment lifetime', () => {
  const mask = () => masks.getSegmentation('mask');

  it('keeps a remapped binding on clear and records only changed pixels', () => {
    const binding = { ...getSegmentBinding(mask(), 2), labelValue: 9 };
    setSegmentBinding(mask(), 2, binding);
    pixels.setAtIndex(2, 9);
    expect(clearSegmentValue('mask', 2)).toBe(true);
    expect(clearSegmentValue('mask', 2)).toBe(false);
    expect([...original]).toEqual([1, 0, 0, 255]);
    expect(getSegmentBinding(mask(), 2)).toEqual(binding);
    setReadOnly(target, true);
    expect(history.undo()).toBe(false);
    setReadOnly(target, false);
    expect(history.undo()).toBe(true);
    expect(history.canUndo).toBe(false);
    expect([...original]).toEqual([1, 0, 9, 255]);
    expect(history.redo()).toBe(true);
    expect([...original]).toEqual([1, 0, 0, 255]);
  });

  it('allocates a free label for the first accepted stroke and never on cancellation', () => {
    const primary = getSegmentBinding(mask(), 1).labelmapId;
    setSegmentBinding(mask(), 1, { labelmapId: primary, labelValue: 7 });
    pixels.setAtIndex(0, 7);
    const selected = { segmentationId: 'mask', segmentIndex: 7 };
    setActiveSegmentIndex('mask', 7);
    expect(display.inspect(selected)).toBeUndefined();
    expect(local.check('paint', selected)).toEqual({ allowed: true });
    const start = () => {
      const active = draftFor({ viewport, target: selected, pixels, imageId });
      active.view.setAtIndex(1, 1);
      expect(!!segmentation.getPreview(viewport)).toBe(true);
      expect(mask().segments[7]).toBeUndefined();
      expect(getSegmentBinding(mask(), 7)).toBeUndefined();
      expect([...original]).toEqual([7, 0, 2, 255]);
    };
    start();
    expect(segmentation.getPreview(viewport)?.reject()).toBe(true);
    expect(mask().segments[7]).toBeUndefined();
    expect(history.canUndo).toBe(false);
    start();
    // The stroke keeps its number while another one is selected.
    setActiveSegmentIndex('mask', 3);
    expect(!!segmentation.getPreview(viewport)).toBe(true);
    expect(mask().segments[7]).toBeUndefined();
    expect(local.check('paint', selected)).toEqual({ allowed: true });
    display.cancel({ collectionId: 'default' });
    expect(!!segmentation.getPreview(viewport)).toBe(false);
    expect(local.check('paint', selected).allowed).toBe(false);
    setActiveSegmentIndex('mask', 7);
    start();
    expect(segmentation.getPreview(viewport)?.accept()).toBe(true);
    expect(getSegmentBinding(mask(), 7)).toEqual({
      labelmapId: primary,
      labelValue: 1,
    });
    expect(getSegmentBinding(mask(), 1)).toEqual({
      labelmapId: primary,
      labelValue: 7,
    });
    expect(mask().segments[7].segmentUID).toBeDefined();
    expect([...original]).toEqual([7, 1, 2, 255]);
    expect(history.undo()).toBe(true);
    expect([...original]).toEqual([7, 0, 2, 255]);
    expect(!!segmentation.getPreview(viewport)).toBe(true);
    expect(history.redo()).toBe(true);
    expect([...original]).toEqual([7, 1, 2, 255]);
  });

  it.each(['skip', 'throw'])(
    'does not publish a selected row on a failed first stroke (%s)',
    (mode) => {
      const BrushStrategy =
        require('../src/tools/segmentation/strategies/BrushStrategy').default;
      const { StrategyCallbacks } = require('../src/enums');
      setActiveSegmentIndex('mask', 3);
      const third = { segmentationId: 'mask', segmentIndex: 3 };
      const stroke = strokeOn(third, []);
      const brush = new BrushStrategy('test', {
        [StrategyCallbacks.Fill]: (data) => {
          if (mode === 'throw') {
            data.memo.voxelManager.setAtIndex(1, 3);
            throw new Error('Mask computation failed');
          }
        },
      });
      brush.initialize = () => ({
        ...third,
        viewport,
        draft: stroke,
        segmentationVoxelManager: stroke.view,
        memo: stroke.memo,
      });
      if (mode === 'throw')
        expect(() => brush.fill({}, {})).toThrow('Mask computation failed');
      else expect(brush.fill({}, {}).modified).toBe(false);
      expect(mask().segments[3]).toBeUndefined();
      expect(getSegmentBinding(mask(), 3)).toBeUndefined();
      expect([...original]).toEqual([1, 0, 2, 255]);
      expect([...renderImage(image).getPixelData()]).toEqual([1, 0, 2, 255]);
      expect(modified).not.toHaveBeenCalled();
      expect(history.canUndo).toBe(false);
    }
  );

  it('ends redo of a first stroke when another segment took its label', () => {
    const { labelmapId } = getSegmentBinding(mask(), 1);
    setActiveSegmentIndex('mask', 7);
    const seventh = { segmentationId: 'mask', segmentIndex: 7 };
    expect(strokeOn(seventh, [[1, 7]]).accept()).toBe(true);
    expect([...original]).toEqual([1, 7, 2, 255]);
    expect(history.undo()).toBe(true);
    expect(mask().segments[7]).toBeUndefined();
    setSegmentBinding(mask(), 1, { labelmapId, labelValue: 7 });
    expect(history.redo()).toBe(false);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(mask().segments[7]).toBeUndefined();
  });

  it('selects any index on a read-only mask without creating data, a binding or history', () => {
    setReadOnly({ segmentationId: 'mask' }, true);
    setActiveSegmentIndex('mask', 7);
    expect(mask().activeSegmentIndex).toBe(7);
    expect(mask().segments[7]).toBeUndefined();
    expect(mask().segmentOrder).toEqual([1, 2, 255]);
    expect(getSegmentBinding(mask(), 7)).toBeUndefined();
    expect(display.list('segment')).toHaveLength(3);
    expect(
      local.check('paint', { segmentationId: 'mask', segmentIndex: 7 })
    ).toEqual({ allowed: false, reason: 'readOnly' });
    expect(history.canUndo).toBe(false);
  });

  it('restores one segment, binding and order as one action, leaving protected neighbors alone', () => {
    const before = { ...mask().segments[2] };
    setReadOnly(vessel, true);
    expect(removeSegment('mask', 1)).toBe(false);
    expect(removeSegment('mask', 2)).toBe(true);
    expect(mask().segments[2]).toBeUndefined();
    expect(mask().activeSegmentIndex).toBe(255);
    expect([...original]).toEqual([1, 0, 0, 255]);
    setReadOnly({ segmentationId: 'mask' }, true);
    expect(history.undo()).toBe(false);
    setReadOnly({ segmentationId: 'mask' }, false);
    expect(history.undo()).toBe(true);
    expect(mask().segmentOrder).toEqual([1, 2, 255]);
    expect(mask().segments[2]).toEqual(before);
    expect(getSegmentBinding(mask(), 2).labelValue).toBe(2);
    expect([...original]).toEqual([1, 0, 2, 255]);
    expect(history.canUndo).toBe(false);
    setReadOnly(target, true);
    expect(history.redo()).toBe(false);
    setReadOnly(target, false);
    expect(history.redo()).toBe(true);
    expect([...original]).toEqual([1, 0, 0, 255]);
  });

  it('keeps a newly added segment if a later tool filled it without a step', () => {
    addSegment('mask', { segmentIndex: 3 });
    pixels.setAtIndex(1, 3);
    expect(history.undo()).toBe(false);
    expect(mask().segments[3]).toBeDefined();
    expect(getSegmentBinding(mask(), 3).labelValue).toBe(3);
  });

  it('keeps a restored segment that acquired more pixels before redo', () => {
    removeSegment('mask', 2);
    expect(history.undo()).toBe(true);
    pixels.setAtIndex(1, 2);
    expect(history.redo()).toBe(false);
    expect(mask().segments[2]).toBeDefined();
    expect([...original]).toEqual([1, 2, 2, 255]);
  });

  it('retires a deletion if the application loads a segment at the same index', () => {
    const uid = mask().segments[2].segmentUID;
    removeSegment('mask', 2);
    masks.updateSegmentation('mask', { segments: { 2: {} } });
    expect(mask().segments[2].segmentUID).toBeDefined();
    expect(mask().segments[2].segmentUID).not.toBe(uid);
    expect(history.undo()).toBe(false);
    expect([...original]).toEqual([1, 0, 0, 255]);
  });
});
describe('derived representations', () => {
  function convert(compute) {
    return convertOnce('mask', 'Surface', (current) =>
      computeAndAddRepresentation(
        'mask',
        'Surface',
        compute,
        undefined,
        current
      )
    );
  }
  const result = (id) => ({ geometryIds: new Map([[1, id]]) });
  it('shares one conversion for two panes and retries an empty result', async () => {
    const compute = jest.fn(async () => ({ geometryIds: new Map() }));
    const a = convert(compute);
    const b = convert(compute);
    expect(await a).toBeUndefined();
    expect(await b).toBeUndefined();
    expect(compute).toHaveBeenCalledTimes(1);
    expect(
      masks.getSegmentation('mask').representationData.Surface
    ).toBeUndefined();
    await convert(async () => result('filled'));
    expect(masks.getSegmentation('mask').representationData.Surface).toEqual(
      result('filled')
    );
  });

  it('drops the conversion of a retired lifetime even when the replacement has the same ID', async () => {
    let resolve;
    const first = convert(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    masks.removeSegmentation('mask');
    addSegmentations([
      {
        segmentationId: 'mask',
        representation: { type: 'Labelmap', data: { imageIds: [imageId] } },
      },
    ]);
    const next = await convert(async () => result('fresh'));
    resolve(result('old'));
    expect(await first).toBeUndefined();
    expect(next).toEqual(result('fresh'));
    expect(masks.getSegmentation('mask').representationData.Surface).toEqual(
      next
    );
  });

  it('invalidates an in-flight conversion when committed pixels change', async () => {
    let resolve;
    const first = convert(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    clearSegmentValue('mask', 2);
    resolve(result('old'));
    expect(await first).toBeUndefined();
    expect(
      masks.getSegmentation('mask').representationData.Surface
    ).toBeUndefined();
  });
});

it('runs the first preview on a selected index without registering a phantom row', async () => {
  const { runEdit } = require('../src/display/runEdit');
  const pending = { ...target, segmentIndex: 5 };
  setActiveSegmentIndex('mask', 5);
  const apply = jest.fn();
  expect(local.check('paint', pending)).toEqual({ allowed: true });
  expect(await runEdit(viewport, pending, 'paint', async () => 32, apply)).toBe(
    true
  );
  expect(apply).toHaveBeenCalledWith(32);
  expect(getEntry(pending)).toBeUndefined();
  const job = runEdit(viewport, pending, 'paint', async () => 33, apply);
  expect(display.cancel({ collectionId: 'default' })).toBe(true);
  expect(await job).toBe(false);
  expect(display.cancel({ collectionId: 'default' })).toBe(false);
  expect(apply).toHaveBeenCalledTimes(1);
  releaseDisplay(viewport);
});

it('only cancels a live gesture in its own pane, even if an id is reused', () => {
  const { beginSegmentDrawing } = require('../src/display/drawing');
  const tool = { cancel: jest.fn() };
  viewport.element = document.createElement('div');
  peer.element = document.createElement('div');
  const end = beginSegmentDrawing(tool, viewport, getEntry(target));
  try {
    other.configure({ editing: false });
    expect(other.cancel()).toBe(false);
    other.configure({ editing: true });
    expect(other.cancel()).toBe(false);
    expect(tool.cancel).not.toHaveBeenCalled();
    expect(local.cancel()).toBe(true);
    expect(tool.cancel).toHaveBeenCalledTimes(1);
  } finally {
    end();
  }
});

it('drops every job of a removed read without touching the other reads or committing pixels', async () => {
  draft.view.setAtIndex(1, 2);
  const apply = jest.fn();
  const job = require('../src/display/runEdit').runEdit(
    viewport,
    target,
    'paint',
    async () => 42,
    apply
  );
  expect(display.cancel({ collectionId: 'other' })).toBe(false);
  expect(!!segmentation.getPreview(viewport)).toBe(true);
  local.configure({ collections: { default: 'view' } });
  expect(display.cancel({ collectionId: 'default' })).toBe(true);
  expect(display.cancel({ collectionId: 'default' })).toBe(false);
  expect(!!segmentation.getPreview(peer)).toBe(false);
  expect(await job).toBe(false);
  expect(apply).not.toHaveBeenCalled();
  expect([...original]).toEqual([1, 0, 2, 255]);
  expect(history.canUndo).toBe(false);
});

it('keeps the same preview through origin release, and rechecks edit rights in the acting pane', () => {
  draft.view.setAtIndex(1, 2);
  draft.finishStroke();
  const stale = segmentation.getPreview(viewport);
  const preview = segmentation.getPreview(peer);
  releaseDisplay(viewport);
  expect(stale.accept()).toBe(false);
  expect(stale.reject()).toBe(false);
  other.configure({ editing: false });
  expect(preview.accept()).toBe(false);
  expect(preview.reject()).toBe(false);
  expect(other.cancel()).toBe(false);
  other.configure({ editing: true, collections: { default: 'view' } });
  expect(preview.accept()).toBe(false);
  expect(preview.reject()).toBe(false);
  other.configure({ collections: { default: 'edit' } });
  setReadOnly(target, true);
  expect(preview.accept()).toBe(false);
  expect(preview.reject()).toBe(true);
  expect(original[1]).toBe(0);
  setReadOnly(target, false);
  const next = draftFor({ viewport: peer, target, imageId, pixels });
  next.view.setAtIndex(1, 2);
  next.finishStroke();
  expect(preview.reject()).toBe(false);
  expect(preview.accept()).toBe(false);
  expect(segmentation.getPreview(peer).accept()).toBe(true);
  expect(original[1]).toBe(2);
});

it('never redirects a handle or Escape to another segmentation sharing the default collection', () => {
  draft.view.setAtIndex(1, 2);
  draft.finishStroke();
  const pending = segmentation.getPreview(viewport);
  const cancel = jest.fn();
  const finish = trackInteraction({
    viewport,
    entry: getEntry(target),
    cancel,
  });
  addSegmentations([
    {
      segmentationId: 'another',
      segments: { 2: {} },
      representation: {
        type: 'Labelmap',
        data: { imageIds: [imageId], referencedImageIds: ['image'] },
      },
    },
  ]);
  local.configure({ activeSegmentationId: 'another' });
  expect(segmentation.getPreview(viewport)).toBeUndefined();
  expect(pending.accept()).toBe(false);
  expect(pending.reject()).toBe(false);
  expect(local.cancel()).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  finish();
  local.configure({ activeSegmentationId: 'mask' });
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(original[1]).toBe(2);
});

it('retains all finished strokes when a preview is reopened after its pane is gone', () => {
  draft.view.setAtIndex(1, 2);
  draft.finishStroke();
  const pending = segmentation.getPreview(peer);
  expect(pending.accept()).toBe(true);
  releaseDisplay(viewport);
  expect(history.undo()).toBe(true);
  expect(pending.reject()).toBe(false);
  expect(segmentation.getPreview(peer).reject()).toBe(true);
  expect(history.canRedo).toBe(false);
  expect(history.undo()).toBe(true);
  expect(pending.accept()).toBe(false);
  expect(history.redo()).toBe(true);
  expect(original[1]).toBe(0);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(peer).accept()).toBe(true);
  expect(original[1]).toBe(2);
});

it('keeps display colors out of draft reads, edits, siblings, and stored data', () => {
  const colored = new LabelmapDraft({
    viewport,
    target,
    imageId,
    pixels,
    color: [225, 0, 225, 255],
  });
  colored.view.setAtIndex(1, 2);
  const key = renderPixels(pixels).getAtIndex(1);
  expect([0, 1, 2, 255]).not.toContain(key);
  expect(renderImage(image).getPixelData()[1]).toBe(key);
  expect(colored.view.getAtIndex(1)).toBe(2);
  expect([...draft.view.getScalarData()]).toEqual([1, 2, 2, 255]);
  expect([...original]).toEqual([1, 0, 2, 255]);
  const data = masks.getSegmentation('mask');
  const { labelmapId } = getSegmentBinding(data, 2);
  expect(getSegmentBinding(data, key)).toBeUndefined();
  setSegmentBinding(data, 3, { labelmapId, labelValue: key });
  expect(renderImage(image).getPixelData()[1]).toBe(2);
  colored.cancel();
  expect(renderImage(image)).toBe(image);
});
