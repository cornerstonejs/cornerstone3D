import { afterAll, beforeAll, expect, test } from 'vitest';
import { imageLoader, type PlanarViewport } from '@cornerstonejs/core';
import { context, Enums, segmentation } from '@cornerstonejs/tools';
import { setupTools, renderAndWait, type HarnessRenderMode } from './harness';
import { installStrideRoundedVertexFetch } from './harness/strideRoundedVertexFetch';

// The Galaxy S24 with Exynos reads the last vertex of a vertex buffer as
// zeros for every attribute after the position. One triangle of each quad
// then samples the texels on its diagonal: labelmaps turn into vertical bands.
let uninstall: () => void;
beforeAll(() => {
  uninstall = installStrideRoundedVertexFetch();
});
afterAll(() => uninstall?.());

const side = 32;
const mask = { segmentationId: 'strideRoundedVertexFetch' };

// Structure in both directions, so a band along either axis shows.
function fill(data: Uint8Array) {
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      if (Math.hypot(i - 15, j - 16) < 10) data[j * side + i] = j > i ? 1 : 2;
      if (i === 3 && j === 3) data[j * side + i] = 1;
      if (j === 28 && i > 5 && i < 28) data[j * side + i] = 2;
    }
}

function labelsOf(viewport: PlanarViewport) {
  const canvas = viewport.getCanvas();
  const bytes = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height).data;
  const labels = new Uint8Array(bytes.length / 4);
  for (let i = 0; i < labels.length; i++) {
    const [red, green, blue] = [
      bytes[i * 4],
      bytes[i * 4 + 1],
      bytes[i * 4 + 2],
    ];
    labels[i] =
      red > green + 30 && red > blue + 30
        ? 1
        : green > red + 30 && green > blue + 30
          ? 2
          : 0;
  }
  return labels;
}

async function draw(renderMode: HarnessRenderMode) {
  const ctx = await setupTools({
    viewport: {
      width: 384,
      height: 384,
      renderMode,
      stack: { rows: side, columns: side, sliceCount: 5, barWidth: 1 },
    },
  });
  const { element, viewport, imageIds } = ctx;
  try {
    const view = context.forViewport(viewport);
    const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    const fixture = new Uint8Array(side * side);
    fill(fixture);
    for (const image of images)
      fixture.forEach((value, i) => image.voxelManager.setAtIndex(i, value));
    view.setDefaultStyle('Labelmap', { renderOutline: false, fillAlpha: 1 });
    segmentation.addSegmentations([
      {
        ...mask,
        segments: { 1: { color: [255, 0, 0] }, 2: { color: [0, 255, 0] } },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: {
            imageIds: images.map((image) => image.imageId),
            referencedImageIds: imageIds,
          },
        },
      },
    ]);
    view.configure({ activeSegmentationId: mask.segmentationId });
    await expect
      .poll(() => viewport.getActors().some((item) => !!item.representationUID))
      .toBe(true);
    await new Promise(requestAnimationFrame);
    await renderAndWait(element, viewport);
    return labelsOf(viewport);
  } finally {
    ctx.cleanup();
  }
}

const pairs: [HarnessRenderMode, HarnessRenderMode][] = [
  ['vtkFrame', 'canvasFrame'],
  ['vtkCpuSlice', 'canvasCpuSlice'],
  ['vtkGpuVolumeSlice', 'canvasCpuSlice'],
];

for (const [gpu, cpu] of pairs)
  test(`${gpu} draws a labelmap as ${cpu} does when the driver counts whole vertex strides`, async () => {
    const expected = await draw(cpu);
    const drawn = await draw(gpu);
    expect(expected.includes(1) && expected.includes(2)).toBe(true);
    const mismatch = drawn.reduce(
      (n, value, i) => n + Number(value !== expected[i]),
      0
    );
    expect(mismatch / drawn.length).toBeLessThan(0.001);
  });
