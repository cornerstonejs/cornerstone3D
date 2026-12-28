import { afterEach, expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums as Core,
  volumeLoader,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { segmentation, Enums, context } from '@cornerstonejs/tools';
import { setupTools, type ToolsContext, renderAndWait } from './harness';
let ctx: ToolsContext;
afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});
for (const [renderBackend, textureMode, fusion = false] of [
  ['gpu', '3d'],
  ['gpu', 'auto'],
  ['gpu', '2d'],
  ['cpu', 'auto'],
  ['gpu', 'auto', true],
  ['cpu', 'auto', true],
] as const) {
  test(
    'projects mask and source over the same interval through depth changes on ' +
      renderBackend +
      ' ' +
      textureMode +
      (fusion ? ' fusion' : ''),
    async () => {
      ctx = await setupTools({
        tools: [],
        viewport: {
          skipDisplaySets: true,
          width: 256,
          height: 256,
          orientation: Core.OrientationAxis.AXIAL,
        },
      });
      const v = ctx.viewport;
      const make = (volumeId: string) =>
        volumeLoader.createLocalVolume(volumeId, {
          scalarData: new Uint8Array(64 * 64 * 25),
          dimensions: [64, 64, 25],
          spacing: [1, 1, 1],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          metadata: {
            Modality: 'CT',
            FrameOfReferenceUID: 'same',
            PhotometricInterpretation: 'MONOCHROME2',
            SamplesPerPixel: 1,
            BitsAllocated: 8,
            BitsStored: 8,
            HighBit: 7,
            ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
            PixelSpacing: [1, 1],
            Columns: 64,
            Rows: 64,
            VOILUTFunction: 'LINEAR',
            PixelRepresentation: 0,
            voiLut: [{ windowCenter: 128, windowWidth: 256 }],
          },
        });
      const source = make('local:slab-source');
      const mask = make('local:slab-overlay');
      const displaySetId = 'scan';
      const segmentationId = 'seg';
      const referenceId = fusion ? 'pet' : displaySetId;
      if (fusion)
        displaySetRegistry.add(referenceId, {
          volumeId: make('local:pet').volumeId,
        });
      displaySetRegistry.add(displaySetId, { volumeId: source.volumeId });
      await v.setDisplaySets({
        displaySetId,
        options: {
          renderBackend,
          textureMode,
          initialImageIdIndex: 12,
          orientation: Core.OrientationAxis.AXIAL,
        },
      });
      if (fusion)
        await v.addDisplaySet(referenceId, {
          role: 'overlay',
          renderBackend,
          textureMode,
        });
      const marks: Types.Point3[] = [
        [16, 32, 12],
        [32, 32, 14],
        [48, 32, 19],
      ];
      for (const [x, y, z] of marks) {
        for (let i = -3; i <= 3; i++)
          for (let j = -3; j <= 3; j++)
            mask.voxelManager.setAtIJK(x + i, y + j, z, 1);
      }
      segmentation.addSegmentations([
        {
          segmentationId,
          source: fusion ? { displaySetId: referenceId } : undefined,
          segments: { 1: { color: [0, 255, 0] } },
          representation: {
            type: Enums.SegmentationRepresentations.Labelmap,
            data: { volumeId: mask.volumeId },
          },
        },
      ]);
      const view = context.forViewport(v);
      view.configure({ activeSegmentationId: segmentationId });
      segmentation
        .get(segmentationId)
        .display.setStyle({ renderFill: true, fillAlpha: 1 }, 'Labelmap');
      if (textureMode === '3d') {
        segmentation.get(segmentationId).display.setStyle(
          {
            renderOutline: false,
            smoothEdges: true,
          },
          'Labelmap'
        );
      }
      const read = () => {
        const canvas = v.getCanvas();
        const c = canvas.getContext('2d');
        return marks.map((world) => {
          const [x, y] = v.worldToCanvas(world);
          const [r, g, b] = c.getImageData(
            Math.round((x * canvas.width) / ctx.element.clientWidth),
            Math.round((y * canvas.height) / ctx.element.clientHeight),
            1,
            1
          ).data;
          return g > Math.max(r, b) + 32;
        });
      };
      const previewAt: Types.Point3 = [45, 16, 12];
      const history = utilities.HistoryMemo.DefaultHistoryMemo;
      history.clear();
      const draft = () => segmentation.getPreview(v);
      const rendered = () => {
        const [x, y] = v.worldToCanvas(previewAt);
        const canvas = v.getCanvas();
        const [r, g, b] = canvas
          .getContext('2d')
          .getImageData(
            Math.round((x * canvas.width) / ctx.element.clientWidth),
            Math.round((y * canvas.height) / ctx.element.clientHeight),
            1,
            1
          ).data;
        return Math.max(r, g, b) - Math.min(r, g, b) > 30;
      };
      await renderAndWait(ctx.element, v);
      expect(rendered()).toBe(false);
      expect(
        await segmentation.modifySegment(
          segmentation.get(segmentationId).segment(1),
          'set',
          ({ mask: data }) => {
            const [x, y, z] = previewAt;
            for (let j = -2; j <= 2; j++) {
              const start = (z * 64 + y + j) * 64 + x - 2;
              data.fill(1, start, start + 5);
            }
            return data;
          },
          { viewport: v, preview: true }
        )
      ).toBe(true);
      const pending = draft();
      expect(pending).toBeDefined();
      for (const slabThickness of [0, 4, 20, 4, 0, 20, 0]) {
        v.setDisplaySetAppearance(referenceId, {
          slabThickness,
          blendMode: Core.BlendModes.MAXIMUM_INTENSITY_BLEND,
        });
        await renderAndWait(ctx.element, v);
        await expect
          .poll(read, { timeout: 3000, message: 'depth ' + slabThickness })
          .toEqual([true, slabThickness >= 4, slabThickness >= 14]);
        const overlay = () =>
          v
            .getRenderPlan()
            .find(
              (item) =>
                item.role === 'overlay' && item.displaySetId !== referenceId
            );
        // The mask has its depth at once, and then moves to its slice path.
        if (renderBackend === 'gpu' && slabThickness === 0)
          await expect.poll(() => overlay()?.reslice).not.toBe('texture3d');
        if (textureMode === '3d' && slabThickness === 20) {
          expect(overlay()).toMatchObject({
            draw: 'webgl',
            reslice: 'texture3d',
          });
          const overlayActor = v
            .getActors()
            .find((item) => item.representationUID);
          expect(utilities.actorIsA(overlayActor, 'vtkImageSlice')).toBe(true);
          const actor = overlayActor.actor as Types.ImageActor;
          expect(actor.getMapper().isA('vtkImageResliceMapper')).toBe(true);
          expect(actor.getProperty().getUseLabelOutline()).toBe(false);
        }
        if (fusion)
          expect(
            v.getRenderPlan().find((item) => item.displaySetId === displaySetId)
              ?.slab
          ).toBe(0);
        expect(mask.voxelManager.getAtIJK(48, 32, 19)).toBe(1);
        expect(draft()).toBeDefined();
        await expect.poll(rendered).toBe(true);
        expect(mask.voxelManager.getAtIJK(...previewAt)).toBe(0);
      }
      for (const [step, stored, reopened] of [
        [() => pending.accept(), 1, false],
        [() => history.undo(), 0, true],
        [() => history.redo(), 1, false],
        [() => history.undo(), 0, true],
        [() => draft().reject(), 0, false],
        [() => history.undo(), 0, true],
        [() => history.redo(), 0, false],
      ] as const) {
        expect(await step()).toBe(true);
        await renderAndWait(ctx.element, v);
        expect(!!draft()).toBe(reopened);
        expect(mask.voxelManager.getAtIJK(...previewAt)).toBe(stored);
        await expect.poll(rendered).toBe(!!stored || reopened);
      }
    },
    24000
  );
}
