import { OrientationAxis } from '../../../enums';
import type { FidelityIssue, Point3 } from '../../../types';
import {
  ImagesByPlace,
  type ImagePlace,
  type ViewedPlane,
} from '../../../utilities/imagesByPlace';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import type { RenderingFidelity } from '../ViewportArchitectureTypes';
import type { PlanarPayload, PlanarViewState } from './PlanarViewportTypes';

type PlanarLayerRendering = Pick<
  RenderingFidelity,
  'excludeFromFidelity' | 'fidelityIssues'
> & {
  currentImageIdIndex: number;
  appearance?: { visible?: boolean; slabThickness?: number };
};

/**
 * The images of a display set that is mounted on its images, for the time that
 * it is a layer. Undefined for one image, as a tool adds it for the slice on
 * display: it shows whatever the source shows. Undefined too for the acquired
 * frames of a volume, which the path of that volume chooses.
 */
export function createLayerImages({
  imageIds,
  imageData,
  imageVolume,
  useWorldCoordinateImageData,
}: Pick<
  PlanarPayload,
  'imageIds' | 'imageData' | 'imageVolume' | 'useWorldCoordinateImageData'
>): ImagesByPlace | undefined {
  return imageIds.length > 1 &&
    !imageData &&
    !imageVolume &&
    !useWorldCoordinateImageData
    ? new ImagesByPlace(imageIds)
    : undefined;
}

/**
 * Sets on the rendering of a layer whether it draws its image on the plane of
 * the source. A layer that cannot show the plane at all, or that shows one image
 * where its slab holds more, is a display issue, which the fidelity of the
 * viewport tells (FIDELITY-STATE-13).
 *
 * @param imageIssues - The fidelity issues of the image itself
 */
export function placeLayerImage(
  layerImages: ImagesByPlace,
  rendering: PlanarLayerRendering,
  plane: ViewedPlane | undefined,
  viewState: PlanarViewState | undefined,
  imageIssues: FidelityIssue[] | undefined
): ImagePlace {
  const place = layerImages.getPlaceOfImage(
    rendering.currentImageIdIndex,
    plane,
    viewState
  );

  clearLayerPlace(rendering, imageIssues);

  const { visible, slabThickness } = rendering.appearance ?? {};
  const isShown = place.state === 'shown';

  if (visible === false) {
    rendering.excludeFromFidelity = !isShown;
  } else if (place.state === 'otherPlane') {
    rendering.fidelityIssues = [
      {
        code: 'planeNotInLayer',
        message:
          'A layer is not shown in this plane, because its images do not form a regular volume.',
      },
    ];
  } else if (
    layerImages.hasMoreImagesInDepth(
      isShown ? rendering.currentImageIdIndex : undefined,
      plane,
      resolveSlabThickness(slabThickness),
      viewState
    )
  ) {
    rendering.fidelityIssues = [
      ...(isShown ? (imageIssues ?? []) : []),
      {
        code: 'slabNotInLayer',
        message:
          'A layer shows one image and not its slab, because its images do not form a regular volume.',
      },
    ];
  } else {
    rendering.excludeFromFidelity = !isShown;
  }

  return place;
}

/**
 * The view state of a layer that becomes the source, so that the viewport stays
 * on its place. The slice of the source before is an index of the images of
 * that source, and says nothing of the slices of another series. A layer that
 * is drawn from its images goes to the image nearest to that place, and to the
 * plane of its images when the source showed another one.
 *
 * @param plane - The plane that the source before showed
 */
export function getViewStateOfNextSource(
  rendering: { layerImages?: ImagesByPlace; currentImageIdIndex: number },
  isVolume: boolean,
  plane: ViewedPlane | undefined,
  viewState: PlanarViewState
): Partial<PlanarViewState> {
  if (isVolume) {
    return plane?.focalPoint && viewState.slice?.kind === 'stackIndex'
      ? {
          slice: {
            kind: 'volumePoint',
            sliceWorldPoint: [...plane.focalPoint] as Point3,
          },
        }
      : {};
  }

  if (!rendering.layerImages) {
    return {};
  }

  const nearest = rendering.layerImages.getNearestImageIdIndex(
    plane,
    viewState
  );

  return {
    slice: {
      kind: 'stackIndex',
      imageIdIndex: nearest ?? rendering.currentImageIdIndex,
    },
    ...(nearest === undefined && { orientation: OrientationAxis.ACQUISITION }),
  };
}

/**
 * Drops the image that a layer drawn from its images waits for, as the layer
 * becomes the source: it is the one of the place that the source before was on
 * its way to. The image on display stays, and is not asked for again.
 */
export function dropAwaitedLayerImage(rendering: {
  loadRequestId?: number;
  lastRequestedImageIdIndex?: number;
}): void {
  if (rendering.lastRequestedImageIdIndex !== undefined) {
    rendering.loadRequestId++;
    rendering.lastRequestedImageIdIndex = undefined;
  }
}

/** Undoes `placeLayerImage`, as for a layer that becomes the source. */
export function clearLayerPlace(
  rendering: PlanarLayerRendering,
  imageIssues: FidelityIssue[] | undefined
): void {
  rendering.excludeFromFidelity = false;
  rendering.fidelityIssues = imageIssues;
}
