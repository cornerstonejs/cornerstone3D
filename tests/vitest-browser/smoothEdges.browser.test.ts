import { recordFrame } from './harness/recordFrame';
import { expect, test } from 'vitest';
import {
  Enums as CoreEnums,
  imageLoader,
  utilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { context, Enums, segmentation } from '@cornerstonejs/tools';
import { setupTools, renderAndWait, type HarnessRenderMode } from './harness';

const side = 32;
const pixelsByRenderer = new Map<string, Uint8Array>();
function compareBackends(path: string, frame: Uint8Array) {
  const previous = pixelsByRenderer.get(path);
  if (!previous) {
    pixelsByRenderer.set(path, frame);
    return;
  }
  const mismatch = frame.reduce(
    (n, value, i) => n + Number(value !== previous[i]),
    0
  );
  expect(mismatch / frame.length).toBeLessThan(0.001);
  pixelsByRenderer.delete(path);
}
const mask = { segmentationId: 'boundary' };
const modes: HarnessRenderMode[] = [
  'vtkFrame',
  'canvasFrame',
  'vtkGpuVolumeSlice',
  'canvasCpuSlice',
];
function fill(data: ArrayLike<number> & { [n: number]: number }) {
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      if (Math.hypot(i - 15, j - 16) < 10) data[j * side + i] = j > i ? 1 : 2;
      if (i === 3 && j === 3) data[j * side + i] = 1;
      if (i === 28 && j > 5 && j < 28) data[j * side + i] = 2;
    }
}

function capture(viewport: PlanarViewport) {
  const canvas = viewport.getCanvas();
  const ctx = canvas.getContext('2d');
  const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const labels = new Uint8Array(bytes.length / 4);
  for (let i = 0; i < labels.length; i++) {
    const red = bytes[i * 4],
      green = bytes[i * 4 + 1],
      blue = bytes[i * 4 + 2];
    labels[i] =
      red > green + 30 && red > blue + 30
        ? 1
        : green > red + 30 && green > blue + 30
          ? 2
          : 0;
  }
  return labels;
}

for (const renderMode of modes)
  test(
    renderMode +
      ' keeps thin regions and a shared edge while smoothing the overlay',
    async () => {
      const ctx = await setupTools({
        viewport: {
          width: 384,
          height: 384,
          renderMode,
          stack: { rows: side, columns: side, sliceCount: 5, barWidth: 1 },
        },
      });
      const { element, viewport, imageIds } = ctx;
      const pane = context.forViewport(viewport);
      try {
        const images =
          imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
        const fixture = new Uint8Array(side * side);
        fill(fixture);
        for (const image of images)
          fixture.forEach((value, i) =>
            image.voxelManager.setAtIndex(i, value)
          );
        const saved = images.map((i) => Array.from(i.getPixelData()));
        pane.setDefaultStyle('Labelmap', {
          renderOutline: false,
          fillAlpha: 1,
        });
        segmentation.addSegmentations([
          {
            ...mask,
            segments: { 1: { color: [255, 0, 0] }, 2: { color: [0, 255, 0] } },
            representation: {
              type: Enums.SegmentationRepresentations.Labelmap,
              data: {
                imageIds: images.map((i) => i.imageId),
                referencedImageIds: imageIds,
              },
            },
          },
        ]);
        pane.configure({ activeSegmentationId: mask.segmentationId });
        await expect
          .poll(() =>
            viewport.getActors().some((item) => !!item.representationUID)
          )
          .toBe(true);
        async function draw(step: string) {
          await new Promise(requestAnimationFrame);
          await renderAndWait(element, viewport);
          recordFrame(renderMode + '-' + step, viewport);
          return capture(viewport);
        }
        const before = await draw('before');
        expect(before.includes(1) && before.includes(2)).toBe(true);
        const source = renderMode.endsWith('Frame') ? 'stack' : 'volume';
        compareBackends(source + 'Base', before);
        // At DPR 2.625 the corner of voxel (3,3) is the center of pixel
        // (94,94). Every renderer must agree on who owns that boundary.
        const { width, height } = viewport.getCanvas();
        const x0 = Math.ceil((3 * width) / side - 0.5);
        const y0 = Math.ceil((3 * height) / side - 0.5);
        expect(before[y0 * width + x0]).toBe(1);
        expect(before[y0 * width + x0 - 1]).toBe(0);
        expect(before[(y0 - 1) * width + x0]).toBe(0);
        const history = utilities.HistoryMemo.DefaultHistoryMemo;
        history.clear();
        segmentation
          .get(mask.segmentationId)
          .display.forViewport(viewport)
          .setStyle({ smoothEdges: true }, 'Labelmap');
        const smooth = await draw('smooth');
        const xPixel = (x: number) => Math.floor(((x + 0.5) * width) / 384);
        const yPixel = (y: number) => Math.floor(((y + 0.5) * height) / 384);
        const at = (x: number, y: number) => smooth[y * width + x];
        const changed = smooth.reduce(
          (n, value, i) => n + Number(value !== before[i]),
          0
        );
        compareBackends(source + 'Fill', smooth);
        expect(changed).toBeGreaterThan(20);
        expect(changed).toBeLessThan(0.05 * smooth.length);
        expect(at(xPixel(42), yPixel(42))).toBe(1);
        for (let y = yPixel(90); y < yPixel(298); y++)
          expect(at(xPixel(342), y)).toBe(2);
        for (let y = yPixel(144); y < yPixel(234); y++)
          for (let x = xPixel(144); x < xPixel(234); x++)
            if (!at(x, y)) throw new Error('Gap between segments at ' + [x, y]);
        const local = segmentation
          .get(mask.segmentationId)
          .display.forViewport(viewport);
        for (const smoothEdges of [true, false]) {
          let prior = 0;
          for (const outlineWidth of [1, 2]) {
            const name = (smoothEdges ? 'smooth-' : 'straight-') + outlineWidth;
            local.setStyle(
              {
                renderOutline: true,
                smoothEdges,
                outlineWidth,
                outlineOpacity: 1,
                fillAlpha: 0,
              },
              'Labelmap'
            );
            const outline = await draw(name);
            compareBackends(source + name, outline);
            const ink = outline.reduce(
              (n, value) => n + Number(value !== 0),
              0
            );
            expect(ink).toBeGreaterThan(Math.max(80, prior));
            expect(ink).toBeLessThan(0.1 * outline.length);
            prior = ink;
          }
        }
        local.resetStyle(undefined, 'Labelmap');
        const restored = await draw('restored');
        expect(restored.every((value, i) => value === before[i])).toBe(true);
        expect(images.map((i) => Array.from(i.getPixelData()))).toEqual(saved);
        expect(history.canUndo).toBe(false);
      } finally {
        ctx.cleanup();
      }
    }
  );

// Opt in for timings. Compare the same image, fill and one-pixel outline
// on each path. Read back the last pixel to include the GPU in frame time.
if (import.meta.env.VITE_SMOOTH_BENCH === '1') {
  const large = import.meta.env.VITE_LARGE_LABELMAP_BENCH === '1';
  const size = large ? 512 : 128;
  const extent = large ? 768 : 512;
  const gl = document.createElement('canvas').getContext('webgl2');
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  console.log(
    'WEBGL_RENDERER',
    debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
  );
  gl?.getExtension('WEBGL_lose_context')?.loseContext();

  const stats = (values: number[]) => {
    values.sort((a, b) => a - b);
    return [0.5, 0.95].map((q) =>
      Number(values[Math.ceil(q * values.length) - 1].toFixed(1))
    );
  };
  for (const renderMode of ['vtkFrame', 'canvasFrame'] as const)
    for (const count of [1, 4]) {
      test(
        renderMode + ' timing with ' + count + ' pane(s)',
        async () => {
          const ctx = await setupTools({
            viewport: {
              renderMode,
              width: extent,
              height: extent,
              stack: { rows: size, columns: size, sliceCount: 5 },
            },
          });
          const { viewport, renderingEngine, displaySetId, imageIds } = ctx;
          const panes = [viewport],
            elements: HTMLDivElement[] = [];
          try {
            const { OrientationAxis, ViewportType, RenderBackends } = CoreEnums;
            for (let i = 1; i < count; i++) {
              const element = document.createElement('div');
              element.style.cssText = `width:${extent}px;height:${extent}px`;
              elements.push(element);
              document.body.appendChild(element);
              const viewportId = 'peer' + i;
              renderingEngine.enableElement({
                element,
                viewportId,
                type: ViewportType.PLANAR,
                defaultOptions: { orientation: OrientationAxis.ACQUISITION },
              });
              const peer =
                renderingEngine.getViewport<PlanarViewport>(viewportId);
              await peer.setDisplaySets({
                displaySetId,
                options: {
                  initialImageIdIndex: large ? i : 0,
                  renderBackend:
                    renderMode === 'vtkFrame'
                      ? RenderBackends.GPU
                      : RenderBackends.CPU,
                },
              });
              panes.push(peer);
            }
            const images =
              imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
            images.forEach((image, z) => {
              for (let y = 0; y < size; y++)
                for (let x = 0; x < size; x++) {
                  if (
                    Math.hypot(x - size / 2, y - size / 2) <
                    (size * 3) / 8 + z
                  )
                    image.voxelManager.setAtIndex(y * size + x, y > x ? 1 : 2);
                }
            });
            segmentation.addSegmentations([
              {
                ...mask,
                segments: {
                  1: { color: [255, 0, 0] },
                  2: { color: [0, 255, 0] },
                },
                representation: {
                  type: Enums.SegmentationRepresentations.Labelmap,
                  data: {
                    imageIds: images.map((i) => i.imageId),
                    referencedImageIds: imageIds,
                  },
                },
              },
            ]);
            for (const pane of panes)
              context
                .forViewport(pane)
                .configure({ activeSegmentationId: mask.segmentationId });
            await expect
              .poll(() =>
                panes.every((v) =>
                  v.getActors().some((a) => !!a.representationUID)
                )
              )
              .toBe(true);
            let z = 0;
            for (const smoothEdges of [false, true]) {
              for (const pane of panes)
                context.forViewport(pane).setDefaultStyle('Labelmap', {
                  smoothEdges,
                  renderOutline: true,
                  outlineWidth: 1,
                  fillAlpha: 0.5,
                });
              // Styles are applied during the next segmentation render.
              // Synchronous CPU draws can otherwise time the previous style.
              await new Promise(requestAnimationFrame);
              // Warm each peer with the same sequence of overlay mounts so
              // this also measures the applied style on synchronous canvases.
              for (const delta of [1, 0]) {
                await Promise.all(
                  panes.map((pane, index) =>
                    pane.setImageIdIndex(
                      (z + (large ? index : 0) + delta) % images.length
                    )
                  )
                );
                await new Promise(requestAnimationFrame);
                await Promise.all(
                  panes.map((pane) => renderAndWait(pane.element, pane))
                );
              }
              for (const action of ['redraw', 'paint', 'scroll']) {
                const latency: number[] = [],
                  work: number[] = [];
                for (let i = 0; i < 24; i++) {
                  const start = performance.now();
                  if (action === 'scroll') {
                    z = (z + 1) % images.length;
                    await Promise.all(
                      panes.map((pane, index) =>
                        pane.setImageIdIndex(
                          large ? (z + index) % images.length : z
                        )
                      )
                    );
                  } else if (action === 'paint') {
                    for (let j = 0; j < 64; j++)
                      images[z].voxelManager.setAtIndex(
                        (size / 2 - 4 + (j >> 3)) * size +
                          size / 2 -
                          4 +
                          (j % 8),
                        (i % 2) + 1
                      );
                    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
                      mask.segmentationId,
                      [z]
                    );
                  }
                  const scheduled = performance.now();
                  await Promise.all(
                    panes.map((pane) => renderAndWait(pane.element, pane))
                  );
                  for (const pane of panes) {
                    const canvas = pane.getCanvas();
                    canvas
                      .getContext('2d')
                      .getImageData(canvas.width - 1, canvas.height - 1, 1, 1);
                  }
                  if (i >= 4) {
                    work.push(scheduled - start);
                    latency.push(performance.now() - start);
                  }
                }
                // Outside the timed loop, include every RGBA byte of every
                // pane in a reproducible comparison with the reference build.
                // The CPU source slice refines at rest. Sample that same
                // final state even when two machines finish at different rates.
                if (renderMode === 'canvasFrame') {
                  await new Promise((resolve) => setTimeout(resolve, 200));
                  await Promise.all(
                    panes.map((pane) => renderAndWait(pane.element, pane))
                  );
                }
                const hashes = [];
                for (const [index, pane] of panes.entries()) {
                  const expectedImageId =
                    images[(z + (large ? index : 0)) % images.length].imageId;
                  expect(
                    pane
                      .getActors()
                      .some(
                        (actor) =>
                          actor.representationUID &&
                          actor.referencedId === expectedImageId
                      )
                  ).toBe(true);
                  const labels = capture(pane);
                  expect(labels.includes(1)).toBe(true);
                  expect(labels.includes(2)).toBe(true);
                  const canvas = pane.getCanvas();
                  const rgba = canvas
                    .getContext('2d')
                    .getImageData(0, 0, canvas.width, canvas.height);
                  const sha = await crypto.subtle.digest('SHA-256', rgba.data);
                  hashes.push(
                    Array.from(new Uint8Array(sha), (b) =>
                      b.toString(16).padStart(2, '0')
                    ).join('')
                  );
                }
                console.log(
                  'LABELMAP_DIGEST',
                  renderMode,
                  count,
                  smoothEdges,
                  action,
                  hashes.join(',')
                );
                console.log(
                  'LABELMAP_FRAME',
                  renderMode,
                  count,
                  smoothEdges,
                  action,
                  JSON.stringify({
                    operation: stats(work),
                    rendered: stats(latency),
                  })
                );
              }
            }
          } finally {
            ctx.cleanup();
            elements.forEach((element) => element.remove());
          }
        },
        120000
      );
    }
}
