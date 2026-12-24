import { vec3 } from 'gl-matrix';
import cache from '../../../cache/cache';
import { resolveVolumeLoader } from '../../../internal/volumeLoaderRegistry';
import splitImageIdsBy4DTags from '../../../utilities/splitImageIdsBy4DTags';
import { getDimensionGroupGrid } from '../../../loaders/getDimensionGroupGrid';
import {
  DYNAMIC_VOLUME_LOADER_SCHEME,
  cornerstoneStreamingDynamicImageVolumeLoader,
} from '../../../loaders/cornerstoneStreamingDynamicImageVolumeLoader';
import { getVolumeTextureDataType } from '../../../cache/volumeDataType';
import { BlendModes, OrientationAxis, RenderBackends } from '../../../enums';
import { hasImageOverTextureSize } from './planarImageTextureLimit';
import { PlanarRenderModeId } from './planarRenderModeIds';
import type { RenderBackendValue } from '../../../enums';
import {
  getConfiguration,
  getEffectiveRenderBackend,
  getLossyDownsampling,
  getRenderBackend,
  hasLostContext,
  hasVolumeTextureFailed,
} from '../../../init';
import * as metaData from '../../../metaData';
import { MPR_CAMERA_VALUES } from '../../../constants';
import {
  getRenderBackendDefinition,
  getRenderModeForBackend,
  getRenderSurfaceForRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { RenderBackendSlot } from '../../helpers/renderBackendRegistry';
import resolveDisplaySetVolumeId from '../../helpers/resolveDisplaySetVolumeId';
import toCacheVolumeId from '../../helpers/toCacheVolumeId';
import {
  getTextureSetNeed,
  gpuSettingsReductionFactors,
  volumeTextureReductionFactors,
} from '../../helpers/volumeRenderStrategy';
import volumeTextureStore from '../../../cache/volumeTextureStore';
import { getOwnDimensionGroupNumber } from '../volumeDimensionGroup';
import {
  getActiveGpuSettings,
  gpuSettingsForRender,
} from '../../../utilities/gpuSettingsPresets';
import { deriveBoxAverageGrid } from '../../../utilities/voxelGrid';
import type { EffectiveRenderBackend } from '../../../types/RenderBackendRegistry';
import {
  isRegularVolumeGrid,
  isValidVolume,
} from '../../../utilities/isValidVolume';
import {
  areSlicesOnGrid,
  countPositionsOfRepeatedScans,
  haveSameSliceRange,
  holdsImagesNearTheirPlace,
  sliceGridStatus,
} from '../../../internal/sliceGrid';
import isEqual from '../../../utilities/isEqual';
import { getRenderingCapabilities } from '../../../utilities/renderingCapabilities';
import type { RenderingCapabilities } from '../../../utilities/renderingCapabilities';
import {
  getSlabSampleCount,
  getSlabStep,
  RAY_AXIS_TOLERANCE,
} from '../../../utilities/slabSampling';
import { getPlanarViewStateVectors } from './planarOrientationVectors';
import { getVolumeSlabGeometry } from '../../../utilities/volumeSliceGeometry';
import { isAcquisitionPlaneNormal } from '../../../utilities/isAcquisitionPlaneNormal';
import { getOrientationAxes } from '../../../utilities/imageFrame';
import { getOrientationFromScanAxisNormal } from '../../helpers/getCameraVectors';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import { isSegmentationOverlayData } from '../renderingFidelity';
import type { BindingRole } from '../ViewportArchitectureTypes';
import type {
  IDynamicImageVolume,
  IImageVolume,
  Mat3,
  Point3,
} from '../../../types';
import type {
  PlanarViewState,
  PlanarEffectiveRenderMode,
  PlanarOrientation,
  PlanarDisplaySetDescriptor,
  RenderPlanReason,
} from './PlanarViewportTypes';

/**
 * A render mode and the reason of the decision that chose it, undefined for
 * the plain paths: the images, or a plane cut on the CPU with no slab.
 */
export type PlanarRenderModeDecision = {
  renderMode: PlanarEffectiveRenderMode;
  reason?: RenderPlanReason;
};

export interface SelectedPlanarRenderPath extends PlanarRenderModeDecision {
  acquisitionOrientation?: PlanarViewState['orientation'];
  volumeId: string;
}

export interface PlanarRenderPathDecisionOptions {
  orientation?: PlanarOrientation;
  /** Device pixels in the viewport, for the final full-resolution cut. */
  screenPixels?: number;
  /**
   * Set by the viewport, never by an application: the display set is on the
   * volume path already (a mounted display set never goes back to the frame
   * path), moves to it (`PlanarViewport.ensureVolume`), or is an overlay of a
   * source on the volume path. The decision then takes the volume path
   * whatever the orientation, when the images form a volume.
   */
  preferVolumePath?: boolean;
  /** The volume id of the mount options (see `PlanarMountOptions.volumeId`). */
  volumeId?: string;
  /**
   * Per-mount render backend override. 'cpu' and 'gpu' pin this dataset to
   * that backend; 'auto' resolves from the capability detection regardless of
   * the global pin. When omitted, the global
   * rendering.planar.renderBackend configuration decides.
   */
  renderBackend?: RenderBackendValue;
  /**
   * Lets the volume slice path of a source draw the acquired frames in the
   * acquisition plane when the GPU texture of that volume is reduced (see
   * `canDrawAcquiredFrames`). The volume slice shows for a slab thicker than
   * one acquired slice, and for a blend mode other than composite. The
   * viewport sets this for its source data only.
   */
  preferAcquiredFrames?: boolean;
  /** The slab thickness of the data, in mm. */
  slabThickness?: number;
  /** The blend mode of the data. */
  blendMode?: BlendModes;
  /** Omit to inherit the global planar texture mode. */
  textureMode?: import('../../../types').TextureMode;
  /** Only the engine whose context timed out needs a temporary fallback. */
  renderingEngineId?: string;
  /**
   * Set by the viewport, never by an application: its WebGL draw threw
   * (`recordFailedDraw`), so 'auto' resolves to the CPU for it.
   */
  drawFailed?: boolean;
  /**
   * The role of the data set; a segmentation overlay samples on the CPU only
   * when the texture budget has no room for it.
   */
  role?: BindingRole;
  /** The viewport, whose own dimension group has a 3D texture of its own. */
  viewportId?: string;
  /** The dimension group of its own that the viewport shows, from 1. */
  dimensionGroupNumber?: number;
  /**
   * Set by the viewport, never by an application: the display set draws a
   * slab from the 3D texture and its slab changed a moment ago
   * (`PlanarGpuSlabHolds`). A slab that the CPU would
   * compute then stays on the 3D texture, so a slab handle dragged back and
   * forth over `rendering.planar.cpuSlab.maxThicknessMm` mounts the 3D
   * texture once and does not free it at every step.
   */
  holdsGpuSlab?: boolean;
}

/**
 * The most voxel samples that one sampled slice of the screen grid may take
 * at rest on the CPU (`PlanarSliceSampler.sampleFiner`): 5 million, about 50
 * ms at the 8 to 12 ns per sample measured for sampleVolumeGrid.
 */
export const MAX_CPU_SLICE_SAMPLES = 5_000_000;

/**
 * Automatic routing prefers 2D textures for slabs within both bounds.
 * The limits describe the physical depth in mm and the estimated work
 * in voxel samples across the principal projections and the current cut.
 */
export const DEFAULT_CPU_SLAB_MAX_THICKNESS_MM = 10;
export const DEFAULT_CPU_SLAB_MAX_VOXEL_SAMPLES = 25_000_000;

export function getCpuSlabBounds(): {
  maxThicknessMm: number;
  maxVoxelSamples: number;
} {
  const cpuSlab = getConfiguration().rendering?.planar?.cpuSlab;

  return {
    maxThicknessMm:
      cpuSlab?.maxThicknessMm ?? DEFAULT_CPU_SLAB_MAX_THICKNESS_MM,
    maxVoxelSamples:
      cpuSlab?.maxVoxelSamples ?? DEFAULT_CPU_SLAB_MAX_VOXEL_SAMPLES,
  };
}

type SlabView = Pick<
  PlanarRenderPathDecisionOptions,
  'orientation' | 'screenPixels'
>;
type SlabGrid = Pick<IImageVolume, 'dimensions' | 'spacing'> | IImageVolume;

/** Keep the principal estimate stable across cardinal views. On an oblique
 * cut, also budget the denser ray through the native grid and the final
 * screen grid. Neither estimate needs to read or allocate any voxels. */
export function getCpuSlabWork(
  volume: SlabGrid,
  slabThickness?: number,
  view?: SlabView
): number {
  const thickness = resolveSlabThickness(slabThickness);
  const [columns, rows, slices] = volume.dimensions;
  const sliceAreas = [rows * slices, columns * slices, columns * rows];
  let work = 0;

  for (let axis = 0; axis < 3; axis++) {
    const samples = getSlabSampleCount(
      volume,
      thickness,
      volume.spacing[axis],
      axis
    );

    work = Math.max(work, sliceAreas[axis] * samples);
  }

  if (
    !view?.orientation ||
    !('imageData' in volume) ||
    !hasSlab(volume, thickness)
  ) {
    return work;
  }
  const { imageData } = volume;
  const matrix = imageData?.getWorldToIndex?.();
  if (!matrix || !volume.direction) return work;
  const normal = getPlanarViewStateVectors({
    imageVolume: volume,
    orientation: view.orientation,
  })?.viewPlaneNormal;
  if (!normal || !vec3.length(normal)) return work;
  // Only the linear part transforms a displacement. In particular a named
  // axial view can be oblique in the voxel grid of a tilted acquisition.
  const [x, y, z] = vec3.normalize([0, 0, 0], normal);
  const step = [0, 1, 2].map(
    (i) => matrix[i] * x + matrix[i + 4] * y + matrix[i + 8] * z
  ) as Point3;
  const [i, j, k] = step.map(Math.abs);
  const fastest = Math.max(i, j, k);
  if (i + j + k - fastest <= RAY_AXIS_TOLERANCE * fastest) return work;

  // The sides of a slab reach beyond the cut of its plane.
  const cut = getVolumeSlabGeometry(
    volume,
    {
      viewPlaneNormal: normal,
      focalPoint: imageData.getCenter?.() as Point3,
    },
    {},
    thickness
  );
  const pixels = Math.max(
    ...sliceAreas,
    view.screenPixels ?? 0,
    cut ? cut.width * cut.height : 0
  );
  return Math.max(
    work,
    pixels * getSlabSampleCount(volume, thickness, getSlabStep(step))
  );
}

/**
 * Return the first automatic routing limit exceeded by this slab. A single
 * plane bypasses both limits. Hardware constraints can still require CPU
 * sampling when the estimate favors a 3D texture.
 */
export function getCpuSlabLimit(
  volume: SlabGrid,
  slabThickness?: number,
  view?: SlabView
): 'slab' | 'slabWork' | undefined {
  const { maxThicknessMm, maxVoxelSamples } = getCpuSlabBounds();

  if (!(resolveSlabThickness(slabThickness) <= maxThicknessMm)) {
    return 'slab';
  }

  return getCpuSlabWork(volume, slabThickness, view) > maxVoxelSamples
    ? 'slabWork'
    : undefined;
}

/** A thickness up to the smallest spacing keeps the single-plane convention. */
export function hasSlab(
  volume: Pick<IImageVolume, 'spacing'>,
  slabThickness?: number
): boolean {
  return resolveSlabThickness(slabThickness) > Math.min(...volume.spacing);
}

/**
 * The facts of one layer (display set) that the device rules of the GPU
 * volume path read.
 */
export type PlanarLayerFacts = {
  /** The array type of the voxels of the layer, such as 'Float32Array'. */
  arrayType?: string;
  /** The edges of the 3D texture that the GPU volume path would make. */
  textureDimensions?: Point3;
  /**
   * True when the GPU settings would reduce that texture and the application
   * did not ask for reduced textures (`rendering.lossyDownsampling.final`).
   */
  wouldReduce?: boolean;
  /** True when the 3D texture of the layer failed on this page. */
  failed?: boolean;
  /** True when the texture budget has no room for the 3D texture. */
  overBudget?: boolean;
};

/**
 * Why the GPU volume path (`vtkVolumeSlice`) cannot draw a layer exactly on
 * this device, or undefined when it can. That path holds the voxels of the
 * layer in a 3D texture of their own type. The rules, in this order:
 * - `textureFailed`: the 3D texture of the layer failed on this page
 *   (`recordVolumeTextureFailure`), and only `retryGpu` or a new page load
 *   lets it try again;
 * - `textureSize`: an edge of the texture is larger than the largest 3D
 *   texture of the device (`max3DTextureSize`, not limited when unknown);
 * - `textureReduced`: the GPU settings would reduce the texture, which shows
 *   other pixels than the data; an application that turned on reduced
 *   textures keeps them, so this fact is false then;
 * - `textureBudget`: the texture budget of the application has no room for the
 *   texture, which a later release can change;
 * - `floatFilter`: the texture is a 32-bit float texture
 *   (`holdsFloatTexture`) and the capability profile says `floatLinear` is
 *   false (Safari on iOS). Such a texture is drawn with nearest filtering,
 *   with the right values but not smoothed.
 *
 * Without a profile of a WebGL2 context the GPU path is not limited here.
 *
 * @param layer - The facts of the layer
 * @param capabilities - The capability profile of the device
 */
export function getGpuVolumePathLimit(
  layer: PlanarLayerFacts,
  capabilities: Pick<RenderingCapabilities, 'webgl' | 'floatLinear'> &
    Partial<
      Pick<
        RenderingCapabilities,
        'max3DTextureSize' | 'norm16' | 'norm16Linear'
      >
    >
): RenderPlanReason | undefined {
  if (!capabilities.webgl) {
    return undefined;
  }

  if (layer.failed) {
    return 'textureFailed';
  }

  const max3DTextureSize = capabilities.max3DTextureSize ?? 0;

  if (
    max3DTextureSize > 0 &&
    layer.textureDimensions?.some((edge) => edge > max3DTextureSize)
  ) {
    return 'textureSize';
  }

  if (layer.wouldReduce) {
    return 'textureReduced';
  }

  if (layer.overBudget) {
    return 'textureBudget';
  }

  if (
    !capabilities.floatLinear &&
    holdsFloatTexture(layer.arrayType, capabilities)
  ) {
    return 'floatFilter';
  }

  return undefined;
}

/**
 * Whether the GPU volume path cannot draw a layer at all on this device: its
 * 3D texture failed on this page, or is larger than the largest 3D texture
 * of the device (`getGpuVolumePathLimit` gives `textureFailed` or
 * `textureSize`).
 */
export function isGpuVolumePathClosed(volume: IImageVolume): boolean {
  const limit = getGpuVolumePathLimit(
    getLayerFacts(volume),
    getRenderingCapabilities()
  );

  return limit === 'textureFailed' || limit === 'textureSize';
}

/**
 * Whether the 3D texture of the GPU volume path holds the voxels of an array
 * type as 32-bit floats. That path never uses half floats for its 3D texture,
 * so float data and 32-bit integer data are 32-bit floats, and 16-bit data
 * too unless the device draws norm16 textures (`norm16` and `norm16Linear`).
 * 8-bit data is not.
 */
function holdsFloatTexture(
  arrayType: string | undefined,
  capabilities: Partial<Pick<RenderingCapabilities, 'norm16' | 'norm16Linear'>>
): boolean {
  switch (arrayType) {
    case 'Float32Array':
    case 'Float64Array':
    case 'Int32Array':
    case 'Uint32Array':
      return true;
    case 'Int16Array':
    case 'Uint16Array':
      return !(capabilities.norm16 && capabilities.norm16Linear);
    default:
      return false;
  }
}

/**
 * The facts of {@link PlanarLayerFacts} of a volume. The texture is the one
 * that the GPU volume path would make: the full-resolution grid, or the
 * reduced grid when the application turned on reduced textures and the
 * active GPU settings reduce this volume. With the viewport in `view` they say
 * whether the budget holds the texture that this viewport needs.
 */
function getLayerFacts(
  volume: IImageVolume,
  view?: PlanarRenderPathDecisionOptions
): PlanarLayerFacts {
  const arrayType =
    getVolumeTextureDataType(volume) ??
    volume.voxelManager?.getConstructor?.()?.name;
  const grid = volume.voxelGrid;

  if (!grid) {
    return {
      arrayType,
      textureDimensions: volume.dimensions,
      failed: hasVolumeTextureFailed(volume.volumeId),
    };
  }

  const factors = gpuSettingsReductionFactors(volume, getActiveGpuSettings());
  const reduces = factors.some((factor) => factor > 1);
  const reducedByApplication = reduces && getLossyDownsampling().final;
  const need =
    view &&
    getTextureSetNeed(volume, {
      viewportId: view.viewportId,
      renderingEngineId: view.renderingEngineId,
      dimensionGroupNumber: getOwnDimensionGroupNumber(view, volume),
      gpuSettings: gpuSettingsForRender(),
    });

  return {
    arrayType,
    textureDimensions: reducedByApplication
      ? deriveBoxAverageGrid(grid, { factors }).dimensions
      : grid.dimensions,
    wouldReduce: reduces && !reducedByApplication,
    failed: hasVolumeTextureFailed(volume.volumeId),
    overBudget:
      !!need &&
      !volumeTextureStore.canHold(volume.volumeId, need.name, need.bytes),
  };
}

/**
 * The render mode of the slot `slot` of a backend for a volume-backed data
 * set. Throws a descriptive error when the backend has no mode there, so a
 * backend with neither `cpu` nor `gpuVolume` cannot mount such a data set.
 */
function getVolumeRenderModeOrThrow(
  backend: EffectiveRenderBackend,
  slot: Exclude<RenderBackendSlot, 'frame'>
): string {
  const renderMode = getRenderModeForBackend(backend, slot);

  if (!renderMode) {
    throw new Error(
      `Render backend "${backend}" does not support volume-backed rendering`
    );
  }

  return renderMode;
}

/**
 * The reason of a decision that the backend makes alone, or undefined for
 * the 'gpu' backend, whose decision depends on the view and the layer. A
 * backend that draws on the CPU does so because the device has no WebGL2,
 * because the WebGL context was lost and did not come back, or because the
 * application pinned it. Any other backend is pinned by the application. A
 * failed WebGL draw has no reason of its own: `RENDER_PATH_ERROR` gave its
 * error.
 */
function getBackendReason(
  backend: EffectiveRenderBackend,
  options: PlanarRenderPathDecisionOptions
): RenderPlanReason | undefined {
  if (backend === RenderBackends.GPU) {
    return undefined;
  }

  if (getRenderBackendDefinition(backend)?.surface !== 'cpu') {
    return 'pinned';
  }

  if (!getRenderingCapabilities().webgl) {
    return 'noWebGL';
  }

  if (hasLostContext(options.renderingEngineId)) {
    return 'contextLost';
  }

  return usesCpuAfterFailedDraw(options) ? undefined : 'pinned';
}

/**
 * Whether the CPU draws because the WebGL draw of the viewport threw. A
 * backend that the application chose by name stays.
 */
function usesCpuAfterFailedDraw({
  drawFailed,
  renderBackend = getRenderBackend(),
}: PlanarRenderPathDecisionOptions): boolean {
  return Boolean(drawFailed) && renderBackend === RenderBackends.Auto;
}

type PlanarPathInputs = {
  acquisitionOrientation?: PlanarViewState['orientation'];
  renderable: boolean;
  useVolumePath: boolean;
};

/**
 * Centralizes PlanarViewport render-path decisions.
 *
 * Clean Planar Next callers do not pass a render mode. This service derives the
 * internal path from semantic inputs: dataset shape, requested orientation,
 * and the render backend (per-mount override or global
 * rendering.planar.renderBackend configuration, with 'auto' resolved from
 * init-time capability detection). Binding role is deliberately not part of
 * the decision; source and overlays are mounted through the same rules.
 */
export class PlanarRenderPathDecisionService {
  select(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions = {}
  ): SelectedPlanarRenderPath {
    if (!dataSet.imageIds.length) {
      throw new Error('[PlanarViewport] Cannot add an empty planar dataset');
    }

    const { acquisitionOrientation, renderable, useVolumePath } =
      this.resolvePathInputs(dataSet, options);

    if (!renderable) {
      throw new Error(
        useVolumePath
          ? '[PlanarViewport] Volume rendering requires a valid volume dataset'
          : `[PlanarViewport] Non-acquisition rendering requires a valid volume dataset${describeRepeatedScans(dataSet, options)}`
      );
    }

    const volumeId = getVolumeId(dataSet, useVolumePath, options);
    return {
      acquisitionOrientation,
      ...(useVolumePath
        ? this.selectVolumeRenderModeForDataSet(dataSet, options)
        : this.selectImageRenderMode(dataSet, options)),
      volumeId,
    };
  }

  /**
   * Non-throwing companion to {@link select}: reports whether the dataset can be
   * rendered in the requested orientation/configuration, without selecting a
   * render mode. Lets callers (e.g. OHIF MPR/orientation controls) pre-check an
   * orientation before requesting it, instead of relying on `select()` throwing.
   *
   * Texture selection only affects how a supported plane is drawn.
   */
  canRender(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions = {}
  ): boolean {
    return (
      dataSet.imageIds.length > 0 &&
      this.resolvePathInputs(dataSet, options).renderable
    );
  }

  /**
   * Whether the images of a data set can move from the frame path to the
   * volume path while it is mounted (`PlanarViewport.ensureVolume`, a turn to
   * another plane, a slab). The move is not asked for by name as a mount is,
   * so it is stricter than the mount: the images are the slices of one regular
   * grid (`isRegularVolumeGrid`), or the volume that the mount or the
   * registration names is in the cache with a grid of its own, as one that
   * the application resampled. A volume that was only made of the images says
   * nothing more than the images (`holdsImagesInPlace`), so the answer does
   * not depend on what another viewport mounted. A series with uneven slice
   * spacing or with two images at one position would give a wrong reformat,
   * so it stays on its images. A layer of images of its own, by the role of the
   * options, is drawn from its volume from its mount on when that shows each
   * image where it was acquired (`layerFormsVolume`), and else never. A display
   * set that is registered with its image (an overlay of `addImages`) is that
   * image and never moves.
   */
  canMoveToVolumePath(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions = {}
  ): boolean {
    if (
      !dataSet.imageIds.length ||
      dataSet.useWorldCoordinateImageData ||
      dataSet.image
    ) {
      return false;
    }

    if (isImageLayer(dataSet, options)) {
      return layerFormsVolume(dataSet, options);
    }

    const volume = getNamedVolume(dataSet, options);

    return (
      (!!volume && holdsImagesInPlace(volume, isNotUneven)) ||
      isRegularVolumeGrid(dataSet.imageIds)
    );
  }

  /**
   * Whether an orientation is the plane of the images of a data set as the
   * frame path draws it: ACQUISITION or none, and the name of the patient
   * axis of the images (`getPlanarAcquisitionOrientation`). View vectors are
   * never: only a volume draws a view by its vectors.
   */
  showsPlaneOfImages(
    dataSet: PlanarDisplaySetDescriptor,
    orientation: PlanarOrientation | undefined,
    options: PlanarRenderPathDecisionOptions = {}
  ): boolean {
    if (!orientation || orientation === OrientationAxis.ACQUISITION) {
      return true;
    }

    return (
      typeof orientation === 'string' &&
      orientation ===
        getPlanarAcquisitionOrientation(
          dataSet.imageIds,
          canReformat(dataSet, options)
        )
    );
  }

  /**
   * The frame path of a data set, with no decision: for a display set that
   * is mounted on its images and stays there in a pass that mounts it again,
   * as a render backend switch. A slab of its appearance or a volume that
   * came into the cache since does not move it: only a request does
   * (`PlanarViewport.ensureVolume`).
   */
  selectFramePath(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions = {}
  ): SelectedPlanarRenderPath {
    return {
      acquisitionOrientation: getPlanarAcquisitionOrientation(
        dataSet.imageIds,
        canReformat(dataSet, options)
      ),
      ...this.selectImageRenderMode(dataSet, options),
      volumeId: getVolumeId(dataSet, false, options),
    };
  }

  /**
   * The inputs that `select` and `canRender` share, so the two cannot drift.
   * The data and the orientation decide the path, with no mode: the volume
   * path for a display set that names a volume only, and, when the images
   * form a volume, for any orientation other than ACQUISITION (a named plane
   * or view vectors, also when that plane is the plane of the images), for a
   * slab, for a dynamic volume of the cache and for `preferVolumePath`
   * (`isVolumeBackedDataSet`). Else the frame path, which draws the images in
   * their own plane. A data set that is registered with its image (an
   * overlay of `addImages`, the image of `renderImageObject`) is that one
   * image: the name of its own plane draws it as an image, as before. So does
   * a data set of one image (`isOneImage`). A data set on the volume path keeps it also when its slice path draws the
   * acquired frames (see `canDrawAcquiredFrames`).
   */
  private resolvePathInputs(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions
  ): PlanarPathInputs {
    const orientation = options.orientation || OrientationAxis.ACQUISITION;
    const isLayer = isImageLayer(dataSet, options);
    const canBeVolume =
      !dataSet.useWorldCoordinateImageData &&
      supportsVolumeRendering(dataSet, options) &&
      (!isLayer || layerFormsVolume(dataSet, options));
    const oneImage = isOneImage(dataSet, options);
    const acquisitionOrientation = getPlanarAcquisitionOrientation(
      dataSet.imageIds,
      // `canReformat`, without a second pass over the images.
      canBeVolume && !oneImage
    );
    const isAcquisitionPath =
      orientation === OrientationAxis.ACQUISITION ||
      (acquisitionOrientation !== undefined &&
        orientation === acquisitionOrientation);
    const staysOnImages = isLayer && !canBeVolume;
    const useVolumePath =
      !staysOnImages &&
      isVolumeBackedDataSet(
        dataSet,
        dataSet.image || oneImage
          ? !isAcquisitionPath
          : orientation !== OrientationAxis.ACQUISITION,
        options,
        canBeVolume
      );

    return {
      acquisitionOrientation,
      renderable: useVolumePath
        ? canBeVolume &&
          (isLayer || hasConsistentSliceOrigins(dataSet, options))
        : staysOnImages ||
          isAcquisitionPath ||
          !!dataSet.useWorldCoordinateImageData,
      useVolumePath,
    };
  }

  /**
   * Whether the volume slice path of a data set may draw the acquired frames
   * in place of the reduced slice. The orientation is not an input: the render
   * path draws a frame only while the view is in the acquisition plane.
   *
   * All of these must hold: the caller prefers the acquired frames; the
   * volume of the data set on the volume path (`getVolumeId`) is cached and
   * not dynamic; the volume path of the resolved
   * backend draws from a GPU texture; final downsampling with the active GPU
   * settings reduces that texture on at least one axis; the slab is not thicker than
   * one acquired slice; and the blend mode is composite.
   *
   * A CPU volume path reads the full-resolution voxels, so it never needs the
   * frames for this reason.
   */
  canDrawAcquiredFrames(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions
  ): boolean {
    if (!options.preferAcquiredFrames || dataSet.useWorldCoordinateImageData) {
      return false;
    }

    if (
      options.blendMode !== undefined &&
      options.blendMode !== BlendModes.COMPOSITE
    ) {
      return false;
    }

    const volume = cache.getVolume(getVolumeId(dataSet, true, options));

    if (!volume?.voxelGrid || volume.isDynamicVolume?.()) {
      return false;
    }

    if (resolveSlabThickness(options.slabThickness) > volume.spacing[2]) {
      return false;
    }

    if (
      getRenderSurfaceForRenderMode(this.selectVolumeRenderMode(options)) ===
      'cpu'
    ) {
      return false;
    }

    return volumeTextureReductionFactors(volume, gpuSettingsForRender()).some(
      (factor) => factor > 1
    );
  }

  /**
   * The render mode of a data set that is drawn from its images: the `frame`
   * mode of the resolved backend. A source with an image that is larger than
   * the largest 2D texture of the device is drawn on the canvas, also with
   * the 'gpu' backend, since WebGL shows nothing of that image. The whole
   * stack stays there, so a scroll does not change the backend back and
   * forth. The size is known once the image is loaded, so the viewport calls
   * this again then. An overlay follows the backend of its source.
   */
  selectImageRenderMode(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions
  ): PlanarRenderModeDecision {
    const backend = this.resolveBackend(options);

    if (
      backend === RenderBackends.GPU &&
      options.role !== 'overlay' &&
      hasImageOverTextureSize(dataSet.imageIds)
    ) {
      return {
        renderMode: getRenderModeForBackend(RenderBackends.CPU, 'frame'),
        reason: 'textureSize',
      };
    }

    return {
      renderMode: getRenderModeForBackend(backend, 'frame'),
      reason: getBackendReason(backend, options),
    };
  }

  /**
   * The volume render mode of a backend when the CPU does not take the
   * slice: its `gpuVolume` mode, else its `cpu` mode. Throws when the backend
   * has neither.
   */
  private selectVolumeRenderMode(
    options: PlanarRenderPathDecisionOptions
  ): PlanarEffectiveRenderMode {
    const backend = this.resolveBackend(options);

    return (
      getRenderModeForBackend(backend, 'gpuVolume') ??
      getVolumeRenderModeOrThrow(backend, 'cpu')
    );
  }

  /**
   * The volume render mode of one data set and its reason: the `cpu` mode of
   * the resolved backend when `decideSliceOnCpu` samples, its `gpuVolume`
   * mode otherwise. In automatic mode and the 'gpu' backend, a plain
   * slice and a slab within `rendering.planar.cpuSlab` are cut on the CPU,
   * and a thicker or larger slab is drawn by the GPU volume path, except the
   * slab of a layer that this device cannot draw there exactly
   * (`getGpuVolumePathLimit`), which is cut on the CPU too. A backend with
   * one of the two modes (the 'cpu' backend has only `cpu`) keeps that mode.
   * The viewport calls it again once the data provider has loaded a data set
   * on the volume path, because the load may create the volume that the
   * first decision did not find in the cache.
   */
  selectVolumeRenderModeForDataSet(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions
  ): PlanarRenderModeDecision {
    const backend = this.resolveBackend(options);
    const cpuRenderMode = getRenderModeForBackend(backend, 'cpu');
    const gpuVolumeRenderMode = getRenderModeForBackend(backend, 'gpuVolume');
    const backendReason = getBackendReason(backend, options);

    if (!cpuRenderMode || !gpuVolumeRenderMode) {
      return {
        renderMode:
          cpuRenderMode ?? getVolumeRenderModeOrThrow(backend, 'gpuVolume'),
        reason:
          backendReason ??
          (usesCpuAfterFailedDraw(options) ? undefined : 'notSampled'),
      };
    }

    const { sampled, reason } = this.decideSliceOnCpu(dataSet, options);

    return {
      renderMode: sampled ? cpuRenderMode : gpuVolumeRenderMode,
      reason: backendReason ?? reason,
    };
  }

  /**
   * Texture preferences apply to scalar image data. Segmentation rendering
   * makes its own decision. Check GPU limits before using any 3D texture,
   * including an explicit request, so a fallback preserves the image.
   */
  private decideSliceOnCpu(
    dataSet: PlanarDisplaySetDescriptor,
    options: PlanarRenderPathDecisionOptions
  ): { sampled: boolean; reason?: RenderPlanReason } {
    const textureMode =
      options.textureMode ??
      getConfiguration().rendering?.planar?.textureMode ??
      'auto';

    const volume = cache.getVolume(getVolumeId(dataSet, true, options));
    const isSegmentation = isSegmentationOverlayData(dataSet, {
      renderMode: PlanarRenderModeId.VTK_CPU_SLICE,
      role: options.role ?? 'overlay',
    });

    if (
      !volume?.imageData ||
      !volume.voxelManager ||
      (volume.voxelManager.numberOfComponents ?? 1) !== 1
    ) {
      return { sampled: false, reason: 'notSampled' };
    }

    if (isSegmentation) {
      return getLayerFacts(volume, options).overBudget
        ? { sampled: true, reason: 'textureBudget' }
        : { sampled: false, reason: 'notSampled' };
    }

    if (textureMode === '2d') {
      return { sampled: true, reason: 'texture2d' };
    }
    if (textureMode === 'auto' && !hasSlab(volume, options.slabThickness)) {
      return { sampled: true };
    }

    const limit = getGpuVolumePathLimit(
      getLayerFacts(volume, options),
      getRenderingCapabilities()
    );

    if (limit) {
      return { sampled: true, reason: limit };
    }

    if (textureMode === '3d') {
      return { sampled: false, reason: 'texture3d' };
    }
    const cpuSlabLimit = getCpuSlabLimit(
      volume,
      options.slabThickness,
      options
    );

    if (cpuSlabLimit || options.holdsGpuSlab) {
      return { sampled: false, reason: cpuSlabLimit ?? 'slab' };
    }

    return { sampled: true };
  }

  /**
   * Resolves the effective backend for one decision: the per-mount override
   * when present ('auto' resolves from capability detection even when the
   * global backend is pinned), the global configuration otherwise. The
   * precedence ladder itself lives in getEffectiveRenderBackend so it cannot
   * drift from the global resolution. The backend's render modes come from
   * its registerRenderBackend() definition.
   */
  private resolveBackend(
    options: PlanarRenderPathDecisionOptions
  ): EffectiveRenderBackend {
    return usesCpuAfterFailedDraw(options)
      ? RenderBackends.CPU
      : getEffectiveRenderBackend(
          options.renderBackend,
          options.renderingEngineId
        );
  }
}

export const defaultPlanarRenderPathDecisionService =
  new PlanarRenderPathDecisionService();

export function selectPlanarRenderPath(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions = {}
): SelectedPlanarRenderPath {
  return defaultPlanarRenderPathDecisionService.select(dataSet, options);
}

/**
 * The standard orientation (axial, sagittal or coronal) that the acquired
 * frames show, or undefined when none does.
 *
 * With `canReformat` (images that can be a volume), the frames show a
 * standard orientation only when `isAcquisitionPlaneNormal` accepts its view
 * plane normal for the frame geometry of `imagePlaneModule`: a tilt that
 * moves the plane by less than half a slice across the frame. An oblique
 * series (for example a sagittal MR with a 13 degree tilt) gets undefined, so
 * a request for that standard orientation reformats to the true axes, as the
 * legacy volume viewport did. Without it, the closest axis stands for the
 * acquisition, so an oblique stack that cannot be a volume stays on the image
 * path.
 */
export function getPlanarAcquisitionOrientation(
  imageIds: string[],
  canReformat = false
): PlanarViewState['orientation'] | undefined {
  const imageId = imageIds[0];

  if (!imageId) {
    return;
  }

  const imagePlaneModule = metaData.get('imagePlaneModule', imageId);
  const imageOrientationPatient = imagePlaneModule?.imageOrientationPatient;

  if (!imageOrientationPatient || imageOrientationPatient.length !== 6) {
    return;
  }

  const { rowCosines, columnCosines } = getOrientationAxes(
    imageOrientationPatient
  );
  const scanAxisNormal = vec3.create();

  vec3.cross(scanAxisNormal, vec3.clone(rowCosines), vec3.clone(columnCosines));

  const orientation = getOrientationFromScanAxisNormal([
    scanAxisNormal[0],
    scanAxisNormal[1],
    scanAxisNormal[2],
  ]);

  if (
    orientation !== OrientationAxis.AXIAL &&
    orientation !== OrientationAxis.CORONAL &&
    orientation !== OrientationAxis.SAGITTAL
  ) {
    return;
  }

  if (!canReformat) {
    return orientation;
  }

  const {
    rows = 1,
    columns = 1,
    rowPixelSpacing = 1,
    columnPixelSpacing = 1,
  } = imagePlaneModule;
  const sliceSpacing =
    imagePlaneModule.spacingBetweenSlices ||
    imagePlaneModule.sliceThickness ||
    1;
  const frameGeometry = {
    direction: getImageDirection([
      ...rowCosines,
      ...columnCosines,
    ]) as unknown as Mat3,
    dimensions: [columns, rows, 1] as Point3,
    spacing: [columnPixelSpacing, rowPixelSpacing, sliceSpacing] as Point3,
  };

  if (
    !isAcquisitionPlaneNormal(
      frameGeometry,
      MPR_CAMERA_VALUES[orientation].viewPlaneNormal
    )
  ) {
    return;
  }

  return orientation;
}

/**
 * The direction of a volume of the images, in double precision: the row
 * cosines, the column cosines and their cross product.
 */
function getImageDirection(imageOrientationPatient: number[]): number[] {
  const [rx, ry, rz, cx, cy, cz] = imageOrientationPatient;

  return [
    rx,
    ry,
    rz,
    cx,
    cy,
    cz,
    ry * cz - rz * cy,
    rz * cx - rx * cz,
    rx * cy - ry * cx,
  ];
}

/**
 * The volume id of a data set: on the volume path the volume id of the
 * mount options, else of the data set, else the default id of its image ids
 * (`resolveDisplaySetVolumeId`); on the image path the mount options do not
 * count.
 */
function getVolumeId(
  dataSet: PlanarDisplaySetDescriptor,
  useVolumePath: boolean,
  options: PlanarRenderPathDecisionOptions
): string {
  return resolveDisplaySetVolumeId(
    dataSet,
    useVolumePath ? options.volumeId : undefined
  );
}

/** The cached volume that the mount options or the data set name by its id. */
function getNamedVolume(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): IImageVolume | undefined {
  const volumeId = options.volumeId || dataSet.volumeId;

  return volumeId ? cache.getVolume(toCacheVolumeId(volumeId)) : undefined;
}

/** Whether the volume id of the mount options or of the data set names a cached volume. */
function hasExplicitCachedVolume(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  return !!getNamedVolume(dataSet, options);
}

function supportsVolumeRendering(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  return (
    hasExplicitCachedVolume(dataSet, options) ||
    (isValidVolume(dataSet.imageIds) &&
      countPositionsOfMixedScans(dataSet, options) === undefined) ||
    hasSeriesOfOneDynamicVolume(dataSet, options)
  );
}

/** Whether a data set is a layer of images of its own over the source: no mask,
 * and no image that a tool made for the slice on display. */
function isImageLayer(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  return (
    options.role === 'overlay' &&
    !dataSet.image &&
    !dataSet.imageData &&
    !dataSet.useWorldCoordinateImageData &&
    dataSet.reference?.kind !== 'segmentation'
  );
}

/**
 * Whether the volume of a layer, the one in the cache that it names or the one
 * that its loader makes, shows each image of the layer where it was acquired. The
 * test and its tolerances are those of a source (`isRegularVolumeGrid`), for a
 * 4D series in each dimension group. A list with the time points of a 4D series
 * that names no 4D volume goes to the loader, which refuses it and says how to
 * open it.
 */
function layerFormsVolume(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  const { imageIds } = dataSet;
  const volume = getNamedVolume(dataSet, options);

  if (volume) {
    return holdsImagesInPlace(volume, holdsImagesNearTheirPlace);
  }

  if (hasDynamicVolume(dataSet, options)) {
    const { imageIdGroups, sliceNumbers } = splitImageIdsBy4DTags(imageIds);
    const grid = getDimensionGroupGrid(
      getVolumeId(dataSet, true, options),
      imageIdGroups,
      sliceNumbers
    );

    return grid.imageIdGroups.every((slices) =>
      areSlicesOnGrid(slices, grid.volumeProps)
    );
  }

  return (
    holdsImagesNearTheirPlace(imageIds) ||
    (countPositionsOfRepeatedScans(imageIds) !== undefined &&
      splitImageIdsBy4DTags(imageIds).imageIdGroups.length > 1)
  );
}

/** The answers of `holdsImagesInPlace`: the images of a volume do not change. */
const imagesInPlaceByVolume = new WeakMap<
  IImageVolume,
  Map<ImagesFit, boolean>
>();

/** Whether the even volume of some images counts as holding them. */
type ImagesFit = (imageIds: string[]) => boolean;

/** The test of a source, which may turn: every gap is almost the same. */
const isNotUneven: ImagesFit = (imageIds) =>
  !['uneven', 'displaced'].includes(sliceGridStatus(imageIds));

/**
 * Whether a volume shows its images where they were acquired. The loader makes
 * evenly spaced slices of any images, so a volume of a series with missing or
 * uneven slices does not. A volume with a grid of its own, as one that the
 * application resampled, has other slices than its images and is what its grid
 * says.
 *
 * @param fits - The test of the images: a layer asks more than a source
 */
function holdsImagesInPlace(volume: IImageVolume, fits: ImagesFit): boolean {
  let answers = imagesInPlaceByVolume.get(volume);

  if (!answers) {
    answers = new Map();
    imagesInPlaceByVolume.set(volume, answers);
  }

  let inPlace = answers.get(fits);

  if (inPlace === undefined) {
    inPlace = checkImagesInPlace(volume, fits);
    answers.set(fits, inPlace);
  }

  return inPlace;
}

function checkImagesInPlace(volume: IImageVolume, fits: ImagesFit): boolean {
  const { imageIds, dimensions } = volume;

  if (volume.isDynamicVolume?.()) {
    const dynamicVolume = volume as IDynamicImageVolume;

    return Array.from(
      { length: dynamicVolume.numDimensionGroups ?? 0 },
      (_, group) =>
        dynamicVolume.getDimensionGroupSliceImageIds?.(group + 1) ?? []
    ).every((slices) => areSlicesOnGrid(slices, volume));
  }

  return (
    !imageIds?.length ||
    imageIds.length !== dimensions?.[2] ||
    // Without positions there is nothing to compare the grid with.
    sliceGridStatus(imageIds) === 'unknown' ||
    fits(imageIds)
  );
}

/**
 * Whether a data set that names the loader of 4D volumes has a series for each
 * dimension group, as a 4D CT often has for each phase. The images of a volume
 * are of one series (`isValidVolume`), so each group has to form a volume, and
 * the groups have to lie on one grid: the same slices, of the same size,
 * spacing and orientation, in the same frame of reference.
 */
function hasSeriesOfOneDynamicVolume(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  if (!hasDynamicVolume(dataSet, options)) {
    return false;
  }

  const { imageIdGroups } = splitImageIdsBy4DTags(dataSet.imageIds);
  const [first, ...others] = imageIdGroups.map(([imageId]) =>
    metaData.get('imagePlaneModule', imageId)
  );

  return (
    others.length > 0 &&
    imageIdGroups.every(isValidVolume) &&
    others.every(
      (plane) =>
        plane.rows === first.rows &&
        plane.columns === first.columns &&
        plane.frameOfReferenceUID === first.frameOfReferenceUID &&
        isEqual(plane.pixelSpacing, first.pixelSpacing) &&
        isEqual(plane.imageOrientationPatient, first.imageOrientationPatient)
    ) &&
    haveSameSliceRange(imageIdGroups)
  );
}

/**
 * The number of positions of a data set whose images are several scans of them
 * that no known tag tells apart, such as a CT perfusion with an acquisition
 * number for each scan. One volume of these images would mix the scans, so
 * they form none. Undefined for any other data set. The loader of a 4D volume
 * makes one volume of each group itself, and the loader of a 3D volume refuses
 * a series whose tags give groups, with the advice to open it as 4D.
 */
function countPositionsOfMixedScans(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): number | undefined {
  const { imageIds } = dataSet;
  const positions = countPositionsOfRepeatedScans(imageIds);

  if (
    positions === undefined ||
    hasDynamicVolume(dataSet, options) ||
    splitImageIdsBy4DTags(imageIds).imageIdGroups.length > 1
  ) {
    return;
  }

  return positions;
}

/** What an error about data that form no volume says of mixed scans. */
function describeRepeatedScans(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): string {
  const positions = countPositionsOfMixedScans(dataSet, options);

  return positions === undefined
    ? ''
    : `: its ${dataSet.imageIds.length} images lie at ${positions} positions, as several scans in one series do. Register the images of each scan as a display set of its own.`;
}

/**
 * Whether a data set is one image, with no volume of its own in the cache.
 * It has no other slice to cut a plane from: the standard plane nearest to
 * such an image is the image, also when it is tilted. A cut of it in the true
 * plane would show a thin strip.
 */
function isOneImage(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  return (
    dataSet.imageIds.length === 1 &&
    !dataSet.volumeOnly &&
    !hasExplicitCachedVolume(dataSet, options)
  );
}

/**
 * Whether the name of a standard plane asks a data set for the true plane, cut
 * from its volume, in place of the nearest plane, which its images show.
 */
function canReformat(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  return (
    !dataSet.useWorldCoordinateImageData &&
    !isOneImage(dataSet, options) &&
    supportsVolumeRendering(dataSet, options)
  );
}

// A named plane may still use the historical spacing approximation for
// uneven gaps. Inventing a lateral offset moves pixels under the cursor.
function hasConsistentSliceOrigins(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  if (hasExplicitCachedVolume(dataSet, options)) return true;
  const groups = hasDynamicVolume(dataSet, options)
    ? splitImageIdsBy4DTags(dataSet.imageIds).imageIdGroups
    : [dataSet.imageIds];
  return groups.every((group) => sliceGridStatus(group) !== 'displaced');
}

/**
 * Whether a data set takes the volume path: a data set that names a volume
 * only, and a data set whose images form a volume (`canBeVolume`) when one of
 * these holds:
 * - the mount asks for a plane (`asksForPlane`): its orientation is anything
 *   but ACQUISITION, a named plane or view vectors, also when that plane is
 *   the plane of the images, so the pane of an MPR in the plane of the
 *   images is a cut of the volume like the two panes beside it;
 * - the appearance asks for a slab (`slabThickness`), which only a volume
 *   draws;
 * - its volume (the volume id of the mount, else of the descriptor) is a
 *   dynamic (4D) volume or names the dynamic loader: on the frame path it would show the
 *   images of every dimension group one after the other, where an
 *   application that mounts a 4D display set wants the dimension group of a
 *   volume, as 5.x `setVolumes` showed it;
 * - the viewport prefers the volume path for it (`preferVolumePath`).
 * A volume id alone does not count.
 */
function isVolumeBackedDataSet(
  dataSet: PlanarDisplaySetDescriptor,
  asksForPlane: boolean,
  options: PlanarRenderPathDecisionOptions,
  canBeVolume: boolean
): boolean {
  if (dataSet.useWorldCoordinateImageData) {
    return false;
  }

  if (dataSet.volumeOnly) {
    return true;
  }

  return (
    canBeVolume &&
    (asksForPlane ||
      resolveSlabThickness(options.slabThickness) > 0 ||
      hasDynamicVolume(dataSet, options) ||
      Boolean(options.preferVolumePath))
  );
}

/**
 * A cold mount must make the same choice as a second pane that finds
 * the dynamic data in cache. A plain list of images stays a list.
 */
function hasDynamicVolume(
  dataSet: PlanarDisplaySetDescriptor,
  options: PlanarRenderPathDecisionOptions
): boolean {
  const volumeId = options.volumeId || dataSet.volumeId;

  if (!volumeId) return false;
  const cacheId = toCacheVolumeId(volumeId);
  const volume = cache.getVolume(cacheId);
  if (volume) return !!volume.isDynamicVolume?.();
  // The dynamic scheme is an explicit request, including when an application
  // registers a wrapper there. Also recognize the loader under other names.
  return (
    cacheId.startsWith(DYNAMIC_VOLUME_LOADER_SCHEME + ':') ||
    resolveVolumeLoader(cacheId) ===
      cornerstoneStreamingDynamicImageVolumeLoader
  );
}
