import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import type vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import { Enums, type Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import {
  canRenderVolumeViewportLabelmapAsImage,
  getVolumeViewportLabelmapImageMapperState,
} from '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import {
  getLabelmapCutRevision,
  recordLabelmapCut,
} from '../../../stateManagement/segmentation/helpers/labelmapCutRevision';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import { getSegmentationRepresentations } from '../../../stateManagement/segmentation/getSegmentationRepresentation';
import { SegmentationRepresentations } from '../../../enums';
import {
  getRenderPlanLayer,
  isImageLayer,
} from '../../../utilities/viewport/getRenderPlanLayer';
import {
  getLabelmap,
  getLabelmaps,
  getLabelmapForImageId,
  getLabelmapForVolumeId,
} from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import { getLabelmapFrames } from '../../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { getLabelmapToCut, type LabelmapToCut } from './labelmapToCut';
import {
  createLabelmapRepresentationUID,
  isLabelmapRepresentationUID,
} from './labelmapRepresentationUID';
import {
  applyPlanarOverlayDepthOffset,
  getSliceRenderingCamera,
  type SliceRenderingCamera,
  type SliceRenderingViewport,
} from './volumeLabelmapSliceData';
import {
  createEmptySliceImageData,
  createPlanarSliceImageData,
  type PlanarSliceImageData,
} from './volumeLabelmapResampledSliceData';

type SegmentationReference = {
  kind: 'segmentation';
  segmentationId: string;
  representationUID: string;
  labelmapId: string;
};

type PlanarSliceRenderingViewport = SliceRenderingViewport & {
  getActors: () => Types.ActorEntry[];
  addImages: (
    stackInputs: Array<{
      displaySetId?: string;
      imageId: string;
      imageData?: vtkImageData;
      reference?: SegmentationReference;
      useWorldCoordinateImageData?: boolean;
      excludeFromFidelity?: boolean;
      callback?: (args: { imageActor: vtkImageSlice }) => void;
    }>
  ) => void | Promise<void>;
  getCurrentImageId: () => string | undefined;
  registerBeforeDrawTask?: (task: () => void) => () => void;
  render: () => void;
  type: string;
};

/** The key (`getCutKey`) of the cut that a labelmap slice actor holds. */
const cutKeys = new WeakMap<object, string>();

/** The viewports whose labelmap cuts are checked before each draw. */
const viewportsWithCuts = new WeakSet<Types.IViewport>();

function isPlanarSliceRenderingViewport(
  viewport: Types.IViewport
): viewport is PlanarSliceRenderingViewport {
  const compatibilityViewport =
    viewport as Partial<PlanarSliceRenderingViewport>;

  return (
    compatibilityViewport.type === Enums.ViewportType.PLANAR &&
    typeof compatibilityViewport.addImages === 'function' &&
    typeof compatibilityViewport.getCurrentImageId === 'function' &&
    typeof compatibilityViewport.render === 'function'
  );
}

/**
 * Sets whether a labelmap slice mapper draws the label outline at the edges of
 * its image, which are faces of the labelmap volume. The OpenGL image mapper
 * of core reads the field `labelOutlineAtImageEdges`. The mapper is marked
 * modified only when the value changes, since a change builds a new shader.
 */
function setLabelOutlineAtImageEdges(
  mapper: vtkImageMapper,
  enabled: boolean
): void {
  if (mapper.set?.({ labelOutlineAtImageEdges: enabled }, true)) {
    mapper.modified();
  }
}

export function getVolumeLabelmapImageMapperRepresentationUIDs(
  viewport: Types.IViewport,
  segmentationId: string,
  segmentation: Segmentation
): string[] {
  if (
    !canRenderVolumeViewportLabelmapAsImage(viewport, segmentation) ||
    !isPlanarSliceRenderingViewport(viewport)
  ) {
    return [];
  }

  const camera = getSliceRenderingCamera(viewport);

  if (!camera) {
    return [];
  }

  // A plane beside the volume gets an empty cut and keeps the layer: a layer
  // that comes and goes with the slice is mounted a frame after the picture.
  return getLabelmaps(segmentation)
    .filter((layer) => getLabelmapToCut(segmentation, layer, viewport, camera))
    .map((layer) =>
      createLabelmapRepresentationUID({
        segmentationId,
        referencedId: layer.labelmapId,
      })
    );
}

/** What the cut of a labelmap volume depends on, except its voxels. */
function getCutKey(
  viewport: Types.IViewport,
  segmentation: Segmentation,
  layer: LabelmapLayer,
  { volume, dimensionGroupNumber }: LabelmapToCut
): string {
  return [
    getLabelmapCutRevision(viewport, layer),
    volume?.volumeId ?? 'empty',
    dimensionGroupNumber ?? '',
    getVolumeViewportLabelmapImageMapperState(viewport, segmentation).key,
  ].join('|');
}

/** The cut of a layer at the plane of the view. */
function cutLabelmap(
  { volume, empty }: LabelmapToCut,
  viewport: PlanarSliceRenderingViewport,
  camera: SliceRenderingCamera
): PlanarSliceImageData {
  return (
    (volume && createPlanarSliceImageData(volume, viewport, camera)) ??
    createEmptySliceImageData(volume ?? empty, camera)
  );
}

export async function addVolumeLabelmapImageMapperActors(args: {
  viewport: Types.IViewport;
  segmentation: Segmentation;
  segmentationId: string;
  outlineAtImageEdges?: boolean;
}): Promise<void> {
  const { viewport, segmentation, segmentationId, outlineAtImageEdges } = args;

  if (
    !canRenderVolumeViewportLabelmapAsImage(viewport, segmentation) ||
    !isPlanarSliceRenderingViewport(viewport)
  ) {
    return;
  }

  await addPlanarLabelmapImageMapperActors({
    viewport,
    segmentation,
    segmentationId,
    outlineAtImageEdges,
  });
}

/**
 * Brings the labelmap slice actors of a segmentation to the plane of the view:
 * cuts the labelmap again when its cut is of another view or of older voxels,
 * and puts the actors on the plane, in front of the images. A hidden actor
 * keeps the cut that it has, until it shows.
 */
export function updateVolumeLabelmapImageMapperActors(args: {
  viewport: Types.IViewport;
  segmentation: Segmentation;
  segmentationId: string;
  outlineAtImageEdges?: boolean;
}): void {
  const { viewport, segmentation, segmentationId, outlineAtImageEdges } = args;

  if (!isPlanarSliceRenderingViewport(viewport)) {
    return;
  }

  // A slab takes the labelmap from its volume. Until that is mounted, the cut
  // that is still there follows the view.
  const cutsLabelmap = canRenderVolumeViewportLabelmapAsImage(
    viewport,
    segmentation
  );
  const actorEntries = viewport
    .getActors()
    .filter(
      ({ actor, displaySetId, representationUID }) =>
        isLabelmapRepresentationUID(representationUID, segmentationId) &&
        (cutsLabelmap || cutKeys.has(actor)) &&
        actor.getVisibility?.() !== false &&
        isImageLayer(viewport, getRenderPlanLayer(viewport, displaySetId))
    );
  const camera = actorEntries.length && getSliceRenderingCamera(viewport);

  if (!camera) {
    return;
  }

  actorEntries.forEach((actorEntry) => {
    const layer = getLabelmaps(segmentation).find(
      ({ labelmapId }) => labelmapId === actorEntry.referencedId
    );
    const labelmap =
      layer && getLabelmapToCut(segmentation, layer, viewport, camera);

    if (!labelmap) {
      return;
    }

    const actor = actorEntry.actor as vtkImageSlice;
    const mapper = actor.getMapper() as vtkImageMapper;
    const cutKey = getCutKey(viewport, segmentation, layer, labelmap);

    if (cutKeys.get(actor) !== cutKey) {
      const sliceData = cutLabelmap(labelmap, viewport, camera);
      mapper.setInputData(sliceData.imageData);
      recordLabelmapCut(
        viewport,
        layer,
        labelmap.volume?.voxelManager,
        sliceData
      );
      mapper.modified();
      setLabelOutlineAtImageEdges(mapper, !!outlineAtImageEdges);
      actor.modified();
      cutKeys.set(actor, cutKey);
    }

    applyPlanarOverlayDepthOffset(
      actor,
      mapper.getInputData(),
      camera,
      getPlanarOverlayOrder(viewport, actor)
    );
  });
}

export function getLabelmapForActorReference(
  segmentation: Segmentation,
  referencedId?: string
) {
  if (!referencedId) {
    return;
  }

  return (
    getLabelmap(segmentation, referencedId) ??
    getLabelmapForImageId(segmentation, referencedId) ??
    getLabelmapForVolumeId(segmentation, referencedId) ??
    getLabelmaps(segmentation).find((layer) => layer.volumeId === referencedId)
  );
}

async function addPlanarLabelmapImageMapperActors(args: {
  viewport: PlanarSliceRenderingViewport;
  segmentation: Segmentation;
  segmentationId: string;
  outlineAtImageEdges?: boolean;
}): Promise<void> {
  const { viewport, segmentation, segmentationId, outlineAtImageEdges } = args;
  const camera = getSliceRenderingCamera(viewport);

  if (!camera) {
    return;
  }

  for (const layer of getLabelmaps(segmentation)) {
    const labelmap = getLabelmapToCut(segmentation, layer, viewport, camera);

    if (!labelmap) {
      continue;
    }

    const cutKey = getCutKey(viewport, segmentation, layer, labelmap);
    const sliceData = cutLabelmap(labelmap, viewport, camera);

    // A pane that is turned against its images has no current one, and an empty
    // cut has no volume. The layer is mounted all the same: the next plane can
    // show the labelmap, and then only the cut changes.
    const imageIds =
      labelmap.volume?.imageIds ?? getLabelmapFrames(layer).imageIds ?? [];
    const currentImageId =
      viewport.getCurrentImageId() ??
      imageIds[
        Math.min(
          Math.max(sliceData.sliceIndex, 0),
          Math.max(imageIds.length - 1, 0)
        )
      ];

    if (!currentImageId) {
      continue;
    }

    const representationUID = createLabelmapRepresentationUID({
      segmentationId,
      referencedId: layer.labelmapId,
    });

    await viewport.addImages([
      {
        displaySetId: representationUID,
        imageId: currentImageId,
        imageData: sliceData.imageData,
        reference: {
          kind: 'segmentation',
          segmentationId,
          representationUID,
          labelmapId: layer.labelmapId,
        },
        useWorldCoordinateImageData: true,
        // FIDELITY-STATE-9: labelmap overlay actors are out of fidelity scope.
        excludeFromFidelity: true,
        callback: ({ imageActor }) => {
          const mapper = imageActor.getMapper() as vtkImageMapper;

          mapper.setInputData(sliceData.imageData);
          mapper.modified();
          setLabelOutlineAtImageEdges(mapper, !!outlineAtImageEdges);
          applyPlanarOverlayDepthOffset(
            imageActor,
            sliceData.imageData,
            camera,
            getPlanarOverlayOrder(viewport, imageActor)
          );
          recordLabelmapCut(
            viewport,
            layer,
            labelmap.volume?.voxelManager,
            sliceData
          );
          cutKeys.set(imageActor, cutKey);
          keepCutsWithView(viewport);
        },
      },
    ]);
  }

  viewport.render();
}

/**
 * Cuts the labelmaps of a viewport before a draw when the view, or a voxel,
 * changed since their last cut. So every frame shows a labelmap at the plane
 * of its picture, and many changes between two draws take one cut.
 */
function keepCutsWithView(viewport: PlanarSliceRenderingViewport): void {
  if (viewportsWithCuts.has(viewport) || !viewport.registerBeforeDrawTask) {
    return;
  }

  viewportsWithCuts.add(viewport);
  viewport.registerBeforeDrawTask(() => {
    getSegmentationRepresentations(viewport)?.forEach(
      ({ segmentationId, type }) => {
        const segmentation =
          type === SegmentationRepresentations.Labelmap &&
          getSegmentation(segmentationId);

        if (segmentation) {
          updateVolumeLabelmapImageMapperActors({
            viewport,
            segmentation,
            segmentationId,
            outlineAtImageEdges: true,
          });
        }
      }
    );
  });
}

/**
 * Returns the depth order of a labelmap slice actor on a planar viewport. The
 * core gives the image slices that it owns (the source at 0, a fusion layer
 * such as PT by its place among the image slices of the renderer) an order
 * from 0 to one less than the number of image slices. A labelmap slice takes
 * the number of image slices of the viewport plus its own place among them,
 * so it is nearer to the camera than the source and every fusion layer, also
 * after a live render path switch has moved a remounted layer to the end of
 * the renderer, and it shares its depth with no other slice. An actor that
 * the viewport does not hold yet is placed as if it were the last one.
 */
function getPlanarOverlayOrder(
  viewport: PlanarSliceRenderingViewport,
  actor: vtkImageSlice
): number {
  const sliceActors = viewport
    .getActors()
    .map((actorEntry) => actorEntry.actor)
    .filter(
      (viewportActor) => viewportActor?.getClassName?.() === 'vtkImageSlice'
    );
  const order = sliceActors.indexOf(actor);

  return sliceActors.length + (order === -1 ? sliceActors.length : order);
}
