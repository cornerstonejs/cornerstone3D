import { resolveVOILUTSequenceToApply } from '../../helpers/planarImageRendering';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import { Events, ImageQualityStatus, MetadataModules } from '../../../enums';
import type { VOILUTFunctionType } from '../../../enums';
import * as metaData from '../../../metaData';
import type { CPUFallbackLUT, IImageVolume, VOIRange } from '../../../types';
import { deepEqual } from '../../../utilities/deepEqual';
import { coreLog } from '../../../utilities/logger';
import sortImageIdsAndGetSpacing from '../../../utilities/sortImageIdsAndGetSpacing';
import {
  getDeliveredVolumeImageVOIRange,
  getVolumeImageVOIRange,
  getDefaultVolumeVOISync,
} from '../../helpers/setDefaultVolumeVOI';
import { subscribeToVolumeEvents } from '../../helpers/volumeStrategyLifecycle';
import { getShownVolume } from '../volumeDimensionGroup';
import type {
  PlanarDisplaySetAppearance,
  PlanarViewportRenderContext,
} from './PlanarViewportTypes';

const log = coreLog.getLogger(
  'RenderingEngine',
  'planarVolumeDefaultAppearance'
);

/**
 * The default appearance of a display set on a volume path, which its
 * rendering keeps: the window, the invert and the VOI LUT function that the
 * slices are drawn with where the appearance sets none.
 */
export type PlanarVolumeDefaults = {
  defaultVOIRange?: VOIRange;
  /** The alternative window when a VOI LUT Sequence is disabled. */
  defaultWindowRange?: VOIRange;
  /** True when the canonical middle image is MONOCHROME1. */
  defaultInvert?: boolean;
  /** The VOI LUT function of the metadata of the canonical middle image. */
  defaultVOILUTFunction?: VOILUTFunctionType;
  defaultVOILUT?: CPUFallbackLUT;
};

/**
 * The defaults of a mount (`getPlanarVolumeDefaults`), with the canonical
 * middle image and whether the window still waits for its pixels.
 */
export type PlanarVolumeMountDefaults = PlanarVolumeDefaults & {
  middleImageId?: string;
  /** Only an automatic pixel range can change when a better frame arrives. */
  watchPixelRange?: boolean;
  /**
   * True when the window is the one of the canonical middle image; false
   * when it is provisional until that image arrives
   * (`watchPlanarVolumeDefaults`).
   */
  settled: boolean;
  /** The streaming loader may not have delivered the VOI module at mount. */
  loading?: boolean;
};

/** The canonical middle image of each volume, found once. */
const middleImageIds = new WeakMap<IImageVolume, string | undefined>();

/**
 * The canonical middle image of a volume, whose window, invert and VOI LUT
 * function are the defaults of every slice, plane and dimension group of
 * the volume on a volume path.
 *
 * - A volume of one dimension group: the images sorted along the scan axis
 *   (`sortImageIdsAndGetSpacing`), then the image at half their count,
 *   rounded down. A list in the reverse order gives the same image, for an
 *   even count too.
 * - A dynamic volume: its images split into dimension groups
 *   (`splitImageIdsBy4DTags`), the group at half the number of groups,
 *   rounded down, then the middle image of that group as above. Images that
 *   do not split are taken as one group.
 *
 * Images without an image plane keep the order of the list.
 *
 * @param imageVolume - The volume.
 * @returns The image id, or undefined for a volume without images.
 */
export function getCanonicalMiddleImageId(
  imageVolume: IImageVolume
): string | undefined {
  if (middleImageIds.has(imageVolume)) {
    return middleImageIds.get(imageVolume);
  }

  const { imageIds } = imageVolume;
  let middleImageId: string | undefined;

  if (imageIds?.length) {
    const groups = imageVolume.isDynamicVolume?.()
      ? metadataUtilities.splitImageIdsBy4DTags(imageIds).imageIdGroups
      : [imageIds];
    const sortedImageIds = getSortedImageIds(
      groups[Math.floor(groups.length / 2)]
    );

    middleImageId = sortedImageIds[Math.floor(sortedImageIds.length / 2)];
  }

  middleImageIds.set(imageVolume, middleImageId);

  return middleImageId;
}

function getSortedImageIds(imageIds: string[]): string[] {
  try {
    return sortImageIdsAndGetSpacing([...imageIds]).sortedImageIds;
  } catch {
    return imageIds;
  }
}

/**
 * The default appearance of a display set on a volume path, as far as it is
 * known at the mount, from the canonical middle image
 * (`getCanonicalMiddleImageId`). The window is the one of its metadata, else
 * 0 to 5 for a PT volume in SUV, else the range of its values when the
 * volume has it now. Else the window is provisional, the range of the
 * values of the images that arrived, and `settled` is false. The labelmap
 * of a segmentation has no defaults: its style colours it.
 *
 * @param imageVolume - The volume of the display set.
 * @param isSegmentationOverlay - Whether the display set is a labelmap.
 */
export function getPlanarVolumeDefaults(
  imageVolume: IImageVolume,
  isSegmentationOverlay: boolean
): PlanarVolumeMountDefaults {
  if (isSegmentationOverlay) {
    return { settled: true };
  }

  const middleImageId = getCanonicalMiddleImageId(imageVolume);
  const imagePixelModule = middleImageId
    ? metaData.get(MetadataModules.IMAGE_PIXEL, middleImageId)
    : undefined;
  const voi = getDefaultVolumeVOISync(imageVolume, middleImageId);
  const settledRange =
    getUsableRange(voi?.voiRange) ??
    (middleImageId
      ? getUsableRange(
          getDeliveredVolumeImageVOIRange(imageVolume, middleImageId)
        )
      : undefined);

  return {
    middleImageId,
    watchPixelRange: !!middleImageId && !getUsableRange(voi?.voiRange),
    defaultVOIRange: settledRange ?? getVolumeVoxelRange(imageVolume),
    defaultWindowRange: fallbackWindow(voi, imageVolume, middleImageId),
    defaultInvert:
      imagePixelModule?.photometricInterpretation === 'MONOCHROME1',
    defaultVOILUTFunction: voi?.voiLUTFunction,
    defaultVOILUT: voi?.voiLUT,
    settled: Boolean(settledRange) || !middleImageId,
    loading: imageVolume.loadStatus?.loaded === false,
  };
}

/**
 * Sets the window of a display set on a volume path whose defaults are not
 * settled (`getPlanarVolumeDefaults`), without holding its mount:
 *
 * - while the window is provisional and empty, the first volume data that
 *   gives a range of values sets it to that range, so the first slice that
 *   arrived draws at once. The range is that of the dimension group that the
 *   pane shows;
 * - from the first frame after the bind, it waits for the canonical middle
 *   image as `getDefaultVolumeVOIRange` waits for its middle image, sets the
 *   window to the range of its values (0 to 5 for a PT volume in SUV) once,
 *   draws the display set again with it and fires
 *   `DISPLAY_SET_APPEARANCE_CHANGED` once with cause `'default'`, unless the
 *   appearance sets a window, which then stays on display.
 *
 * An image that does not load keeps the provisional window.
 *
 * @param args.reapply - Draws the display set with its appearance again.
 * @returns The function that stops it, for the removal of the display set.
 */
export function watchPlanarVolumeDefaults(args: {
  defaults: PlanarVolumeMountDefaults;
  ctx: Pick<PlanarViewportRenderContext, 'viewport' | 'display'>;
  displaySetId: string;
  volumeId: string;
  imageVolume: IImageVolume;
  rendering: PlanarVolumeDefaults;
  reapply: () => void;
}): () => void {
  const {
    ctx,
    displaySetId,
    imageVolume,
    defaults: { middleImageId, settled, loading },
    rendering,
    reapply,
  } = args;
  let active = true;
  // Resolve the shape only at mount and at the end of streaming. Scrolling
  // and resampling must never query metadata. A late sequence can change the
  // curve even when the numeric range did not change.
  let rangeResolved = settled;
  let awaitingLoad = loading;
  const middleIndex = args.defaults.watchPixelRange
    ? imageVolume.imageIds.indexOf(middleImageId)
    : -1;
  let quality =
    middleIndex >= 0 ? imageVolume.getImageQuality?.(middleIndex) : undefined;

  function applyDefaults(
    range: VOIRange | undefined,
    voi?: ReturnType<typeof getDefaultVolumeVOISync>
  ) {
    if (!active) return;
    if (range) rangeResolved = true;
    const rangeChanged =
      range &&
      (range.lower !== rendering.defaultVOIRange?.lower ||
        range.upper !== rendering.defaultVOIRange?.upper);
    const shapeChanged =
      voi &&
      (voi.voiLUTFunction !== rendering.defaultVOILUTFunction ||
        voi.voiLUT !== rendering.defaultVOILUT);
    const windowRange = fallbackWindow(voi, imageVolume, middleImageId);
    const windowChanged =
      voi &&
      (windowRange?.lower !== rendering.defaultWindowRange?.lower ||
        windowRange?.upper !== rendering.defaultWindowRange?.upper);
    if (!rangeChanged && !shapeChanged && !windowChanged) return;
    const previousDefaults = {
      voiRange: rendering.defaultVOIRange,
      invert: rendering.defaultInvert,
      voiLUTFunction: rendering.defaultVOILUTFunction,
    };
    if (range) rendering.defaultVOIRange = { ...range };
    if (voi) {
      rendering.defaultVOILUTFunction = voi.voiLUTFunction;
      rendering.defaultVOILUT = voi.voiLUT;
      rendering.defaultWindowRange = windowRange;
    }
    reapply();
    ctx.viewport.notifyDefaultAppearanceOfNewImage?.(
      displaySetId,
      previousDefaults
    );
    ctx.display.requestRender();
  }

  function deliveredRange() {
    return middleIndex >= 0
      ? getUsableRange(
          getDeliveredVolumeImageVOIRange(imageVolume, middleImageId)
        )
      : undefined;
  }

  const removeVolumeSubscriptions = subscribeToVolumeEvents(
    args.volumeId,
    (eventType) => {
      if (!active || eventType === Events.VOLUME_TEXTURE_LIMITS_CHANGED) return;
      if (awaitingLoad && eventType === Events.IMAGE_VOLUME_LOADING_COMPLETED) {
        awaitingLoad = false;
        const finalVOI = getDefaultVolumeVOISync(imageVolume, middleImageId);
        applyDefaults(
          getUsableRange(finalVOI?.voiRange) ?? deliveredRange(),
          finalVOI
        );
        removeVolumeSubscriptions();
        return;
      }
      // Check one quality flag per delivery, without rereading metadata or
      // scanning pixel data for unrelated slices.
      if (middleIndex >= 0 && awaitingLoad) {
        const next = imageVolume.getImageQuality?.(middleIndex);
        if (
          next >= ImageQualityStatus.SUBRESOLUTION &&
          next > (quality ?? -1)
        ) {
          quality = next;
          applyDefaults(deliveredRange());
        }
      }
      if (!rendering.defaultVOIRange) {
        rendering.defaultVOIRange = getVolumeVoxelRange(
          getShownVolume(imageVolume, ctx.viewport.getViewState())
        );
        if (rendering.defaultVOIRange) reapply();
      }
    }
  );
  const settle = (range: VOIRange | undefined) => {
    if (!awaitingLoad) removeVolumeSubscriptions();
    if (!rangeResolved) applyDefaults(getUsableRange(range));
  };
  const start = () => {
    getVolumeImageVOIRange(imageVolume, middleImageId).then(settle, (error) => {
      if (!awaitingLoad) removeVolumeSubscriptions();
      log.debug('The canonical middle image gave no window', error);
    });
  };
  const cancelStart = settled
    ? undefined
    : ctx.display.scheduleBeforeRender
      ? ctx.display.scheduleBeforeRender(start)
      : (start(), undefined);

  return () => {
    active = false;
    cancelStart?.();
    removeVolumeSubscriptions();
  };
}

function fallbackWindow(
  voi: ReturnType<typeof getDefaultVolumeVOISync>,
  volume: IImageVolume,
  imageId?: string
): VOIRange | undefined {
  if (!voi?.voiLUT) return;
  return (
    voi.windowRange ??
    (imageId ? getDeliveredVolumeImageVOIRange(volume, imageId) : undefined)
  );
}

/** Select the actual default window without replacing an explicit user VOI. */
export function getPlanarDefaultVOIRange(
  rendering: PlanarVolumeDefaults & { appearance?: PlanarDisplaySetAppearance }
): VOIRange | undefined {
  if (
    rendering.defaultWindowRange &&
    !resolveVOILUTSequenceToApply({
      defaultVOILUT: rendering.defaultVOILUT,
      defaultVOILUTFunction: rendering.defaultVOILUTFunction,
      props: rendering.appearance,
    })
  )
    return rendering.defaultWindowRange;
  return rendering.defaultVOIRange;
}

/**
 * The appearance that a volume path draws with: the appearance over the
 * default invert and VOI LUT function of its rendering. The window stays
 * apart: the paths take the default window where the appearance has none.
 */
export function withPlanarVolumeDefaults(
  rendering: PlanarVolumeDefaults & { appearance?: PlanarDisplaySetAppearance }
): (PlanarDisplaySetAppearance & { voiLUT?: CPUFallbackLUT }) | undefined {
  const { appearance, defaultInvert, defaultVOILUTFunction } = rendering;

  if (
    !rendering.defaultVOILUT &&
    defaultInvert === undefined &&
    defaultVOILUTFunction === undefined
  ) {
    return appearance;
  }

  return {
    ...appearance,
    invert: appearance?.invert ?? defaultInvert,
    voiLUTFunction: appearance?.voiLUTFunction ?? defaultVOILUTFunction,
    ...(rendering.defaultVOILUT
      ? {
          voiLUT: resolveVOILUTSequenceToApply({
            defaultVOILUT: rendering.defaultVOILUT,
            defaultVOILUTFunction,
            props: appearance,
          }),
        }
      : {}),
  };
}

/**
 * The range of the values of the images of a volume that arrived, as its
 * voxel manager knows it, or undefined while it gives no range.
 */
function getVolumeVoxelRange(imageVolume: IImageVolume): VOIRange | undefined {
  const range = imageVolume.voxelManager?.getRange?.();

  return range?.length === 2 && range[1] > range[0]
    ? getUsableRange({ lower: range[0], upper: range[1] })
    : undefined;
}

/** The range when both ends are finite numbers and not both 0. */
function getUsableRange(range: VOIRange | undefined): VOIRange | undefined {
  if (
    !range ||
    !Number.isFinite(range.lower) ||
    !Number.isFinite(range.upper) ||
    (range.lower === 0 && range.upper === 0)
  ) {
    return;
  }

  return range;
}

const DEFAULT_KEYS = ['voiRange', 'invert', 'voiLUTFunction'] as const;

type DefaultAppearance = Pick<
  PlanarDisplaySetAppearance,
  (typeof DEFAULT_KEYS)[number]
>;

/**
 * The keys whose value on display changed with the defaults of the data, as a
 * new image of a stack brings them: the key is not set for the display set, and
 * its default now is another than before. The window of an image without one (no
 * range, or a range whose upper end is below its lower end) does not count.
 */
export function getChangedDefaultAppearanceKeys(
  previousDefaults: DefaultAppearance,
  defaults: DefaultAppearance,
  overrides: DefaultAppearance
): Array<keyof DefaultAppearance> {
  const previous = {
    ...previousDefaults,
    invert: previousDefaults.invert ?? false,
  };
  const range = defaults.voiRange;

  return DEFAULT_KEYS.filter(
    (key) =>
      overrides[key] === undefined && !deepEqual(defaults[key], previous[key])
  ).filter(
    (key) => key !== 'voiRange' || (range && range.upper >= range.lower)
  );
}
