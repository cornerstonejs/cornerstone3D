import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  cornerstoneStreamingDynamicImageVolumeLoader,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as initCore,
  RenderingEngine,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type StreamingDynamicImageVolume,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  destroy as destroyTools,
  init as initTools,
  LengthTool,
  ToolGroupManager,
  utilities as toolsUtilities,
} from '@cornerstonejs/tools';
import { greyAt } from './harness/heldImageStack';
import { addPart10File, initPart10, PART10_SIZE } from './harness/part10Series';
import { renderAndWait } from './harness/createPlanarViewport';
import { mouseDrag } from './harness/tools';

// 4D series in real Part 10 files: a stack whose headers come one by one as the
// files load, and an NM object whose time slots miss slices.

const { OrientationAxis, ViewportType } = Enums;
const { dynamicVolume } = toolsUtilities;
const { SUM, AVERAGE } = Enums.GenerateImageType;
const SIZE = 256;
const SPACING = 4;
const TOOL_GROUP_ID = 'part10-tools';
const VOLUME_ID = 'part10Phases:nm';
const voiRange = { lower: 0, upper: 255 };

let forgetFiles: () => void;
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  initCore();
  initTools();
  forgetFiles = initPart10();
  addTool(LengthTool);
  const toolGroup = ToolGroupManager.createToolGroup(TOOL_GROUP_ID);
  toolGroup.addTool(LengthTool.toolName);
  toolGroup.setToolActive(LengthTool.toolName, {
    bindings: [{ mouseButton: 1 }],
  });
  volumeLoader.registerVolumeLoader(
    'part10Phases',
    cornerstoneStreamingDynamicImageVolumeLoader
  );
});

afterEach(() => {
  ToolGroupManager.destroyToolGroup(TOOL_GROUP_ID);
  annotation.state.removeAllAnnotations();
  engine?.destroy();
  engine = undefined;
  destroyTools();
  cache.purgeCache();
  forgetFiles();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
});

function createPane(viewportId: string) {
  engine ??= new RenderingEngine('part10-engine');

  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });
  ToolGroupManager.getToolGroup(TOOL_GROUP_ID).addViewport(
    viewportId,
    engine.id
  );

  return engine.getViewport<PlanarViewport>(viewportId);
}

const load = (imageIds: string[]) =>
  Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));
const linesOf = (pane: PlanarViewport) =>
  pane.element.querySelectorAll('svg line').length;
const drawLength = (pane: PlanarViewport) =>
  mouseDrag(pane.element, [90, 100], [160, 100]);

const BACKENDS = [
  ['a GPU slice', { renderBackend: 'gpu' }],
  ['a GPU texture', { renderBackend: 'gpu', textureMode: '3d' }],
  ['the CPU', { renderBackend: 'cpu' }],
] as const;

describe.each(BACKENDS)('on %s', (_name, backend) => {
  describe('a stack of 3 phases of 4 slices', () => {
    const PHASES = 3;
    const SLICES = 4;
    let imageIds: string[];

    async function open() {
      imageIds = Array.from({ length: PHASES * SLICES }, (_, i) =>
        addPart10File(
          {
            TemporalPositionIdentifier: Math.floor(i / SLICES) + 1,
            ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
            ImagePositionPatient: [0, 0, (i % SLICES) * SPACING],
            InstanceNumber: i + 1,
          },
          [20 * (i + 1)]
        )
      );
      displaySetRegistry.add('cine', { imageIds });

      const pane = createPane('stack');

      await pane.setDisplaySets({
        displaySetId: 'cine',
        options: { ...backend, initialImageIdIndex: 1 },
      });
      return pane;
    }

    const phaseOf = (pane: PlanarViewport, index: number) =>
      utilities.getImageDimensionGroup(pane.getImageIds(), imageIds[index]);

    /** Those of these images that show a measurement. */
    async function imagesWithLength(pane: PlanarViewport, indices: number[]) {
      const shown: number[] = [];

      for (const index of indices) {
        await pane.setImageIdIndex(index);
        await expect.poll(() => pane.getCurrentImageId()).toBe(imageIds[index]);
        await renderAndWait(pane.element, pane);
        // The annotations of a picture are drawn in the frame after it.
        for (let frame = 0; frame < 2; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        if (linesOf(pane)) {
          shown.push(index);
        }
      }

      return shown;
    }

    test.each(['before', 'after'])(
      'shows a length that was drawn %s the headers came on its own phase only',
      async (when) => {
        const pane = await open();
        const { areDimensionGroupsKnown } = utilities;

        // The mount and its first renders ask for the phase with one header.
        expect(phaseOf(pane, 1)).toBeUndefined();
        expect(areDimensionGroupsKnown(pane.getImageIds())).toBe(false);
        expect(pane.getViewReference().dimensionGroupNumber).toBeUndefined();

        if (when === 'before') {
          drawLength(pane);
          // A user can stay for long on images whose headers do not tell yet.
          expect(await imagesWithLength(pane, [5, 2, 9, 1])).toEqual([1]);
        }
        await load(imageIds.slice(0, -1));
        expect(phaseOf(pane, 1)).toBeUndefined();
        await load(imageIds);
        if (when === 'after') {
          drawLength(pane);
        }
        expect(annotation.state.getAllAnnotations()).toHaveLength(1);

        expect(areDimensionGroupsKnown(pane.getImageIds())).toBe(true);
        expect([1, 5, 9].map((index) => phaseOf(pane, index))).toEqual([
          1, 2, 3,
        ]);
        expect(await imagesWithLength(pane, [...imageIds.keys()])).toEqual([1]);
        await pane.setImageIdIndex(9);
        expect(pane.getViewReference().dimensionGroupNumber).toBe(3);
      }
    );
  });

  test('images without a position are known not to have phases once they loaded', async () => {
    const imageIds = Array.from({ length: 3 }, (_, i) =>
      addPart10File({ Modality: 'US', InstanceNumber: i + 1 }, [80 * (i + 1)])
    );
    displaySetRegistry.add('cine', { imageIds });
    const pane = createPane('stack');
    await pane.setDisplaySets({
      displaySetId: 'cine',
      options: backend,
    });
    expect(utilities.areDimensionGroupsKnown(pane.getImageIds())).toBe(false);

    await load(imageIds);
    expect(utilities.areDimensionGroupsKnown(pane.getImageIds())).toBe(true);
    expect(
      utilities.getImageDimensionGroup(pane.getImageIds(), imageIds[1])
    ).toBeUndefined();
  });

  describe('an NM object whose second time slot misses slices 2 and 3 of 4', () => {
    const slots = [1, 1, 1, 1, 2, 2, 3, 3, 3, 3];
    const slices = [1, 2, 3, 4, 1, 4, 1, 2, 3, 4];
    const grey = (phase: number, slice: number) => 60 * phase + 10 * slice;
    let base: string;

    const frameId = (frame: number) => `${base}?frame=${frame}`;
    const getVolume = () =>
      cache.getVolume(VOLUME_ID) as unknown as StreamingDynamicImageVolume;

    async function open(orientation = OrientationAxis.AXIAL) {
      base = addPart10File(
        {
          SOPClassUID: '1.2.840.10008.5.1.4.1.1.20',
          Modality: 'NM',
          ImageType: ['ORIGINAL', 'PRIMARY', 'RECON GATED TOMO', 'EMISSION'],
          SpacingBetweenSlices: SPACING,
          NumberOfSlices: 4,
          NumberOfTimeSlots: 3,
          TimeSlotVector: slots,
          SliceVector: slices,
          DetectorInformationSequence: [
            {
              ImagePositionPatient: [0, 0, 100],
              ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
            },
          ],
        },
        slots.map((slot, i) => grey(slot, slices[i]))
      );
      // The time slots are in the header of the one file.
      await load([frameId(1)]);
      displaySetRegistry.add('nm', {
        imageIds: slots.map((_, i) => frameId(i + 1)),
        volumeId: VOLUME_ID,
      });

      const panes: Record<string, PlanarViewport> = {};

      for (const phase of [1, 2, 3]) {
        const pane = createPane(`phase${phase}`);

        await pane.setDisplaySets({
          displaySetId: 'nm',
          options: { ...backend, orientation },
        });
        pane.setDisplaySetAppearance('nm', { voiRange });
        pane.setViewState({ dimensionGroupNumber: phase });
        panes[phase] = pane;
      }

      return panes;
    }

    const goTo = (pane: PlanarViewport, slice: number) =>
      pane.setViewState({
        slice: {
          kind: 'volumePoint',
          sliceWorldPoint: [16, 16, 100 + (slice - 1) * SPACING],
        },
      });
    const shows = (pane: PlanarViewport, wanted: number, y = 0.45) =>
      expect
        .poll(() => {
          const shown = greyAt(pane, 0.45, y);

          return Math.abs(shown - wanted) <= 2 ? wanted : shown;
        })
        .toBe(wanted);

    test('shows every image on its slice of its phase, and names it', async () => {
      const panes = await open();
      const volume = getVolume();
      expect(volume.dimensions).toEqual([PART10_SIZE, PART10_SIZE, 4]);
      expect(volume.origin).toEqual([0, 0, 100]);

      for (const phase of [1, 2, 3]) {
        for (const slice of [1, 2, 3, 4]) {
          const frame = slots.findIndex(
            (slot, i) => slot === phase && slices[i] === slice
          );
          goTo(panes[phase], slice);
          await shows(panes[phase], frame < 0 ? 0 : grey(phase, slice));
          expect(panes[phase].getCurrentImageId()).toBe(
            frame < 0 ? undefined : frameId(frame + 1)
          );
        }
      }
      await expect.poll(() => volume.loadStatus.loaded).toBe(true);
      expect([1, 2, 3].map((n) => volume.isDimensionGroupLoaded(n))).toEqual([
        true,
        true,
        true,
      ]);
    });

    test('leaves the missing slice empty in a pane that plays the phases', async () => {
      const panes = await open(OrientationAxis.SAGITTAL);
      const pane = panes[1];
      pane.setViewState({ dimensionGroupNumber: undefined });
      const rowOf = (slice: number) =>
        pane.worldToCanvas([16, 14, 100 + (slice - 1) * SPACING])[1] / SIZE;

      for (const phase of [1, 2, 3, 2, 1]) {
        getVolume().dimensionGroupNumber = phase;
        for (const slice of [1, 2, 3, 4]) {
          const isMissing = phase === 2 && (slice === 2 || slice === 3);
          await shows(pane, isMissing ? 0 : grey(phase, slice), rowOf(slice));
        }
      }
    });

    test('shows over a CT what the phase has, in every plane', async () => {
      const CT_GREY = 30;
      const ct = [1, 2, 3, 4].map((slice) =>
        addPart10File(
          {
            ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
            ImagePositionPatient: [0, 0, 100 + (slice - 1) * SPACING],
            InstanceNumber: slice,
          },
          [CT_GREY]
        )
      );
      await load(ct);
      displaySetRegistry.add('ct', { imageIds: ct });
      await open();
      const fuse = async (name: string, orientation: string) => {
        const pane = createPane(name);

        await pane.setDisplaySets(
          { displaySetId: 'ct', options: { ...backend, orientation } },
          { displaySetId: 'nm', options: { ...backend, role: 'overlay' } }
        );
        pane.setDisplaySetAppearance('ct', { voiRange });
        pane.setDisplaySetAppearance('nm', { voiRange, opacity: 1 });
        pane.setViewState({ dimensionGroupNumber: 2 });
        return pane;
      };
      const axial = await fuse('axial', OrientationAxis.AXIAL);
      const sagittal = await fuse('sagittal', OrientationAxis.SAGITTAL);
      await expect.poll(() => getVolume().loadStatus.loaded).toBe(true);

      for (const slice of [1, 2, 3, 4]) {
        const has = slice === 1 || slice === 4;
        const [, y] = sagittal.worldToCanvas([
          16,
          14,
          100 + (slice - 1) * SPACING,
        ]);

        goTo(axial, slice);
        await shows(axial, has ? grey(2, slice) : CT_GREY);
        await shows(sagittal, has ? grey(2, slice) : 0, y / SIZE);
      }
    });

    test('shows a length of one phase on that phase only', async () => {
      const panes = await open();
      Object.values(panes).forEach((pane) => goTo(pane, 4));
      await shows(panes[2], grey(2, 4));
      drawLength(panes[2]);

      await expect.poll(() => linesOf(panes[2])).toBeGreaterThan(0);
      const [length] = annotation.state.getAllAnnotations();
      expect(length.metadata).toMatchObject({
        dimensionGroupNumber: 2,
        referencedImageId: frameId(6),
      });
      expect([1, 3].map((phase) => linesOf(panes[phase]))).toEqual([0, 0]);

      panes[1].setViewState({ dimensionGroupNumber: 2 });
      await expect.poll(() => linesOf(panes[1])).toBeGreaterThan(0);
      const { referencedImageId, FrameOfReferenceUID, dimensionGroupNumber } =
        length.metadata;
      const image = { referencedImageId, FrameOfReferenceUID };
      const firstImage = { ...image, referencedImageId: frameId(5) };

      expect(panes[1].isReferenceViewable(image)).toBe(true);
      expect(panes[1].isReferenceViewable(firstImage)).toBe(false);
      for (const slice of [1, 2, 3]) {
        goTo(panes[1], slice);
        await expect.poll(() => linesOf(panes[1])).toBe(0);
        expect(panes[1].isReferenceViewable(length.metadata)).toBe(false);
        expect(panes[1].isReferenceViewable(image)).toBe(false);
        expect(panes[1].isReferenceViewable(firstImage)).toBe(slice === 1);
      }

      // A jump goes to the image in its phase, not to its place in the list.
      panes[1].setViewState({ dimensionGroupNumber: 1 });
      expect(
        panes[1].isReferenceViewable(length.metadata, { withNavigation: true })
      ).toBe(true);
      panes[1].setViewReference({ ...image, dimensionGroupNumber });
      await shows(panes[1], grey(2, 4));
      expect(panes[1].isReferenceViewable(length.metadata)).toBe(true);
      await expect.poll(() => linesOf(panes[1])).toBeGreaterThan(0);
    });

    test('adds up only the phases that have every slice', async () => {
      await open();
      const volume = getVolume();
      await expect.poll(() => volume.loadStatus.loaded).toBe(true);
      const { generateImageFromTimeData, getDataInTime } = dynamicVolume;
      const bySlice = (data: Float32Array) =>
        [0, 1, 2, 3].map((k) => data[k * PART10_SIZE * PART10_SIZE]);

      expect(() => generateImageFromTimeData(volume, SUM, {})).toThrow(
        /Dimension group 2 has no image of slice 1, 2/
      );
      const options = { dimensionGroupNumbers: [1, 3] };
      expect(bySlice(generateImageFromTimeData(volume, SUM, options))).toEqual([
        260, 280, 300, 320,
      ]);
      expect(
        bySlice(generateImageFromTimeData(volume, AVERAGE, options))
      ).toEqual([130, 140, 150, 160]);
      expect(getDataInTime(volume, { worldCoordinate: [16, 16, 112] })).toEqual(
        [100, 160, 220]
      );
      expect(() =>
        getDataInTime(volume, { worldCoordinate: [16, 16, 104] })
      ).toThrow(/no image of slice 1/);
    });
  });
});
