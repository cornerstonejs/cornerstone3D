import { afterEach, expect, test } from 'vitest';
import {
  displaySetRegistry,
  geometryLoader,
  getGpuMemoryByKind,
  imageLoader,
  metaData,
  volumeLoader,
  Enums as CoreEnums,
  type Types as CoreTypes,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { context, Enums, init, segmentation } from '@cornerstonejs/tools';
import * as polySeg from '../../packages/polymorphic-segmentation/src';
import { getConfig, setConfig } from '../../packages/tools/src/config';
import {
  FAKE_VOLUME_LOADER_SCHEME,
  renderAndWait,
  setupTools,
  type ToolsContext,
} from './harness';

const { Contour, Labelmap, Surface } = Enums.SegmentationRepresentations;
const mask = { segmentationId: 'mask' };
const model = { segmentationId: 'model' };
let ctx: ToolsContext | undefined;
const elements: HTMLElement[] = [];

let config: ReturnType<typeof getConfig> | undefined;

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  if (config) setConfig(config);
  config = undefined;
  for (const element of elements.splice(0)) element.remove();
});

const frames = (count: number) =>
  new Promise<void>((resolve) => {
    const step = () => (--count > 0 ? requestAnimationFrame(step) : resolve());
    requestAnimationFrame(step);
  });

type ApplicationDefault = NonNullable<
  NonNullable<Parameters<typeof init>[0]>['display']
>['defaultRepresentation'];

/** An application default, a planar viewport without data and a 3D one. */
async function start(defaultRepresentation: ApplicationDefault, image = true) {
  // The first initialization chooses. The harness's own init() is ignored.
  init({ display: { defaultRepresentation } });
  const tools = await setupTools({
    viewport: {
      skipDisplaySets: true,
      renderMode: 'vtkCpuSlice',
      stack: { sliceCount: 12 },
    },
  });
  ctx = tools;
  const element = document.createElement('div');
  element.style.cssText = 'width:200px;height:200px';
  document.body.append(element);
  elements.push(element);
  tools.renderingEngine.enableElement({
    viewportId: 'three',
    type: CoreEnums.ViewportType.VOLUME_3D,
    element,
  });
  const three = tools.renderingEngine.getViewport<VolumeViewport3D>('three');
  if (image) {
    displaySetRegistry.add('ct', {
      imageIds: tools.imageIds,
      volumeId: `${FAKE_VOLUME_LOADER_SCHEME}:ct`,
    });
    await three.setDisplaySets({ displaySetId: 'ct' });
    await renderAndWait(three.element, three);
  }
  return { three, imageIds: tools.imageIds };
}

const drawn = (viewport: VolumeViewport3D) =>
  viewport.getActors().some((entry) => entry.representationUID);
const textureBytes = () => getGpuMemoryByKind().texture;

/** Add a labelmap of one voxel over the images. */
function addLabelmap(imageIds: string[]) {
  const labels = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  for (const label of labels) label.voxelManager.setAtIJK(32, 32, 0, 1);
  segmentation.addSegmentations([
    {
      ...mask,
      segments: { 1: { color: [255, 0, 0] } },
      representation: {
        type: Labelmap,
        data: {
          imageIds: labels.map((label) => label.imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
}

/** The pixel at the centre of the viewport's canvas. */
function centre(viewport: VolumeViewport3D) {
  const { canvas } = viewport;
  const copy = document.createElement('canvas').getContext('2d');
  const [x, y] = [Math.floor(canvas.width / 2), Math.floor(canvas.height / 2)];
  copy.drawImage(canvas, x, y, 1, 1, 0, 0, 1, 1);
  return Array.from(copy.getImageData(0, 0, 1, 1).data);
}

test('an application default of Labelmap uploads no labelmap volume in a 3D viewport', async () => {
  const { three, imageIds } = await start(Labelmap);
  const view = context.forViewport(three);
  await frames(3);
  const baseline = textureBytes();
  // The source volume is the only texture so far.
  expect(baseline).toBeGreaterThan(0);
  addLabelmap(imageIds);
  await renderAndWait(three.element, three);
  await frames(10);
  expect(textureBytes()).toBe(baseline);
  expect(drawn(three)).toBe(false);
  expect(view.inspect(mask)).toMatchObject({
    representation: 'Labelmap',
    visible: false,
    reason: 'representation',
  });

  // A default chosen for this viewport is the choice that uploads it.
  view.configure({ defaultRepresentation: Labelmap });
  await expect.poll(() => drawn(three)).toBe(true);
  await renderAndWait(three.element, three);
  await expect.poll(textureBytes).toBeGreaterThan(baseline);

  // The source type never counts as that choice.
  view.configure({ defaultRepresentation: 'source' });
  await expect.poll(() => drawn(three)).toBe(false);
  expect(view.inspect(mask)).toMatchObject({ reason: 'representation' });
});

test('an application default of Labelmap for the 3D type uploads the labelmap volume in a 3D viewport', async () => {
  const { three, imageIds } = await start({ volume3d: Labelmap });
  const view = context.forViewport(three);
  await frames(3);
  const baseline = textureBytes();
  expect(baseline).toBeGreaterThan(0);
  addLabelmap(imageIds);
  // The value for the 3D type is the application's choice for it.
  await expect.poll(() => drawn(three)).toBe(true);
  await renderAndWait(three.element, three);
  await expect.poll(textureBytes).toBeGreaterThan(baseline);
  expect(view.inspect(mask)).toMatchObject({
    representation: 'Labelmap',
    visible: true,
  });

  // The viewport's own 'source' wins over the default of its type.
  view.configure({ defaultRepresentation: 'source' });
  await expect.poll(() => drawn(three)).toBe(false);
  expect(view.inspect(mask)).toMatchObject({ reason: 'representation' });
});

test('an application default of Surface for the 3D type converts a labelmap in a 3D viewport without an image', async () => {
  const { three, imageIds } = await start(
    { planar: 'source', volume3d: Surface },
    false
  );
  config = getConfig();
  setConfig({ ...config, addons: { ...config.addons, polySeg } });
  const view = context.forViewport(three);
  const { frameOfReferenceUID } = metaData.get(
    'imagePlaneModule',
    imageIds[0]
  ) as { frameOfReferenceUID: string };
  const data = new Uint8Array(64 * 64 * 12);
  for (let z = 1; z <= 10; ++z)
    for (let y = 20; y < 32; ++y)
      data.fill(1, (z * 64 + y) * 64 + 20, (z * 64 + y) * 64 + 32);
  volumeLoader.createLocalVolume('mask-volume', {
    scalarData: data,
    dimensions: [64, 64, 12],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: 'SEG',
      FrameOfReferenceUID: frameOfReferenceUID,
      PhotometricInterpretation: 'MONOCHROME2',
      SamplesPerPixel: 1,
      BitsAllocated: 8,
      BitsStored: 8,
      PixelRepresentation: 0,
      HighBit: 7,
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [1, 1],
      Columns: 64,
      Rows: 64,
      VOILUTFunction: 'LINEAR',
      voiLut: [{ windowWidth: 255, windowCenter: 128 }],
      SeriesInstanceUID: 'mask-volume',
    },
  });
  segmentation.addSegmentations([
    {
      ...mask,
      segments: { 1: { label: 'Region' } },
      representation: { type: Labelmap, data: { volumeId: 'mask-volume' } },
    },
  ]);
  await expect.poll(() => drawn(three), { timeout: 8000 }).toBe(true);
  expect(view.inspect(mask)).toMatchObject({
    representation: 'Surface',
    visible: true,
  });
  expect(
    segmentation.state.getSegmentation(mask.segmentationId).representationData
      .Surface
  ).toBeDefined();
  // The viewport's own 'source' takes the generated surface away again.
  view.configure({ defaultRepresentation: 'source' });
  await expect.poll(() => drawn(three)).toBe(false);
  expect(view.inspect(mask)).toMatchObject({
    representation: 'Labelmap',
    reason: 'representation',
  });
}, 20000);

// 'source' is the run without an application default. A 3D viewport skips a
// 'Labelmap' or 'Contour' default and draws the same.
test.each(['source', Labelmap, Contour] as const)(
  'a 3D viewport draws a surface segmentation under an application default of %s',
  async (defaultRepresentation) => {
    const { three } = await start(defaultRepresentation);
    const view = context.forViewport(three);
    // The camera faces a square in front of the CT volume.
    const camera = {
      parallelProjection: true,
      focalPoint: [32, 32, 5] as CoreTypes.Point3,
      position: [32, 32, -110] as CoreTypes.Point3,
      viewUp: [0, -1, 0] as CoreTypes.Point3,
      parallelScale: 40,
    };
    three.setViewState(camera);
    await renderAndWait(three.element, three);
    await frames(3);
    const baseline = textureBytes();
    const volumeOnly = centre(three);
    const geometryId = `square-${defaultRepresentation}`;
    await geometryLoader.createAndCacheGeometry(geometryId, {
      type: CoreEnums.GeometryType.SURFACE,
      geometryData: {
        id: geometryId,
        color: [200, 0, 0],
        frameOfReferenceUID: three.getFrameOfReferenceUID(),
        points: [16, 16, -2, 48, 16, -2, 48, 48, -2, 16, 48, -2],
        polys: [3, 0, 1, 2, 3, 0, 2, 3],
        segmentIndex: 1,
      },
    });
    segmentation.addSegmentations([
      {
        ...model,
        segments: { 1: { label: 'Model' } },
        representation: {
          type: Surface,
          data: { geometryIds: new Map([[1, geometryId]]) },
        },
      },
    ]);
    await expect.poll(() => drawn(three)).toBe(true);
    expect(view.inspect(model)).toMatchObject({
      representation: 'Surface',
      visible: true,
    });
    three.setViewState(camera);
    await renderAndWait(three.element, three);
    await frames(3);
    expect(centre(three)).not.toEqual(volumeOnly);
    // A surface uploads no texture, and nothing else was uploaded.
    expect(textureBytes()).toBe(baseline);
  }
);

/** Add a surface segmentation of one square in the given frame. */
async function addModel(geometryId: string, frameOfReferenceUID: string) {
  await geometryLoader.createAndCacheGeometry(geometryId, {
    type: CoreEnums.GeometryType.SURFACE,
    geometryData: {
      id: geometryId,
      color: [200, 0, 0],
      frameOfReferenceUID,
      points: [0, 0, 5, 30, 0, 5, 30, 20, 5, 0, 20, 5],
      polys: [3, 0, 1, 2, 3, 0, 2, 3],
      segmentIndex: 1,
    },
  });
  segmentation.addSegmentations([
    {
      ...model,
      segments: { 1: { label: 'Model' } },
      representation: {
        type: Surface,
        data: { geometryIds: new Map([[1, geometryId]]) },
      },
    },
  ]);
}

test('a 3D viewport without an image draws a surface segmentation with no setting', async () => {
  const { three } = await start('source', false);
  const view = context.forViewport(three);
  await addModel('model-1', 'model-frame');
  await expect.poll(() => drawn(three)).toBe(true);
  expect(view.inspect(model)).toMatchObject({
    representation: 'Surface',
    visible: true,
  });
  // The surface is its own type: a choice dropped there leaves it drawn.
  view.configure({ defaultRepresentation: Surface });
  expect(view.resetDefaultRepresentation()).toBe(true);
  await frames(5);
  expect(drawn(three)).toBe(true);
});

// The surface that a 3D viewport draws is a display set too. It is no image,
// before or after a choice is dropped, so a labelmap waits there.
test('a 3D viewport without an image draws no labelmap once it draws a surface', async () => {
  const { three, imageIds } = await start('source', false);
  const view = context.forViewport(three);
  const { frameOfReferenceUID } = metaData.get(
    'imagePlaneModule',
    imageIds[0]
  ) as { frameOfReferenceUID: string };
  await addModel('model-ct', frameOfReferenceUID);
  await expect.poll(() => drawn(three)).toBe(true);
  await frames(3);
  const baseline = textureBytes();
  addLabelmap(imageIds);
  const local = segmentation
    .get(mask.segmentationId)
    .display.forViewport(three);
  const waits = {
    representation: 'Labelmap',
    visible: false,
    reason: 'representation',
  };
  expect(view.inspect(mask)).toMatchObject(waits);
  // Even a labelmap chosen there needs an image of the viewport's own.
  local.setRepresentation(Labelmap);
  await frames(10);
  expect(view.inspect(mask)).toMatchObject(waits);
  expect(view.check('paint', { ...mask, segmentIndex: 1 })).toEqual({
    allowed: false,
    reason: 'representation',
  });
  expect(three.getActors().map((entry) => entry.representationUID)).toEqual([
    'model-Surface-1',
  ]);
  expect(textureBytes()).toBe(baseline);
  local.resetRepresentation();
  await frames(5);
  expect(view.inspect(mask)).toMatchObject(waits);
  expect(view.inspect(model)).toMatchObject({ visible: true });
});

test('a 3D viewport draws the surface again after resetDefaultRepresentation', async () => {
  const { three } = await start(Labelmap);
  const view = context.forViewport(three);
  // Its own default is a type it refuses, so the surface is not drawn.
  view.configure({ defaultRepresentation: Contour });
  const geometryId = 'square-reset';
  await geometryLoader.createAndCacheGeometry(geometryId, {
    type: CoreEnums.GeometryType.SURFACE,
    geometryData: {
      id: geometryId,
      color: [200, 0, 0],
      frameOfReferenceUID: three.getFrameOfReferenceUID(),
      points: [16, 16, -2, 48, 16, -2, 48, 48, -2, 16, 48, -2],
      polys: [3, 0, 1, 2, 3, 0, 2, 3],
      segmentIndex: 1,
    },
  });
  segmentation.addSegmentations([
    {
      ...model,
      segments: { 1: { label: 'Model' } },
      representation: {
        type: Surface,
        data: { geometryIds: new Map([[1, geometryId]]) },
      },
    },
  ]);
  await frames(5);
  expect(drawn(three)).toBe(false);
  expect(view.inspect(model)).toMatchObject({
    representation: 'Contour',
    visible: false,
  });
  // Back to the application default, which a 3D viewport skips for
  // 'Labelmap': it draws the source type, the surface.
  expect(view.resetDefaultRepresentation()).toBe(true);
  await expect.poll(() => drawn(three)).toBe(true);
  expect(view.inspect(model)).toMatchObject({
    representation: 'Surface',
    visible: true,
  });
  expect(view.snapshot()).not.toHaveProperty('defaultRepresentation');
});
