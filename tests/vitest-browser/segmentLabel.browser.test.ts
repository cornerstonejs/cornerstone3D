import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
  PlanarFreehandContourSegmentationTool,
  SegmentLabelTool,
  StackScrollTool,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  mouseMove,
  mouseWheel,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness';

// The label of a segment stands in the pane of the pointer only, and only
// while that segment is under the pointer.

const { OrientationAxis, ViewportType } = Enums;
const SIZE = 128;
const HOVER_TIMEOUT = 20;
const LIVER: Types.Point3 = [10, 10, 12];
const KIDNEY_IMAGE = 20;
const BACKGROUND: Types.Point3 = [28, 28, 12];
const AXES = [
  OrientationAxis.AXIAL,
  OrientationAxis.SAGITTAL,
  OrientationAxis.CORONAL,
];

let stack: HeldImageStack;
let engine: RenderingEngine;
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  coreInit();
  init();
  stack = registerHeldImageStack({ sliceCount: 32, value: () => 80 });
  displaySetRegistry.add('held', { imageIds: stack.imageIds });
  engine = new RenderingEngine('engine');
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  annotation.state.removeAllAnnotations();
  ToolGroupManager.destroy();
  engine.destroy();
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Lets the pointer rest, and the pane draw its annotations. */
const rest = () => wait(HOVER_TIMEOUT + 80);

/** A mask with the liver left of the kidney, in the images 8 to 15. */
function addLabelmap() {
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(stack.imageIds);

  masks.slice(8, 16).forEach(({ voxelManager }) => {
    for (let y = 4; y < 18; y++) {
      for (let x = 4; x < 24; x++) {
        voxelManager.setAtIJK(x, y, 0, x < 16 ? 1 : 2);
      }
    }
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'organs',
      segments: { 1: { label: 'Liver' }, 2: { label: 'Kidney' } },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds: stack.imageIds,
        },
      },
    },
  ] as never);
}

/** The outlines of the liver in one image, and of the kidney in another. */
function addContours({ element }: PlanarViewport) {
  const Tool = PlanarFreehandContourSegmentationTool;
  const annotationUIDsMap = new Map<number, Set<string>>();

  segmentation.addSegmentations([
    {
      segmentationId: 'organs',
      segments: { 1: { label: 'Liver' }, 2: { label: 'Kidney' } },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Contour,
        data: { annotationUIDsMap },
      },
    },
  ] as never);
  [LIVER[2], KIDNEY_IMAGE].forEach((slice, index) => {
    const polyline = [
      [4, 4],
      [16, 4],
      [16, 18],
      [4, 18],
    ].map(([x, y]) => [x, y, slice] as Types.Point3);
    const uid = annotation.state.addAnnotation(
      {
        highlighted: false,
        invalidated: true,
        isLocked: false,
        isVisible: true,
        metadata: {
          toolName: Tool.toolName,
          FrameOfReferenceUID: 'held-frame',
          referencedImageId: stack.imageIds[slice],
          viewPlaneNormal: [0, 0, -1],
          viewUp: [0, -1, 0],
        },
        data: {
          contour: { polyline, closed: true },
          handles: { points: [], activeHandleIndex: null },
          segmentation: { segmentationId: 'organs', segmentIndex: index + 1 },
        },
      } as never,
      element
    );

    annotationUIDsMap.set(index + 1, new Set([uid]));
  });
}

/** The label that a pane shows. */
function labelOf({ element }: PlanarViewport): string | null {
  return (
    element.querySelector(
      '[data-annotation-uid="segmentSelectLabelAnnotation"]'
    )?.textContent ?? null
  );
}

function pointTo(viewport: PlanarViewport, world: Types.Point3) {
  mouseMove(viewport.element, viewport.worldToCanvas(world));
}

function leave(viewport: PlanarViewport) {
  viewport.element.dispatchEvent(new MouseEvent('mouseleave'));
}

/** Counts the draws of the annotations of a pane from now on. */
function countDraws(viewport: PlanarViewport) {
  const tool = ToolGroupManager.getToolGroup('group-0').getToolInstance(
    SegmentLabelTool.toolName
  );
  const draw = tool.renderAnnotation;
  const count = { draws: 0 };

  tool.renderAnnotation = (
    enabledElement: Types.IEnabledElement,
    ...rest: unknown[]
  ) => {
    if (enabledElement.viewport === viewport) count.draws++;
    return draw.call(tool, enabledElement, ...rest);
  };

  return count;
}

/** Waits until the panes show these labels. */
const labelled = (viewports: PlanarViewport[], ...labels: unknown[]) =>
  expect
    .poll(() => viewports.map(labelOf), { interval: 20, timeout: 3000 })
    .toEqual(labels);

describe.each(['gpu', 'cpu'] as const)(
  'The label of a segment on the %s',
  (renderBackend) => {
    async function open(
      orientations: Array<(typeof AXES)[number] | undefined>,
      { toolGroups = 1, contours = false } = {}
    ) {
      const viewports = orientations.map((orientation, index) => {
        const element = document.createElement('div');

        element.style.width = element.style.height = `${SIZE}px`;
        element.style.float = 'left';
        document.body.appendChild(element);
        elements.push(element);
        engine.enableElement({
          viewportId: `pane-${index}`,
          type: ViewportType.PLANAR,
          element,
        });

        return engine.getViewport<PlanarViewport>(`pane-${index}`);
      });

      [SegmentLabelTool, StackScrollTool].forEach((tool) => addTool(tool));
      viewports.forEach((viewport, index) => {
        const id = `group-${index % toolGroups}`;
        const group =
          ToolGroupManager.getToolGroup(id) ??
          ToolGroupManager.createToolGroup(id);

        group.addViewport(viewport.id, engine.id);
        if (index >= toolGroups) return;
        group.addTool(SegmentLabelTool.toolName, {
          hoverTimeout: HOVER_TIMEOUT,
        });
        group.addTool(StackScrollTool.toolName);
        group.setToolActive(SegmentLabelTool.toolName);
        group.setToolActive(StackScrollTool.toolName, {
          bindings: [{ mouseButton: ToolEnums.MouseBindings.Wheel }],
        });
      });

      await Promise.all(
        viewports.map((viewport, index) =>
          viewport.setDisplaySets({
            displaySetId: 'held',
            options: {
              renderBackend,
              initialImageIdIndex: LIVER[2],
              ...(orientations[index] && { orientation: orientations[index] }),
              appearance: { voiRange: { lower: 0, upper: 255 } },
            },
          })
        )
      );

      if (contours) addContours(viewports[0]);
      else addLabelmap();
      await wait(300);

      return viewports;
    }

    test.each([1, 3])(
      'stands in the pane of the pointer only, in an MPR with %i tool group(s)',
      async (toolGroups) => {
        const viewports = await open(AXES, { toolGroups });
        const [axial, sagittal] = viewports;

        pointTo(axial, LIVER);
        await labelled(viewports, 'Liver', null, null);

        // A draw of all panes keeps it there.
        engine.render();
        await rest();
        await labelled(viewports, 'Liver', null, null);

        // The label follows the pointer into another pane.
        leave(axial);
        const [, y, z] = LIVER;
        const [x] = sagittal.getResolvedView().toICamera().focalPoint;
        pointTo(sagittal, [x, y, z]);
        await labelled(viewports, null, 'Kidney', null);
      }
    );

    test('goes when the pointer rests beside the segment, with one draw', async () => {
      const [axial] = await open([AXES[0]]);

      pointTo(axial, LIVER);
      await labelled([axial], 'Liver');

      await rest();
      const count = countDraws(axial);

      pointTo(axial, BACKGROUND);
      await rest();
      expect(labelOf(axial)).toBeNull();
      expect(count.draws).toBe(1);

      // Nothing to show and nothing to take away: no draw.
      pointTo(axial, [BACKGROUND[0] - 3, BACKGROUND[1], BACKGROUND[2]]);
      await rest();
      expect(count.draws).toBe(1);
    });

    test('goes when the pointer leaves the pane, also before it has rested', async () => {
      const [axial] = await open([AXES[0]]);

      pointTo(axial, LIVER);
      await rest();
      leave(axial);
      await rest();
      expect(labelOf(axial)).toBeNull();

      pointTo(axial, LIVER);
      leave(axial);
      await rest();
      expect(labelOf(axial)).toBeNull();

      pointTo(axial, LIVER);
      await labelled([axial], 'Liver');
    });

    test.each([
      ['a volume', AXES[0]],
      ['a stack', undefined],
    ])('is looked up again after a scroll, on %s', async (_name, axis) => {
      const [viewport] = await open([axis]);
      const at = viewport.worldToCanvas(LIVER);
      const scroll = async (images: number) => {
        for (let step = 0; step < Math.abs(images); step++) {
          mouseWheel(viewport.element, Math.sign(images) * 100, at);
          await wait(30);
        }
        await rest();
      };

      pointTo(viewport, LIVER);
      await labelled([viewport], 'Liver');

      await scroll(8);
      expect(viewport.getSliceIndex()).not.toBe(LIVER[2]);
      expect(labelOf(viewport)).toBeNull();

      // The pointer still rests there, so the label comes back with the liver.
      await scroll(-8);
      await labelled([viewport], 'Liver');
    });

    test.each([
      ['a volume', AXES[0]],
      ['a stack', undefined],
    ])('names a contour on its own image only, on %s', async (_name, axis) => {
      const [viewport] = await open([axis], { contours: true });
      const showImage = async (slice: number) => {
        viewport.setViewReference({
          referencedImageId: stack.imageIds[slice],
        } as never);
        await rest();
      };

      pointTo(viewport, LIVER);
      await labelled([viewport], 'Liver');

      // Both outlines lie under the pointer, each in an image of its own.
      await showImage(16);
      expect(labelOf(viewport)).toBeNull();
      await showImage(KIDNEY_IMAGE);
      await labelled([viewport], 'Kidney');
      await showImage(LIVER[2]);
      await labelled([viewport], 'Liver');

      pointTo(viewport, BACKGROUND);
      await rest();
      expect(labelOf(viewport)).toBeNull();
    });

    test('names the segment of the image on display while the next one loads', async () => {
      const [viewport] = await open([undefined]);

      stack.hold(20);
      const shown = viewport.setImageIdIndex(20);
      pointTo(viewport, LIVER);
      await labelled([viewport], 'Liver');

      stack.release(20);
      await shown;
      await rest();
      expect(labelOf(viewport)).toBeNull();
    });

    test('goes when the tool is disabled, and does not come back by itself', async () => {
      const [axial] = await open([AXES[0]]);
      const group = ToolGroupManager.getToolGroup('group-0');

      pointTo(axial, LIVER);
      await rest();
      pointTo(axial, LIVER);
      group.setToolDisabled(SegmentLabelTool.toolName);
      await rest();
      expect(labelOf(axial)).toBeNull();

      group.setToolActive(SegmentLabelTool.toolName);
      await rest();
      expect(labelOf(axial)).toBeNull();
    });

    test('does not report the segmentation as modified', async () => {
      const [axial] = await open([AXES[0]]);
      const events: string[] = [];
      const { SEGMENTATION_MODIFIED, SEGMENTATION_DATA_MODIFIED } =
        ToolEnums.Events;
      const onEvent = ({ type }: Event) => events.push(type);
      const types = [SEGMENTATION_MODIFIED, SEGMENTATION_DATA_MODIFIED];

      types.forEach((type) => eventTarget.addEventListener(type, onEvent));
      pointTo(axial, LIVER);
      await rest();
      types.forEach((type) => eventTarget.removeEventListener(type, onEvent));

      await labelled([axial], 'Liver');
      expect(events).toEqual([]);
    });
  }
);
