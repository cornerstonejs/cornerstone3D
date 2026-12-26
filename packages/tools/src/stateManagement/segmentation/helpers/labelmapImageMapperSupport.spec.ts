jest.mock('@cornerstonejs/core', () => {
  return {
    Enums: {
      BlendModes: {
        COMPOSITE: 0,
        MAXIMUM_INTENSITY_BLEND: 1,
        AVERAGE_INTENSITY_BLEND: 2,
        LABELMAP_EDGE_PROJECTION_BLEND: 3,
      },
      ViewportType: {
        PLANAR: 'planar',
      },
    },
    utilities: jest.requireActual(
      '../../../../../core/src/utilities/viewportCapabilities'
    ),
  };
});

jest.mock('../labelmapModel/labelmapLayerStore', () => ({
  getLabelmaps: jest.fn(),
}));

jest.mock('../labelmapModel/shownLabelmap', () => ({
  getLabelmapVolumeOfPane: jest.fn(),
}));

jest.mock('../labelmapModel/stackLabelmapImageReferences', () => ({
  cutsLabelmapOfOtherImages: jest.fn(() => false),
}));

import {
  canRenderVolumeViewportLabelmapAsImage,
  getVolumeViewportLabelmapImageMapperState,
} from './labelmapImageMapperSupport';

const { Enums } = jest.requireMock('@cornerstonejs/core');

/**
 * A layer of a render plan, and what `getCurrentMode` of its display set
 * says: `volume` when it is drawn from its volume, `stack` from its images.
 */
type PlanLayer = { reslice: string; draw: string; mode: string };

/** The render plan layer of a source cut on the GPU from its 3D texture. */
const GPU_VOLUME_SLICE = {
  reslice: 'texture3d',
  draw: 'webgl',
  mode: 'volume',
};

/**
 * The render plan layer of a source read on the CPU and drawn by WebGL: a
 * volume in the plane of its images, which reads `reslice: 'none'` as its
 * images do.
 */
const CPU_SLICE_ON_GPU = { reslice: 'none', draw: 'webgl', mode: 'volume' };

/** The render plan layer of a source read on the CPU and drawn on a canvas. */
const CPU_SLICE_ON_CPU = { reslice: 'gather', draw: 'canvas', mode: 'volume' };

/** The render plan layer of a source drawn from its images by WebGL. */
const IMAGES_ON_GPU = { reslice: 'none', draw: 'webgl', mode: 'stack' };

function makePlanarViewport(opts: {
  layer?: PlanLayer;
  blendMode?: number;
  slabThickness?: number;
  sliceIndex?: number;
  resolvedCamera?: {
    viewPlaneNormal: number[];
    viewUp: number[];
    focalPoint?: number[];
  };
}) {
  const layer = opts.layer ?? GPU_VOLUME_SLICE;
  return {
    type: 'planar',
    getSourceDisplaySetId: () => 'src',
    getCurrentMode: () => layer.mode,
    getRenderPlan: () => [
      {
        displaySetId: 'src',
        role: 'source',
        reslice: layer.reslice,
        slab: opts.slabThickness ?? 0,
        draw: layer.draw,
        backend: layer.draw === 'canvas' ? 'cpu' : 'gpu',
      },
    ],
    getAppearance: () => ({
      blendMode: opts.blendMode,
      slabThickness: opts.slabThickness,
    }),
    getDisplaySetAppearance: () => ({
      blendMode: opts.blendMode,
      slabThickness: opts.slabThickness,
    }),
    getDefaultActor: () => ({
      displaySetId: 'src',
      actor: {
        getMapper: () =>
          layer === CPU_SLICE_ON_GPU
            ? {}
            : {
                getBlendMode: () => opts.blendMode,
                getSlabThickness: () => opts.slabThickness,
              },
      },
    }),
    getCurrentImageIdIndex: () => opts.sliceIndex ?? 0,
    getResolvedView: () =>
      opts.resolvedCamera
        ? { toICamera: () => opts.resolvedCamera }
        : undefined,
  };
}

describe('canRenderVolumeViewportLabelmapAsImage', () => {
  it('rejects viewports that are not planar-next', () => {
    expect(
      canRenderVolumeViewportLabelmapAsImage({ type: 'volume3d' } as never)
    ).toBe(false);
  });

  it('projects a slab instead of taking a single plane even at sub-millimeter depth', () => {
    const viewport = makePlanarViewport({
      blendMode: Enums.BlendModes.COMPOSITE,
      slabThickness: 0.1,
    });
    expect(canRenderVolumeViewportLabelmapAsImage(viewport as never)).toBe(
      false
    );
  });

  it('cuts a single mask plane even when the source uses a 3D texture', () => {
    const viewport = makePlanarViewport({
      layer: GPU_VOLUME_SLICE,
      slabThickness: 0,
    });
    expect(canRenderVolumeViewportLabelmapAsImage(viewport as never)).toBe(
      true
    );
  });

  it('accepts a planar-next viewport that samples its slice on the CPU, with no slab', () => {
    for (const slabThickness of [undefined, 0]) {
      const viewport = makePlanarViewport({
        layer: CPU_SLICE_ON_GPU,
        slabThickness,
      });

      expect(canRenderVolumeViewportLabelmapAsImage(viewport as never)).toBe(
        true
      );
    }
  });

  it('rejects a slab on a sampled slice as it does on the GPU volume slice path', () => {
    for (const layer of [CPU_SLICE_ON_GPU, GPU_VOLUME_SLICE]) {
      const viewport = makePlanarViewport({
        layer,
        slabThickness: 10,
      });

      expect(canRenderVolumeViewportLabelmapAsImage(viewport as never)).toBe(
        false
      );
    }
  });

  it('treats a planar viewport in volume mode as a planar viewport, also with a legacy getBlendMode', () => {
    const getBlendMode = jest.fn(
      () => Enums.BlendModes.MAXIMUM_INTENSITY_BLEND
    );
    const viewport = {
      ...makePlanarViewport({ layer: GPU_VOLUME_SLICE }),
      setDisplaySets: jest.fn(),
      setDisplaySetAppearance: jest.fn(),
      setViewState: jest.fn(),
      getCurrentMode: () => 'volume',
      getBlendMode,
    };

    expect(canRenderVolumeViewportLabelmapAsImage(viewport as never)).toBe(
      true
    );
    expect(getBlendMode).not.toHaveBeenCalled();
  });

  it('rejects a planar-next viewport whose source is drawn on the CPU', () => {
    const viewport = makePlanarViewport({ layer: CPU_SLICE_ON_CPU });
    expect(canRenderVolumeViewportLabelmapAsImage(viewport as never)).toBe(
      false
    );
  });
});

describe('getVolumeViewportLabelmapImageMapperState', () => {
  it('returns unsupported:viewport for non-volume non-planar viewports', () => {
    const state = getVolumeViewportLabelmapImageMapperState({
      type: 'video',
    } as never);
    expect(state.supported).toBe(false);
    expect(state.key).toBe('unsupported:viewport');
    expect(Number.isNaN(state.sliceIndex)).toBe(true);
  });

  it('returns unsupported:camera when no camera is available', () => {
    const viewport = makePlanarViewport({ slabThickness: 0 });
    const state = getVolumeViewportLabelmapImageMapperState(viewport as never);
    expect(state.supported).toBe(false);
    expect(state.key).toBe('unsupported:camera');
  });

  it('uses plane depth within a source slice and ignores in-plane panning', () => {
    const key = (focalPoint: number[]) =>
      getVolumeViewportLabelmapImageMapperState(
        makePlanarViewport({
          layer: CPU_SLICE_ON_GPU,
          sliceIndex: 7,
          resolvedCamera: {
            viewPlaneNormal: [0, 0.6, 0.8],
            viewUp: [0, 0.8, -0.6],
            focalPoint,
          },
        }) as never
      ).key;
    expect(key([0, 0, 7.5])).not.toBe(key([0, 0, 7.3]));
    expect(key([0, 0, 7.5])).toBe(key([20, 4, 4.5]));
  });

  it('keeps the planar key when the view turns in its own plane', () => {
    const keyFor = (viewUp: number[]) =>
      getVolumeViewportLabelmapImageMapperState(
        makePlanarViewport({
          slabThickness: 0,
          resolvedCamera: { viewPlaneNormal: [0, 0, 1], viewUp },
        }) as never
      );
    const aligned = keyFor([0, 1, 0]);

    expect(aligned.supported).toBe(true);
    expect(keyFor([0.5, 0.866, 0]).key).toBe(aligned.key);
  });

  it('supports a planar-next viewport that samples its slice on the CPU', () => {
    const state = getVolumeViewportLabelmapImageMapperState(
      makePlanarViewport({
        layer: CPU_SLICE_ON_GPU,
        slabThickness: 0,
        sliceIndex: 12,
        resolvedCamera: {
          viewPlaneNormal: [0, 0.6, 0.8],
          viewUp: [0, 0.8, -0.6],
        },
      }) as never
    );

    expect(state.supported).toBe(true);
    expect(state.sliceIndex).toBe(12);
    expect(state.key.endsWith(':12')).toBe(true);
  });

  it('marks a slab on a sampled slice as unsupported', () => {
    const state = getVolumeViewportLabelmapImageMapperState(
      makePlanarViewport({
        layer: CPU_SLICE_ON_GPU,
        slabThickness: 10,
        resolvedCamera: { viewPlaneNormal: [0, 0, 1], viewUp: [0, 1, 0] },
      }) as never
    );

    expect(state.supported).toBe(false);
    expect(state.key.startsWith('unsupported:slab:10.000:')).toBe(true);
  });

  it('marks unsupported slab thickness with a distinct key', () => {
    const viewport = makePlanarViewport({
      blendMode: Enums.BlendModes.COMPOSITE,
      slabThickness: 10,
      resolvedCamera: { viewPlaneNormal: [0, 0, 1], viewUp: [0, 1, 0] },
    });
    const state = getVolumeViewportLabelmapImageMapperState(viewport as never);
    expect(state.supported).toBe(false);
    expect(state.key.startsWith('unsupported:slab:')).toBe(true);
  });

  it('encodes the slice index of a supported planar-next viewport', () => {
    const viewport = makePlanarViewport({
      blendMode: Enums.BlendModes.AVERAGE_INTENSITY_BLEND,
      slabThickness: 0,
      sliceIndex: 7,
      resolvedCamera: { viewPlaneNormal: [1, 0, 0], viewUp: [0, 1, 0] },
    });
    const state = getVolumeViewportLabelmapImageMapperState(viewport as never);
    expect(state.supported).toBe(true);
    expect(state.sliceIndex).toBe(7);
  });
});

it('keeps paired frame labelmaps on the registered image grid', () => {
  const v = makePlanarViewport({ layer: IMAGES_ON_GPU });
  expect(canRenderVolumeViewportLabelmapAsImage(v as never)).toBe(false);
});
