import vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import {
  getSliceActorDepthOrder,
  updateSliceActorDepthOffset,
} from './planarSliceDepth';
import { buildPlanarActorEntry } from './buildPlanarActorEntry';
import uuidv4 from '../../../utilities/uuidv4';
import { hasUnusableFrame } from '../../../utilities/imageFrame';
import {
  InterpolationType,
  MetadataModules,
  ViewportType,
} from '../../../enums';
import { updateVTKImageDataWithCornerstoneImage } from '../../../utilities/updateVTKImageDataWithCornerstoneImage';
import cache from '../../../cache/cache';
import * as metaData from '../../../metaData';
import { PlanarRenderModeId } from './planarRenderModeIds';
import type {
  CPUIImageData,
  IImage,
  ImagePlaneModule,
  Point3,
} from '../../../types';
import type { Point2 } from '../../../types';
import {
  applyPlanarImageAppearance,
  createVTKImageDataFromImage,
  getDefaultImageInvert,
  getDefaultImageVOIRange,
  getImageVOILUT,
  updateVTKImageDataGeometryFromImage,
} from '../../helpers/planarImageRendering';
import type {
  DataAddOptions,
  LoadedData,
  RenderPathAttachment,
  RenderPathDefinition,
  RenderPath,
} from '../ViewportArchitectureTypes';
import type {
  PlanarViewState,
  PlanarDisplaySetAppearance,
  PlanarPayload,
  PlanarResolvedICamera,
  PlanarViewportRenderContext,
  PlanarVtkImageAdapterContext,
} from './PlanarViewportTypes';
import type { PlanarVtkFrameRendering } from './planarRuntimeTypes';
import {
  canvasToWorldContextPool,
  worldToCanvasContextPool,
} from './planarAdapterCoordinateTransforms';
import { buildPlanarImageData } from './planarImageData';
import {
  subscribeToBetterImageStages,
  triggerPlanarNewImage,
  triggerPlanarNewImageOfMount,
} from './planarImageEvents';
import {
  applyPlanarICameraToActor,
  applyPlanarICameraToRenderer,
} from './planarRenderCamera';
import {
  getPlanarRenderPathActiveSourceICamera,
  resolvePlanarFrameImageIdIndex,
  resolvePlanarRenderPathProjection,
} from './planarRenderPathProjection';
import { fidelityIssuesOfImage } from '../../helpers/fidelityIndicator/fidelityIssues';
import { imageQualityStatusOf } from '../../helpers/fidelityIndicator/collectFidelityLines';
import { isSegmentationOverlayData } from '../renderingFidelity';
import { loadPlanarStackImageUnlessPassed } from './planarStackImageLoad';
import { layFrameIntoPlane } from './planarFrameInPlane';
import {
  clearLayerPlace,
  createLayerImages,
  placeLayerImage,
} from './planarLayerImages';
import { noteImageTextureSize } from './planarImageTextureLimit';

/** @internal */
export class VtkFrameRenderPath
  implements RenderPath<PlanarVtkImageAdapterContext>
{
  async addData(
    ctx: PlanarVtkImageAdapterContext,
    data: LoadedData,
    options: DataAddOptions
  ): Promise<RenderPathAttachment<PlanarDisplaySetAppearance>> {
    const payload: PlanarPayload = data as unknown as LoadedData<PlanarPayload>;

    if (!payload.image) {
      throw new Error('[PlanarViewport] VTK image rendering requires an image');
    }

    // 16-bit handling: this path uploads the image's native scalar type (e.g.
    // Int16/Uint16) through the stock vtk.js vtkImageMapper, which enables
    // EXT_texture_norm16 itself when the context lists it, and otherwise
    // uploads float, or half float when float cannot be filtered and the
    // values fit. The cornerstone render window hides EXT_texture_norm16 from
    // its context when getCanUseNorm16Texture() is false
    // (vtkClasses/norm16ExtensionGate), so this mapper follows the same
    // texture probe as the streaming volume texture.
    const mapper = vtkImageMapper.newInstance();
    const isSegmentationOverlay = isSegmentationOverlayData(payload, options);
    if (isSegmentationOverlay) {
      mapper.set({ isSegmentationOverlay: true }, true);
    }
    const actor = vtkImageSlice.newInstance();
    const imageData =
      payload.imageData ?? createVTKImageDataFromImage(payload.image);

    ctx.display.activateRenderMode(PlanarRenderModeId.VTK_FRAME);
    mapper.setInputData(imageData);
    actor.setMapper(mapper);
    // Multi-component images (e.g. RGB ultrasound) must render as direct color.
    // Without this vtk treats the components as independent scalars mapped through
    // a (grayscale) transfer function and the frame renders black. Mirrors
    // StackViewport's actor setup.
    if (imageData.getPointData().getScalars().getNumberOfComponents() > 1) {
      actor.getProperty().setIndependentComponents(false);
    }
    ctx.vtk.renderer.addActor(actor);
    const rendering: PlanarVtkFrameRendering = {
      renderMode: PlanarRenderModeId.VTK_FRAME,
      actorEntryUID: uuidv4(),
      actor,
      currentImage: payload.image,
      imageQualityStatus: imageQualityStatusOf(payload.image),
      fidelityIssues: fidelityIssuesOfImage(payload.image),
      excludeFromFidelity: isSegmentationOverlay,
      isSegmentationOverlay,
      layerImages: isSegmentationOverlay
        ? undefined
        : createLayerImages(payload),
      mapper,
      imageData,
      sliceSourceGrid: payload.useWorldCoordinateImageData
        ? (
            imageData.get('sliceSourceGrid') as Pick<
              PlanarVtkFrameRendering,
              'sliceSourceGrid'
            >
          )?.sliceSourceGrid
        : undefined,
      newImageData: true,
      useWorldCoordinateImageData: payload.useWorldCoordinateImageData,
      currentImageIdIndex: payload.initialImageIdIndex ?? 0,
      defaultVOIRange: getDefaultImageVOIRange(payload.image),
      defaultInvert: getDefaultImageInvert(payload.image),
      defaultVOILUTFunction: payload.image.voiLUTFunction,
      defaultVOILUT: getImageVOILUT(payload.image),
      appearance: undefined,
      loadRequestId: 0,
      refreshFidelity: () => {
        rendering.qualityPending = rendering.currentImage.imageQualityPending;
      },
    };
    // A mask that is cut out of a volume names the image under it, whose
    // better stages are not its own.
    const unsubscribeStages = isSegmentationOverlay
      ? undefined
      : subscribeToBetterImageStages(
          rendering,
          () => rendering.currentImage.imageId,
          (image) =>
            void updateRenderedImage({
              ctx,
              displaySetId: data.id,
              image,
              rendering,
              imageIdIndex: rendering.currentImageIdIndex,
              numberOfSlices: payload.imageIds.length,
              isBetterStage: true,
            })
        );

    // NEW_IMAGE drives the source slice scrollbar/thumb. Only the source
    // binding represents a displayed-slice change; overlays (e.g. a segmentation
    // labelmap) must not fire it, otherwise adding/replacing the overlay snaps
    // the scrollbar to the overlay's own index (0) instead of the current slice.
    const announceImageOfMount = () =>
      triggerPlanarNewImageOfMount(ctx, {
        displaySetId: data.id,
        rendering,
        image: rendering.currentImage,
        numberOfSlices: payload.imageIds.length,
        isSource: options.role !== 'overlay',
      });

    return {
      rendering,
      updateAppearance: (props) => {
        this.updateAppearance(rendering, props);
        placeFrameActor(ctx, data.id, rendering);
      },
      applyViewState: (camera) => {
        this.applyViewState(
          ctx,
          rendering,
          data.id,
          camera,
          payload.imageIds,
          announceImageOfMount
        );
        announceImageOfMount();
      },
      getFrameOfReferenceUID: () => {
        return this.getFrameOfReferenceUID(rendering);
      },
      getActorEntry: (data) => {
        return buildPlanarActorEntry(data as LoadedData<PlanarPayload>, {
          actor: rendering.actor,
          uid: rendering.actorEntryUID,
          referencedIdFallback: rendering.currentImage.imageId,
        });
      },
      getImageData: () => {
        return this.getImageData(rendering);
      },
      resize: () => {
        this.resize(ctx, rendering, data.id);
      },
      removeData: () => {
        unsubscribeStages?.();
        this.removeData(ctx, rendering);
      },
    };
  }

  private updateAppearance(
    rendering: PlanarVtkFrameRendering,
    props: unknown
  ): void {
    const appearance = props as PlanarDisplaySetAppearance | undefined;

    rendering.appearance = appearance;
    if (rendering.currentImage) {
      rendering.defaultVOIRange = getDefaultImageVOIRange(
        rendering.currentImage,
        appearance
      );
    }
    applyFrameAppearance(rendering);
  }

  private applyViewState(
    ctx: PlanarVtkImageAdapterContext,
    rendering: PlanarVtkFrameRendering,
    displaySetId: string,
    camera: unknown,
    imageIds: string[],
    onImageFailed: () => void
  ): void {
    const planarCamera = camera as PlanarViewState | undefined;

    ctx.display.activateRenderMode(PlanarRenderModeId.VTK_FRAME);

    if (alignWorldImage(ctx, rendering)) {
      return;
    }

    const projection = resolvePlanarRenderPathProjection({
      ctx,
      displaySetId,
      imageIds,
      rendering,
      viewState: planarCamera,
    });
    const nextImageIdIndex = resolvePlanarFrameImageIdIndex({
      ctx,
      displaySetId,
      projection,
      rendering,
      viewState: planarCamera,
    });

    if (projection) {
      applyPlanarImageActorTransforms(
        ctx,
        displaySetId,
        rendering,
        projection.activeSourceICamera
      );

      if (projection.isSourceBinding) {
        applyPlanarICameraToRenderer({
          renderer: ctx.vtk.renderer,
          activeSourceICamera: projection.resolvedICamera,
        });
      }
    }

    // Dedup against the *last requested* index — not the currently rendered
    // one — so back-to-back navigation calls (e.g. Next then Previous) still
    // queue the second load when the first is in flight. Before this fix the
    // sequence `setImageIdIndex(1)` then `setImageIdIndex(0)` would early-out
    // on the second call because `currentImageIdIndex` was still 0 (the load
    // for index 1 hadn't completed), so the index-0 load never issued and
    // the stale index-1 load eventually rendered.
    const dedupTarget =
      rendering.lastRequestedImageIdIndex ?? rendering.currentImageIdIndex;

    if (nextImageIdIndex === dedupTarget) {
      return;
    }

    // No image of the layer was acquired there. One on its way is of a slice
    // that the source has left.
    if (nextImageIdIndex === undefined) {
      rendering.loadRequestId++;
      rendering.lastRequestedImageIdIndex = undefined;
      return;
    }

    if (nextImageIdIndex < 0 || nextImageIdIndex >= imageIds.length) {
      return;
    }

    rendering.lastRequestedImageIdIndex = nextImageIdIndex;
    rendering.failedImageIdIndex = undefined;
    const requestId = ++rendering.loadRequestId;

    rendering.imageLoad = loadPlanarStackImageUnlessPassed(rendering, {
      imageIds,
      imageIdIndex: nextImageIdIndex,
      onImage: async (image) => {
        // A layer over the source changes its image together with the source.
        const sourceShown = ctx.viewport.whenSourceImageShown?.(displaySetId);

        if (sourceShown && !(await sourceShown)) {
          if (requestId === rendering.loadRequestId) {
            rendering.lastRequestedImageIdIndex = undefined;
          }
          return;
        }

        if (requestId !== rendering.loadRequestId) {
          return;
        }

        return updateRenderedImage({
          ctx,
          displaySetId,
          // A better stage can have come while the layer waited.
          image: (sourceShown && cache.getImage(image.imageId)) || image,
          rendering,
          imageIdIndex: nextImageIdIndex,
          numberOfSlices: imageIds.length,
        });
      },
      onError: () => {
        if (requestId === rendering.loadRequestId) {
          rendering.failedImageIdIndex = nextImageIdIndex;
          onImageFailed();
        }
      },
    });
  }

  private canvasToWorld(
    ctx: PlanarVtkImageAdapterContext,
    canvasPos: Point2
  ): Point3 {
    return canvasToWorldContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      canvasPos,
    });
  }

  private worldToCanvas(
    ctx: PlanarVtkImageAdapterContext,
    worldPos: Point3
  ): Point2 {
    return worldToCanvasContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      worldPos,
    });
  }

  private getFrameOfReferenceUID(
    rendering: PlanarVtkFrameRendering
  ): string | undefined {
    const imageId = rendering.currentImage.imageId;
    const imagePlaneModule = imageId
      ? (metaData.get(MetadataModules.IMAGE_PLANE, imageId) as
          | Partial<ImagePlaneModule>
          | undefined)
      : undefined;

    // An image whose place is not known is in no frame of reference, so no
    // reference line or synchronizer links it to another series.
    return hasUnusableFrame(imagePlaneModule)
      ? undefined
      : imagePlaneModule?.frameOfReferenceUID;
  }

  private getImageData(
    rendering: PlanarVtkFrameRendering
  ): CPUIImageData | undefined {
    return buildPlanarImageData(
      rendering.currentImage,
      this.getFrameOfReferenceUID(rendering)
    );
  }

  private removeData(
    ctx: PlanarVtkImageAdapterContext,
    rendering: PlanarVtkFrameRendering
  ): void {
    const { actor } = rendering;

    // An image that is still loading belongs to the view that ends here.
    rendering.loadRequestId++;
    ctx.vtk.renderer.removeActor(actor);
  }

  private resize(
    ctx: PlanarVtkImageAdapterContext,
    rendering: PlanarVtkFrameRendering,
    displaySetId: string
  ): void {
    if (alignWorldImage(ctx, rendering)) {
      ctx.display.requestRender();
      return;
    }

    const camera = ctx.viewport.getViewState();
    const projection = resolvePlanarRenderPathProjection({
      ctx,
      displaySetId,
      rendering,
      viewState: camera,
    });

    if (projection) {
      applyPlanarImageActorTransforms(
        ctx,
        displaySetId,
        rendering,
        projection.activeSourceICamera
      );

      if (projection.isSourceBinding) {
        applyPlanarICameraToRenderer({
          renderer: ctx.vtk.renderer,
          activeSourceICamera: projection.resolvedICamera,
        });
      }
    }

    ctx.display.requestRender();
  }
}

/** @internal */
export class VtkFramePath
  implements
    RenderPathDefinition<
      PlanarViewportRenderContext,
      PlanarVtkImageAdapterContext
    >
{
  readonly id = 'planar:vtk-frame';
  readonly type = ViewportType.PLANAR;

  matches(data: LoadedData, options: DataAddOptions): boolean {
    return (
      data.type === 'image' &&
      options.renderMode === PlanarRenderModeId.VTK_FRAME
    );
  }

  createRenderPath() {
    return new VtkFrameRenderPath();
  }

  selectContext(
    rootContext: PlanarViewportRenderContext
  ): PlanarVtkImageAdapterContext {
    return {
      viewportId: rootContext.viewportId,
      renderingEngineId: rootContext.renderingEngineId,
      type: rootContext.type,
      viewport: rootContext.viewport,
      renderPath: rootContext.renderPath,
      view: rootContext.view,
      display: rootContext.display,
      vtk: rootContext.vtk,
    };
  }
}

/**
 * Gives the actor the appearance of its display set. A mask has its colours,
 * its opacities and its interpolation from the style of its segmentation,
 * which the window of an image would replace: the appearance only hides it
 * and dims it.
 */
function applyFrameAppearance(rendering: PlanarVtkFrameRendering): void {
  const { actor, appearance } = rendering;

  if (rendering.isSegmentationOverlay) {
    actor.setVisibility(appearance?.visible !== false);
    actor.getProperty().setOpacity(appearance?.opacity ?? 1);
    return;
  }

  applyPlanarImageAppearance({
    actor,
    defaultVOIRange: rendering.defaultVOIRange,
    defaultVOILUTFunction: rendering.defaultVOILUTFunction,
    defaultVOILUT: rendering.defaultVOILUT,
    defaultInvert: rendering.defaultInvert,
    props: {
      interpolationType: InterpolationType.LINEAR,
      ...appearance,
    },
  });
}

async function updateRenderedImage(args: {
  ctx: PlanarVtkImageAdapterContext;
  displaySetId: string;
  image: IImage;
  rendering: PlanarVtkFrameRendering;
  imageIdIndex: number;
  numberOfSlices: number;
  isBetterStage?: boolean;
}): Promise<void> {
  const {
    ctx,
    displaySetId,
    image,
    rendering,
    imageIdIndex,
    numberOfSlices,
    isBetterStage,
  } = args;
  const camera = ctx.viewport.getViewState();
  const { actor, mapper } = rendering;

  // Reuse the existing vtkImageData and replace its scalars in place when the
  // incoming slice matches it (same dimensions / data type / components),
  // mirroring legacy StackViewport._updateActorToDisplayImageId. Allocating a
  // fresh vtkImageData per slice forces VTK to build a new GPU texture on every
  // scroll, and the first render after that swap draws before the new texture
  // has uploaded - a one-frame black flash. Updating the scalars in place keeps
  // the same texture (re-uploaded within the same render), so there is no flash.
  let imageData = rendering.imageData;
  const newImageData = !(
    imageData && canReuseImageDataForImage(imageData, image)
  );

  if (!newImageData) {
    updateVTKImageDataWithCornerstoneImage(imageData, image);
    // Reuse keeps the previous frame's geometry; refresh origin/direction/spacing
    // to the new frame's image plane. Multi-frame stacks (e.g. ultrasound cine)
    // place each frame at a distinct world position and the camera follows that
    // plane on scroll, so a stale origin leaves the actor off the focal plane and
    // the viewport renders black from the second frame onward.
    updateVTKImageDataGeometryFromImage(imageData, image);
  } else {
    imageData = createVTKImageDataFromImage(image);
    mapper.setInputData(imageData);
  }

  rendering.currentImage = image;
  rendering.imageQualityStatus = imageQualityStatusOf(image);
  rendering.fidelityIssues = fidelityIssuesOfImage(image);
  rendering.imageData = imageData;
  rendering.newImageData = newImageData;
  rendering.currentImageIdIndex = imageIdIndex;

  const previousDefaults = {
    voiRange: rendering.defaultVOIRange,
    invert: rendering.defaultInvert,
    voiLUTFunction: rendering.defaultVOILUTFunction,
  };

  rendering.defaultVOIRange = getDefaultImageVOIRange(
    image,
    rendering.appearance
  );
  rendering.defaultVOILUT = getImageVOILUT(image);
  rendering.defaultInvert = getDefaultImageInvert(image);
  rendering.defaultVOILUTFunction = image.voiLUTFunction;
  ctx.viewport.invalidateResolvedView();

  if (imageData.getPointData().getScalars().getNumberOfComponents() > 1) {
    actor.getProperty().setIndependentComponents(false);
  }

  applyFrameAppearance(rendering);

  const projection = resolvePlanarRenderPathProjection({
    ctx,
    displaySetId,
    rendering,
    viewState: camera,
  });

  if (projection) {
    applyPlanarImageActorTransforms(
      ctx,
      displaySetId,
      rendering,
      projection.activeSourceICamera
    );

    if (projection.isSourceBinding) {
      applyPlanarICameraToRenderer({
        renderer: ctx.vtk.renderer,
        activeSourceICamera: projection.resolvedICamera,
      });
    }
  }

  ctx.viewport.notifyDefaultAppearanceOfNewImage?.(
    displaySetId,
    previousDefaults
  );

  // The source moves to the canvas, which shows this image, before a draw
  // uploads the texture that WebGL refuses.
  if (projection?.isSourceBinding && noteImageTextureSize(image)) {
    ctx.viewport.updateRenderingPipeline?.();
  }

  // Only the source binding's slice change should drive the slice scrollbar; an
  // overlay (segmentation) slice update must not emit NEW_IMAGE.
  if (projection?.isSourceBinding) {
    ctx.viewport.notifySourceImagePlaced?.();
    triggerPlanarNewImage(ctx, {
      displaySetId,
      rendering,
      image,
      numberOfSlices,
      isBetterStage,
    });
  }
  ctx.display.requestRender();
}

/**
 * Whether an incoming image can have its scalars written into an existing
 * vtkImageData (reusing the same GPU texture) instead of allocating a new one.
 * Mirrors the safety-critical part of legacy
 * StackViewport._checkVTKImageDataMatchesCornerstoneImage: the in-place scalar
 * set is only valid when dimensions, data type and component count match.
 */
function canReuseImageDataForImage(
  imageData: ReturnType<typeof createVTKImageDataFromImage>,
  image: IImage
): boolean {
  const scalars = imageData.getPointData?.()?.getScalars?.();

  if (!scalars) {
    return false;
  }

  const [xVoxels, yVoxels] = imageData.getDimensions();

  if (xVoxels !== image.columns || yVoxels !== image.rows) {
    return false;
  }

  if (
    scalars.getDataType() !==
    image.voxelManager.getScalarData().constructor.name
  ) {
    return false;
  }

  // The component count must match what the vtkImageData is actually built with
  // (createVTKImageDataFromImage). In this path a color image's vtkImageData is
  // always 3-component: getImageDataMetadata derives numberOfComponents from the
  // photometric interpretation (RGB/YBR -> 3) and updateVTKImageDataWithCornerstoneImage
  // down-converts an RGBA (4-component) source to RGB in place. So the post-transform
  // count is 3 for color and 1 otherwise - do NOT use image.rgba / a raw 4 here, or a
  // fresh RGBA frame (rgba still true, numberOfComponents unset) would mis-report 4,
  // never match the 3-component imageData, and force a recreate (new GPU texture)
  // on every scroll - the one-frame black flash this reuse path exists to prevent.
  const incomingComponents = image.color ? 3 : 1;

  return scalars.getNumberOfComponents() === incomingComponents;
}

/**
 * The caller provides the plane and depth of a world-space overlay. It
 * still needs the source's horizontal scale, including the adjustment for
 * independently rounded canvas dimensions on resize.
 */
function alignWorldImage(
  ctx: PlanarVtkImageAdapterContext,
  rendering: PlanarVtkFrameRendering
): boolean {
  if (!rendering.useWorldCoordinateImageData) return false;
  applyPlanarICameraToActor({
    actor: rendering.actor,
    activeSourceICamera: getPlanarRenderPathActiveSourceICamera(ctx),
  });
  return true;
}

function applyPlanarImageActorTransforms(
  ctx: PlanarVtkImageAdapterContext,
  displaySetId: string,
  rendering: PlanarVtkFrameRendering,
  activeSourceICamera: PlanarResolvedICamera
): void {
  applyPlanarICameraToActor({
    actor: rendering.actor,
    activeSourceICamera,
  });
  // A mask drawn from an acquired image needs the same depth ordering as
  // a resliced mask. Otherwise a PET layer in front of the CT hides it.
  const planeOffset = placeFrameActor(ctx, displaySetId, rendering);

  if (!ctx.viewport.isCurrentDisplaySetId(displaySetId)) {
    updateSliceActorDepthOffset(
      rendering.actor,
      activeSourceICamera,
      getSliceActorDepthOrder(ctx, displaySetId, rendering.actor),
      planeOffset
    );
  } else if (rendering.layerImages) {
    updateSliceActorDepthOffset(rendering.actor);
  }
}

/**
 * Shows a layer only while its image lies on the plane of the source, and lays
 * the image into that plane.
 *
 * @returns How far the image has to move along the view to lie exactly on that
 * plane, where its depth in front of the source counts.
 */
function placeFrameActor(
  ctx: PlanarVtkImageAdapterContext,
  displaySetId: string,
  rendering: PlanarVtkFrameRendering
): number {
  const { actor, appearance, layerImages } = rendering;

  if (!layerImages) {
    return 0;
  }

  const isVisible = appearance?.visible !== false;
  const issues = fidelityIssuesOfImage(rendering.currentImage);

  if (ctx.viewport.isCurrentDisplaySetId(displaySetId)) {
    clearLayerPlace(rendering, issues);
    actor.setVisibility(isVisible);

    if (rendering.isLaidIntoPlane) {
      rendering.isLaidIntoPlane = false;
      updateVTKImageDataGeometryFromImage(
        rendering.imageData,
        rendering.currentImage
      );
    }

    return 0;
  }

  const place = placeLayerImage(
    layerImages,
    rendering,
    ctx.view.activeSourceICamera,
    ctx.viewport.getViewState(),
    issues
  );

  actor.setVisibility(isVisible && place.state === 'shown');

  const camera = getPlanarRenderPathActiveSourceICamera(ctx);

  if (place.state !== 'shown' || !camera) {
    return 0;
  }

  rendering.isLaidIntoPlane = true;

  return layFrameIntoPlane(rendering, camera);
}
