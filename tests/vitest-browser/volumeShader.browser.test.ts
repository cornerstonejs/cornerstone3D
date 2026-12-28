// The pictures of 3D volumes are those of the shader of vtk.js, byte by byte.
// Cornerstone changes that shader: a clear sample ends before its light, and the
// largest number of samples is a uniform. It leaves the shader alone when an
// application puts code of its own into it. So each volume is in two panes here,
// one of them with a comment as such code, and both have to look the same: as
// they are, during a drag with fewer samples, and after it.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import type vtkVolumeProperty from '@kitware/vtk.js/Rendering/Core/VolumeProperty';
import vtkPlane from '@kitware/vtk.js/Common/DataModel/Plane';
import {
  cache,
  displaySetRegistry,
  Enums,
  getRenderingCapabilities,
  imageLoader,
  init,
  metaData,
  RenderingEngine,
  setVolume3DTargetFpsEnabled,
  utilities,
  volumeLoader,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { renderAndWait } from './harness';
import { wait } from './harness/wait';

const { BlendModes, InterpolationType, ViewportType } = Enums;
const PANE = 96;

type Look = (
  viewport: VolumeViewport3D,
  property: vtkVolumeProperty,
  mapper: vtkVolumeMapper
) => void;

const { get: metadataOfImages } = utilities.genericMetadataProvider;
const metadataOfSeries = (type: string) =>
  ({
    voiLutModule: { windowCenter: [40], windowWidth: [400] },
    generalSeriesModule: { modality: 'CT', seriesInstanceUID: 'series' },
  })[type];

let hasNoGpu: boolean;
let engine: RenderingEngine;
let otherEngine: RenderingEngine;
let elements: HTMLElement[] = [];

/** vtk.js starts each ray at a random part of a step, others in each volume. */
function giveVolumesTheSameStarts() {
  const { prototype } = WebGL2RenderingContext;
  const starts = Array.from({ length: 32 * 32 }, (_, n) => (n * 0.618034) % 1);

  (['texImage2D', 'texSubImage2D'] as const).forEach((name) => {
    const upload = prototype[name] as (...args: unknown[]) => void;

    vi.spyOn(prototype, name).mockImplementation(function (...args: unknown[]) {
      const data = args.find((arg) => arg instanceof Float32Array);

      if (args.includes(32) && data?.length === starts.length) {
        data.set(starts);
      }
      upload.apply(this, args);
    });
  });
}

beforeEach(() => {
  // vtk.js keeps the functions of a context, so this runs before its first use.
  giveVolumesTheSameStarts();
  init();
  // Without a GPU the light stays that of vtk.js, because it can be slower. The
  // pictures are compared there too.
  hasNoGpu = getRenderingCapabilities().softwareRasterizer;
  getRenderingCapabilities().softwareRasterizer = false;
  metaData.addProvider(metadataOfImages);
  metaData.addProvider(metadataOfSeries);
  engine = new RenderingEngine('engine');
  otherEngine = new RenderingEngine('other engine');
});

afterEach(() => {
  engine.destroy();
  otherEngine.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeProvider(metadataOfImages);
  metaData.removeProvider(metadataOfSeries);
  elements.forEach((element) => element.remove());
  elements = [];
  getRenderingCapabilities().softwareRasterizer = hasNoGpu;
  vi.restoreAllMocks();
});

/** A head in air: skin, brain with some noise, a skull and a bright vessel. */
function headAt(x: number, y: number, z: number, noise: number): number {
  const distance = Math.hypot(x, 1.15 * y, z);

  if (distance > 0.8) {
    return -1000;
  }

  const isVessel = Math.hypot(x - 0.2 * Math.sin(5 * z), y) < 0.12;
  const isSkull = distance > 0.55 && distance < 0.68;

  return noise + (isVessel ? 280 : isSkull ? 800 : 40);
}

function addVolume(
  name: string,
  dimensions: Types.Point3,
  spacing: Types.Point3,
  components = 1
) {
  const [columns, rows, slices] = dimensions;
  const Data = components > 1 ? Uint8Array : Int16Array;
  const imageIds = Array.from({ length: slices }, (_, k) => `${name}:${k}`);

  imageIds.forEach((imageId, k) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Data(columns * rows * components).map((_, n) => {
        const pixel = Math.floor(n / components);
        const place = [pixel % columns, Math.floor(pixel / columns), k].map(
          (index, axis) => (2 * index) / (dimensions[axis] - 1) - 1
        );
        const noise = (((k * rows * columns + pixel) * 7919) % 61) - 30;
        const value = headAt(place[0], place[1], place[2], noise);

        return components > 1
          ? Math.max(0, value / (4 + (n % components)))
          : value;
      }),
      dimensions: [columns, rows],
      spacing: [spacing[0], spacing[1]],
      origin: [-30, 40, 100 + k * spacing[2]],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
    })
  );

  const { volumeId } = volumeLoader.createAndCacheVolumeFromImagesSync(
    `volume:${name}`,
    imageIds
  );

  displaySetRegistry.add(name, { volumeId });
}

/** The volume of a pane: what draws it, and how it looks. */
function volumeOf(viewport: VolumeViewport3D) {
  const actor = viewport.getActors()[0].actor as Types.VolumeActor;

  return {
    actor,
    mapper: actor.getMapper() as vtkVolumeMapper,
    property: actor.getProperty(),
  };
}

async function openPane(
  displaySetId: string,
  shader: 'ours' | 'of vtk.js',
  inEngine = engine
) {
  const viewportId = `${displaySetId}, ${shader}`;
  const element = document.createElement('div');

  element.style.cssText = `width:${PANE}px;height:${PANE}px;float:left`;
  document.body.appendChild(element);
  elements.push(element);
  inEngine.enableElement({ viewportId, type: ViewportType.VOLUME_3D, element });

  const viewport = inEngine.getViewport<VolumeViewport3D>(viewportId);

  await viewport.setDisplaySets({ displaySetId });
  // A drag takes the factor of `beginVolume3DInteraction`, and not the time.
  setVolume3DTargetFpsEnabled(viewportId, false, inEngine.id);

  if (shader === 'of vtk.js') {
    const comment = {
      shaderType: 'Fragment',
      originalValue: '//VTK::CustomColorMix',
      replaceFirst: true,
      replacementValue: '// code of an application',
      replaceAll: false,
    };

    volumeOf(viewport).mapper.setViewSpecificProperties({
      OpenGL: { ShaderReplacements: [comment] },
    });
  }

  return viewport;
}

/** Opens a volume in a pane with our shader and in one with that of vtk.js. */
const openPair = async (name: string, inEngine = engine) => [
  await openPane(name, 'ours', inEngine),
  await openPane(name, 'of vtk.js', inEngine),
];

function change(pairs: VolumeViewport3D[][], look: Look) {
  pairs.flat().forEach((viewport) => {
    const { property, mapper } = volumeOf(viewport);

    look(viewport, property, mapper);
  });
}

const pixelsOf = (viewport: VolumeViewport3D) => {
  const canvas = viewport.getCanvas();

  return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    .data;
};

const draw = async (pairs: VolumeViewport3D[][]) => {
  await Promise.all(
    pairs.flat().map((viewport) => renderAndWait(viewport.element, viewport))
  );

  return pairs.map((pair) => pair.map(pixelsOf));
};

const countDifferent = (a: Uint8ClampedArray, b: Uint8ClampedArray) =>
  a.reduce((count, value, n) => count + Number(value !== b[n]), 0);

/**
 * Compares the two pictures of each pair before a drag, during one that takes
 * half of the samples, and after it. Gives those that differ in any byte, and
 * those that are dark for no reason.
 */
async function wrongPictures(
  pairs: VolumeViewport3D[][],
  name: string,
  isDark?: 'dark'
): Promise<string[]> {
  const wrong: string[] = [];
  const compare = async (moment: string) => {
    const pictures = await draw(pairs);

    pictures.forEach(([ours, plain]) => {
      const isDrawn = plain.some((value, n) => n % 4 < 3 && value > 2);
      const different = countDifferent(ours, plain);

      if (different || isDrawn === Boolean(isDark)) {
        wrong.push(
          `${name}, ${moment}: ${different} bytes${isDrawn ? '' : ', nothing drawn'}`
        );
      }
    });

    return pictures;
  };
  const before = await compare('before a drag');

  pairs
    .flat()
    .forEach((viewport) =>
      utilities.beginVolume3DInteraction(viewport, { sampleDistanceFactor: 2 })
    );
  await compare('in a drag');
  pairs.flat().forEach(utilities.endVolume3DInteraction);

  const after = await compare('after a drag');

  after.flat().forEach((picture, n) => {
    if (countDifferent(picture, before.flat()[n])) {
      wrong.push(`${name}: another picture after the drag`);
    }
  });

  return wrong;
}

function turn(viewport: VolumeViewport3D, degrees: number, tilt = 0) {
  const [a, t] = [degrees, tilt].map((angle) => (angle * Math.PI) / 180);

  viewport.setViewReference({
    ...viewport.getViewReference(),
    viewPlaneNormal: [
      Math.sin(a) * Math.cos(t),
      -Math.cos(a) * Math.cos(t),
      Math.sin(t),
    ],
    viewUp: [
      -Math.sin(a) * Math.sin(t),
      Math.cos(a) * Math.sin(t),
      Math.cos(t),
    ],
  });
}

/** Makes the volume deeper, around its middle and along the view from the front. */
function deepen(viewport: VolumeViewport3D, times: number) {
  const { actor } = volumeOf(viewport);
  const [x0, x1, y0, y1, z0, z1] = actor.getBounds();

  actor.setOrigin((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  actor.setScale(1, times, 1);
  viewport.getRenderer().resetCameraClippingRange();
}

const show =
  (appearance: Record<string, unknown>): Look =>
  (viewport) =>
    viewport.setDisplaySetAppearance(appearance);

/** An opacity function: a value, its opacity, the next value, ... */
const opacities =
  (...points: [number, number][]): Look =>
  (_viewport, property) => {
    const opacity = property.getScalarOpacity(0);

    opacity.removeAllPoints();
    points.forEach(([value, alpha]) => opacity.addPoint(value, alpha));
  };

const gradientOpacity =
  (lower: number, upper: number, from: number, to: number): Look =>
  (_viewport, property) => {
    property.setUseGradientOpacity(0, true);
    property.setGradientOpacityMinimumValue(0, lower);
    property.setGradientOpacityMinimumOpacity(0, from);
    property.setGradientOpacityMaximumValue(0, upper);
    property.setGradientOpacityMaximumOpacity(0, to);
  };

/** What a driver compiles is slow without a GPU, so looks share programs here. */
const LOOKS: Record<string, [string, Look, 'dark'?][]> = {
  'light, and any opacity': [
    ['bone', show({ preset: 'CT-Bone' })],
    ['vessels', show({ preset: 'CT-AAA' })],
    ['a turned view', (viewport) => turn(viewport, 35, 10)],
    ['MR', show({ preset: 'MR-Default' })],
    ['a zoom', (viewport) => viewport.setZoom(3)],
    ['nearest', show({ interpolationType: InterpolationType.NEAREST })],
    // vtk.js leaves out a sample of less than 0.001.
    ['0.0005', opacities([-2000, 0.0005], [2000, 0.0005]), 'dark'],
    ['0.0012', opacities([-2000, 0.0012], [2000, 0.0012])],
    ['0.02', opacities([-2000, 0.02], [2000, 0.02])],
    ['a slow start', opacities([-200, 0], [40, 0.002], [300, 0.3])],
    ['light from the opacity', (_v, p) => p.setComputeNormalFromOpacity(true)],
    ['edges only', gradientOpacity(5, 90, 0, 1)],
    ['more at edges', gradientOpacity(0, 200, 0.3, 4)],
  ],
  'no light': [
    ['soft tissue', show({ preset: 'CT-Soft-Tissue' })],
    ['a view from below', (viewport) => turn(viewport, 200, -60)],
    ['edges only', gradientOpacity(5, 90, 0, 1)],
  ],
  // A drag ends a ray at the number of samples of the volume without its scale
  // (volume3DTargetFps). So most of these rays end inside of the volume.
  'an actor that is scaled, and a crop': [
    [
      'faint, along the scaled axis',
      (viewport, property, mapper) => {
        viewport.setDisplaySetAppearance({ preset: 'CT-Bone' });
        opacities([-1200, 0.0015], [1200, 0.01])(viewport, property, mapper);
        property.setUseGradientOpacity(0, false);
        turn(viewport, 0);
        deepen(viewport, 7);
      },
    ],
    ['a turned view', (viewport) => turn(viewport, 5, 3)],
    [
      'three planes',
      (viewport, _property, mapper) => {
        const { actor } = volumeOf(viewport);
        const planes: [Types.Point3, Types.Point3][] = [
          [
            [0, 80, 140],
            [0.6, 0.8, 0],
          ],
          [
            [0, 80, 115],
            [0, 0, 1],
          ],
          [
            [0, 60, 140],
            [0, 0.6, -0.8],
          ],
        ];

        viewport.setDisplaySetAppearance({ preset: 'CT-AAA' });
        viewport.setDisplaySetAppearance({ preset: 'CT-Bone' });
        actor.setOrigin(0, 0, 0);
        actor.setScale(1.5, 0.7, 1);
        actor.rotateZ(33);
        planes.forEach(([origin, normal]) =>
          mapper.addClippingPlane(vtkPlane.newInstance({ origin, normal }))
        );
      },
    ],
    ['three planes in a turned view', (viewport) => turn(viewport, 65, 15)],
  ],
  'the largest value, the smallest one and the average': [
    [
      'maximum',
      (viewport, property, mapper) => {
        viewport.setDisplaySetAppearance({ preset: 'CT-Bone' });
        opacities([-1100, 0.05], [1000, 1])(viewport, property, mapper);
        turn(viewport, 0);
        deepen(viewport, 4);
        mapper.setBlendMode(BlendModes.MAXIMUM_INTENSITY_BLEND);
      },
    ],
    [
      'minimum',
      (_viewport, _property, mapper) =>
        mapper.setBlendMode(BlendModes.MINIMUM_INTENSITY_BLEND),
    ],
    [
      'average',
      (_viewport, _property, mapper) =>
        mapper.setBlendMode(BlendModes.AVERAGE_INTENSITY_BLEND),
    ],
  ],
};

describe('a 3D volume looks as with the shader of vtk.js', () => {
  test.each(Object.entries(LOOKS))('with %s', async (_name, looks) => {
    addVolume('head', [40, 44, 36], [2, 2, 2.5]);

    const pairs = [await openPair('head')];
    const wrong: string[] = [];

    for (const [name, look, isDark] of looks) {
      change(pairs, look);
      wrong.push(...(await wrongPictures(pairs, name, isDark)));
    }
    expect(wrong).toEqual([]);
  });

  test('at each quality, beside volumes of other sizes in two contexts', async () => {
    addVolume('small', [20, 18, 14], [4, 5, 6]);
    addVolume('large', [40, 44, 36], [2, 2, 2.5]);
    addVolume('flat', [40, 30, 8], [2, 2, 5]);

    const pairs = [
      await openPair('small'),
      await openPair('large'),
      await openPair('flat', otherEngine),
    ];
    const wrong: string[] = [];

    change(pairs, show({ preset: 'CT-Bone' }));

    // The volumes of a context have the same program, and each its own number.
    for (const sampleDistanceMultiplier of [1, 2.3, 1]) {
      change(pairs, show({ sampleDistanceMultiplier }));
      wrong.push(
        ...(await wrongPictures(pairs, `quality ${sampleDistanceMultiplier}`))
      );
    }
    expect(wrong).toEqual([]);
  });

  test('in colour, and with the outline of labels', async () => {
    addVolume('colour', [30, 28, 24], [3, 3, 4], 3);

    const pairs = [await openPair('colour')];
    const wrong = await wrongPictures(pairs, 'colour');

    expect(volumeOf(pairs[0][0]).mapper.getInputData().get()).toMatchObject({
      numberOfComponents: 3,
    });
    change(pairs, (viewport, property, mapper) => {
      turn(viewport, 0);
      deepen(viewport, 7);
      property.setUseLabelOutline(true);
      property.setLabelOutlineOpacity(1);
      property.setLabelOutlineThickness([2]);
      mapper.setBlendMode(BlendModes.LABELMAP_EDGE_PROJECTION_BLEND);
    });
    wrong.push(...(await wrongPictures(pairs, 'outlines')));
    change(pairs, (viewport) => turn(viewport, 35, 10));
    wrong.push(...(await wrongPictures(pairs, 'outlines in a turned view')));
    expect(wrong).toEqual([]);
  });

  test('after its WebGL context was lost', async () => {
    addVolume('head', [40, 44, 36], [2, 2, 2.5]);

    const viewport = await openPane('head', 'ours');
    const gl = engine
      .getOffscreenMultiRenderWindow(viewport.id)
      .getOpenGLRenderWindow()
      .get3DContext() as WebGL2RenderingContext;

    viewport.setDisplaySetAppearance({ preset: 'CT-Bone' });
    await renderAndWait(viewport.element, viewport);

    const before = [...pixelsOf(viewport)];
    const extension = gl.getExtension('WEBGL_lose_context');
    const isLost = new Promise((resolve) =>
      gl.canvas.addEventListener('webglcontextlost', resolve, { once: true })
    );

    extension.loseContext();
    await isLost;
    // The browser allows a restore only when this event has ended.
    await wait(20);
    extension.restoreContext();
    await expect.poll(() => gl.isContextLost()).toBe(false);
    await renderAndWait(viewport.element, viewport);
    expect([...pixelsOf(viewport)]).toEqual(before);
  });
});
