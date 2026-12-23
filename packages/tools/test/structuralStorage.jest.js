import {
  cache,
  ImageVolume,
  imageLoader,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import {
  changed,
  closeScene,
  grid,
  history,
  imagePixels,
  lastRefusal,
  openScene,
  pane,
  segment,
  segmentationId,
  voxels,
} from './labelmapScene';

// Edits of whole segments on every kind of storage: 4D masks, layers with
// several mask images for a slice, volumes, and images that an application
// replaces.

afterEach(closeScene);
const { copySegment, helpers, modifySegment, removeSegment } = segmentation;
const SIZE = 16;
const SLICES = 3;
const mask = () => masks.getSegmentation(segmentationId);
const labelmap = () => mask().representationData.Labelmap;
const layers = () => getLabelmaps(mask());
const target = (segmentIndex) => ({ segmentationId, segmentIndex });
const copy = (from, to, options) =>
  copySegment({ from: target(from), to: target(to), ...options });
const sources = (count = SLICES) =>
  Array.from({ length: count }, (_, z) => `source:1:${z}`);
const imagesFor = (references) =>
  imageLoader.createAndCacheDerivedLabelmapImages(references);
const read = (volume) =>
  Array.from({ length: volume.dimensions[2] * SIZE }, (_, i) =>
    volume.voxelManager.getAtIndex(i)
  ).flatMap((label, i) => (label ? [[i, label]] : []));

/** `A` has its own images and those of `B` for slice 1. */
function openMerged() {
  openScene({
    slices: SLICES,
    layers: { A: undefined, B: [1], C: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
  });
  const { labelmaps } = labelmap();
  const { A, B } = labelmaps;
  A.imageIds = [...A.imageIds, ...B.imageIds];
  A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
  delete labelmaps.B;
  imagePixels('A', 1).setAtIndex(0, 1);
  imagePixels('B', 1).setAtIndex(1, 1);
  imagePixels('B', 1).setAtIndex(2, 2);
  imagePixels('A', 0).setAtIndex(5, 1);
  return A;
}

describe('a layer with several mask images for a slice', () => {
  it('can be copied from, as all of its images show it', () => {
    openMerged();
    expect(copy(1)).toBe(4);
    const after = voxels();
    expect(after).toEqual({ 1: [5, 16, 17], 2: [18], 4: [5, 16, 17] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [5, 16, 17], 2: [18] });
    expect(layers()).toHaveLength(2);
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual(after);
  });

  it('gives a segment that takes a copy a layer of its own', () => {
    openMerged();
    imagePixels('C', 1).setAtIndex(2, 1);
    imagePixels('C', 2).setAtIndex(3, 1);
    expect(copy(3, 1)).toBe(1);
    expect(voxels()).toEqual({ 1: [5, 16, 17, 18, 35], 2: [18], 3: [18, 35] });
    expect(history.undo()).toBe(true);
    // Every voxel is back on the image that had it.
    expect([
      imagePixels('A', 1).getAtIndex(0),
      imagePixels('B', 1).getAtIndex(1),
      imagePixels('A', 1).getAtIndex(1),
    ]).toEqual([1, 1, 0]);
    expect(history.redo()).toBe(true);
    expect(voxels()[1]).toEqual([5, 16, 17, 18, 35]);
  });

  it('honors a lock on each of the images', () => {
    openMerged();
    segment(2).lock();
    imagePixels('C', 1).setAtIndex(2, 1);
    imagePixels('C', 1).setAtIndex(4, 1);
    expect(copy(3, 1)).toBe(1);
    expect(voxels()[1]).toEqual([5, 16, 17, 20]);
    const [[{ detail }]] = changed.mock.calls.slice(-1);
    expect(detail.skippedVoxelCount).toBe(1);
  });

  it('lets a segment leave for one image per slice, where it can be edited', async () => {
    openMerged();
    const edit = () =>
      modifySegment(segment(1), 'add', { grid: grid(SLICES), runs: [20, 22] });
    const id = helpers.moveSegmentToPrivateLabelmap(segmentationId, 1);
    const layer = layers().find(({ labelmapId }) => labelmapId === id);
    expect(layer.referencedImageIds).toEqual(sources());
    expect(layer.imageIds).toHaveLength(SLICES);
    expect(voxels()).toEqual({ 1: [5, 16, 17], 2: [18] });
    expect(await edit()).toBe(true);
    expect(voxels()[1]).toEqual([5, 16, 17, 20, 21]);
    // Also when it is the last one there.
    helpers.moveSegmentToPrivateLabelmap(segmentationId, 2);
    expect(voxels()[2]).toEqual([18]);
    expect(imagePixels('B', 1).getAtIndex(2)).toBe(0);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [5, 16, 17], 2: [18] });
    expect(imagePixels('B', 1).getAtIndex(2)).toBe(2);
  });

  it('gets a voxel that the application added back on its first image', () => {
    openMerged();
    helpers.clearSegmentValue(segmentationId, 2);
    const id = helpers.moveSegmentToPrivateLabelmap(segmentationId, 1);
    const { imageIds } = layers().find(({ labelmapId }) => labelmapId === id);
    cache.getImage(imageIds[1]).voxelManager.setAtIndex(9, 1);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [5, 16, 17, 25], 2: [18] });
    expect(imagePixels('A', 1).getAtIndex(9)).toBe(1);
    expect(imagePixels('B', 1).getAtIndex(1)).toBe(1);
  });

  it('is cleared and deleted on all of its images', () => {
    openMerged();
    const before = voxels();
    expect(helpers.clearSegmentValue(segmentationId, 1)).toBe(true);
    expect(voxels()).toEqual({ 2: [18] });
    expect(removeSegment(segmentationId, 2)).toBe(true);
    expect(voxels()).toEqual({});
    expect(history.undo(2)).toBe(true);
    expect(voxels()).toEqual(before);
  });
});

describe('copies between masks', () => {
  function addPlain(references, segments = {}) {
    const images = imagesFor(references);
    segmentation.addSegmentations([
      {
        segmentationId: 'plain',
        segments,
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: images.map(({ imageId }) => imageId),
            referencedImageIds: references,
          },
        },
      },
    ]);
    return () =>
      images.flatMap(({ referencedImageId, voxelManager }) =>
        Array.from(voxelManager.getScalarData()).flatMap((label, i) =>
          label ? [`${referencedImageId}/${i}`] : []
        )
      );
  }
  const into = (to = {}) =>
    copySegment({
      from: target(1),
      to: { segmentationId: 'plain', ...to },
    });

  it.each([
    ['images', () => {}],
    [
      'a volume, which sorts its slices',
      () => helpers.convertStackToVolumeLabelmap({ segmentationId }),
    ],
    [
      'a volume, and only the mask names its sources',
      () => {
        for (const id of layers()[0].imageIds)
          cache.getImage(id).referencedImageId = undefined;
        return helpers.convertStackToVolumeLabelmap({ segmentationId });
      },
    ],
  ])('pair by source image when the source is %s', async (_name, convert) => {
    openScene({
      slices: SLICES,
      layers: { A: undefined },
      segments: { 1: ['A', 1] },
    });
    // The two masks list their images in opposite orders.
    const [layer] = layers();
    layer.imageIds.reverse();
    layer.referencedImageIds.reverse();
    imagePixels('A', 0).setAtIndex(5, 1);
    const plain = addPlain(sources());
    await convert();
    expect(into()).toBe(1);
    expect(plain()).toEqual(['source:1:0/5']);
    expect(history.undo()).toBe(true);
    expect(plain()).toEqual([]);
    expect(history.redo()).toBe(true);
    expect(plain()).toEqual(['source:1:0/5']);
  });

  it('need only the slices that have something to copy', () => {
    openScene({
      slices: SLICES,
      layers: { A: undefined },
      segments: { 1: ['A', 1] },
    });
    imagePixels('A', 1).setAtIndex(5, 1);
    const plain = addPlain(['source:1:1', 'source:1:2'], { 1: {} });
    expect(into({ segmentIndex: 1 })).toBe(1);
    expect(plain()).toEqual(['source:1:1/5']);
    imagePixels('A', 0).setAtIndex(5, 1);
    imagePixels('A', 1).setAtIndex(6, 1);
    const { segments } = masks.getSegmentation('plain');
    const rows = Object.keys(segments);
    for (const to of [{}, { segmentIndex: 1 }])
      expect(() => into(to)).toThrow('same source images');
    // Nothing is half done.
    expect(plain()).toEqual(['source:1:1/5']);
    expect(Object.keys(segments)).toEqual(rows);
    expect(history.undo()).toBe(true);
    expect(history.canUndo).toBe(false);
  });

  it('have nothing to do when the target has everything, locked or not', () => {
    openScene({
      slices: 1,
      layers: { A: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['C', 1] },
    });
    imagePixels('A').setAtIndex(5, 1);
    expect(copy(1, 2)).toBe(2);
    segment(1).lock();
    expect(copy(1, 2)).toBe(2);
    expect(lastRefusal()).toBeUndefined();
  });

  it('never replace a label that belongs to no segment', () => {
    openScene({
      slices: 1,
      layers: { A: undefined, C: undefined },
      segments: { 1: ['C', 1] },
    });
    imagePixels('C').setAtIndex(0, 1);
    imagePixels('C').setAtIndex(1, 1);
    imagePixels('A').setAtIndex(0, 9);
    expect(copy(1)).toBe(2);
    expect(voxels()[2]).toEqual([0, 1]);
    expect(imagePixels('A').getAtIndex(0)).toBe(9);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1] });
    expect(imagePixels('A').getAtIndex(0)).toBe(9);
  });

  it('give the frame of reference to an empty mask, and take it back', () => {
    openScene({
      slices: 1,
      layers: { A: undefined },
      segments: { 1: ['A', 1] },
    });
    masks.updateSegmentation(segmentationId, {
      source: { FrameOfReferenceUID: 'frame' },
    });
    imagePixels('A').setAtIndex(5, 1);
    addPlain(sources(1));
    const frame = () =>
      masks.getSegmentation('plain').source?.FrameOfReferenceUID;
    const before = frame();
    expect(into()).toBe(1);
    expect(frame()).toBe('frame');
    expect(history.undo()).toBe(true);
    expect(frame()).toBe(before);
    expect(history.redo()).toBe(true);
    expect(frame()).toBe('frame');
  });
});

describe('images that are not there', () => {
  it('stop an edit of the whole segment instead of leaving a part', () => {
    openScene({ slices: SLICES, layers: { A: undefined } });
    for (const z of [0, 1, 2]) imagePixels('A', z).setAtIndex(5, 1);
    cache.removeImageLoadObject('A:1:1', { force: true });
    expect(helpers.clearSegmentValue(segmentationId, 1)).toBe(false);
    expect(lastRefusal()).toBe('noTarget');
    expect(removeSegment(segmentationId, 1)).toBe(false);
    expect(() => copy(1)).toThrow('images of both masks');
    expect([0, 2].map((z) => imagePixels('A', z).getAtIndex(5))).toEqual([
      1, 1,
    ]);
    expect(Object.keys(mask().segments)).toEqual(['1', '2']);
    expect(history.canUndo).toBe(false);
  });

  it('end a step that would bring voxels back into another image', () => {
    openScene({ slices: SLICES, layers: { A: undefined } });
    imagePixels('A', 0).setAtIndex(5, 1);
    imagePixels('A', 1).setAtIndex(6, 2);
    // The copy overlaps, so segment 2 leaves with its voxel on slice 1.
    expect(copy(1, 2)).toBe(2);
    expect(layers()).toHaveLength(2);
    const image = cache.getImage('A:1:1');
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      scalarData: new Uint8Array(SIZE),
      numberOfComponents: 1,
    });
    const now = voxels();
    expect(history.undo()).toBe(false);
    expect(voxels()).toEqual(now);
    expect(image.voxelManager.getAtIndex(6)).toBe(0);
  });
});

describe('volumes that store their own voxels', () => {
  function addVolume(id, segments) {
    const pixels = new Uint8Array(SLICES * SIZE);
    const volume = new ImageVolume({
      volumeId: id,
      dimensions: [4, 4, SLICES],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: { FrameOfReferenceUID: 'frame' },
      dataType: 'Uint8Array',
      imageIds: [],
      referencedVolumeId: 'series',
      voxelManager: utilities.VoxelManager.createScalarVolumeVoxelManager({
        dimensions: [4, 4, SLICES],
        scalarData: pixels,
        numberOfComponents: 1,
      }),
    });
    cache.putVolumeSync(id, volume);
    segmentation.addSegmentations([
      {
        segmentationId: id,
        segments,
        representation: {
          type: 'Labelmap',
          data: { volumeId: id, referencedVolumeId: 'series' },
        },
      },
    ]);
    return () => [...pixels].flatMap((label, i) => (label ? [[i, label]] : []));
  }

  it('show on each slice what a lock there holds back', async () => {
    const { draftPixels } = require('../src/display/draftProjection');
    openScene({ slices: 1 });
    const stored = addVolume('own', { 1: {}, 2: {} });
    const { voxelManager } = cache.getVolume('own');
    // Segment 1 is on the last two slices only.
    for (const i of [20, 21, 37]) voxelManager.setAtIndex(i, 1);
    const live = (index) => segmentation.get('own').segment(index);
    live(1).lock();
    const viewport = pane('own-pane');
    require('../src')
      .context.forViewport(viewport)
      .configure({ activeSegmentationId: 'own' });
    expect(
      await modifySegment(
        live(2),
        'add',
        { grid: grid(SLICES), runs: [4, 6, 20, 23, 36, 38] },
        { viewport, preview: true }
      )
    ).toBe(true);
    const partly = [
      [4, 2],
      [5, 2],
      [20, 1],
      [21, 1],
      [22, 2],
      [36, 2],
      [37, 1],
    ];
    const whole = () =>
      [...draftPixels(voxelManager).getScalarData()].flatMap((label, i) =>
        label ? [[i, label]] : []
      );
    expect(whole()).toEqual(partly);
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(stored()).toEqual(partly);
  });

  it('are copied, cleared and restored like images', () => {
    openScene({ slices: 1 });
    const first = addVolume('first', { 1: {} });
    const second = addVolume('second', { 1: {}, 2: {} });
    const { voxelManager } = cache.getVolume('first');
    for (const i of [3, 20, 21]) voxelManager.setAtIndex(i, 1);
    const from = { segmentationId: 'first', segmentIndex: 1 };
    const states = [second()];
    const step = (result, action) => {
      expect(action()).toBe(result);
      states.push(second());
    };
    step(2, () =>
      copySegment({ from, to: { segmentationId: 'second', segmentIndex: 2 } })
    );
    // An overlap needs a volume of the series for another layer. Without one
    // nothing changes.
    const rows = () => Object.keys(masks.getSegmentation('second').segments);
    const intoNew = () =>
      copySegment({ from, to: { segmentationId: 'second' } });
    expect(intoNew).toThrow('Referenced volume');
    expect([second(), rows()]).toEqual([states[1], ['1', '2']]);
    step(true, () => helpers.clearSegmentValue('second', 2));
    step(3, intoNew);
    expect(states[1]).toEqual([
      [3, 2],
      [20, 2],
      [21, 2],
    ]);
    expect(states[2]).toEqual([]);
    expect(states[3]).toEqual([
      [3, 3],
      [20, 3],
      [21, 3],
    ]);
    for (const n of [2, 1, 0]) {
      expect(history.undo()).toBe(true);
      expect(second()).toEqual(states[n]);
    }
    for (const n of [1, 2, 3]) {
      expect(history.redo()).toBe(true);
      expect(second()).toEqual(states[n]);
    }
    expect(first()).toEqual([
      [3, 1],
      [20, 1],
      [21, 1],
    ]);
  });
});

it('splits a layer that names only its volume, slice by slice', () => {
  openScene({ slices: SLICES });
  volumeLoader.createAndCacheVolumeFromImagesSync('series', sources());
  const { voxelManager } = volumeLoader.createAndCacheDerivedLabelmapVolume(
    'series',
    { volumeId: 'mask' }
  );
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: {}, 2: {} },
      representation: {
        type: 'Labelmap',
        data: {
          volumeId: 'mask',
          referencedVolumeId: 'series',
          // The order of the acquisition is not the one of the volume.
          referencedImageIds: sources().reverse(),
        },
      },
    },
  ]);
  voxelManager.setAtIndex(5, 1);
  const id = helpers.moveSegmentToPrivateLabelmap('mask', 1);
  expect(id).not.toBe('mask');
  expect(voxelManager.getAtIndex(5)).toBe(0);
  const [, layer] = getLabelmaps(masks.getSegmentation('mask'));
  const held = layer.imageIds.filter((imageId) =>
    cache.getImage(imageId).voxelManager.getScalarData().some(Boolean)
  );
  expect(
    held.map((imageId) => cache.getImage(imageId).referencedImageId)
  ).toEqual(['source:1:0']);
  expect(layer.referencedImageIds[layer.imageIds.indexOf(held[0])]).toBe(
    'source:1:0'
  );
});

describe('a 4D mask (D1, D2)', () => {
  beforeEach(() => {
    openScene({ slices: 2, groups: 2 });
    imagePixels('A', 0, 1).setAtIndex(1, 1);
    imagePixels('A', 1, 2).setAtIndex(2, 1);
  });
  const all = () => [voxels(1), voxels(2)];
  function replacePixels(z, group) {
    const image = cache.getImage(`A:${group}:${z}`);
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      scalarData: new Uint8Array(SIZE),
      numberOfComponents: 1,
    });
    return image.voxelManager;
  }

  it.each([
    ['clear', () => helpers.clearSegmentValue(segmentationId, 1)],
    ['delete', () => removeSegment(segmentationId, 1)],
    ['copy', () => copy(1)],
    ['copy onto another segment', () => copy(1, 2)],
  ])('%s covers every phase in one step, with one event each', (_name, act) => {
    const before = all();
    changed.mockClear();
    act();
    const phases = changed.mock.calls.map(
      ([{ detail }]) => detail.dimensionGroupNumber
    );
    expect(phases).toEqual([1, 2]);
    const after = all();
    expect(after).not.toEqual(before);
    expect(history.undo()).toBe(true);
    expect(all()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(all()).toEqual(after);
  });

  it('copies one phase, and leaves the others alone', () => {
    changed.mockClear();
    expect(copy(1, 2, { dimensionGroupNumber: 2 })).toBe(2);
    expect(all()).toEqual([{ 1: [1] }, { 1: [18], 2: [18] }]);
    expect(changed.mock.calls.map(([{ detail }]) => detail)).toEqual([
      expect.objectContaining({ dimensionGroupNumber: 2, segmentIndex: 2 }),
    ]);
    expect(() => copy(1, 2, { dimensionGroupNumber: 3 })).toThrow(
      'Unknown dimension group'
    );
  });

  it.each([
    [1, 0, false],
    [2, 0, true],
  ])(
    'the copy of phase 1 ends only with its own images (phase %i, slice %i)',
    (group, slice, stays) => {
      expect(copy(1, 2, { dimensionGroupNumber: 1 })).toBe(2);
      const pixels = replacePixels(slice, group);
      const now = all();
      expect(history.undo()).toBe(stays);
      if (stays) expect(voxels(1)).toEqual({ 1: [1] });
      else expect(all()).toEqual(now);
      expect([...pixels.getScalarData()].some(Boolean)).toBe(false);
    }
  );
});

describe('images that come back under their IDs', () => {
  /** The application loads the mask images again, with the same voxels. */
  function reload(layer) {
    layer.imageIds.forEach((id, n) => {
      const { voxelManager } = cache.getImage(id);
      const [, group, z] = layer.referencedImageIds[n].split(':');
      cache.removeImageLoadObject(id, { force: true });
      imageLoader.createAndCacheLocalImage(id, {
        dimensions: [4, 4],
        spacing: [1, 1],
        origin: [0, 0, Number(z)],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        frameOfReferenceUID: 'frame',
        referencedImageId: `source:${group}:${z}`,
        scalarData: Uint8Array.from({ length: SIZE }, (_, i) =>
          voxelManager.getAtIndex(i)
        ),
      });
    });
  }
  /** Or it only gives them another buffer, and tells so. */
  function swap(layer) {
    for (const id of layer.imageIds) {
      const image = cache.getImage(id);
      image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
        width: 4,
        height: 4,
        scalarData: Uint8Array.from({ length: SIZE }, (_, i) =>
          image.voxelManager.getAtIndex(i)
        ),
        numberOfComponents: 1,
      });
    }
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      segmentationId
    );
  }

  it.each([
    ['reload', 1, reload],
    ['reload', 2, reload],
    ['swap', 1, swap],
    ['swap', 2, swap],
  ])(
    'an edit after a %s reaches the images that the panes show (%i phases)',
    async (_name, groups, renew) => {
      openScene({ slices: SLICES, groups, layers: { A: undefined } });
      const options = groups > 1 ? { dimensionGroupNumber: 2 } : {};
      const edit = (operation, own) => {
        const data = new Uint8Array(SLICES * SIZE);
        for (const i of own) data[i] = 1;
        return modifySegment(
          segment(1),
          operation,
          { grid: grid(SLICES), data },
          options
        );
      };
      const own = () => voxels(groups);
      expect(await edit('add', [4, 5, 20])).toBe(true);
      const [layer] = layers();
      const shows = () => {
        const volume =
          getOrCreateDynamicLabelmapVolume(mask()) ??
          getOrCreateLabelmapVolume(layer);
        volume.voxelManager.setDimensionGroupNumber?.(groups);
        return read(volume).map(([i]) => i);
      };
      expect(shows()).toEqual([4, 5, 20]);
      renew(layer);
      expect(await edit('set', [5, 6])).toBe(true);
      expect(own()).toEqual({ 1: [5, 6] });
      expect(shows()).toEqual([5, 6]);
      expect(history.undo()).toBe(true);
      expect(own()).toEqual({ 1: [4, 5, 20] });
      // The step before wrote to images that are gone.
      expect(history.undo()).toBe(false);
      expect(history.redo()).toBe(true);
      expect(own()).toEqual({ 1: [5, 6] });
    }
  );

  it('also when the application made the volume over them', async () => {
    openScene({ slices: SLICES, layers: { A: undefined } });
    const [layer] = layers();
    volumeLoader.createAndCacheVolumeFromImagesSync('own', layer.imageIds);
    segmentation.addSegmentations([
      {
        segmentationId: 'second',
        segments: { 1: {} },
        representation: { type: 'Labelmap', data: { volumeId: 'own' } },
      },
    ]);
    const edit = (start, end) =>
      modifySegment(segmentation.get('second').segment(1), 'add', {
        grid: grid(SLICES),
        runs: [start, end],
      });
    expect(await edit(0, 2)).toBe(true);
    reload(layer);
    expect(await edit(2, 3)).toBe(true);
    const pixels = cache.getImage(layer.imageIds[0]).voxelManager;
    expect([0, 1, 2, 3].map((i) => pixels.getAtIndex(i))).toEqual([1, 1, 1, 0]);
  });
});

describe('a volume over images that the application replaces', () => {
  const open = () => {
    openScene({
      slices: SLICES,
      layers: { A: undefined, B: undefined },
      segments: { 1: ['A', 1] },
    });
    imagePixels('B', 2).setAtIndex(4, 1);
    return layers()[0];
  };

  it('shows the new image', () => {
    const layer = open();
    const first = getOrCreateLabelmapVolume(layer);
    expect(getOrCreateLabelmapVolume(layer)).toBe(first);
    // In place, and with the same source image.
    layer.imageIds[2] = 'B:1:2';
    const second = getOrCreateLabelmapVolume(layer);
    expect(read(second)).toEqual([[36, 1]]);
    expect(cache.getVolume(first.volumeId)).toBeUndefined();
    // The image itself belongs to the application.
    expect(cache.getImage('A:1:2')).toBeDefined();
    // New arrays with the same images change nothing.
    layer.imageIds = [...layer.imageIds];
    expect(getOrCreateLabelmapVolume(layer)).toBe(second);
  });

  it('is edited through the new image, and the old steps end', async () => {
    const layer = open();
    const add = (runs) =>
      modifySegment(segment(1), 'add', { grid: grid(SLICES), runs });
    expect(await add([32, 34])).toBe(true);
    layer.imageIds[2] = 'B:1:2';
    expect(voxels()).toEqual({ 1: [36] });
    expect(history.undo()).toBe(false);
    expect(imagePixels('A', 2).getAtIndex(0)).toBe(1);
    expect(await add([0, 1, 37, 38])).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 36, 37] });
    expect(imagePixels('A', 2).getAtIndex(5)).toBe(0);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [36] });
  });

  it('gives way after a conversion too', async () => {
    const layer = open();
    await helpers.convertStackToVolumeLabelmap({
      segmentationId,
      options: { volumeId: 'converted' },
    });
    expect(labelmap().volumeId).toBe('converted');
    layer.imageIds[2] = 'B:1:2';
    expect(read(getOrCreateLabelmapVolume(layer))).toEqual([[36, 1]]);
    expect(labelmap().volumeId).toBeUndefined();
    expect(cache.getVolume('converted')).toBeUndefined();
    expect(helpers.clearSegmentValue(segmentationId, 1)).toBe(true);
    expect(imagePixels('B', 2).getAtIndex(4)).toBe(0);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [36] });
  });

  it('leaves the cache with the layers of the library', () => {
    openScene({
      slices: SLICES,
      layers: { A: undefined },
      segments: { 1: ['A', 1], 2: ['A', 2] },
    });
    imagePixels('A', 0).setAtIndex(4, 1);
    helpers.moveSegmentToPrivateLabelmap(segmentationId, 1);
    const [first, second] = layers();
    const volumes = [first, second].map(
      (layer) => getOrCreateLabelmapVolume(layer).volumeId
    );
    const own = [...second.imageIds];
    const images = imagesFor(sources());
    masks.updateSegmentation(segmentationId, {
      representationData: {
        Labelmap: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: sources(),
        },
      },
    });
    expect(volumes.map((id) => cache.getVolume(id))).toEqual([
      undefined,
      undefined,
    ]);
    // Nobody can ask for the images of the split layer again. The ones of the
    // application stay as they were.
    expect(own.map((id) => cache.isImageEvictable(id))).not.toContain(false);
    expect(cache.getImage('A:1:0').voxelManager.getAtIndex(4)).toBe(0);
    expect(layers()).toHaveLength(1);
    expect(read(getOrCreateLabelmapVolume(layers()[0]))).toEqual([]);
  });

  it('stays when an update keeps the images', () => {
    const layer = open();
    const volume = getOrCreateLabelmapVolume(layer);
    const { imageIds, referencedImageIds, ...rest } = labelmap();
    masks.updateSegmentation(segmentationId, {
      representationData: {
        Labelmap: { ...rest, imageIds, referencedImageIds },
      },
    });
    expect(getOrCreateLabelmapVolume(layers()[0])).toBe(volume);
  });

  it('takes a new image of a 4D mask in place', () => {
    openScene({
      slices: 2,
      groups: 2,
      layers: { A: undefined, B: undefined },
      segments: { 1: ['A', 1] },
    });
    const [layer] = layers();
    const volume = getOrCreateDynamicLabelmapVolume(mask());
    imagePixels('B', 1, 2).setAtIndex(4, 1);
    layer.imageIds[3] = 'B:2:1';
    expect(getOrCreateLabelmapVolume(layer)).toBe(volume);
    expect(volume.getDimensionGroupImageIds(2)).toEqual(['A:2:0', 'B:2:1']);
    expect(copy(1)).toBe(2);
    expect(voxels(2)).toEqual({ 1: [20], 2: [20] });
  });
});
