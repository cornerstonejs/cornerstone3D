import { afterEach, expect, test, vi } from 'vitest';
import {
  displaySetRegistry,
  Enums,
  imageLoader,
  metaData,
  volumeLoader,
  type Types,
  type StreamingImageVolume,
} from '@cornerstonejs/core';
import {
  createPlanarViewport,
  FAKE_VOLUME_LOADER_SCHEME,
  renderAndWait,
  type PlanarViewportContext,
} from './harness';

const { BlendModes, InterpolationType, OrientationAxis } = Enums;
const max = BlendModes.MAXIMUM_INTENSITY_BLEND;
let ctx: PlanarViewportContext;
afterEach(() => ctx?.cleanup());

function register(
  name: string,
  dims: Types.Point3,
  spacing: Types.Point3,
  sample: (i: number, j: number, k: number) => number,
  direction: Types.Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]
) {
  const [nx, ny, nz] = dims;
  const volumeId = 'local:' + name;
  volumeLoader.createLocalVolume(volumeId, {
    scalarData: Int16Array.from({ length: nx * ny * nz }, (_, i) =>
      sample(i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny)))
    ),
    dimensions: dims,
    spacing,
    origin: [0, 1, 2].map((axis) =>
      dims.reduce(
        (sum, size, a) =>
          sum - (direction[a * 3 + axis] * (size - 1) * spacing[a]) / 2,
        0
      )
    ) as Types.Point3,
    direction,
    metadata: {
      Modality: 'CT',
      FrameOfReferenceUID: 'slab-frame',
      PhotometricInterpretation: 'MONOCHROME2',
      BitsAllocated: 16,
      BitsStored: 16,
      HighBit: 15,
      ImageOrientationPatient: Array.from(direction).slice(0, 6),
      PixelSpacing: [spacing[1], spacing[0]],
      Rows: ny,
      Columns: nx,
      VOILUTFunction: 'LINEAR',
      PixelRepresentation: 1,
      SamplesPerPixel: 1,
      voiLut: [{ windowWidth: 500, windowCenter: 250 }],
    },
  });
  displaySetRegistry.add(name, { volumeId });
}

async function prepare() {
  ctx = await createPlanarViewport({
    skipDisplaySets: true,
    orientation: OrientationAxis.AXIAL,
    width: 257,
    height: 257,
  });
  return ctx.viewport;
}

async function center() {
  await renderAndWait(ctx.element, ctx.viewport);
  const canvas = ctx.viewport.getCanvas();
  return canvas
    .getContext('2d')
    .getImageData(
      Math.floor(canvas.width / 2),
      Math.floor(canvas.height / 2),
      1,
      1
    ).data[0];
}

const waitForPath = async (texture: boolean) => {
  await expect
    .poll(() => ctx.viewport.getRenderPlan()[0]?.reslice === 'texture3d', {
      timeout: 3500,
    })
    .toBe(texture);
};

// The stored samples encode world Z. A horizontal cut must have the same
// value at every interior point, even though each acquired frame has a ramp.
test.each([
  ['gpu', '3d'],
  ['gpu', 'auto'],
  ['gpu', '2d'],
  ['cpu', 'auto'],
] as const)(
  'cuts a sheared grid on the requested world plane (%s %s)',
  async (renderBackend, textureMode) => {
    ctx = await createPlanarViewport({
      skipDisplaySets: true,
      width: 97,
      height: 97,
      orientation: OrientationAxis.AXIAL,
    });
    const v = ctx.viewport;
    for (const [x, y] of [
      [0, 0],
      [0, 15],
      [0, -15],
      [12, 15],
    ]) {
      const a = (x * Math.PI) / 180;
      const b = (y * Math.PI) / 180;
      const direction: Types.Mat3 = [
        Math.cos(a),
        0,
        -Math.sin(a),
        -Math.sin(a) * Math.sin(b),
        Math.cos(b),
        -Math.cos(a) * Math.sin(b),
        0,
        0,
        1,
      ];
      const id = 'tilt-' + x + '-' + y;
      register(
        id,
        [31, 31, 21],
        [0.7, 0.7, 2.5],
        (i, j, k) => {
          const z =
            (i - 15) * 0.7 * direction[2] +
            (j - 15) * 0.7 * direction[5] +
            (k - 10) * 2.5;
          return Math.round(z * 64);
        },
        direction
      );
      await v.setDisplaySets({
        displaySetId: id,
        options: {
          renderBackend,
          textureMode,
          orientation: OrientationAxis.AXIAL,
          initialImageIdIndex: 10,
        },
      });
      if (textureMode === '3d') await waitForPath(true);
      v.setViewState({
        slice: { kind: 'volumePoint', sliceWorldPoint: [0, 0, 0] },
        anchorWorld: [0, 0, 0],
        anchorCanvas: [0.5, 0.5],
      });
      for (const slabThickness of [0, 8, 10, 10.1, 14]) {
        for (const blendMode of [
          BlendModes.AVERAGE_INTENSITY_BLEND,
          max,
          BlendModes.MINIMUM_INTENSITY_BLEND,
        ]) {
          if (!slabThickness && blendMode !== max) continue;
          v.setDisplaySetAppearance(id, {
            slabThickness,
            blendMode,
            voiRange: { lower: -640, upper: 640 },
            interpolationType: InterpolationType.LINEAR,
          });
          await renderAndWait(ctx.element, v);
          const canvas = v.getCanvas();
          const pixels = canvas
            .getContext('2d')
            .getImageData(0, 0, canvas.width, canvas.height);
          const offset =
            blendMode === max
              ? slabThickness / 2
              : blendMode === BlendModes.MINIMUM_INTENSITY_BLEND
                ? -slabThickness / 2
                : 0;
          for (const [u, w] of [
            [0.5, 0.5],
            [0.5, 0.31],
            [0.5, 0.69],
            [0.36, 0.38],
            [0.64, 0.62],
          ]) {
            const px = Math.floor(canvas.width * u),
              py = Math.floor(canvas.height * w);
            const world = v.canvasToWorld([
              ((px + 0.5) * canvas.clientWidth) / canvas.width,
              ((py + 0.5) * canvas.clientHeight) / canvas.height,
            ]);
            expect(world[2]).toBeCloseTo(0, 4);
            const actual = pixels.data[4 * (px + py * canvas.width)];
            const expected = (255 * (10 + world[2] + offset)) / 20;
            expect(
              Math.abs(actual - expected),
              JSON.stringify({
                x,
                y,
                slabThickness,
                blendMode,
                px,
                py,
                actual,
                expected,
              })
            ).toBeLessThanOrEqual(2);
          }
        }
      }
    }
  },
  30000
);

test('the bright voxel plane survives the slab path switch, reverse switch and hold expiry', async () => {
  const v = await prepare();
  register('ct', [33, 33, 41], [0.7, 0.7, 0.7], (_i, _j, k) =>
    k === 23 ? 400 : 40
  );
  await v.setDisplaySets({
    displaySetId: 'ct',
    options: { initialImageIdIndex: 20 },
  });
  for (const thickness of [9.9, 10, 10.1, 12, 8]) {
    v.setDisplaySetAppearance('ct', {
      slabThickness: thickness,
      blendMode: max,
      interpolationType: InterpolationType.LINEAR,
      voiRange: { lower: 0, upper: 500 },
    });
    if (thickness !== 8) await waitForPath(thickness > 10);
    expect(
      Math.abs((await center()) - 204),
      'MIP ' + thickness
    ).toBeLessThanOrEqual(2);
  }
  await waitForPath(false);
  expect(Math.abs((await center()) - 204)).toBeLessThanOrEqual(2);
  const before = v.getDisplaySetAppearance('ct');
  for (const thickness of [Infinity, NaN, -1]) {
    expect(() =>
      v.setDisplaySetAppearance('ct', { slabThickness: thickness })
    ).toThrow(RangeError);
    expect(v.getDisplaySetAppearance('ct')).toEqual(before);
    await expect(
      v.setDisplaySets({
        displaySetId: 'ct',
        options: { appearance: { slabThickness: thickness } },
      })
    ).rejects.toThrow(RangeError);
  }
});

test('rotating a slab through a cardinal plane retains the texture until motion stops', async () => {
  const v = await prepare();
  register('rotating', [65, 65, 65], [0.3, 0.3, 0.3], (_i, _j, k) =>
    k === 32 ? 400 : 40
  );
  ctx.element.style.width = ctx.element.style.height =
    401 / devicePixelRatio + 'px';
  ctx.renderingEngine.resize(true, true);
  await v.setDisplaySets({
    displaySetId: 'rotating',
    options: {
      initialImageIdIndex: 32,
      orientation: OrientationAxis.AXIAL,
      appearance: {
        slabThickness: 10,
        blendMode: max,
        voiRange: { lower: 0, upper: 500 },
      },
    },
  });
  await waitForPath(false);
  for (let turn = 0; turn < 2; turn++) {
    v.setOrientation({
      viewPlaneNormal: [0.5, 0, Math.sqrt(0.75)],
      viewUp: [0, -1, 0],
    });
    await waitForPath(true);
    await center();
    v.setOrientation(OrientationAxis.AXIAL);
    expect(Math.abs((await center()) - 204)).toBeLessThanOrEqual(2);
    expect(v.getRenderPlan()[0].reslice).toBe('texture3d');
  }
  await waitForPath(false);
  expect(Math.abs((await center()) - 204)).toBeLessThanOrEqual(2);
});

test.each(['2d', '3d'] as const)(
  'a centered thin structure keeps its oblique MIP peak after settling (%s)',
  async (textureMode) => {
    ctx = await createPlanarViewport({
      skipDisplaySets: true,
      orientation: OrientationAxis.AXIAL,
      width: 201 / devicePixelRatio,
      height: 201 / devicePixelRatio,
    });
    const v = ctx.viewport;
    register('turn', [129, 129, 129], [0.3, 0.3, 0.3], (_i, _j, k) =>
      k === 64 ? 400 : 40
    );
    await v.setDisplaySets({
      displaySetId: 'turn',
      options: {
        initialImageIdIndex: 64,
        orientation: OrientationAxis.AXIAL,
        textureMode,
        appearance: {
          slabThickness: 10,
          blendMode: max,
          voiRange: { lower: 0, upper: 500 },
        },
      },
    });
    v.setAnchorWorld([0, 0, 0]);
    await waitForPath(textureMode === '3d');
    for (const angle of [2, 30]) {
      const radians = (angle * Math.PI) / 180;
      v.setOrientation({
        viewPlaneNormal: [Math.sin(radians), 0, Math.cos(radians)],
        viewUp: [0, -1, 0],
      });
      // While rotating, a voxel-sized sample can land up to 1/16 of a
      // voxel from the peak. At rest the centre pixel crosses the peak.
      expect(Math.abs((await center()) - 204)).toBeLessThanOrEqual(12);
      await expect
        .poll(async () => Math.abs((await center()) - 204), {
          timeout: 3000,
        })
        .toBeLessThanOrEqual(2);
    }
  }
);

test('resizing an oblique slab routes the current device pixels in both directions', async () => {
  const v = await prepare();
  register('ct', [41, 41, 41], [0.3, 0.3, 0.3], (_i, _j, k) =>
    k === 20 ? 400 : 40
  );
  const resize = (pixels: number) => {
    ctx.element.style.width = ctx.element.style.height =
      pixels / devicePixelRatio + 'px';
    ctx.renderingEngine.resize(true, true);
  };
  resize(200);
  await v.setDisplaySets({
    displaySetId: 'ct',
    options: {
      orientation: {
        viewPlaneNormal: [0.5, 0, Math.sqrt(0.75)],
        viewUp: [0, -1, 0],
      },
      appearance: { slabThickness: 10, blendMode: max },
    },
  });
  // 233 samples per ray put 200² below the 25M limit and 400² above.
  await waitForPath(false);
  await center();
  resize(400);
  await waitForPath(true);
  expect(v.getRenderPlan()[0].reason).toBe('slabWork');
  await center();
  resize(200);
  await waitForPath(false);
});

test.each([
  { bitsStored: 16, peak: 400 },
  { bitsStored: 16, peak: 401, progressive: true },
  { bitsStored: 16, peak: 64511 },
  { bitsStored: 12, peak: 400 },
  // Stored 40000 contradicts the header. After the -1024 offset the
  // last slice must contribute 38976 to the maximum, never -26560.
  { bitsStored: 12, peak: 38976 },
])(
  'an initially uncached CT projects the decoded values on the GPU ($bitsStored bits, peak $peak)',
  async ({ bitsStored, peak, progressive }) => {
    // Install before context creation. The renderer caches bound GL methods.
    const gl = WebGL2RenderingContext.prototype;
    const storage = vi.spyOn(gl, 'texStorage3D');
    const allocation = vi.spyOn(gl, 'texImage3D');
    const uploads = vi.spyOn(gl, 'texSubImage3D');
    ctx = await createPlanarViewport({
      skipDisplaySets: true,
      renderMode: 'vtkGpuVolumeSlice',
      stack: { rows: 33, columns: 33, sliceCount: 13 },
      width: 257,
      height: 257,
    });
    const { imageIds, viewport } = ctx;
    const volumeId = FAKE_VOLUME_LOADER_SCHEME + ':streamedCT';
    const scalingParameters = {
      modality: 'CT',
      rescaleSlope: 1,
      rescaleIntercept: -1024,
    };
    const provider = (type: string, id: string) => {
      if (!imageIds.includes(id)) return;
      if (type === 'generalSeriesModule') return { modality: 'CT' };
      if (type === 'modalityLutModule') return scalingParameters;
      if (type === 'imagePixelModule')
        return {
          bitsAllocated: 16,
          bitsStored,
          pixelRepresentation: 0,
          highBit: bitsStored - 1,
          samplesPerPixel: 1,
          photometricInterpretation: 'MONOCHROME2',
        };
    };
    metaData.addProvider(provider, 20000);
    try {
      const volume = await volumeLoader.createAndCacheVolume(volumeId, {
        imageIds,
      });
      const initialType = bitsStored === 12 ? 'Int16Array' : 'Float32Array';
      const outlier = peak > 32767;
      expect(volume.dataType).toBe(initialType);
      const frames = imageIds.map((id, k) => {
        const wide = outlier && k === imageIds.length - 1;
        const pixels = new (wide ? Float32Array : Int16Array)(33 * 33).fill(
          k === imageIds.length - 1 ? peak : -1024
        );
        const frame = imageLoader.createAndCacheLocalImage(id, {
          dimensions: [33, 33],
          spacing: [1, 1],
          origin: [0, 0, k],
          scalarData: pixels,
          targetBuffer: { type: wide ? 'Float32Array' : 'Int16Array' },
        });
        frame.preScale = { enabled: true, scaled: true, scalingParameters };
        return frame;
      });
      if (progressive) {
        // Control delivery so the texture is already visible when the last
        // frame arrives at several quality levels.
        const stream = volume as StreamingImageVolume;
        vi.spyOn(stream, 'load').mockImplementation(() => {});
        Object.assign(stream, { totalNumFrames: imageIds.length });
        for (const frame of frames.slice(0, -1))
          stream.successCallback(frame.imageId, frame);
        displaySetRegistry.add('ct', { volumeId });
        await viewport.setDisplaySets({
          displaySetId: 'ct',
          options: {
            textureMode: '3d',
            initialImageIdIndex: 6,
            appearance: {
              slabThickness: 14,
              blendMode: max,
              voiRange: { lower: 0, upper: peak * 1.25 },
            },
          },
        });
        await waitForPath(true);
        await center();
        storage.mockClear();
        allocation.mockClear();
        uploads.mockClear();
        const last = frames.at(-1);
        for (const quality of [
          Enums.ImageQualityStatus.SUBRESOLUTION,
          Enums.ImageQualityStatus.LOSSY,
          Enums.ImageQualityStatus.FULL_RESOLUTION,
        ]) {
          last.imageQualityStatus = quality;
          const value =
            peak - (Enums.ImageQualityStatus.FULL_RESOLUTION - quality) * 100;
          last.getPixelData().fill(value);
          stream.successCallback(last.imageId, last);
          const gray = await center();
          expect(Math.abs(gray - (value * 204) / peak)).toBeLessThanOrEqual(2);
          expect(volume.imageData.get('dataType')).toMatchObject({
            dataType: 'Int16Array',
          });
        }
        expect(storage).not.toHaveBeenCalled();
        expect(allocation).not.toHaveBeenCalled();
        expect(uploads).toHaveBeenCalledTimes(3);
        return;
      }
      await new Promise<void>((resolve) => volume.load(() => resolve()));
      expect(volume.dataType).toBe(outlier ? 'Float32Array' : initialType);
      const voxels = volume.voxelManager.getCompleteScalarDataArray();
      expect(voxels.constructor.name).toBe(volume.dataType);
      expect(voxels[voxels.length - 1]).toBe(peak);
      expect(volume.imageData.get('dataType')).toMatchObject({
        dataType: outlier ? 'Float32Array' : 'Int16Array',
      });
      displaySetRegistry.add('ct', { volumeId });
      await viewport.setDisplaySets({
        displaySetId: 'ct',
        options: {
          textureMode: '3d',
          initialImageIdIndex: 6,
          appearance: {
            slabThickness: 14,
            blendMode: max,
            voiRange: { lower: 0, upper: peak * 1.25 },
          },
        },
      });
      await waitForPath(true);
      expect(Math.abs((await center()) - 204)).toBeLessThanOrEqual(2);
    } finally {
      vi.restoreAllMocks();
      metaData.removeProvider(provider);
    }
  }
);

test('clearing a projected maximum restores the actual mapper to the mean', async () => {
  const v = await prepare();
  register('ct', [25, 25, 41], [1, 1, 1], (_i, _j, k) => (k === 23 ? 400 : 40));
  await v.setDisplaySets({
    displaySetId: 'ct',
    options: {
      initialImageIdIndex: 20,
      appearance: {
        slabThickness: 12,
        blendMode: max,
        voiRange: { lower: 0, upper: 500 },
      },
    },
  });
  await waitForPath(true);
  expect(await center()).toBeGreaterThan(200);
  v.setDisplaySetAppearance('ct', { blendMode: undefined });
  const reset = await center();
  v.setDisplaySetAppearance('ct', {
    blendMode: BlendModes.AVERAGE_INTENSITY_BLEND,
  });
  expect(await center()).toBe(reset);
  expect(
    Math.abs(reset - (((400 + 40 * 12) / 13) * 255) / 500)
  ).toBeLessThanOrEqual(2);
});

test('an oblique cut of anisotropic data has no missing stripes on either side of the slab threshold', async () => {
  const v = await prepare();
  register('thin', [41, 33, 21], [0.7, 0.7, 5], (i) => (i === 20 ? 1000 : 40));
  await v.setDisplaySets({ displaySetId: 'thin' });
  v.setOrientation({
    viewPlaneNormal: [0.5, 0, Math.sqrt(3) / 2],
    viewUp: [0, -1, 0],
  });
  for (const thickness of [10, 10.1]) {
    v.setDisplaySetAppearance('thin', {
      slabThickness: thickness,
      blendMode: max,
      interpolationType: InterpolationType.LINEAR,
      voiRange: { lower: 0, upper: 1000 },
    });
    await waitForPath(thickness > 10);
    const read = async () => {
      await center();
      const canvas = v.getCanvas();
      const line = canvas.getContext('2d').getImageData(0, 128, 257, 1).data;
      return Array.from({ length: 257 }, (_, x) => x)
        .filter((x) => Math.abs(v.canvasToWorld([x + 0.5, 128.5])[0]) < 1.85)
        .map((x) => line[4 * x]);
    };
    await expect
      .poll(async () => Math.min(...(await read())), { timeout: 3000 })
      .toBeGreaterThan(230);
    expect((await read()).length).toBeGreaterThan(6);
  }
});

test.each(['auto', '2d', '3d'] as const)(
  'projects two fused grids over the same physical interval (texture mode %s)',
  async (textureMode) => {
    const v = await prepare();
    const datasets = [
      ['ct', 0.3],
      ['pet', 4],
    ] as const;
    for (const [name, step] of datasets) {
      register(
        name,
        [25, 25, 101],
        [1, 1, step],
        (_i, _j, k) => 300 + Math.round((k - 50) * step * 20)
      );
    }
    await v.setDisplaySets(
      ...datasets.map(([displaySetId]) => ({
        displaySetId,
        options: { textureMode, initialImageIdIndex: 50 },
      }))
    );
    for (const [name, step] of datasets) {
      v.setDisplaySetAppearance('pet', { visible: name === 'pet' });
      const count = 1 + 2 * Math.ceil(5 / step);
      for (const [blendMode, expected] of [
        [max, 400],
        [BlendModes.MINIMUM_INTENSITY_BLEND, 200],
        [BlendModes.AVERAGE_INTENSITY_BLEND, 300],
        [BlendModes.ADDITIVE_INTENSITY_BLEND, 300 * count],
      ] as const) {
        const upper =
          blendMode === BlendModes.ADDITIVE_INTENSITY_BLEND ? 400 * count : 500;
        v.setDisplaySetAppearance(name, {
          slabThickness: 10,
          blendMode,
          interpolationType: InterpolationType.LINEAR,
          voiRange: { lower: 0, upper },
        });
        const value = await center();
        expect(
          Math.abs(value - (expected * 255) / upper),
          name + ' mode ' + blendMode + ' grey ' + value
        ).toBeLessThanOrEqual(2);
      }
    }
  }
);

test.each(['auto', '2d', '3d'] as const)(
  'nearest slices and slabs agree at a half voxel and on both sides (texture mode %s)',
  async (textureMode) => {
    const v = await prepare();
    register('ct', [33, 33, 41], [1, 1, 1], (_i, _j, k) => k * 20);
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: { textureMode, initialImageIdIndex: 20 },
    });
    for (const thickness of [0, 2, 3, 0]) {
      v.setDisplaySetAppearance('ct', {
        slabThickness: thickness,
        blendMode: max,
        interpolationType: InterpolationType.NEAREST,
        voiRange: { lower: 300, upper: 550 },
      });
      for (const z of [0, 0.2, 0.49, 0.5, 0.51, 0.9]) {
        v.setViewState({
          slice: { kind: 'volumePoint', sliceWorldPoint: [0, 0, z] },
        });
        const value = await center();
        // A point exactly between slices belongs to the lower voxel index.
        const expected = Math.floor(20 + z + thickness / 2 + 0.5 - 1e-6) * 20;
        expect(
          Math.abs(value - ((expected - 300) * 255) / 250),
          'z=' + z + ' mm=' + thickness + ' grey=' + value
        ).toBeLessThanOrEqual(2);
      }
    }
  }
);

test.each(['auto', '2d', '3d'] as const)(
  'a zero-width named palette is a threshold, textureMode %s',
  async (textureMode) => {
    const v = await prepare();
    register('threshold', [33, 33, 33], [1, 1, 1], (i) => (i < 16 ? 90 : 110));
    await v.setDisplaySets({
      displaySetId: 'threshold',
      options: { textureMode },
    });
    v.setDisplaySetAppearance('threshold', {
      voiRange: { lower: 100, upper: 100 },
      colormap: { name: 'Grayscale' },
      interpolationType: InterpolationType.NEAREST,
    });
    await waitForPath(textureMode === '3d');
    await renderAndWait(ctx.element, v);
    const canvas = v.getCanvas();
    const pixels = canvas
      .getContext('2d')
      .getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data;
    const pair = [0.3, 0.7]
      .map((x) => pixels[4 * Math.floor(canvas.width * x)])
      .sort((a, b) => a - b);
    expect(pair[0]).toBeLessThan(3);
    expect(pair[1]).toBeGreaterThan(252);
    expect(v.getDisplaySetAppearance('threshold').voiRange).toEqual({
      lower: 100,
      upper: 100,
    });
  }
);

test.each([
  ['cpu', 'auto'],
  ['gpu', '2d'],
  ['gpu', '3d'],
] as const)(
  'preserves in-plane ties when switching interpolation at 2:1 minification (%s %s)',
  async (renderBackend, textureMode) => {
    ctx = await createPlanarViewport({
      skipDisplaySets: true,
      orientation: OrientationAxis.AXIAL,
      width: 24,
      height: 24,
    });
    const v = ctx.viewport;
    register('min', [48, 48, 5], [1, 1, 1], (i, j) =>
      i % 2 && j % 2 ? 255 : 0
    );
    await v.setDisplaySets({
      displaySetId: 'min',
      options: { renderBackend, textureMode, initialImageIdIndex: 2 },
    });
    // Every pixel lands exactly between four voxels. Only the upper
    // texel in both axes is white. The same actor should switch between
    // that texel and the mean of the four, then return to the white one.
    for (const [interpolationType, expected] of [
      [InterpolationType.NEAREST, 255],
      [InterpolationType.LINEAR, 64],
      [InterpolationType.NEAREST, 255],
    ] as const) {
      v.setDisplaySetAppearance('min', {
        interpolationType,
        voiRange: { lower: 0, upper: 255 },
      });
      await renderAndWait(ctx.element, v);
      const canvas = v.getCanvas();
      const pixels = canvas.getContext('2d').getImageData(0, 0, 24, 24).data;
      expect(canvas.width).toBe(24);
      const values = pixels.filter((_, index) => index % 4 === 0);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(expected - 1);
      expect(Math.max(...values)).toBeLessThanOrEqual(expected + 1);
    }
  }
);

// A phantom with one mark on each 1 mm slice, each at a place of its own, as in
// issue 1968: a value of 3 used to reach 3 mm on each side and to show seven.
test.each(['auto', '2d', '3d'] as const)(
  'a maximum slab shows the marks of the slices inside its faces (texture mode %s)',
  async (textureMode) => {
    const v = await prepare();
    const middle = 20;
    const columnOf = (k: number) => 16 + 3 * (k - middle);
    register('marks', [33, 33, 41], [1, 1, 1], (i, j, k) =>
      Math.abs(i - columnOf(k)) <= 1 && Math.abs(j - 16) <= 1 ? 1000 : 0
    );
    await v.setDisplaySets({
      displaySetId: 'marks',
      options: { textureMode, initialImageIdIndex: middle },
    });

    const { LINEAR, NEAREST } = InterpolationType;
    for (const [slabThickness, interpolationType, expected] of [
      // The faces of 3 mm lie halfway to the next slices, which count half.
      [3, LINEAR, [0, 0, 0.5, 1, 1, 1, 0.5, 0, 0]],
      [2, LINEAR, [0, 0, 0, 1, 1, 1, 0, 0, 0]],
      [2.9, NEAREST, [0, 0, 0, 1, 1, 1, 0, 0, 0]],
      [5, LINEAR, [0, 0.5, 1, 1, 1, 1, 1, 0.5, 0]],
    ] as const) {
      v.setDisplaySetAppearance('marks', {
        slabThickness,
        interpolationType,
        blendMode: max,
        voiRange: { lower: 0, upper: 1000 },
      });
      await center();
      const canvas = v.getCanvas();
      const context = canvas.getContext('2d');
      const marks = expected.map((_, index) => {
        const x = columnOf(middle - 4 + index) - 16;
        const [cx, cy] = v.worldToCanvas([x, 0, 0]);
        return context.getImageData(Math.floor(cx), Math.floor(cy), 1, 1)
          .data[0];
      });
      marks.forEach((grey, index) =>
        expect(
          Math.abs(grey - expected[index] * 255),
          `${slabThickness} mm: ${marks}`
        ).toBeLessThanOrEqual(3)
      );
    }
  }
);
