import { renderImage } from '../../../display/draft';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import { cache, Enums, utilities, type Types } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import { triggerSegmentationRender } from '../../../stateManagement/segmentation/SegmentationRenderingEngine';
import { isSegmentationOverlayCompatible } from '../../../stateManagement/segmentation/helpers/isSegmentationOverlayCompatible';
import { cutsLabelmapOfOtherImages } from '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { SegmentationRepresentations } from '../../../enums';
import { getCurrentLabelmapImageIdsForViewport } from '../../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import { getLabelmapActorEntries } from '../../../stateManagement/segmentation/helpers/getSegmentationActor';
import getViewportLabelmapRenderMode from '../../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import {
  getSourceRenderPlanLayer,
  isImageLayer,
} from '../../../utilities/viewport/getRenderPlanLayer';
import { getSegmentationRepresentations } from '../../../stateManagement/segmentation/getSegmentationRepresentation';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import { getLabelmapForImageId } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import type { LabelmapRepresentation } from '../../../types/SegmentationStateTypes';
import { createLabelmapRepresentationUID } from './labelmapRepresentationUID';
import { setLabelmapColorAndOpacity } from './labelmapActorStyle';
import removeLabelmapRepresentationData from './removeLabelmapRepresentationData';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.displayTools.Labelmap.syncStackLabelmapActors'
);

/**
 * The labelmap images of the image on display of a stack or a video, each
 * with the representation UID of its labelmap layer. The UID is the display
 * set id of the layer on the viewport: one display set for each labelmap
 * layer, whose image follows the slice, so a scroll changes the image of the
 * display set and not the display sets that the viewport shows. Two images
 * of one layer on one image get one UID each, numbered after the first.
 */
export function getCurrentStackLabelmapImages(
  viewportId: string | Types.IViewport,
  segmentationId: string
): Array<{ imageId: string; representationUID: string }> {
  const imageIds =
    getCurrentLabelmapImageIdsForViewport(viewportId, segmentationId) ?? [];
  const segmentation = getSegmentation(segmentationId);
  const countsByLayer = new Map<string, number>();

  return imageIds.map((imageId) => {
    const layerId =
      (segmentation &&
        getLabelmapForImageId(segmentation, imageId)?.labelmapId) ??
      imageId;
    const count = countsByLayer.get(layerId) ?? 0;

    countsByLayer.set(layerId, count + 1);

    return {
      imageId,
      representationUID: createLabelmapRepresentationUID({
        segmentationId,
        referencedId: layerId,
        sliceStateKey: count ? `stack-${count}` : 'stack',
      }),
    };
  });
}

/**
 * Shows the labelmap images of the image on display of a stack viewport, or
 * of the frame on display of a video viewport, removes the layers that have
 * none on it and renders. Each labelmap layer is one display set of the
 * viewport (`getCurrentStackLabelmapImages`): a layer that shows the image
 * of another slice gets the new image through `addImages` with its id, which
 * replaces the image and fires no `DISPLAY_SETS_CHANGED`.
 * The labelmap images of the image come from the map of the images of the
 * stack to their labelmap images, which is made once for the image ids of the
 * stack and of the labelmap, so a scroll looks its image up; it runs no scan
 * of the labelmap images (`updateLabelmapSegmentationImageReferences`), whose
 * answer nothing here reads. A labelmap of other images on a viewport that
 * draws its source from its images is cut at the plane of the image on
 * display (`cutsLabelmapOfOtherImages`), not paired, so it has nothing here.
 */
export async function syncStackLabelmapActors(
  viewport: PlanarViewport,
  segmentationId: string
): Promise<void> {
  if (
    typeof (viewport as { getCurrentImageId?: () => string })
      .getCurrentImageId !== 'function'
  ) {
    return;
  }

  const currentImageId = viewport.getCurrentImageId();

  if (!currentImageId) {
    return;
  }

  // Skip entirely when this stack viewport is not a compatible destination for
  // the labelmap (it displays none of the images the labelmap applies to).
  // Without this, an unrelated series gets a segmentation image actor added to
  // it, which corrupts its image-index overlay and inflates its navigable image
  // count. The low-level addImages/addActors stay permissive on purpose - the
  // compatibility decision lives in isSegmentationOverlayCompatible.
  if (
    !isSegmentationOverlayCompatible(
      viewport,
      segmentationId,
      SegmentationRepresentations.Labelmap
    ) ||
    cutsLabelmapOfOtherImages(viewport, getSegmentation(segmentationId))
  ) {
    return;
  }

  const isVideo =
    (viewport as Types.IViewport).type === Enums.ViewportType.VIDEO;

  const labelmapImages = getCurrentStackLabelmapImages(
    viewport,
    segmentationId
  );
  const representationUIDs = new Set(
    labelmapImages.map(({ representationUID }) => representationUID)
  );
  const labelmapActorEntries =
    getLabelmapActorEntries(viewport, segmentationId) ?? [];
  const staleActorEntries = labelmapActorEntries.filter(
    (actorEntry) =>
      !representationUIDs.has(actorEntry.representationUID as string)
  );

  // The viewport builds a new actor when the image of a layer changes with
  // the slice. Carry the outgoing actor's color/opacity style onto the new one
  // so it renders translucent (transparent background) from its first frame,
  // instead of painting opaque over the underlying image until the segmentation
  // style pass runs - which otherwise reads as a black flash while scrolling.
  const inheritedLabelmapStyle = captureLabelmapActorStyle(
    labelmapActorEntries[0]?.actor as
      | { getProperty?: () => unknown }
      | undefined
  );

  let shouldTriggerSegmentationRender = false;
  let shouldRenderViewport = staleActorEntries.length > 0;

  if (staleActorEntries.length) {
    staleActorEntries.forEach((actorEntry) => {
      removeLabelmapRepresentationData(viewport, segmentationId, actorEntry);
    });

    shouldTriggerSegmentationRender = true;
  }

  const renderMode = getViewportLabelmapRenderMode(viewport);
  const sourceLayer = getSourceRenderPlanLayer(viewport);
  const drawsOnCanvas =
    isVideo ||
    (renderMode === 'image' &&
      sourceLayer?.draw === 'canvas' &&
      isImageLayer(viewport, sourceLayer));
  const currentImage =
    cache.getImage(currentImageId) ||
    ({
      imageId: currentImageId,
    } as Types.IImage);
  const currentGeometry = drawsOnCanvas
    ? undefined
    : viewport.getImageDataMetadata(currentImage);
  const representation = getSegmentationRepresentations(viewport, {
    segmentationId,
    type: SegmentationRepresentations.Labelmap,
  })[0] as LabelmapRepresentation | undefined;

  const mounts: Promise<void>[] = [];
  labelmapImages.forEach(({ imageId: derivedImageId, representationUID }) => {
    const derivedImage = renderImage(cache.getImage(derivedImageId));

    if (!derivedImage) {
      cs3dLogger.warn(
        'No derived image found in the cache for segmentation representation',
        { segmentationId, derivedImageId }
      );
      return;
    }

    const layerActorEntry = labelmapActorEntries.find(
      (actorEntry) => actorEntry.representationUID === representationUID
    );
    const segmentationActorEntry =
      layerActorEntry?.referencedId === derivedImageId
        ? layerActorEntry
        : undefined;

    if (!segmentationActorEntry) {
      const replacesImage = Boolean(layerActorEntry && representation);
      // A layer that comes back with the slice also has its colours in its
      // first draw, and not after the next segmentation render.
      const styleActor = (actor: unknown) => {
        if (representation) {
          setLabelmapColorAndOpacity(
            viewport,
            {
              uid: representationUID,
              actor,
              referencedId: derivedImageId,
              representationUID,
            } as Types.ActorEntry,
            representation
          );
        }
      };

      if (drawsOnCanvas) {
        mounts.push(
          viewport.addImages([
            {
              displaySetId: representationUID,
              imageId: derivedImageId,
              sourceImageId: currentImageId,
              reference: {
                kind: 'segmentation',
                segmentationId,
                representationUID,
                labelmapId: derivedImage.imageId,
              },
              representationUID,
              // FIDELITY-STATE-9: labelmap overlay actors are out of fidelity scope.
              excludeFromFidelity: true,
              callback: ({ imageActor }) => styleActor(imageActor),
            },
          ])
        );
      } else {
        const { dimensions, spacing } =
          viewport.getImageDataMetadata(derivedImage);
        const constructor = derivedImage.voxelManager.getConstructor();
        const newPixelData = derivedImage.voxelManager.getScalarData();
        // @ts-expect-error vtk.js accepts typed array constructors here.
        const values = new constructor(newPixelData);
        const scalarArray = vtkDataArray.newInstance({
          dataType: vtkDataArray.getDataType(values as never),
          name: 'Pixels',
          numberOfComponents: 1,
          values,
        });
        const imageData = vtkImageData.newInstance();

        imageData.setDimensions(dimensions[0], dimensions[1], 1);
        imageData.setSpacing(spacing);
        // The labelmap image lies in the plane of the image on display. Its own
        // direction can differ by the rounding of its file, and that tilt puts
        // a part of it behind the image.
        imageData.setDirection(currentGeometry.direction);
        imageData.setOrigin(currentGeometry.origin);
        imageData.getPointData().setScalars(scalarArray);
        imageData.modified();

        mounts.push(
          viewport.addImages([
            {
              displaySetId: representationUID,
              imageId: derivedImageId,
              sourceImageId: currentImageId,
              reference: {
                kind: 'segmentation',
                segmentationId,
                representationUID,
                labelmapId: derivedImage.imageId,
              },
              representationUID,
              // FIDELITY-STATE-9: labelmap overlay actors are out of fidelity scope.
              excludeFromFidelity: true,
              callback: ({ imageActor }) => {
                imageActor.getMapper().setInputData(imageData);
                applyInheritedLabelmapStyle(
                  imageActor as never,
                  inheritedLabelmapStyle
                );
                styleActor(imageActor);
              },
            },
          ])
        );
      }

      shouldTriggerSegmentationRender ||= !replacesImage;
      shouldRenderViewport = true;
      return;
    }

    const mapper = segmentationActorEntry.actor.getMapper();
    const segmentationImageData = mapper.getInputData();

    segmentationImageData.modified();

    if (segmentationImageData.setDerivedImage) {
      segmentationImageData.setDerivedImage(derivedImage);
    } else if (
      segmentationImageData.getPointData().getScalars().getData()
        .constructor !== derivedImage.voxelManager.getConstructor()
    ) {
      const data = derivedImage.voxelManager.getScalarData();
      segmentationImageData
        .getPointData()
        .getScalars()
        .setData(data.slice(), 1);
    } else {
      utilities.updateVTKImageDataWithCornerstoneImage(
        segmentationImageData,
        derivedImage
      );
    }

    shouldRenderViewport = true;
  });

  if (mounts.length) await Promise.all(mounts);
  if (viewport.isDestroyed) return;
  if (isVideo && shouldTriggerSegmentationRender) {
    styleVideoLabelmapActors(viewport, segmentationId);
  }

  if (shouldTriggerSegmentationRender) {
    triggerSegmentationRender(viewport);
  }

  // Planar addImages renders its styled replacements before resolving.
  // In-place updates and removals still need a draw of their own.
  if (shouldRenderViewport && (isVideo || !mounts.length)) {
    viewport.render();
  }
}

/**
 * Gives the labelmap actors of a video viewport the style of their
 * representation at once. A video gets a new actor for each frame while it
 * plays; without this, each frame would first show without its labelmap,
 * until the next segmentation render styles the new actor.
 */
function styleVideoLabelmapActors(
  viewport: Types.IViewport,
  segmentationId: string
): void {
  const representation = getSegmentationRepresentations(viewport, {
    segmentationId,
    type: SegmentationRepresentations.Labelmap,
  })[0] as LabelmapRepresentation | undefined;

  if (!representation) {
    return;
  }

  getLabelmapActorEntries(viewport, segmentationId)?.forEach((actorEntry) => {
    setLabelmapColorAndOpacity(viewport, actorEntry, representation);
  });
}

/**
 * Captures the color (RGB transfer function) and opacity style from an existing
 * labelmap actor so it can be carried onto a replacement actor.
 */
function captureLabelmapActorStyle(
  actor: { getProperty?: () => unknown } | undefined
): { cfun?: unknown; ofun?: unknown } | undefined {
  const prop = actor?.getProperty?.() as
    | {
        getRGBTransferFunction?: (idx: number) => unknown;
        getScalarOpacity?: (idx: number) => unknown;
      }
    | undefined;

  if (!prop) {
    return undefined;
  }

  return {
    cfun: prop.getRGBTransferFunction?.(0),
    ofun: prop.getScalarOpacity?.(0),
  };
}

/**
 * Styles a freshly mounted stack labelmap overlay actor so its very first frame
 * is translucent with a transparent background (label 0), instead of rendering
 * opaque over the underlying image until setLabelmapColorAndOpacity runs. The
 * latter would read as a whole-viewport black flash while scrolling a stack
 * segmentation (the overlay actor is rebuilt per slice on the native viewport).
 * Inherits the outgoing actor's transfer functions when available so colors are
 * also correct immediately; the segmentation style pass refreshes them after.
 */
function applyInheritedLabelmapStyle(
  actor:
    | {
        getProperty?: () => unknown;
        setForceTranslucent?: (value: boolean) => void;
        setForceOpaque?: (value: boolean) => void;
      }
    | undefined,
  style: { cfun?: unknown; ofun?: unknown } | undefined
): void {
  const prop = actor?.getProperty?.() as
    | {
        setRGBTransferFunction?: (idx: number, fn: unknown) => void;
        setScalarOpacity?: (idx: number, fn: unknown) => void;
        setUseLookupTableScalarRange?: (value: boolean) => void;
        setInterpolationTypeToNearest?: () => void;
      }
    | undefined;

  if (!prop) {
    return;
  }

  if (style?.cfun && prop.setRGBTransferFunction) {
    prop.setRGBTransferFunction(0, style.cfun);
  }

  if (style?.ofun && prop.setScalarOpacity) {
    prop.setScalarOpacity(0, style.ofun);
  } else if (prop.setScalarOpacity) {
    // No inherited opacity (e.g. first mount): default background to transparent.
    const ofun = vtkPiecewiseFunction.newInstance();
    ofun.addPoint(0, 0);
    ofun.addPoint(1, 1);
    ofun.setClamping(false);
    prop.setScalarOpacity(0, ofun);
  }

  prop.setUseLookupTableScalarRange?.(true);
  prop.setInterpolationTypeToNearest?.();
  actor?.setForceTranslucent?.(true);
  actor?.setForceOpaque?.(false);
}
