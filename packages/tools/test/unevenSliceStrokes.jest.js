import {
  cache,
  eventTarget,
  imageLoader,
  ImageVolume,
  utilities,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import { findHome, originsOf } from '../src/display/draftHome';
import { Events } from '../src/enums';
import { oneImagePerSource } from '../src/stateManagement/segmentation/labelmapModel/mergedLabelmap';
import { history, openBrushScene, SIZE } from './brushScene';

// No volume can hold slices with a gap between them, so a sphere draws a stroke
// of its own on every slice that it reaches. At each move all open strokes ask
// whether their image still belongs to the mask.

const PIXELS = SIZE * SIZE;
/** The radius of the brushes of the scene, in mm. A pixel has 1 mm. */
const RADIUS = 3;
const SERIES = {
  'a missing slice': [0, 1, 3, 4, 5],
  'unequal gaps': [0, 0.5, 2, 4.5, 5],
  'even slices': [0, 1, 2, 3, 4],
};
const uneven = Object.keys(SERIES).filter((name) => name !== 'even slices');

let scene;
let changed;
afterEach(() => {
  eventTarget.removeEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  scene?.close();
  scene = undefined;
});

async function open(heights, options) {
  scene = await openBrushScene({ slices: heights.length, heights, ...options });
  changed = jest.fn();
  eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  scene.select(1);
}
const layer = () => {
  const { labelmaps, primaryLabelmapId } = segmentation.state.getSegmentation(
    scene.key
  ).representationData.Labelmap;
  return labelmaps[primaryLabelmapId];
};
const stored = (index = 1) => scene.state().stored[index] ?? [];

/** The voxels that reach no further than this from a point, by the places of
 * their centers. */
function around(points, slice, heights, reach) {
  const own = [];
  for (const [z, height] of heights.entries())
    for (let i = 0; i < PIXELS; i++)
      if (
        points.some(
          ([x, y]) =>
            Math.hypot(
              (i % SIZE) - x,
              Math.floor(i / SIZE) - y,
              height - heights[slice]
            ) <= reach
        )
      )
        own.push(z * PIXELS + i);
  return own;
}
const slicesOf = (voxels) => [
  ...new Set(voxels.map((voxel) => Math.floor(voxel / PIXELS))),
];

describe.each(uneven)('a sphere on a series with %s', (name) => {
  const heights = SERIES[name];
  const slice = 2;
  const points = [
    [5, 8],
    [6, 8],
    [7, 8],
    [8, 8],
  ];
  /** Every voxel with its center in the sphere, and at the rim perhaps one that
   * is in there with a part of it. */
  function expectSphere(voxels, centers, without) {
    const [inside, near] = [RADIUS, RADIUS + 1].map((reach) =>
      around(centers, slice, heights, reach).filter(
        (voxel) => Math.floor(voxel / PIXELS) !== without
      )
    );
    expect(slicesOf(inside).length).toBeGreaterThan(2);
    expect(voxels).toEqual(expect.arrayContaining(inside));
    expect(near).toEqual(expect.arrayContaining(voxels));
  }

  it('is stored on every slice that it reaches, as one step', async () => {
    await open(heights);
    await scene.page(slice);
    expect(scene.stroke('sphere', points)).toBe(true);
    const painted = stored();
    expectSphere(painted, points);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual([]);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(stored()).toEqual(painted);
  });

  it('is stored on both images of a slice that has two', async () => {
    await open(heights);
    // The application loads a second mask image for a slice in reach.
    const source = scene.imageIds[slice - 1];
    const [image] = imageLoader.createAndCacheDerivedLabelmapImages([source]);
    const { imageIds, referencedImageIds } = layer();
    layer().imageIds = [...imageIds, image.imageId];
    layer().referencedImageIds = [...referencedImageIds, source];
    image.voxelManager.setAtIndex(8 * SIZE + 7, 2);
    await scene.page(slice);
    scene.stroke('sphere', points);
    expectSphere(stored(), points);
    // The segment that the second image had there gives way.
    expect(stored(2)).toEqual([]);
    expect(history.undo()).toBe(true);
    expect(stored(2)).toEqual([(slice - 1) * PIXELS + 8 * SIZE + 7]);
  });

  it('leaves out an image that the application takes out of the mask meanwhile', async () => {
    await open(heights);
    await scene.page(slice);
    const drag = scene.press('sphere', points[0]);
    drag.move(points[1]);
    // In place, and without a word. The image stays in the cache.
    const { imageIds, referencedImageIds } = layer();
    const [taken] = imageIds.splice(slice - 1, 1);
    referencedImageIds.splice(slice - 1, 1);
    drag.move(points[2]);
    drag.release();
    expect(slicesOf(stored())).not.toContain(slice - 1);
    expectSphere(stored(), points.slice(0, 3), slice - 1);
    expect(
      cache.getImage(taken).voxelManager.getScalarData().some(Boolean)
    ).toBe(false);
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual([]);
    expect(history.canUndo).toBe(false);
  });
});

it('refuses a proposal on a volume after the application replaced one of its images', async () => {
  await open(SERIES['even slices']);
  await scene.page(1);
  scene.stroke('previewPaint', [
    [7, 8],
    [8, 8],
  ]);
  const proposal = segmentation.getPreview(scene.viewport);
  // In place, and without a word. The volume still draws the former image.
  const { imageIds } = layer();
  const [other] = imageLoader.createAndCacheDerivedLabelmapImages([
    scene.imageIds[1],
  ]);
  const former = cache.getImage(imageIds[1]);
  imageIds[1] = other.imageId;
  expect(proposal.accept()).toBe(false);
  expect(stored()).toEqual([]);
  expect(former.voxelManager.getScalarData().some(Boolean)).toBe(false);
});

it('accepts a proposal on every slice of a time point that misses one', async () => {
  const heights = SERIES['a missing slice'];
  await open(heights, { phases: 2 });
  const slices = heights.length;
  // The second time point has no mask image for its slice 1.
  const missing = slices + 1;
  layer().imageIds.splice(missing, 1);
  layer().referencedImageIds.splice(missing, 1);
  const images = [0, 2, 3, 4].map((z) => slices + z);
  await scene.page(slices);
  history.clear();
  const data = new Uint8Array(images.length * PIXELS).fill(1, 0, 40);
  data.fill(1, 3 * PIXELS + 9, 3 * PIXELS + 30);
  expect(
    await segmentation.modifySegment(
      scene.segment(1),
      'add',
      { grid: { imageIds: images.map((n) => scene.imageIds[n]) }, data },
      { preview: true, viewport: scene.viewport }
    )
  ).toBe(true);
  expect(stored()).toEqual([]);
  expect(segmentation.getPreview(scene.viewport).accept()).toBe(true);
  const expected = [
    ...Array.from({ length: 40 }, (_, i) => images[0] * PIXELS + i),
    ...Array.from({ length: 21 }, (_, i) => images[3] * PIXELS + 9 + i),
  ];
  expect(stored()).toEqual(expected);
  expect(history.undo()).toBe(true);
  expect(stored()).toEqual([]);
  expect(!!segmentation.getPreview(scene.viewport)).toBe(true);
  expect(history.redo()).toBe(true);
  expect(stored()).toEqual(expected);
});

describe('a stroke on one image', () => {
  let a, b, c;
  beforeEach(() => {
    [a, b, c] = ['A', 'B', 'C'].map((name, z) =>
      imageLoader.createAndCacheLocalImage(`list:${name}`, {
        dimensions: [4, 4],
        spacing: [1, 1],
        origin: [0, 0, z],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        scalarData: new Uint8Array(16),
      })
    );
  });
  afterEach(() => cache.purgeCache());

  /** Whether a stroke on this image still has its place in the layer. */
  function strokeOn({ imageId, voxelManager }, list) {
    const home = { imageId, pixels: voxelManager, layer: list };
    const origins = originsOf(home, [0]);
    const entry = { parent: { data: () => ({}) } };
    return () => findHome(entry, home, origins) === home;
  }

  it('stays as long as the list names the image, or names none', () => {
    const list = { labelmapId: 'list', imageIds: [a.imageId, b.imageId] };
    const stays = strokeOn(a, list);
    expect(stays()).toBe(true);
    // A hole says that the application left no image there.
    delete list.imageIds[1];
    expect(stays()).toBe(true);
    delete list.imageIds[0];
    expect(stays()).toBe(false);
    list.imageIds[1] = a.imageId;
    expect(stays()).toBe(true);
    list.imageIds[1] = c.imageId;
    expect(stays()).toBe(false);
    list.imageIds.length = 0;
    expect(stays()).toBe(true);
    list.imageIds.push(b.imageId, a.imageId);
    expect(stays()).toBe(true);
    // Another image under the same id is no longer the one with the marks.
    cache.getImage(a.imageId).voxelManager = c.voxelManager;
    expect(stays()).toBe(false);
  });

  it('needs every mask image of a slice that has several', () => {
    const list = {
      labelmapId: 'list',
      imageIds: [a.imageId, b.imageId, c.imageId],
      referencedImageIds: ['list:one', 'list:one', 'list:two'],
    };
    const [merged] = oneImagePerSource(list).imageIds;
    expect(list.imageIds).not.toContain(merged);
    const stays = strokeOn(cache.getImage(merged), list);
    expect(stays()).toBe(true);
    list.imageIds[1] = c.imageId;
    expect(stays()).toBe(false);
    list.imageIds[1] = b.imageId;
    expect(stays()).toBe(true);
    list.imageIds.shift();
    expect(stays()).toBe(false);
  });
});

it('a stroke on a volume stays as long as the volume of the layer has its images', () => {
  const grid = {
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  };
  for (const z of [0, 1, 2])
    imageLoader.createAndCacheLocalImage(`slice:${z}`, {
      ...grid,
      dimensions: [4, 4],
      origin: [0, 0, z],
      scalarData: new Uint8Array(16),
    });
  function volumeOver(volumeId, ...slices) {
    const imageIds = slices.map((z) => `slice:${z}`);
    const dimensions = [4, 4, slices.length];
    const { createImageVolumeVoxelManager } = utilities.VoxelManager;
    const volume = new ImageVolume({
      ...grid,
      volumeId,
      dimensions,
      metadata: {},
      dataType: 'Uint8Array',
      imageIds,
      voxelManager: createImageVolumeVoxelManager({
        dimensions,
        imageIds,
        numberOfComponents: 1,
      }),
    });
    cache.putVolumeSync(volumeId, volume);
    return volume;
  }
  const volume = volumeOver('first', 0, 1);
  volumeOver('longer', 0, 1, 2);
  volumeOver('other', 1, 2);
  // The layer names its volume, and no images.
  const layer = { labelmapId: 'list', volumeId: 'first' };
  const home = { volume, pixels: volume.voxelManager, layer };
  const origins = originsOf(home, [0]);
  const entry = { parent: { data: () => ({}) } };
  const stays = () => findHome(entry, home, origins) === home;
  expect(stays()).toBe(true);
  layer.volumeId = 'longer';
  expect(stays()).toBe(true);
  layer.volumeId = 'other';
  expect(stays()).toBe(false);
  cache.purgeCache();
});

describe('makes no set of all mask images', () => {
  /** How often `run` makes one. */
  function setsIn(run) {
    const { imageIds } = layer();
    const [Sets, made] = [global.Set, []];
    global.Set = new Proxy(Sets, {
      construct(Target, [values]) {
        if (Array.isArray(values)) made.push(String(values));
        return new Target(values);
      },
    });
    try {
      run();
    } finally {
      global.Set = Sets;
    }
    return made.filter((ids) => ids === String(imageIds)).length;
  }

  it.each(uneven)('at a move of a sphere over %s', async (name) => {
    await open(SERIES[name]);
    await scene.page(1);
    // Now a stroke is open on each slice that the sphere reaches.
    const drag = scene.press('sphere', [5, 8]);
    drag.move([6, 8]);
    expect(setsIn(() => drag.move([7, 8]))).toBe(0);
    drag.release();
    expect(slicesOf(stored()).length).toBeGreaterThan(2);
  });

  it('for each slice of a proposal on a volume', async () => {
    async function setsFor(slices) {
      await open(SERIES['even slices']);
      await scene.page(1);
      const { viewport, imageIds } = scene;
      const data = new Uint8Array(imageIds.length * PIXELS);
      const marks = slices.map((z) => z * PIXELS + 3);
      for (const voxel of marks) data[voxel] = 1;
      await segmentation.modifySegment(
        scene.segment(1),
        'add',
        { grid: { imageIds }, data },
        { preview: true, viewport }
      );
      const sets = setsIn(() => segmentation.getPreview(viewport).accept());
      expect(stored()).toEqual(marks);
      scene.close();
      return sets;
    }
    // One of them answers for all slices, which can be thousands.
    const one = await setsFor([1]);
    expect(one).toBeGreaterThan(0);
    expect(await setsFor([0, 1, 2, 3, 4])).toBe(one);
  });
});
