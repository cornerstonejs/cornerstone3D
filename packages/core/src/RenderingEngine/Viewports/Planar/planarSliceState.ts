import { OrientationAxis } from '../../../enums';
import type { IImageVolume, Point3 } from '../../../types';
import {
  getRenderSurfaceForRenderMode,
  isVolumeRenderMode,
} from '../../helpers/renderBackendRegistry';
import {
  normalizePlanarOrientation,
  type SelectedPlanarRenderPath,
} from './planarRenderPathSelector';
import {
  createPlanarCpuVolumeSliceBasis,
  createPlanarVolumeSliceBasis,
  getPointOfTurnedView,
  getVolumeImageIdIndexWorldPoint,
} from './planarSliceBasis';
import type { PlanarPayload, PlanarViewState } from './PlanarViewportTypes';

/**
 * The slice that a source opens on: the first image of a stack, or the one
 * that the mount named, and the slice of a volume by
 * `getOpeningVolumeSlice`.
 *
 * @param args.getCanvasSize - The size of the canvas, read for a volume only.
 */
export function getPlanarOpeningSlice(args: {
  orientation: PlanarViewState['orientation'];
  data: PlanarPayload;
  selectedPath: SelectedPlanarRenderPath;
  getCanvasSize: () => { width: number; height: number };
}): PlanarViewState['slice'] {
  const { orientation, data, selectedPath, getCanvasSize } = args;

  if (!isVolumeRenderMode(selectedPath.renderMode)) {
    return {
      kind: 'stackIndex',
      // A stack opens at slice 0 when no initial index was requested.
      imageIdIndex: data.initialImageIdIndex ?? 0,
    };
  }

  // Matching the acquisition affects the opening slice, but must never
  // erase the requested patient axis in a saved or reused view state.
  const openingOrientation = normalizePlanarOrientation(
    orientation,
    selectedPath.acquisitionOrientation,
    data.imageVolume
  );

  return getOpeningVolumeSlice(
    data,
    selectedPath,
    openingOrientation,
    getCanvasSize
  );
}

function getOpeningVolumeSlice(
  data: PlanarPayload,
  { renderMode }: SelectedPlanarRenderPath,
  orientation: PlanarViewState['orientation'],
  getCanvasSize: () => { width: number; height: number }
): PlanarViewState['slice'] {
  if (!data.imageVolume) {
    return;
  }

  const { height, width } = getCanvasSize();
  const createSliceBasis =
    getRenderSurfaceForRenderMode(renderMode) === 'cpu'
      ? createPlanarCpuVolumeSliceBasis
      : createPlanarVolumeSliceBasis;
  // The acquisition orientation honors an explicitly carried initial slice but
  // otherwise opens on the legacy middle slice, like the reformatted
  // (sagittal/coronal) orientations. "No slice requested" now propagates as
  // undefined all the way from the data provider (it no longer defaults to 0),
  // so we can pass the index through directly: undefined -> middle, while a
  // real carried slice - including an explicit 0 - is honored instead of being
  // collapsed to center.
  const initialImageIdIndex =
    orientation === OrientationAxis.ACQUISITION
      ? data.initialImageIdIndex
      : undefined;

  // An explicit initial slice indexes payload.imageIds (= the volume's
  // imageId list), so anchor it at that slice's exact IJK center. Feeding the
  // index into the slice basis instead would count it in camera order — the
  // acquisition normal is the negated scan axis — and open on the mirrored
  // slice.
  if (typeof initialImageIdIndex === 'number') {
    const sliceWorldPoint = getVolumeImageIdIndexWorldPoint(
      data.imageVolume,
      initialImageIdIndex
    );

    if (sliceWorldPoint) {
      return {
        kind: 'volumePoint',
        sliceWorldPoint,
      };
    }
  }

  const { sliceBasis } = createSliceBasis({
    canvasHeight: height,
    canvasWidth: width,
    imageIdIndex: initialImageIdIndex,
    imageVolume: data.imageVolume,
    orientation,
  });

  return {
    kind: 'volumePoint',
    sliceWorldPoint: [...sliceBasis.sliceCenterWorld] as Point3,
  };
}

/**
 * The slice of a view state whose orientation changed: its point, moved
 * onto a slice of the new plane (`getPointOfTurnedView`), as the 5.x volume
 * viewport placed the view after a turn. A source drawn from its images is
 * placed when it moves to its volume (`getPlanarViewStateOnVolumePath`).
 *
 * @param imageVolume - The volume that the source is cut from, if any.
 */
export function getPlanarSliceOfTurnedView(
  { slice, orientation }: PlanarViewState,
  imageVolume: IImageVolume | undefined
): PlanarViewState['slice'] {
  // The cache deletes the image data of a volume that it removes.
  if (
    slice?.kind !== 'volumePoint' ||
    !imageVolume?.imageData ||
    imageVolume.imageData.isDeleted?.()
  ) {
    return slice;
  }

  return {
    kind: 'volumePoint',
    sliceWorldPoint: getPointOfTurnedView(
      imageVolume,
      orientation,
      slice.sliceWorldPoint
    ),
  };
}

/**
 * The slice and the orientation of the view state of a source that moves
 * from the frame path to the volume path. The slice becomes the world point of
 * the image on display, by its place in the volume: the volume sorts its
 * images by position, so the index of the image can be another. A slice
 * that a caller gave as a world point meanwhile stays. An orientation
 * name that the frame path drew as the plane of the images becomes
 * ACQUISITION, so the volume shows the images as they were shown.
 *
 * @param args.showsPlaneOfImages - Whether an orientation name is the plane of
 * the images.
 * @param args.imageId - The image on display.
 * @param args.getFocalPoint - The focal point of the view, for a volume that
 * does not hold that image.
 */
export function getPlanarViewStateOnVolumePath(args: {
  viewState: PlanarViewState;
  imageVolume: IImageVolume | undefined;
  imageId: string;
  showsPlaneOfImages: (orientation: PlanarViewState['orientation']) => boolean;
  getFocalPoint: () => Point3 | undefined;
}): Partial<PlanarViewState> {
  const { viewState, imageVolume, imageId, showsPlaneOfImages } = args;
  const { slice, orientation } = viewState;
  const patch: Partial<PlanarViewState> = {};
  const volumeImageIdIndex = imageVolume?.imageIds?.indexOf(imageId);
  const sliceWorldPoint =
    imageVolume && volumeImageIdIndex >= 0
      ? getVolumeImageIdIndexWorldPoint(imageVolume, volumeImageIdIndex)
      : args.getFocalPoint();

  if (typeof orientation === 'string' && showsPlaneOfImages(orientation)) {
    patch.orientation = OrientationAxis.ACQUISITION;
  }

  if (slice?.kind !== 'volumePoint' && sliceWorldPoint) {
    patch.slice = {
      kind: 'volumePoint',
      sliceWorldPoint: imageVolume
        ? getPointOfTurnedView(
            imageVolume,
            patch.orientation ?? orientation,
            sliceWorldPoint
          )
        : ([...sliceWorldPoint] as Point3),
    };
  }

  return patch;
}
