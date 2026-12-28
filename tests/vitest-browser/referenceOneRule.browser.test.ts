import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  getRenderingEngine,
  imageLoader as csImageLoader,
  init,
  RenderingEngine,
  setRenderBackend,
  setTextureMode,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import { registerFakeImageStack } from './harness/fakeImageStack';
import {
  FAKE_VOLUME_LOADER_SCHEME,
  renderAndWait,
} from './harness/createPlanarViewport';

const { OrientationAxis, RenderBackends, ViewportType } = Enums;

/**
 * One display set, drawn from its images and cut from its volume, on the GPU
 * and on the CPU, with a 3D texture and with sampled planes: each pane shows
 * the same image and answers the references and the volume lookups alike,
 * also after the render backend or the texture mode changes under it.
 */

const ON_DISPLAY = 2;

type Pane = {
  name: string;
  orientation: Enums.OrientationAxis;
  renderBackend?: string;
  textureMode?: '2d' | '3d' | 'auto';
};

const PANES: Pane[] = [
  {
    name: 'images on the CPU',
    orientation: OrientationAxis.ACQUISITION,
    renderBackend: RenderBackends.CPU,
  },
  {
    name: 'images on the GPU',
    orientation: OrientationAxis.ACQUISITION,
    renderBackend: RenderBackends.GPU,
  },
  {
    name: 'volume sampled on the CPU',
    orientation: OrientationAxis.AXIAL,
    renderBackend: RenderBackends.CPU,
  },
  {
    name: 'volume sampled for the GPU',
    orientation: OrientationAxis.AXIAL,
    renderBackend: RenderBackends.GPU,
    textureMode: '2d',
  },
  {
    name: 'volume in a 3D texture',
    orientation: OrientationAxis.AXIAL,
    renderBackend: RenderBackends.GPU,
    textureMode: '3d',
  },
];

const OPTIONS: Types.ReferenceCompatibleOptions[] = [
  {},
  { withNavigation: true },
  { withNavigation: true, withOrientation: true },
  { asNearbyProjection: true },
  { asVolume: true },
];

let cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()?.();
    } catch {
      // Best effort: a failed test must not leak into the next one.
    }
  }
  setRenderBackend(RenderBackends.Auto);
  setTextureMode('auto');
});

/** Registers one stack of five slices as one display set with a volume id. */
function registerDisplaySet() {
  init();
  volumeLoader.registerVolumeLoader(
    FAKE_VOLUME_LOADER_SCHEME,
    cornerstoneStreamingImageVolumeLoader as unknown as Parameters<
      typeof volumeLoader.registerVolumeLoader
    >[1]
  );

  const stack = registerFakeImageStack({ name: 'oneRule' });
  const displaySetId = `oneRule-${utilities.uuidv4()}`;
  const volumeId = `${FAKE_VOLUME_LOADER_SCHEME}:${displaySetId}`;
  const renderingEngineId = `oneRule-engine-${utilities.uuidv4()}`;
  const renderingEngine = new RenderingEngine(renderingEngineId);

  displaySetRegistry.add(displaySetId, { imageIds: stack.imageIds, volumeId });
  cleanups.push(() => {
    getRenderingEngine(renderingEngineId)?.destroy();
    cache.purgeCache();
    stack.unregister();
    csImageLoader.unregisterAllImageLoaders();
    displaySetRegistry.clear?.();
    document.body.innerHTML = '';
  });

  return {
    imageIds: stack.imageIds,
    displaySetId,
    volumeId,
    renderingEngine,
  };
}

/** Mounts a pane of the display set on the image of index `ON_DISPLAY`. */
async function mountPane(
  renderingEngine: RenderingEngine,
  displaySetId: string,
  imageIds: string[],
  pane: Pane,
  index: number
): Promise<PlanarViewport> {
  const element = document.createElement('div');
  const viewportId = `oneRule-pane-${index}`;

  element.style.width = '256px';
  element.style.height = '256px';
  document.body.appendChild(element);
  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: { orientation: pane.orientation },
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  await viewport.setDisplaySets({
    displaySetId,
    options: {
      orientation: pane.orientation,
      ...(pane.renderBackend ? { renderBackend: pane.renderBackend } : {}),
      ...(pane.textureMode ? { textureMode: pane.textureMode } : {}),
    },
  });

  if (pane.orientation !== OrientationAxis.ACQUISITION) {
    await viewport.ensureVolume();
  }

  viewport.setViewReference({ referencedImageId: imageIds[ON_DISPLAY] });
  await renderAndWait(element, viewport);

  return viewport;
}

/** The references that the panes are asked. */
function references(
  imageIds: string[],
  volumeId: string,
  viewport: PlanarViewport
): Record<string, Types.ViewReference> {
  const reference = viewport.getViewReference();
  const { FrameOfReferenceUID, viewPlaneNormal, cameraFocalPoint } = reference;
  const along = (distance: number) =>
    cameraFocalPoint.map(
      (value, axis) => value + distance * viewPlaneNormal[axis]
    ) as Types.Point3;

  return {
    'image on display, by its id': { referencedImageId: imageIds[ON_DISPLAY] },
    'another image, by its id': { referencedImageId: imageIds[ON_DISPLAY + 1] },
    'point and plane on display': {
      FrameOfReferenceUID,
      viewPlaneNormal,
      cameraFocalPoint,
    },
    'point and plane two slices away': {
      FrameOfReferenceUID,
      viewPlaneNormal,
      cameraFocalPoint: along(2),
    },
    'point a third of a slice away': {
      FrameOfReferenceUID,
      viewPlaneNormal,
      cameraFocalPoint: along(0.3),
    },
    'volume of the display set': { volumeId },
    'plane restriction on display': {
      FrameOfReferenceUID,
      planeRestriction: reference.planeRestriction,
    },
    'reference of the pane': reference,
  };
}

function answers(
  viewport: PlanarViewport,
  reference: Types.ViewReference
): string {
  return OPTIONS.map((options) =>
    viewport.isReferenceViewable(reference, options) ? 'T' : '.'
  ).join('');
}

describe('One rule for references and volume lookups, however a planar viewport draws', () => {
  test('every way of drawing the same image answers the same', async () => {
    const { imageIds, displaySetId, volumeId, renderingEngine } =
      registerDisplaySet();
    const viewports: PlanarViewport[] = [];

    for (const [index, pane] of PANES.entries()) {
      viewports.push(
        await mountPane(renderingEngine, displaySetId, imageIds, pane, index)
      );
    }

    const backends = viewports.map(
      (viewport) => viewport.getRenderPlan()[0]?.backend
    );

    expect(backends).toEqual([
      RenderBackends.CPU,
      RenderBackends.GPU,
      RenderBackends.CPU,
      RenderBackends.GPU,
      RenderBackends.GPU,
    ]);
    expect(viewports[4].getRenderPlan()[0]?.reslice).toBe('texture3d');
    viewports.forEach((viewport) =>
      expect(viewport.getCurrentImageId()).toBe(imageIds[ON_DISPLAY])
    );

    const asked = references(imageIds, volumeId, viewports[0]);
    const table = (viewport: PlanarViewport) =>
      Object.fromEntries(
        Object.entries(asked).map(([name, reference]) => [
          name,
          answers(viewport, reference),
        ])
      );
    const expected = table(viewports[0]);

    expect(expected['image on display, by its id']).toBe('TTTTT');
    expect(expected['another image, by its id']).toBe('.TT..');
    expect(expected['point and plane two slices away']).toBe('.TT.T');
    // Within half a slice: on the slice on display, with or without
    // `asNearbyProjection`.
    expect(expected['point a third of a slice away']).toBe('TTTTT');
    viewports.forEach((viewport, index) =>
      expect({ pane: PANES[index].name, ...table(viewport) }).toEqual({
        pane: PANES[index].name,
        ...expected,
      })
    );

    viewports.forEach((viewport) =>
      expect(viewport.hasVolumeId(volumeId)).toBe(true)
    );
    // The CPU and GPU stacks still navigate by whole image indices when
    // the other panes have loaded the volume of the same display set.
    for (const stack of viewports.slice(0, 2)) {
      expect(answers(stack, { sliceIndex: ON_DISPLAY + 1 })).toBe('.TT..');
      expect(answers(stack, { sliceIndex: ON_DISPLAY + 0.5 })).toBe('.....');
    }

    expect(
      utilities
        .getViewportsWithVolumeId(volumeId)
        .map(({ id }) => id)
        .sort()
    ).toEqual(viewports.map(({ id }) => id).sort());
  });

  test('a change of the render backend or of the texture mode changes no answer', async () => {
    const { imageIds, displaySetId, volumeId, renderingEngine } =
      registerDisplaySet();
    const viewports = [
      await mountPane(
        renderingEngine,
        displaySetId,
        imageIds,
        { name: 'images', orientation: OrientationAxis.ACQUISITION },
        0
      ),
      await mountPane(
        renderingEngine,
        displaySetId,
        imageIds,
        { name: 'volume', orientation: OrientationAxis.AXIAL },
        1
      ),
    ];
    const asked = references(imageIds, volumeId, viewports[0]);
    const table = () =>
      viewports.map((viewport) =>
        Object.entries(asked).map(
          ([name, reference]) => `${name}: ${answers(viewport, reference)}`
        )
      );
    const lookups = () =>
      utilities
        .getViewportsWithVolumeId(volumeId)
        .map(({ id }) => id)
        .sort();
    const before = table();
    const foundBefore = lookups();
    const settle = async () => {
      for (const viewport of viewports) {
        await renderAndWait(viewport.element, viewport);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      for (const viewport of viewports) {
        await renderAndWait(viewport.element, viewport);
      }
    };

    setTextureMode('3d');
    await settle();

    expect(viewports[1].getRenderPlan()[0]?.reslice).toBe('texture3d');
    expect(table()).toEqual(before);
    expect(lookups()).toEqual(foundBefore);

    setRenderBackend(RenderBackends.CPU);
    await settle();

    viewports.forEach((viewport) => {
      expect(viewport.getRenderPlan()[0]?.backend).toBe(RenderBackends.CPU);
      expect(viewport.getCurrentImageId()).toBe(imageIds[ON_DISPLAY]);
    });
    expect(table()).toEqual(before);
    expect(lookups()).toEqual(foundBefore);
  });
});
