import { expect, test } from 'vitest';
import { imageLoader, utilities } from '@cornerstonejs/core';
import { context, Enums, segmentation } from '@cornerstonejs/tools';
import { setupTools, renderAndWait } from './harness';

// The default case is a small correctness test. Set VITE_PREVIEW_BENCH=1
// for 512 x 512 x 60. Report timings instead of using machine-specific limits.
const large = import.meta.env.VITE_PREVIEW_BENCH === '1';
// A separate run verifies every rendered and stored voxel after each step.
// Keep those reads and allocations out of the measured run.
const verify = !large || import.meta.env.VITE_VERIFY_PREVIEW === '1';
const cases: [string, number, number][] = large
  ? [
      ['stroke', 48, 1],
      ['contiguous', 157286, 1],
      ['contiguous', 1572864, 1],
      ['scattered', 1572864, 9],
      ['contiguous', 6291456, 1],
    ]
  : [['stroke', 48, 1]];
const heap = () =>
  Math.round(
    ((
      performance as Performance & {
        memory?: { usedJSHeapSize: number };
      }
    ).memory?.usedJSHeapSize ?? 0) / 1048576
  );
const next = () => new Promise(requestAnimationFrame);

for (const [shape, size, step] of cases) {
  test(
    `preview and replay a ${shape} with ${size} changed voxels`,
    async () => {
      const side = large ? 512 : 64;
      const ctx = await setupTools({
        viewport: {
          stack: { rows: side, columns: side, sliceCount: large ? 60 : 5 },
        },
      });
      const { imageIds, viewport, element } = ctx;
      const history = utilities.HistoryMemo.DefaultHistoryMemo;
      const target = { segmentationId: 'mask', segmentIndex: 1 };
      const times: Record<string, number> = {};
      let longest = 0;
      const observer = new PerformanceObserver((list) => {
        for (const item of list.getEntries())
          longest = Math.max(longest, item.duration);
      });
      try {
        const images =
          imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
        segmentation.addSegmentations([
          {
            segmentationId: 'mask',
            segments: { 1: {} },
            representation: {
              type: Enums.SegmentationRepresentations.Labelmap,
              data: {
                imageIds: images.map((m) => m.imageId),
                referencedImageIds: imageIds,
              },
            },
          },
        ]);
        context
          .forViewport(viewport)
          .configure({ activeSegmentationId: target.segmentationId });
        const ink = () => {
          const actor = viewport
            .getActors()
            .find((item) => item.representationUID)?.actor;
          const input = actor?.getMapper().getInputData();
          return (input?.getPointData?.().getScalars().getData() ??
            input?.getScalarData?.())?.[0];
        };
        await expect.poll(ink).toBe(0);
        // For a mask edited in an open viewer, finish the initial GPU
        // frame first. Record that cost separately. The default measures
        // editing as soon as the actor is available, as before.
        if (large && import.meta.env.VITE_PREVIEW_PRIME === '1') {
          const start = performance.now();
          await renderAndWait(element, viewport);
          const canvas = viewport.getCanvas();
          canvas.getContext('2d').getImageData(0, 0, 1, 1);
          times.initialFrame = Math.round(performance.now() - start);
        }
        const first = images[0].voxelManager;
        history.clear();
        if (large) {
          (globalThis as { gc?: () => void }).gc?.();
          await next();
          observer.observe({ entryTypes: ['longtask'] });
        }
        const startHeap = heap();
        let high = startHeap;
        async function measure(
          key: string,
          fn: () => boolean | Promise<boolean>,
          paint: number
        ) {
          await next();
          let frames = 0;
          let frameId: number;
          function tick() {
            frames++;
            high = Math.max(high, heap());
            frameId = requestAnimationFrame(tick);
          }
          if (large) frameId = requestAnimationFrame(tick);
          const start = performance.now();
          const ok = await fn();
          if (large) {
            cancelAnimationFrame(frameId);
            if (key === 'show') times.framesWhilePreparing = frames;
          }
          times[key] = Math.round(performance.now() - start);
          expect(ok).toBe(true);
          high = Math.max(high, heap());
          await renderAndWait(element, viewport);
          times[key + 'Frame'] = Math.round(performance.now() - start);
          if (ink() !== paint) {
            const stop = performance.now() + 3000;
            while (ink() !== paint && performance.now() < stop) await next();
            expect(ink()).toBe(paint);
          }
          times[key + 'Rendered'] = Math.round(performance.now() - start);
          if (large && key === 'show') {
            await next();
            times.longestShowTask = longest;
          }
          high = Math.max(high, heap());
          if (verify) {
            const stored = key === 'accept' || key === 'redo';
            let index = 0;
            for (const { voxelManager } of images) {
              const data = voxelManager.getScalarData();
              const overlay =
                utilities.VoxelManager.forRender(voxelManager).getScalarData();
              expect(data.length).toBe(side * side);
              expect(overlay.length).toBe(data.length);
              for (let j = 0; j < data.length; j++, index++) {
                const changed = index < size * step && index % step === 0;
                if (
                  data[j] !== (stored && changed ? 1 : 0) ||
                  overlay[j] !== (paint && changed ? 1 : 0)
                ) {
                  throw new Error(
                    `${key} mismatch at voxel ${index}: stored ${data[j]}, rendered ${overlay[j]}`
                  );
                }
              }
            }
          }
        }
        await measure(
          'show',
          () =>
            segmentation.modifySegment(
              segmentation
                .get(target.segmentationId)
                .segment(target.segmentIndex),
              'set',
              ({ mask }) => {
                if (step === 1) mask.fill(1, 0, size);
                else for (let n = 0; n < size; n++) mask[n * step] = 1;
                if (large) return mask;
                // Simulate a worker taking ownership of the input. Preview
                // preparation must still have its own copy of the original.
                const transferred = structuredClone(mask, {
                  transfer: [mask.buffer],
                });
                expect(mask.byteLength).toBe(0);
                return transferred;
              },
              { viewport, preview: true }
            ),
          1
        );
        expect(first.getAtIndex(0)).toBe(0);
        await measure(
          'accept',
          () => segmentation.getPreview(viewport).accept(),
          1
        );
        expect(first.getAtIndex(0)).toBe(1);
        await measure('undo', () => history.undo(), 1);
        expect(first.getAtIndex(0)).toBe(0);
        await measure('redo', () => history.redo(), 1);
        expect(first.getAtIndex(0)).toBe(1);
        await measure('reopen', () => history.undo(), 1);
        await measure(
          'reject',
          () => segmentation.getPreview(viewport).reject(),
          0
        );
        expect(first.getAtIndex(0)).toBe(0);
        expect(history.canRedo).toBe(false);
        await measure('undoReject', () => history.undo(), 1);
        await measure('redoReject', () => history.redo(), 0);
        expect(first.getAtIndex(0)).toBe(0);
        expect(segmentation.getPreview(viewport)).toBeUndefined();
        if (large) {
          const gc = (globalThis as { gc?: () => void }).gc;
          for (let n = 0; n < 4; n++) {
            expect(history.undo()).toBe(true);
            expect(segmentation.getPreview(viewport).reject()).toBe(true);
          }
          await next();
          gc?.();
          times.afterRepeatedRejectMiB = heap();
          history.clear();
          await next();
          gc?.();
          times.afterClearMiB = heap();
        }
        await next();
        if (large)
          console.warn(
            verify ? 'preview-verified' : 'preview-cost',
            JSON.stringify({ shape, size, ...times, longest, startHeap, high })
          );
      } finally {
        observer.disconnect();
        history.clear();
        ctx.cleanup();
      }
    },
    large ? 120000 : 10000
  );
}

// The job includes creation of a transferable mask and the final stale-data
// check. Returning no output isolates them from preview publication.
for (const count of large ? [1, 2, 4] : [2]) {
  test(
    `check raw inputs of a background job with ${count} layers`,
    async () => {
      const side = large ? 512 : 64;
      const ctx = await setupTools({
        viewport: {
          stack: { rows: side, columns: side, sliceCount: large ? 60 : 5 },
        },
      });
      const { imageIds, viewport } = ctx;
      try {
        const layers = Array.from({ length: count }, (_, index) => {
          const images =
            imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
          return {
            labelmapId: 'layer-' + index,
            storageKind: 'stack' as const,
            imageIds: images.map((image) => image.imageId),
            referencedImageIds: imageIds,
            labelToSegmentIndex: { 1: index + 1 },
          };
        });
        const target = { segmentationId: 'mask', segmentIndex: 1 };
        segmentation.addSegmentations([
          {
            segmentationId: target.segmentationId,
            segments: Object.fromEntries(
              layers.map((_, index) => [index + 1, {}])
            ),
            representation: {
              type: Enums.SegmentationRepresentations.Labelmap,
              data: {
                imageIds: layers[0].imageIds,
                labelmaps: Object.fromEntries(
                  layers.map((layer) => [layer.labelmapId, layer])
                ),
                segmentBindings: Object.fromEntries(
                  layers.map(({ labelmapId }, index) => [
                    index + 1,
                    { labelmapId, labelValue: 1 },
                  ])
                ),
                primaryLabelmapId: 'layer-0',
              },
            },
          },
        ]);
        context
          .forViewport(viewport)
          .configure({ activeSegmentationId: target.segmentationId });
        const before: number[] = [],
          after: number[] = [];
        for (let run = 0; run < (large ? 9 : 1); run++) {
          await next();
          const start = performance.now();
          let middle: number;
          const ok = await segmentation.modifySegment(
            segmentation
              .get(target.segmentationId)
              .segment(target.segmentIndex),
            'set',
            ({ mask }) => {
              middle = performance.now();
              expect(mask.length).toBe(side * side * imageIds.length);
              return undefined;
            },
            { viewport, preview: true }
          );
          const end = performance.now();
          expect(middle).toBeDefined();
          expect(ok).toBe(false);
          if (run >= 2) {
            before.push(middle - start);
            after.push(end - middle);
          }
        }
        if (large) {
          const median = (list: number[]) =>
            +list.sort((a, b) => a - b)[3].toFixed(1);
          console.warn(
            'labelmap-job',
            JSON.stringify({
              count,
              before: median(before),
              after: median(after),
            })
          );
        }
        expect(segmentation.getPreview(viewport)).toBeUndefined();
      } finally {
        ctx.cleanup();
      }
    },
    large ? 120000 : 10000
  );
}
