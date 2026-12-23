import { segmentation } from '../src';
import { history, openBrushScene, SIZE } from './brushScene';

// The scenario of the contributor pull request #3057, with real brushes: a
// stack pane shows slice 1, and a neighbor of the painted segment lies on a
// layer that is stored as a volume. The layer of the painted segment lists its
// images in another order. A stroke that reads the volume at its first slice
// paints over the lock and leaves the voxels that it should take.

// Slices that change places when a list of four is turned around.
const PAGE = 1;
const OTHER = 2;
const PIXELS = SIZE * SIZE;
/** The stroke of the test covers both places of the neighbor. */
const row = [
  [3, 8],
  [12, 8],
];
const onPage = [[3, 8]];
const onOther = [[12, 8]];

let scene;
afterEach(() => scene.close());

/** The pixels of a slice among voxels that count over all slices. */
const inSlice = (voxels = [], slice) =>
  voxels
    .filter((voxel) => Math.floor(voxel / PIXELS) === slice)
    .map((voxel) => voxel % PIXELS);
const without = (voxels, others) =>
  voxels.filter((voxel) => !others.includes(voxel));

function layerOf(index) {
  const { labelmaps, segmentBindings } = segmentation.state.getSegmentation(
    scene.key
  ).representationData.Labelmap;

  return labelmaps[segmentBindings[index].labelmapId];
}

/** Segment 2 on a volume, and segment 1 on images that run the other way. */
async function open() {
  scene = await openBrushScene({ slices: 4 });
  scene.select(2);
  await scene.page(PAGE);
  scene.stroke('paint', onPage);
  await scene.page(OTHER);
  scene.stroke('paint', onOther);
  await scene.page(PAGE);
  expect(
    await segmentation.helpers.convertStackToVolumeLabelmap({
      segmentationId: scene.key,
    })
  ).toBe(true);
  segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 1);

  const own = layerOf(1);

  own.imageIds.reverse();
  own.referencedImageIds.reverse();
  expect(own).not.toBe(layerOf(2));
  expect(layerOf(2).storageKind).toBe('volume');
  scene.select(1);
  history.clear();

  const { 2: neighbor } = scene.state().stored;
  const [here, elsewhere] = [PAGE, OTHER].map((k) => inSlice(neighbor, k));

  // The two places have no pixel in common.
  expect(here.length).toBeGreaterThan(0);
  expect(elsewhere).toHaveLength(here.length);
  expect(without(here, elsewhere)).toEqual(here);

  return { neighbor, here, elsewhere };
}

it.each(['paint', 'threshold', 'previewPaint'])(
  'a %s stroke keeps the locked voxels of its own slice, and paints where another slice has some',
  async (brush) => {
    const { neighbor, here, elsewhere } = await open();

    scene.segment(2).lock();
    history.clear();
    scene.stroke(brush, row);
    segmentation.getPreview(scene.viewport)?.accept();

    const { 1: painted, 2: left } = scene.state().stored;
    const onSlice = inSlice(painted, PAGE);

    expect(left).toEqual(neighbor);
    expect(onSlice).toHaveLength(painted.length);
    expect(onSlice).toEqual(expect.arrayContaining(elsewhere));
    expect(without(onSlice, here)).toEqual(onSlice);
  }
);

it('a stroke takes the voxels of its own slice only, and Undo gives them back', async () => {
  const { here, elsewhere } = await open();
  const before = scene.state();

  scene.stroke('paint', row);

  const after = scene.state();
  const { 1: painted, 2: left } = after.stored;

  expect(inSlice(painted, PAGE)).toEqual(
    expect.arrayContaining([...here, ...elsewhere])
  );
  expect(inSlice(left, PAGE)).toEqual([]);
  expect(inSlice(left, OTHER)).toEqual(elsewhere);

  expect(history.undo()).toBe(true);
  expect(scene.state()).toEqual(before);
  expect(history.redo()).toBe(true);
  expect(scene.state()).toEqual(after);
});
