import { vec3 } from 'gl-matrix';
import BlendModes from '../../../enums/BlendModes';
import InterpolationType from '../../../enums/InterpolationType';
import type {
  ICamera,
  IDynamicImageVolume,
  IImageVolume,
  PixelDataTypedArray,
  Point2,
  Point3,
} from '../../../types';
import {
  getExactSliceAxis,
  getVolumeSlabGeometry,
  screenSliceGeometry,
} from '../../../utilities/volumeSliceGeometry';
import type { VolumeSliceGeometry } from '../../../utilities/volumeSliceGeometry';
import {
  gatherVolumeSlice,
  getFrameOfVolumeSlice,
  getNumberOfComponents,
  getVolumeSliceSampleCount,
  getValueRange,
  getVolumeSliceArrayType,
  getVolumeSliceFrameRows,
  getVolumeSliceFrameSpan,
  getVolumeSlicePart,
  getVolumeSliceFootprint,
  sampleVolumeSlice,
} from '../../../utilities/sampleVolumeSlice';
import { getFrameArray } from '../../../utilities/sampleVolumeGrid';
import { coversGrid } from '../../../internal/slabFootprint';
import type {
  SampleVolumeSliceOptions,
  SampledVolumeSlice,
  SliceGridPart,
  VolumeSliceSlab,
} from '../../../utilities/sampleVolumeSlice';
import type { PlanarDisplaySetAppearance } from './PlanarViewportTypes';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import { canvasToWorldPlanarViewState } from './planarAdapterCoordinateTransforms';
import {
  MAX_CPU_SLICE_SAMPLES,
  getCpuSlabBounds,
  hasSlab,
} from './PlanarRenderPathDecisionService';

const POSITION_TOLERANCE = 1e-6;
const DIRECTION_TOLERANCE = 1e-9;

/**
 * The largest width or height of a slice of the screen grid, in samples, when
 * the caller gives no limit: 2048, a 2D texture size that every WebGL device
 * can hold. A canvas side with more device pixels is sampled with this many
 * samples, each a little larger than a device pixel, and the draw step
 * enlarges them. The render paths pass the limit of their draw step instead
 * (`PlanarSliceSamplerOptions.maxSliceSize`), so that a canvas is sampled at
 * one sample per device pixel.
 */
export const MAX_SCREEN_SLICE_SIZE = 2048;

/**
 * The largest value, in magnitude, that a half float texture holds exactly
 * enough for vtk.js: vtk.js keeps a float slice in a half float texture only
 * when its lowest and highest values lie within this bound (`hasExactHalfFloat`
 * in its `Texture.js`).
 */
const HALF_FLOAT_EXACT_LIMIT = 2048;

/**
 * Two screen grids whose samples lie closer than this fraction of a pixel are
 * the same grid. The spacing difference counts once per pixel, so over a
 * 16384 pixel row the samples still move less than 0.02 of a pixel.
 */
const SCREEN_GRID_TOLERANCE = 1e-6;

/**
 * The number of neighbour slices on each side of the slice on screen that a
 * sampler keeps and prefetches: 3, so that a scroll of up to three slices in
 * either direction finds its slice ready.
 */
export const CPU_SLICE_PREFETCH_NEIGHBOURS = 3;

/**
 * The most slices that one sampler keeps: the slice on screen and its
 * neighbours on both sides.
 */
export const CPU_SLICE_CACHE_SIZE = 2 * CPU_SLICE_PREFETCH_NEIGHBOURS + 1;

/**
 * The most voxel samples that one prefetch may take: 1 million, about 10 ms at
 * the 8 to 12 ns per sample measured for sampleVolumeGrid, so that one idle
 * callback stays short. It is the number of pixels of the slice times the
 * number of slab samples of each pixel. A plain slice of a 512 x 512 CT (0.26
 * million) or a slab of 3 samples of it is prefetched; a thicker slab, or a
 * very large oblique slice, is sampled only when the view asks for it.
 */
export const MAX_PREFETCH_SLICE_SAMPLES = 1_000_000;

/** The most pixel arrays of dropped slices that a sampler keeps for reuse. */
const MAX_SPARE_PIXEL_ARRAYS = 2;

/**
 * The most voxel samples that a slab of a sampler that samples slabs in steps
 * (`PlanarSliceSamplerOptions.sampleSlabsInSteps`) takes at once, unless it
 * is a slab of a plane of the voxel grid within the work bound of
 * `rendering.planar.cpuSlab`, which a gather reads and is always sampled at
 * once: 1 million, about 11 to 19 ms at the 11 to 19 ns per sample measured
 * for the slab sampler of an oblique plane (`sampleVolumeSlice`). A larger
 * slab is sampled in steps (`continueSampling`).
 */
export const MAX_SLAB_SAMPLES_AT_ONCE = 1_000_000;

/**
 * The most voxel samples that a slab sampled in steps may take: 200 million,
 * about 5 to 12 seconds of work at the 23 to 59 ns per slab sample measured.
 * A larger slab is sampled coarser, within this limit, and the sampler says
 * so (`isSlabTooLarge`).
 */
export const MAX_CPU_SLAB_SAMPLES = 200_000_000;

/**
 * The most voxel samples of the coarse slab that a sampler that samples slabs
 * in steps shows at once while the steps of a slab run, in place of the plain
 * slice of the plane: MAX_SLAB_SAMPLES_AT_ONCE, so that no request samples
 * more at once than one step, and a slab that a request would sample at once
 * is never a preview.
 */
export const MAX_PREVIEW_SLAB_SAMPLES = MAX_SLAB_SAMPLES_AT_ONCE;

/**
 * The rows of one step of a slab sampled in steps: rows that hold about this
 * many voxel samples, at least one row.
 */
const SLAB_STEP_SAMPLES = 50_000;

/**
 * A slab that a sampler samples in steps: a band of rows at a time, each band
 * sampled by `sampleVolumeSlice` on the part of the geometry that it covers,
 * straight into its part of the pixel array. `fine` marks a slab of the screen
 * grid (`sampleFiner`), `coarse` a slab coarser than the slab of the view
 * (`PlanarCpuSlice.coarse`). The bands cover `part` of the grid, and every
 * pixel outside it holds the outside value from the start.
 */
type SlabSteps = {
  geometry: VolumeSliceGeometry;
  part: SliceGridPart;
  inputs: SampledInputs;
  generation: number;
  fine: boolean;
  coarse: boolean;
  insideVolume: boolean;
  options: SampleVolumeSliceOptions;
  pixelData: PixelDataTypedArray;
  numberOfComponents: number;
  rowsPerStep: number;
  /** The next row to sample, counted from the first row of `part`. */
  nextRow: number;
  min: number;
  max: number;
  ms: number;
};

/**
 * The inputs of one sample, apart from the plane. A change of any of them
 * samples again. Zoom, pan, rotation in the plane, window level, colormap and
 * opacity are not inputs, so they never sample.
 */
export type PlanarCpuSliceInputs = {
  /** NEAREST samples the nearest voxel, any other type samples linearly. */
  interpolationType: InterpolationType;
  /** The slab around the plane, or undefined for a plain slice. */
  slab?: VolumeSliceSlab;
  /** The active dimension group of a dynamic volume. */
  dimensionGroupNumber?: number;
  /**
   * Puts a slice along the frames on the centre of its nearest frame, as
   * NEAREST does, so a linear sample reads that frame alone. An overlay
   * takes it while the other frame of the plane holds no data of its own
   * position (`getPlanarOverlayFrameState`).
   */
  snapToSlice?: boolean;
};

type SampledInputs = PlanarCpuSliceInputs;

/**
 * What a request samples once the sampler has chosen the slab: the geometry
 * and inputs of the slice it samples, and whether that slab is coarser than
 * the slab of the view because the slab of the view needs more than
 * MAX_CPU_SLAB_SAMPLES voxel samples.
 */
type SliceRequest = {
  geometry: VolumeSliceGeometry;
  inputs: SampledInputs;
  tooLarge: boolean;
};

/**
 * A slice of a volume sampled on the CPU, in world coordinates. It is a plain
 * object with no vtk.js types, so the step that draws it can be replaced
 * without a change to the sampling.
 */
export type PlanarCpuSlice = {
  /**
   * The pixels, row by row, in the array type of the volume, or a
   * Float32Array for a sample of an integer volume that keeps its fractions
   * (`PlanarSliceSamplerOptions.keepFractions`), with numberOfComponents
   * values per pixel one after the other. The array type can change from one
   * slice to the next.
   */
  pixelData: PixelDataTypedArray;
  /** The values of one pixel: 1, or 3 or 4 for a colour volume. */
  numberOfComponents: number;
  width: number;
  height: number;
  /** World position of the centre of the first pixel. */
  origin: Point3;
  /** Unit vector along a row. */
  xDirection: Point3;
  /** Unit vector from one row to the next. */
  yDirection: Point3;
  /** Unit vector along the view plane normal. */
  zDirection: Point3;
  /** World size of one pixel along x and along y. */
  spacing: Point2;
  /** The lowest and the highest value of the pixels. */
  min: number;
  max: number;
  /**
   * True when every pixel lies inside the faces of the volume: the slice of a
   * view whose normal follows a volume axis, one pixel per voxel. Drawn as
   * an image whose edges are half a pixel outside the outer pixel centres,
   * it ends on the faces of the volume by itself, as the cut of the GPU
   * volume path does, and needs no clip planes.
   */
  insideVolume: boolean;
  /**
   * The edges of the part of a slab that shows the volume
   * (`getVolumeSliceFootprint`), for the draw step to clip it to. It takes the
   * place of the faces of the volume, which cut the plane of the slab and not
   * its depth. Undefined for a plain slice and for a slab inside the volume.
   */
  footprint?: Float64Array;
  /** The inputs that this slice was sampled for. */
  sampledFor: SampledInputs & { sliceIndex: number };
  /**
   * True for a slab that is coarser than the slab of the view: fewer samples
   * along the normal, a coarser grid of pixels, or both. It is the picture
   * shown at once while the slab of the view is sampled in steps, or the slab
   * within MAX_CPU_SLAB_SAMPLES that stands for a slab too large for the CPU
   * (`PlanarSliceSampler.isSlabTooLarge`), on the voxel grid or on the screen
   * grid.
   */
  coarse?: boolean;
  /**
   * True when `pixelData` is a frame of the volume as the volume holds it
   * (the acquisition plane, see `getFrameOfVolumeSlice`): it is only read,
   * and the draw step shows it with no copy.
   */
  frameOfVolume?: boolean;
  /**
   * The rows that changed since the slice that this one follows, when only
   * they did: the rows of the frames that arrived, written in place into the
   * same `pixelData` (see `PlanarSliceSampler.invalidateFrames`). The draw
   * step uploads those rows only. Undefined for a slice whose every pixel is
   * new.
   */
  updatedRows?: number[];
};

/** A plane that keeps the side its normal points to. */
export type PlanarSliceClipPlane = {
  origin: Point3;
  normal: Point3;
};

type SliceCamera = Pick<ICamera, 'focalPoint' | 'viewPlaneNormal' | 'viewUp'>;

/**
 * The camera that places the screen grid: the camera of the renderer, with
 * its parallel scale and its framing scale.
 */
export type PlanarScreenCamera = Parameters<
  typeof canvasToWorldPlanarViewState
>[0]['camera'];

/**
 * The counts of a sampler, for tests and for an example page. A hit is a
 * request for a new slice on screen that the cache served; a miss is one that
 * had to sample. A request for the slice already on screen (zoom, pan,
 * appearance) counts as neither.
 */
export type PlanarSliceCacheStatistics = {
  hits: number;
  misses: number;
  /** Neighbour slices sampled ahead of a scroll. */
  prefetched: number;
  /** Samples of an oblique slice on the screen grid, taken at rest. */
  refined: number;
  /** The number of slices kept now, the slice of the screen grid included. */
  size: number;
  /**
   * Milliseconds that the last voxel-size sample took (a miss or a
   * prefetch), or undefined before the first one.
   */
  lastSampleMs?: number;
  /**
   * Milliseconds that the last sample on the screen grid took, or undefined
   * before the first one.
   */
  lastFineSampleMs?: number;
  /**
   * Slices that are a frame of the volume as it holds it (the acquisition
   * plane), shown with no sample and no copy.
   */
  frameSlices: number;
  /**
   * Slices gathered whole from the arrays of the frames (a plane of the voxel
   * grid that is not a frame as it is held, or a plane between two planes of
   * voxels), with no call of the general sampler.
   */
  gatheredSlices: number;
  /**
   * Rows of a kept slice across the frames gathered again on their own, for
   * a frame that arrived (`invalidateFrames`).
   */
  gatheredRows: number;
  /**
   * Calls of the general sampler (`sampleVolumeSlice`): an oblique plane, a
   * volume whose axes do not follow the view, a slab, a slice of several
   * components, the screen grid, or a frame held in no array.
   */
  generalSamples: number;
  /** Bytes that the sampler wrote into the pixel arrays of slices. */
  copiedBytes: number;
  /**
   * Requests for a slice none of whose frames has arrived, which a sampler
   * that samples only arrived frames (`onlyArrivedFrames`) answers with no
   * slice, reading and writing nothing.
   */
  emptySlices: number;
  /** Bytes of the pixel arrays that the sampler made for slices. */
  allocatedBytes: number;
};

/** The options of a `PlanarSliceSampler`, set by its draw step. */
export type PlanarSliceSamplerOptions = {
  /**
   * True when the draw step enlarges a slice after it has turned the values
   * into colours, as a 2D canvas does. A linear enlargement then mixes the
   * colours of neighbour voxels, which differs from the colour of the mixed
   * value wherever the VOI clips or the colormap bends, so a linear slice
   * needs the screen grid also along a volume axis. False (the default) for
   * a draw step that enlarges the values, as the vtk.js image mapper does.
   */
  enlargesColours?: boolean;
  /**
   * True to keep the fraction of a sample that mixes voxels of an integer
   * volume (see `sampleVolumeSlice`, `keepFractions`): such a slice is a
   * Float32Array. For a draw step that can filter float values as finely as
   * the GPU volume path. False (the default) rounds it into the array type of
   * the volume.
   */
  keepFractions?: boolean;
  /**
   * The largest width or height of a slice, in pixels: the largest 2D texture
   * or canvas of the draw step. It limits an oblique slice of voxel size and
   * the screen grid. Default 2048 (MAX_SCREEN_SLICE_SIZE). A slice along a
   * volume axis always has the size of the volume across that axis.
   */
  maxSliceSize?: number;
  /** Optional lower work limit for the final in-plane slab grid. */
  maxSlabSamples?: number;
  /**
   * Whether the draw step filters 32-bit float textures linearly. When it
   * does not, a float slice whose values do not fit a half float texture is
   * drawn with nearest filtering, so a linear slice of it is sampled on the
   * screen grid at rest (see `needsScreenGridSample`). Default: it does.
   */
  canFilterFloatTextures?: () => boolean;
  /**
   * True to sample a slab of more than MAX_SLAB_SAMPLES_AT_ONCE voxel samples
   * in steps (`continueSampling`), so that no request blocks the page for
   * long: `sample` then shows the plain slice of the plane at once, and
   * `sampleFiner` starts the steps of the screen grid. A slab of more than
   * MAX_CPU_SLAB_SAMPLES is not sampled (`isSlabTooLarge`). Default false:
   * every slab is sampled at once.
   */
  sampleSlabsInSteps?: boolean;
  /**
   * The value of a pixel outside the faces of the volume. Default: the lowest
   * value of the volume (`getOutsideValue`), which the clip planes of the
   * draw step hide. A labelmap takes 0, no label, as the GPU samples its
   * slice, so a draw step that has no clip planes shows no label there.
   */
  outsideValue?: number;
  /**
   * True to sample a slice only once a frame that it reads has arrived:
   * `sample` gives no slice for a plane none of whose frames the volume holds
   * yet (`getVolumeSliceFrameSpan`, `getFrameSource`), so the draw step shows
   * nothing of the layer, and `prefetch` skips such a plane. Nothing is read,
   * allocated or written for it; the first frame of the plane that arrives
   * samples it. Default false: such a slice is sampled, and the frames that
   * have not arrived read as zeros. Either way a plane across the frames
   * gathers only the rows of the frames that have arrived.
   */
  onlyArrivedFrames?: boolean;
};

/**
 * Whether one sample per screen pixel can give another picture than the
 * voxel-size slice that the draw step enlarges. That is so for an oblique
 * view. It is also so for a view along a volume axis that shows a linear
 * maximum or minimum slab: the GPU volume path takes the maximum of
 * interpolated samples for each screen pixel, which differs from the enlarged
 * maximum of the voxels. A NEAREST maximum or minimum slab along a volume
 * axis takes the same voxels for a screen pixel as for the voxel-size pixel
 * that covers it, so it needs no screen grid. A plain slice and an average
 * slab along a volume axis give the
 * same picture either way, unless the draw step enlarges colours and the
 * slice is linear (see `PlanarSliceSamplerOptions.enlargesColours`), or the
 * draw step cannot smooth the slice: a linear float slice that the GPU holds
 * in a 32-bit float texture on a device that cannot filter such textures
 * (see `drawsWithNearestFilter`). One sample per screen pixel then shows the
 * linear picture through nearest filtering unchanged. A NEAREST slice along a
 * volume axis, enlarged without smoothing, is the same picture for both draw
 * steps.
 */
export function needsScreenGridSample(
  volume: IImageVolume,
  viewPlaneNormal: Point3,
  inputs: PlanarCpuSliceInputs,
  enlargesColours: boolean,
  slice?: PlanarCpuSlice,
  canFilterFloatTextures: () => boolean = filtersFloatTextures
): boolean {
  if (getExactSliceAxis(volume, viewPlaneNormal) === undefined) {
    return true;
  }

  const linear = inputs.interpolationType !== InterpolationType.NEAREST;

  if (linear && enlargesColours) {
    return true;
  }

  if (
    linear &&
    slice &&
    drawsWithNearestFilter(slice) &&
    !canFilterFloatTextures()
  ) {
    return true;
  }

  const blendMode = inputs.slab?.blendMode;

  return (
    linear &&
    (blendMode === BlendModes.MAXIMUM_INTENSITY_BLEND ||
      blendMode === BlendModes.MINIMUM_INTENSITY_BLEND)
  );
}

/** The default of `PlanarSliceSamplerOptions.canFilterFloatTextures`. */
function filtersFloatTextures(): boolean {
  return true;
}

/**
 * Whether the GPU holds a slice in a 32-bit float texture, which it filters
 * only on a device that can filter float textures: a float slice whose lowest
 * or highest value lies beyond HALF_FLOAT_EXACT_LIMIT, so that vtk.js does
 * not keep it in a half float texture. A slice in another texture is smoothed
 * on every device.
 */
export function drawsWithNearestFilter(
  slice: Pick<PlanarCpuSlice, 'pixelData' | 'min' | 'max'>
): boolean {
  const { pixelData, min, max } = slice;

  if (
    !(pixelData instanceof Float32Array) &&
    !(pixelData instanceof Float64Array)
  ) {
    return false;
  }

  return !(
    min >= -HALF_FLOAT_EXACT_LIMIT &&
    min <= HALF_FLOAT_EXACT_LIMIT &&
    max >= -HALF_FLOAT_EXACT_LIMIT &&
    max <= HALF_FLOAT_EXACT_LIMIT
  );
}

/** The source of a row that reads a frame the volume holds no voxels of. */
const EMPTY_FRAME = Symbol('emptyFrame');

/**
 * For a slice each of whose rows reads one frame (a plane across the frames,
 * see `getVolumeSliceFrameRows`): the frame of each row, what it read (the
 * array of the frame, or EMPTY_FRAME) and the lowest and highest value of
 * each row.
 */
type FrameRows = {
  firstFrame: number;
  frameStep: number;
  sources: Array<PixelDataTypedArray | typeof EMPTY_FRAME>;
  rowMin: Float64Array;
  rowMax: Float64Array;
};

/** One kept slice with the geometry it was sampled for. */
type CachedSlice = {
  geometry: VolumeSliceGeometry;
  slice: PlanarCpuSlice;
  generation: number;
  frameRows?: FrameRows;
};

/**
 * The sample step of the sampled slice render path. It cuts the slice of the
 * view plane out of a volume with getVolumeSlabGeometry and sampleVolumeSlice.
 *
 * It keeps a small cache: the slice on screen and up to
 * CPU_SLICE_PREFETCH_NEIGHBOURS neighbours on each side along the view
 * normal, at most CPU_SLICE_CACHE_SIZE slices. A slice is kept for its
 * plane and its sampling inputs. A request whose plane and inputs match a kept
 * slice, with pixels as fine or finer, returns that slice and does not sample,
 * so a change of zoom, pan or appearance costs nothing, and a scroll to a
 * prefetched neighbour costs nothing either. A change of the view normal or of
 * the inputs drops the kept slices; `invalidate` drops them for new voxel
 * data. When the cache is full, the slice farthest from the slice on screen
 * is dropped.
 *
 * Each kept slice owns its pixel array. The arrays of dropped slices are
 * reused for new samples of the same size and of the array type that the
 * sample gives (`getVolumeSliceArrayType`, which can differ from one slice to
 * the next), so a scroll does not allocate once the cache is warm.
 *
 * A slice at rest that needs it is sampled once more on the screen grid (see
 * `sampleFiner`), which depends on how the draw step enlarges a slice
 * (`PlanarSliceSamplerOptions`). Only one such slice is kept, apart from the cache, which
 * bounds the memory to one sample per device pixel plus the voxel-size
 * slices.
 */
export class PlanarSliceSampler {
  private readonly enlargesColours: boolean;
  private readonly keepFractions: boolean;
  private readonly maxSliceSize: number;
  private readonly maxSlabSamples: number;
  private readonly canFilterFloatTextures: () => boolean;
  private readonly sampleSlabsInSteps: boolean;
  private readonly outsideValue?: number;
  private readonly onlyArrivedFrames: boolean;
  private entries: CachedSlice[] = [];
  private current?: CachedSlice;
  private fine?: CachedSlice;
  private shown?: PlanarCpuSlice;
  private steps?: SlabSteps;
  private preview?: CachedSlice & { previewFor: SliceRequest };
  private slabTooLarge = false;
  /** The screen grid of the last request (`sample`). */
  private screen?: VolumeSliceGeometry;
  /**
   * True while the pass at rest (`sampleFiner`) has not decided yet about a slab
   * that it may replace: after the steps of a slab, and after a move of a view
   * that shows a coarse one.
   */
  private restDue = false;
  private spareArrays: PixelDataTypedArray[] = [];
  private readonly frameArrays = new WeakSet<PixelDataTypedArray>();
  private generation = 0;
  /** The generation of the last change that was more than frames of a load. */
  private framesOnlySince = 0;
  /** As `framesOnlySince`, but the end of the load does not count either. */
  private restsSince = 0;
  private statistics: Omit<PlanarSliceCacheStatistics, 'size'> = {
    hits: 0,
    misses: 0,
    prefetched: 0,
    refined: 0,
    frameSlices: 0,
    gatheredSlices: 0,
    gatheredRows: 0,
    generalSamples: 0,
    copiedBytes: 0,
    emptySlices: 0,
    allocatedBytes: 0,
  };

  constructor(options: PlanarSliceSamplerOptions = {}) {
    this.enlargesColours = options.enlargesColours ?? false;
    this.keepFractions = options.keepFractions ?? false;
    this.maxSliceSize = options.maxSliceSize ?? MAX_SCREEN_SLICE_SIZE;
    this.maxSlabSamples = Math.max(
      MAX_PREVIEW_SLAB_SAMPLES,
      Math.min(
        options.maxSlabSamples ?? MAX_CPU_SLAB_SAMPLES,
        MAX_CPU_SLAB_SAMPLES
      )
    );
    this.canFilterFloatTextures =
      options.canFilterFloatTextures ?? filtersFloatTextures;
    this.sampleSlabsInSteps = options.sampleSlabsInSteps ?? false;
    this.outsideValue = options.outsideValue;
    this.onlyArrivedFrames = options.onlyArrivedFrames ?? false;
  }

  /**
   * Returns the slice of the view plane of a camera, sampled with the given
   * inputs, or undefined when the plane or its slab misses the volume or, for a
   * sampler that samples only arrived frames (`onlyArrivedFrames`), when no
   * frame that the plane reads has arrived and no slice of it is kept. The pixels
   * have about the size of a voxel. When the kept slice of the screen grid
   * was sampled for the same plane, inputs and screen grid (`screen`, see
   * `getScreenSliceGeometry`), that slice is returned in its place, so a
   * change of the appearance keeps the finer picture. A view that moved
   * gets the voxel-size slice, which the GPU places for any pan, zoom and
   * rotation. A sampler that samples slabs in steps returns a coarse slab of
   * the plane for a large slab that it does not keep yet, sampled at once,
   * and starts the steps of that slab (`startSlabSteps`); a slab of more than
   * MAX_CPU_SLAB_SAMPLES is sampled coarser, within that limit
   * (`getSliceRequest`, `isSlabTooLarge`). A view at rest that shows the slice
   * of the screen grid, and for which only frames of a load arrived
   * (`invalidateFrames`) or the load ended (`invalidateAtEndOfLoad`), gets that
   * slice sampled again at once, so its picture stays sharp.
   */
  sample(
    volume: IImageVolume,
    camera: SliceCamera | undefined,
    inputs: PlanarCpuSliceInputs,
    screen?: VolumeSliceGeometry
  ): PlanarCpuSlice | undefined {
    if (!camera?.focalPoint || !camera.viewPlaneNormal) {
      return this.shown;
    }

    const previous = this.current;
    const isSameScreen =
      this.screen && screen && isSameScreenGrid(this.screen, screen);

    this.screen = screen;

    const viewGeometry = getSliceGeometry(
      volume,
      camera,
      inputs,
      this.maxSliceSize
    );

    if (!viewGeometry) {
      this.steps = undefined;
      this.dropPreview();
      this.showNothing();

      return;
    }

    const request = this.getSliceRequest(volume, viewGeometry, inputs);
    const { geometry } = request;
    const requestInputs = request.inputs;
    const staysFine = this.isFineBehindLoad(geometry, requestInputs, screen);

    this.refreshFrameRows(volume, geometry, requestInputs);
    this.dropOtherViews(geometry, requestInputs);

    const cached = this.find(geometry, requestInputs);

    if (!cached && !this.hasArrivedFrame(volume, geometry, requestInputs)) {
      this.dropSlabSteps(geometry, requestInputs);
      this.statistics.emptySlices++;
      this.showNothing();

      return;
    }

    if (!cached && this.startSlabSteps(volume, request, screen)) {
      return this.shown;
    }

    this.dropSlabSteps(geometry, requestInputs);

    if (cached) {
      if (cached !== this.current) {
        this.statistics.hits++;
        this.slabTooLarge = request.tooLarge;
      }

      this.current = cached;
    } else {
      this.slabTooLarge = request.tooLarge;
      this.statistics.misses++;
      this.current = this.store(volume, geometry, requestInputs, geometry);

      if (request.tooLarge) {
        this.current.slice.coarse = true;
      }
    }

    const { fine } = this;

    if (
      fine &&
      screen &&
      isSameScreenGrid(fine.geometry, screen) &&
      isSameCutPlane(fine.geometry, geometry)
    ) {
      // The slab of this view itself, also when the last view was too large.
      this.slabTooLarge = false;
      this.restDue = false;
      this.shown = fine.slice;

      return this.shown;
    }

    if (this.current !== previous || !isSameScreen) {
      this.restDue = !!this.current.slice.coarse;
    }

    this.shown =
      (staysFine && this.sampleFiner(volume, camera, inputs, screen)) ||
      this.current.slice;

    return this.shown;
  }

  /**
   * Whether the slice of the screen grid is on screen for this very view, and
   * only a load went on or ended since it was sampled.
   */
  private isFineBehindLoad(
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs,
    screen: VolumeSliceGeometry | undefined
  ): boolean {
    const { fine } = this;

    return (
      !!fine &&
      !!screen &&
      fine.slice === this.shown &&
      fine.generation !== this.generation &&
      fine.generation >= this.restsSince &&
      isSameInputs(fine.slice.sampledFor, inputs) &&
      isSameScreenGrid(fine.geometry, screen) &&
      isSameCutPlane(fine.geometry, geometry)
    );
  }

  /** Shows no slice, for a plane beside the volume or with no arrived frame. */
  private showNothing(): void {
    this.slabTooLarge = false;
    this.restDue = false;
    this.current = undefined;
    this.shown = undefined;
  }

  /**
   * Samples the slice on screen again on the screen grid, for a view at rest
   * that needs it: one sample at the centre of each device pixel (see
   * `getScreenSliceGeometry`). Drawn with one texel per device pixel, the
   * texture filtering of the draw step does not change the values, so the
   * picture is the one of the GPU volume path, which samples the volume once
   * per fragment. That holds for NEAREST too: a voxel-size slice enlarged on
   * the GPU shows square blocks along the slice grid, and only a sample per
   * screen pixel shows the cut through each voxel.
   *
   * It samples nothing for a view whose voxel-size slice already gives that
   * picture (see `needsScreenGridSample`), when
   * the screen grid does not lie in the plane of the slice on screen, when
   * the kept slice of the screen grid already matches, or when the sample
   * would take more than MAX_CPU_SLICE_SAMPLES voxel samples (the pixels of
   * the screen grid times the slab samples of each pixel), the limit that the
   * render path decision uses for a slab; the coarse slice then stays on
   * screen. A plain slice of a canvas of up to 5 million device pixels
   * (2236 x 2236) is within that limit. A slab sampled in steps has the limit
   * MAX_CPU_SLAB_SAMPLES, for the pixels that lie on the volume only
   * (`getVolumeSlicePart`): the rest of the canvas takes no sample, so a
   * canvas much larger than the volume does not make the slab too large. The
   * new slice replaces the kept one.
   *
   * Frames of a load that arrived since the slice on screen was sampled
   * (`invalidateFrames`) do not stop it: it samples the voxels of now. Only a
   * slab that is sampled in steps waits until the frames that it reads have
   * arrived, because each of them would start its steps again.
   *
   * @returns the slice of the screen grid, or undefined when none was sampled
   */
  sampleFiner(
    volume: IImageVolume,
    camera: SliceCamera | undefined,
    requestedInputs: PlanarCpuSliceInputs,
    screen: VolumeSliceGeometry | undefined
  ): PlanarCpuSlice | undefined {
    const { current, fine } = this;

    if (!current || current.generation < this.framesOnlySince) {
      return;
    }

    if (
      current.generation !== this.generation &&
      this.sampleSlabsInSteps &&
      requestedInputs.slab
    ) {
      return;
    }

    // This pass replaces the slice on screen, or leaves it until the view moves.
    this.restDue = false;

    if (
      !camera?.viewPlaneNormal ||
      !screen ||
      !isSameCutPlane(current.geometry, screen)
    ) {
      return;
    }

    const normal = current.geometry.zDirection;
    const inputs = requestedInputs;

    if (
      !isSameInputs(current.slice.sampledFor, inputs) ||
      !needsScreenGridSample(
        volume,
        normal,
        inputs,
        this.enlargesColours,
        current.slice,
        this.canFilterFloatTextures
      )
    ) {
      return;
    }

    if (
      fine &&
      fine.generation === this.generation &&
      isSameInputs(fine.slice.sampledFor, inputs) &&
      isSameScreenGrid(fine.geometry, screen)
    ) {
      return;
    }

    const geometry: VolumeSliceGeometry = {
      ...screen,
      sliceIndex: current.geometry.sliceIndex,
    };
    const sampleCount = getSampleCount(volume, geometry, inputs);

    if (this.sampleSlabsInSteps && inputs.slab) {
      this.slabTooLarge = false;

      if (sampleCount > MAX_SLAB_SAMPLES_AT_ONCE) {
        const part = getVolumeSlicePart(volume, geometry, inputs.slab);

        if (
          sampleCount > this.maxSlabSamples &&
          getSampleCount(volume, getPartGeometry(geometry, part), inputs) >
            this.maxSlabSamples
        ) {
          this.slabTooLarge = true;
          current.slice.coarse = true;

          return;
        }

        if (
          !this.steps?.fine ||
          !isSameScreenGrid(this.steps.geometry, geometry)
        ) {
          this.steps = this.createSlabSteps(
            volume,
            { geometry, inputs, tooLarge: false },
            true,
            false,
            part
          );
        }

        return;
      }
    } else if (sampleCount > MAX_CPU_SLICE_SAMPLES) {
      return;
    }

    const start = performance.now();

    if (fine) {
      this.addSpareArray(fine.slice.pixelData);
    }

    this.fine = this.sampleEntry(volume, geometry, inputs, false);
    this.statistics.lastFineSampleMs = performance.now() - start;
    this.statistics.refined++;
    this.shown = this.fine.slice;

    return this.fine.slice;
  }

  /**
   * Samples the slice of a neighbour plane into the cache, ahead of a scroll,
   * with pixels of about the size of a voxel. It does nothing when the plane
   * is kept already, when there is no current slice with the same view normal
   * and inputs, or when the sample would take more than
   * MAX_PREFETCH_SLICE_SAMPLES voxel samples. The slice on screen does not
   * change.
   *
   * @returns true when it sampled
   */
  prefetch(
    volume: IImageVolume,
    camera: SliceCamera | undefined,
    requestedInputs: PlanarCpuSliceInputs
  ): boolean {
    const { current } = this;

    if (
      !current ||
      current.generation !== this.generation ||
      !camera?.focalPoint ||
      !camera.viewPlaneNormal
    ) {
      return false;
    }

    const geometry = getSliceGeometry(
      volume,
      camera,
      requestedInputs,
      this.maxSliceSize
    );

    if (!geometry || !isSameDirections(current.geometry, geometry)) {
      return false;
    }

    const inputs = requestedInputs;

    if (
      !isSameInputs(current.slice.sampledFor, inputs) ||
      this.find(geometry, inputs) ||
      getSampleCount(volume, geometry, inputs) > MAX_PREFETCH_SLICE_SAMPLES ||
      !this.hasArrivedFrame(volume, geometry, inputs)
    ) {
      return false;
    }

    this.statistics.prefetched++;
    this.store(volume, geometry, inputs, current.geometry);

    return true;
  }

  /**
   * Runs the steps of the slab that this sampler samples in steps until
   * `deadline` (a `performance.now()` time) has passed, at least one band of
   * rows. When the slab is done it is the slice on screen: a slab of the
   * voxel size is kept in the cache like any sampled slice, a slab of the
   * screen grid as the slice of the screen grid. Steps of a stale generation
   * are dropped.
   *
   * @returns the slab when it is done, undefined otherwise
   */
  continueSampling(
    volume: IImageVolume,
    deadline: number
  ): PlanarCpuSlice | undefined {
    const { steps } = this;

    if (!steps || steps.generation !== this.generation) {
      this.steps = undefined;

      return;
    }

    const start = performance.now();
    const { geometry, numberOfComponents, part, pixelData } = steps;
    const rowLength = geometry.width * numberOfComponents;
    const bandLength = part.width * numberOfComponents;

    while (steps.nextRow < part.height) {
      const rows = Math.min(steps.rowsPerStep, part.height - steps.nextRow);
      const firstRow = part.row + steps.nextRow;
      const firstPixel =
        firstRow * rowLength + part.column * numberOfComponents;
      // A single row or a band of whole rows is contiguous in the destination.
      const target =
        rows === 1 || bandLength === rowLength
          ? (pixelData.subarray(
              firstPixel,
              firstPixel + rows * bandLength
            ) as PixelDataTypedArray)
          : undefined;
      const band = sampleVolumeSlice({
        ...steps.options,
        geometry: getPartGeometry(geometry, {
          ...part,
          row: firstRow,
          height: rows,
        }),
        pixelData: target,
      });

      if (band.pixelData !== target) {
        for (let row = 0; row < rows; row++) {
          pixelData.set(
            band.pixelData.subarray(row * bandLength, (row + 1) * bandLength),
            firstPixel + row * rowLength
          );
        }
      }

      steps.min = Math.min(steps.min, band.min);
      steps.max = Math.max(steps.max, band.max);
      steps.nextRow += rows;

      if (performance.now() >= deadline) {
        break;
      }
    }

    steps.ms += performance.now() - start;

    if (steps.nextRow < part.height) {
      return;
    }

    this.steps = undefined;

    const entry: CachedSlice = {
      geometry,
      generation: steps.generation,
      slice: this.createSlice(
        volume,
        geometry,
        steps.inputs,
        pixelData,
        steps.min,
        steps.max,
        steps.insideVolume
      ),
    };

    if (steps.coarse) {
      entry.slice.coarse = true;
    }

    if (steps.fine) {
      if (this.fine) {
        this.addSpareArray(this.fine.slice.pixelData);
      }

      this.fine = entry;
      this.statistics.lastFineSampleMs = steps.ms;
      this.statistics.refined++;
    } else {
      this.keep(entry, geometry);
      this.current = entry;
      this.restDue = true;
      this.statistics.lastSampleMs = steps.ms;
      this.dropPreview();
    }

    this.shown = entry.slice;

    return this.shown;
  }

  /** Whether a slab waits for its steps (`continueSampling`). */
  hasPendingSteps(): boolean {
    return !!this.steps && this.steps.generation === this.generation;
  }

  /**
   * Whether a better picture of the slab of the view is still to come: its steps
   * wait, the pass at rest has not decided yet about the slab on screen
   * (`sampleFiner`), or a slab that is too large waits for new voxel data.
   */
  hasPendingWork(): boolean {
    return (
      this.hasPendingSteps() ||
      this.restDue ||
      (this.slabTooLarge && this.current?.generation !== this.generation)
    );
  }

  /**
   * Whether the slab of the view needs more voxel samples than
   * MAX_CPU_SLAB_SAMPLES, so that the picture on screen is not that slab:
   * a coarser slab within that limit (`PlanarCpuSlice.coarse`), or a slab of
   * the voxel size where the screen grid is needed (`needsScreenGridSample`).
   */
  isSlabTooLarge(): boolean {
    return this.slabTooLarge;
  }

  /** The slice on screen, or undefined. */
  getSlice(): PlanarCpuSlice | undefined {
    return this.shown;
  }

  /** The counts of this sampler and the number of slices it keeps. */
  getStatistics(): PlanarSliceCacheStatistics {
    const kept = this.fine ? [...this.entries, this.fine] : this.entries;

    return {
      ...this.statistics,
      size: kept.filter((entry) => entry.generation === this.generation).length,
    };
  }

  /**
   * Makes every kept slice stale, so the next request samples again, for
   * example after new voxel data. Stale slices are dropped at the next
   * request.
   */
  invalidate(): void {
    this.invalidateAtEndOfLoad();
    this.restsSince = this.generation;
  }

  /**
   * Makes every kept slice stale, as `invalidate`, for the end of a load: the
   * slices are sampled again whole, and a view that rests stays sharp.
   */
  invalidateAtEndOfLoad(): void {
    this.generation++;
    this.framesOnlySince = this.generation;
  }

  /**
   * Makes every kept slice stale for frames that the volume delivered while
   * it loads, and for nothing else: the voxels of a frame change only with a
   * new array for it (an image that arrives). The next request takes the
   * slice of the acquisition plane again (the array of the frame), and
   * gathers again only the rows of the slice on screen across the frames
   * whose frame holds another array than when they were gathered
   * (`refreshFrameRows`). Any other slice is sampled again.
   */
  invalidateFrames(): void {
    this.generation++;
  }

  /**
   * Makes the kept slices of the other planes stale, for frames that a load
   * delivered and that the plane on screen does not read. What belongs to the
   * view on screen stays: its slices, and the steps of its slab that still
   * run. What was stale before stays stale.
   */
  invalidateOtherPlanes(): void {
    const { generation } = this;

    this.generation++;

    [this.current, this.fine, this.preview, this.steps].forEach((kept) => {
      if (kept?.generation === generation) {
        kept.generation = this.generation;
      }
    });
  }

  /** Drops the kept slices and their pixel arrays. */
  release(): void {
    this.entries = [];
    this.current = undefined;
    this.fine = undefined;
    this.shown = undefined;
    this.steps = undefined;
    this.preview = undefined;
    this.slabTooLarge = false;
    this.screen = undefined;
    this.restDue = false;
    this.spareArrays = [];
    this.invalidate();
  }

  /**
   * Brings the slice on screen up to date row by row after frames arrived
   * (`invalidateFrames`), when it is a slice across the frames of the same
   * plane and inputs that was sampled since the last full invalidation: each
   * row whose frame holds another array now is gathered again in place, into
   * the same pixel array, and the slice is a new object that names those
   * rows (`updatedRows`). Rows whose frame did not change are not touched.
   * Gives up, leaving the slice stale so that it is sampled again whole,
   * when a frame is held in no array or a row cannot be gathered.
   */
  private refreshFrameRows(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): void {
    const entry = this.current;
    const frameRows = entry?.frameRows;

    if (
      !frameRows ||
      entry.generation === this.generation ||
      entry.generation < this.framesOnlySince ||
      !isSameInputs(entry.slice.sampledFor, inputs) ||
      !isSamePlane(entry.geometry, geometry)
    ) {
      return;
    }

    const { height, width } = entry.geometry;
    const sources = new Array<PixelDataTypedArray | typeof EMPTY_FRAME>(height);
    const changed: number[] = [];

    for (let row = 0; row < height; row++) {
      const source = getFrameSource(
        volume,
        frameRows.firstFrame + row * frameRows.frameStep
      );

      if (!source) {
        return;
      }

      sources[row] = source;

      if (source !== frameRows.sources[row]) {
        changed.push(row);
      }
    }

    const options = {
      ...this.getSampleOptions(volume, entry.geometry, inputs),
      pixelData: entry.slice.pixelData,
    };

    for (const row of changed) {
      const gathered = gatherVolumeSlice(options, row, 1);

      if (!gathered || gathered.pixelData !== entry.slice.pixelData) {
        return;
      }

      frameRows.sources[row] = sources[row];
      frameRows.rowMin[row] = gathered.min;
      frameRows.rowMax[row] = gathered.max;
      this.statistics.gatheredRows++;
      this.statistics.copiedBytes +=
        width * entry.slice.pixelData.BYTES_PER_ELEMENT;
    }

    entry.generation = this.generation;

    if (!changed.length) {
      return;
    }

    entry.slice = {
      ...entry.slice,
      min: Math.min(...frameRows.rowMin),
      max: Math.max(...frameRows.rowMax),
      updatedRows: changed,
    };
  }

  /**
   * Whether a frame that a sample of the slice of a geometry can read
   * (`getVolumeSliceFrameSpan`) has arrived: a frame that the volume holds in
   * an array, or whose holder cannot be told (`getFrameSource`). Always true
   * for a sampler that samples every slice (`onlyArrivedFrames` false), and
   * for a slice that reaches no frame of the volume.
   */
  private hasArrivedFrame(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): boolean {
    if (!this.onlyArrivedFrames) {
      return true;
    }

    const span = getVolumeSliceFrameSpan({
      volume,
      geometry,
      interpolationType: inputs.interpolationType,
      slab: inputs.slab,
    });

    if (!span) {
      return true;
    }

    for (let frame = span.first; frame <= span.last; frame++) {
      if (getFrameSource(volume, frame) !== EMPTY_FRAME) {
        return true;
      }
    }

    return false;
  }

  /**
   * The kept slice of the plane of a geometry, sampled with the same inputs
   * and with pixels as fine or finer, if any.
   */
  private find(
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): CachedSlice | undefined {
    return this.entries.find(
      (entry) =>
        entry.generation === this.generation &&
        isSameInputs(entry.slice.sampledFor, inputs) &&
        isSamePlane(entry.geometry, geometry) &&
        entry.geometry.spacing[0] <= geometry.spacing[0] + POSITION_TOLERANCE &&
        entry.geometry.spacing[1] <= geometry.spacing[1] + POSITION_TOLERANCE
    );
  }

  /**
   * Drops the kept slices that a request for this geometry and these inputs
   * can never use: stale slices, slices of other inputs and slices of another
   * view direction.
   */
  private dropOtherViews(
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): void {
    this.entries = this.entries.filter((entry) => {
      const keep =
        entry.generation === this.generation &&
        isSameInputs(entry.slice.sampledFor, inputs) &&
        isSameDirections(entry.geometry, geometry);

      if (!keep) {
        this.addSpareArray(entry.slice.pixelData);
      }

      return keep;
    });

    if (this.current && !this.entries.includes(this.current)) {
      this.current = undefined;
    }

    const { fine } = this;

    if (
      fine &&
      !(
        fine.generation === this.generation &&
        isSameInputs(fine.slice.sampledFor, inputs) &&
        isSameCutPlane(fine.geometry, geometry)
      )
    ) {
      this.addSpareArray(fine.slice.pixelData);
      this.fine = undefined;
    }
  }

  /**
   * Samples a slice and keeps it. A kept slice of the same plane and inputs is
   * replaced. When the cache is full, the slice farthest from the plane of
   * `reference` is dropped first, and its pixel array is reused.
   */
  private store(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs,
    reference: VolumeSliceGeometry
  ): CachedSlice {
    this.makeRoom(geometry, inputs, reference);

    const start = performance.now();
    const entry = this.sampleEntry(
      volume,
      geometry,
      inputs,
      getExactSliceAxis(volume, geometry.zDirection) !== undefined
    );

    this.statistics.lastSampleMs = performance.now() - start;
    this.entries.push(entry);

    return entry;
  }

  /**
   * Drops a kept slice of the same plane and inputs, and the slices farthest
   * from the plane of `reference` while the cache is full.
   */
  private makeRoom(
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs,
    reference: VolumeSliceGeometry
  ): void {
    this.entries = this.entries.filter((entry) => {
      const samePlane =
        entry.generation === this.generation &&
        isSameInputs(entry.slice.sampledFor, inputs) &&
        isSamePlane(entry.geometry, geometry);

      if (samePlane) {
        this.addSpareArray(entry.slice.pixelData);
      }

      return !samePlane;
    });

    while (this.entries.length >= CPU_SLICE_CACHE_SIZE) {
      this.dropFarthest(reference);
    }
  }

  /** Keeps a slab that its steps sampled, as `store` keeps a sampled slice. */
  private keep(entry: CachedSlice, geometry: VolumeSliceGeometry): void {
    this.makeRoom(geometry, entry.slice.sampledFor, geometry);
    this.entries.push(entry);
  }

  /**
   * What a request of the view samples. For a sampler that samples slabs in steps, a
   * slab of more than MAX_CPU_SLAB_SAMPLES voxel samples is made coarser
   * until it is within that limit (`coarsenSlab`), and is too large
   * (`isSlabTooLarge`). Any other request samples the geometry of the view.
   */
  private getSliceRequest(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): SliceRequest {
    const request = { geometry, inputs, tooLarge: false };

    if (
      !this.sampleSlabsInSteps ||
      !inputs.slab ||
      getSampleCount(volume, geometry, inputs) <= this.maxSlabSamples
    ) {
      return request;
    }

    return {
      ...coarsenSlab(volume, request, this.maxSlabSamples),
      tooLarge: true,
    };
  }

  /**
   * For a sampler that samples slabs in steps, a slab that the cache does not
   * hold and that is too much work for one request: more than
   * MAX_SLAB_SAMPLES_AT_ONCE voxel samples, or, for a slab of a plane of the
   * voxel grid, which a gather reads (`gatherVolumeSlice`), more than the work
   * bound of `rendering.planar.cpuSlab` (`maxVoxelSamples`). A grid-aligned
   * gather within the automatic CPU budget always draws the full
   * slab of the frame. For any other slab it shows a coarse slab of the plane
   * at once, of at most MAX_PREVIEW_SLAB_SAMPLES voxel samples
   * (`coarsenSlab`), and starts the steps of the slab, unless the steps of
   * that slab run already. So the plain slice of the plane is never shown in
   * place of a slab. A kept slab of the screen grid for the same plane,
   * inputs and screen grid is shown in place of the coarse slab.
   *
   * @returns false when the slab is sampled at once, as by any sampler
   */
  private startSlabSteps(
    volume: IImageVolume,
    request: SliceRequest,
    screen: VolumeSliceGeometry | undefined
  ): boolean {
    const { geometry, inputs } = request;

    if (!this.sampleSlabsInSteps || !inputs.slab) {
      return false;
    }

    const insideVolume =
      getExactSliceAxis(volume, geometry.zDirection) !== undefined;
    const sampleCount = getSampleCount(volume, geometry, inputs);

    if (
      sampleCount <= MAX_SLAB_SAMPLES_AT_ONCE ||
      (insideVolume && sampleCount <= getCpuSlabBounds().maxVoxelSamples)
    ) {
      return false;
    }
    const pending = this.steps;

    this.current = undefined;
    this.slabTooLarge = request.tooLarge;

    if (
      !pending ||
      pending.fine ||
      pending.generation !== this.generation ||
      !isSameInputs(pending.inputs, inputs) ||
      !isSamePlane(pending.geometry, geometry)
    ) {
      this.statistics.misses++;
      this.steps = this.createSlabSteps(volume, request, false, insideVolume);
    }

    const preview = this.getPreview(volume, request, insideVolume);
    const { fine } = this;

    this.shown =
      fine &&
      screen &&
      isSameScreenGrid(fine.geometry, screen) &&
      isSameCutPlane(fine.geometry, geometry)
        ? fine.slice
        : preview.slice;

    return true;
  }

  /**
   * The coarse slab shown while the steps of the slab of a request run: the
   * kept one when it was made for the same plane and inputs in this
   * generation, otherwise a new one of at most MAX_PREVIEW_SLAB_SAMPLES voxel
   * samples, sampled at once.
   */
  private getPreview(
    volume: IImageVolume,
    request: SliceRequest,
    insideVolume: boolean
  ): CachedSlice {
    const kept = this.preview;

    if (
      kept &&
      kept.generation === this.generation &&
      isSameInputs(kept.previewFor.inputs, request.inputs) &&
      isSamePlane(kept.previewFor.geometry, request.geometry)
    ) {
      return kept;
    }

    this.dropPreview();

    const coarse = coarsenSlab(volume, request, MAX_PREVIEW_SLAB_SAMPLES);
    const entry = this.sampleEntry(
      volume,
      coarse.geometry,
      coarse.inputs,
      insideVolume
    );

    entry.slice.coarse = true;
    this.preview = { ...entry, previewFor: request };

    return this.preview;
  }

  /** Drops the coarse slab shown while steps ran, and reuses its array. */
  private dropPreview(): void {
    if (this.preview) {
      this.addSpareArray(this.preview.slice.pixelData);
      this.preview = undefined;
    }
  }

  /**
   * Drops the steps of a slab that a request makes useless: steps of the
   * screen grid, whose grid may have moved (`sampleFiner` starts them again
   * at rest), and steps for another plane or other inputs. Drops the coarse
   * slab shown while they ran too.
   */
  private dropSlabSteps(
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): void {
    const { steps } = this;

    if (
      steps &&
      (steps.fine ||
        !isSameInputs(steps.inputs, inputs) ||
        !isSamePlane(steps.geometry, geometry))
    ) {
      this.restDue ||= steps.fine;
      this.steps = undefined;
    }

    this.dropPreview();
  }

  /**
   * Prepares the steps of the slab of a request (`continueSampling`), for the
   * part of its grid that they sample, the whole grid by default.
   */
  private createSlabSteps(
    volume: IImageVolume,
    request: SliceRequest,
    fine: boolean,
    insideVolume: boolean,
    part: SliceGridPart = {
      column: 0,
      row: 0,
      width: request.geometry.width,
      height: request.geometry.height,
    }
  ): SlabSteps {
    const { geometry, inputs } = request;
    const options = this.getSampleOptions(volume, geometry, inputs);
    const numberOfComponents = getNumberOfComponents(volume);
    const ArrayType = getVolumeSliceArrayType(options);
    const length = geometry.width * geometry.height * numberOfComponents;
    const slabSamples = getSampleCount(
      volume,
      { ...geometry, width: 1, height: 1 },
      inputs
    );
    const spare = this.takeSpareArray(ArrayType, length);
    const pixelData = spare ?? (new ArrayType(length) as PixelDataTypedArray);

    this.countAllocation(pixelData, spare);

    const cropped =
      part.width < geometry.width || part.height < geometry.height;
    if (cropped) {
      pixelData.fill(options.outsideValue ?? 0);
    }

    return {
      geometry,
      part,
      inputs,
      generation: this.generation,
      fine,
      coarse: request.tooLarge,
      insideVolume,
      options,
      pixelData,
      numberOfComponents,
      rowsPerStep: Math.max(
        1,
        Math.floor(SLAB_STEP_SAMPLES / Math.max(1, part.width * slabSamples))
      ),
      nextRow: 0,
      // Use the value after conversion to the pixel array's data type.
      min: cropped ? pixelData[0] : Infinity,
      max: cropped ? pixelData[0] : -Infinity,
      ms: 0,
    };
  }

  /**
   * Samples the slice of a geometry into a new entry of this generation, into
   * a spare array of the size and array type that the sample gives.
   */
  private sampleEntry(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs,
    insideVolume: boolean
  ): CachedSlice {
    const options = this.getSampleOptions(volume, geometry, inputs);
    const frame = getFrameOfVolumeSlice(options);

    if (frame) {
      const { min, max } = getValueRange(frame);

      this.frameArrays.add(frame);
      this.statistics.frameSlices++;

      return {
        geometry,
        generation: this.generation,
        slice: {
          ...this.createSlice(
            volume,
            geometry,
            inputs,
            frame,
            min,
            max,
            insideVolume
          ),
          frameOfVolume: true,
        },
      };
    }

    const spare = this.takeSpareArray(
      getVolumeSliceArrayType(options),
      geometry.width * geometry.height * getNumberOfComponents(volume)
    );
    const byRows = gatherFrameRows(volume, { ...options, pixelData: spare });
    const gathered =
      byRows ?? gatherVolumeSlice({ ...options, pixelData: spare });

    if (gathered) {
      const { pixelData } = gathered;

      this.statistics.gatheredSlices++;
      this.statistics.copiedBytes += byRows
        ? byRows.gatheredRows * geometry.width * pixelData.BYTES_PER_ELEMENT
        : pixelData.byteLength;
      this.countAllocation(pixelData, spare);

      return {
        geometry,
        generation: this.generation,
        frameRows: byRows?.frameRows,
        slice: this.createSlice(
          volume,
          geometry,
          inputs,
          gathered.pixelData,
          gathered.min,
          gathered.max,
          insideVolume
        ),
      };
    }

    this.statistics.generalSamples++;

    const { pixelData, min, max } = sampleVolumeSlice({
      ...options,
      pixelData: spare,
    });

    this.statistics.copiedBytes += pixelData.byteLength;
    this.countAllocation(pixelData, spare);

    return {
      geometry,
      generation: this.generation,
      slice: this.createSlice(
        volume,
        geometry,
        inputs,
        pixelData,
        min,
        max,
        insideVolume
      ),
    };
  }

  /** Counts the bytes of a pixel array that a sample made, not reused. */
  private countAllocation(
    pixelData: PixelDataTypedArray,
    spare: PixelDataTypedArray | undefined
  ): void {
    if (pixelData !== spare) {
      this.statistics.allocatedBytes += pixelData.byteLength;
    }
  }

  /** The options of `sampleVolumeSlice` for a geometry and inputs. */
  private getSampleOptions(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs
  ): SampleVolumeSliceOptions {
    return {
      volume,
      geometry,
      interpolationType:
        inputs.interpolationType === InterpolationType.NEAREST
          ? InterpolationType.NEAREST
          : InterpolationType.LINEAR,
      outsideValue: this.outsideValue ?? getOutsideValue(volume),
      slab: inputs.slab,
      keepFractions: this.keepFractions,
    };
  }

  /** The plain object of a slice sampled for a geometry and inputs. */
  private createSlice(
    volume: IImageVolume,
    geometry: VolumeSliceGeometry,
    inputs: SampledInputs,
    pixelData: PixelDataTypedArray,
    min: number,
    max: number,
    insideVolume: boolean
  ): PlanarCpuSlice {
    const footprint = hasSlab(volume, inputs.slab?.thickness)
      ? getVolumeSliceFootprint(volume, geometry, inputs.slab)
      : undefined;
    // The rays of a slab leave the faces of its plane, unless they follow an
    // axis of the volume and the plane cuts it.
    const isInside =
      insideVolume &&
      (!footprint || coversGrid(footprint, geometry.width, geometry.height));

    return {
      pixelData,
      numberOfComponents: getNumberOfComponents(volume),
      width: geometry.width,
      height: geometry.height,
      origin: geometry.origin,
      xDirection: geometry.xDirection,
      yDirection: geometry.yDirection,
      zDirection: geometry.zDirection,
      spacing: geometry.spacing,
      min,
      max,
      insideVolume: isInside,
      footprint: isInside ? undefined : footprint,
      sampledFor: { ...inputs, sliceIndex: geometry.sliceIndex },
    };
  }

  /** Drops the kept slice that lies farthest from the plane of a geometry. */
  private dropFarthest(reference: VolumeSliceGeometry): void {
    let farthestIndex = 0;
    let farthestDistance = -Infinity;

    this.entries.forEach((entry, index) => {
      const distance =
        entry.generation === this.generation
          ? Math.abs(getPlaneDistance(reference, entry.geometry))
          : Infinity;

      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthestIndex = index;
      }
    });

    const [dropped] = this.entries.splice(farthestIndex, 1);

    this.addSpareArray(dropped.slice.pixelData);

    if (dropped === this.current) {
      this.current = undefined;
    }
  }

  /**
   * Keeps the pixel array of a dropped slice for a later sample of the same
   * size and type, unless the draw step may still show it (the array of the
   * slice on screen, which it shows with no copy) or it is a frame of the
   * volume, which the sampler must never write.
   */
  private addSpareArray(pixelData: PixelDataTypedArray): void {
    if (
      this.frameArrays.has(pixelData) ||
      pixelData === this.shown?.pixelData
    ) {
      return;
    }

    this.spareArrays.push(pixelData);

    if (this.spareArrays.length > MAX_SPARE_PIXEL_ARRAYS) {
      this.spareArrays.shift();
    }
  }

  /** Takes a spare array of the given array type and length. */
  private takeSpareArray(
    ArrayType: new (length: number) => PixelDataTypedArray,
    length: number
  ): PixelDataTypedArray | undefined {
    const index = this.spareArrays.findIndex(
      (pixelData) =>
        pixelData.length === length && pixelData.constructor === ArrayType
    );

    if (index < 0) {
      return;
    }

    return this.spareArrays.splice(index, 1)[0];
  }
}

/**
 * What a frame of a volume is held in, for `FrameRows`: the array of the
 * frame (`getFrameArray`, from the view of the voxel manager), EMPTY_FRAME
 * for a frame that the volume holds no voxels of, or undefined when neither
 * can be told (a volume without views of its frames), whose rows are then
 * not followed.
 */
function getFrameSource(
  volume: IImageVolume,
  frame: number
): PixelDataTypedArray | typeof EMPTY_FRAME | undefined {
  const voxelManager = volume.voxelManager as IImageVolume['voxelManager'] & {
    _getSliceView?: (sliceIndex: number) => PixelDataTypedArray | undefined;
    _getSliceReader?: (sliceIndex: number) => unknown;
  };

  if (!voxelManager?._getSliceView) {
    return;
  }

  const array = getFrameArray(volume, frame);

  if (array) {
    return array;
  }

  return voxelManager._getSliceReader?.(frame) === null
    ? EMPTY_FRAME
    : undefined;
}

/**
 * Gathers a slice each of whose rows reads one frame (a plane across the
 * frames, see `getVolumeSliceFrameRows`) row by row, and keeps for each row
 * its frame, what it read and the lowest and highest value of its samples
 * (`FrameRows`), so that a frame that arrives later changes its row only.
 * Only the rows of frames that have arrived are gathered, one run of
 * neighbour rows at a time; the frames that have not are not read, and
 * their rows hold zeros, the values that a gather of a frame without voxels
 * gives, in the pixel array made for the slice, or written into a reused one.
 * `gatheredRows` is the number of rows gathered. Undefined for any other
 * slice, for a volume whose frames cannot be followed, or when a row cannot
 * be gathered.
 */
function gatherFrameRows(
  volume: IImageVolume,
  options: SampleVolumeSliceOptions
):
  | (SampledVolumeSlice & { frameRows: FrameRows; gatheredRows: number })
  | undefined {
  const frames = getVolumeSliceFrameRows(options);

  if (!frames) {
    return;
  }

  const { height, width } = options.geometry;
  const sources = new Array<PixelDataTypedArray | typeof EMPTY_FRAME>(height);

  for (let row = 0; row < height; row++) {
    const source = getFrameSource(
      volume,
      frames.firstFrame + row * frames.frameStep
    );

    if (!source) {
      return;
    }

    sources[row] = source;
  }

  const rowMin = new Float64Array(height);
  const rowMax = new Float64Array(height);
  const ArrayType = getVolumeSliceArrayType(options);
  const reused =
    options.pixelData instanceof ArrayType &&
    options.pixelData.length === width * height;
  const pixelData = reused
    ? options.pixelData
    : (new ArrayType(width * height) as PixelDataTypedArray);
  let gatheredRows = 0;
  let row = 0;

  while (row < height) {
    let end = row + 1;

    while (
      end < height &&
      (sources[end] === EMPTY_FRAME) === (sources[row] === EMPTY_FRAME)
    ) {
      end++;
    }

    if (sources[row] === EMPTY_FRAME) {
      if (reused) {
        pixelData.fill(0, row * width, end * width);
      }
    } else {
      const gathered = gatherVolumeSlice(
        { ...options, pixelData },
        row,
        end - row,
        {
          min: rowMin.subarray(row, end),
          max: rowMax.subarray(row, end),
        }
      );

      if (gathered?.pixelData !== pixelData) {
        return;
      }

      gatheredRows += end - row;
    }

    row = end;
  }

  let min = Infinity;
  let max = -Infinity;

  for (let index = 0; index < height; index++) {
    min = rowMin[index] < min ? rowMin[index] : min;
    max = rowMax[index] > max ? rowMax[index] : max;
  }

  return {
    pixelData,
    min,
    max,
    gatheredRows,
    frameRows: { ...frames, sources, rowMin, rowMax },
  };
}

/**
 * The geometry of the slice of a camera plane, with pixels of about the voxel
 * size. That of a slab covers every ray that crosses the volume. NEAREST puts
 * an axis-aligned slice on the centre of its slice of voxels.
 */
function getSliceGeometry(
  volume: IImageVolume,
  camera: SliceCamera,
  inputs: PlanarCpuSliceInputs,
  maxSize: number
): VolumeSliceGeometry | undefined {
  return getVolumeSlabGeometry(
    volume,
    camera,
    {
      snapToSlice:
        (!inputs.slab &&
          inputs.interpolationType === InterpolationType.NEAREST) ||
        inputs.snapToSlice === true,
      maxSize,
    },
    hasSlab(volume, inputs.slab?.thickness) ? inputs.slab.thickness : 0
  );
}

/**
 * The geometry of the screen grid of a camera: one sample at the centre of
 * each device pixel of the canvas, in the plane of the focal point.
 *
 * Every field comes from `canvasToWorldPlanarViewState`, the canvas to world
 * function of the planar viewports, so flips, rotation, pan, zoom and an
 * anisotropic framing scale need no case of their own. That function
 * takes the canvas size and the canvas position in the same unit and puts
 * canvas position (0, 0) at the top left corner of the canvas, so the centre
 * of device pixel (i, j) is canvas position (i + 0.5, j + 0.5) with the size
 * in device pixels:
 * - origin: the world position of the centre of the first device pixel,
 * - xDirection and yDirection: the world directions of one device pixel to
 *   the right and one down, spacing: the world length of those steps,
 * - zDirection: the view plane normal, width x height: the canvas size.
 *
 * The origin and the steps are moved into the plane of the focal point
 * (`getStepInPlane`), so the grid lies in the same plane as the slice of
 * that plane and the sampler can tell that they match.
 *
 * A canvas side of more than `maxSize` device pixels (default
 * MAX_SCREEN_SLICE_SIZE; the render paths pass the limit of their draw step)
 * gets `maxSize` samples, evenly spread over the whole side, each a little
 * larger than a device pixel, and the draw step enlarges them.
 * `sliceIndex` is 0; the sampler sets it from the slice of the plane.
 *
 * @param canvasWidth - The canvas width in device pixels (`canvas.width`).
 * @param canvasHeight - The canvas height in device pixels (`canvas.height`).
 * @returns the geometry, or undefined for an empty canvas or an incomplete
 *   camera
 */
export function getScreenSliceGeometry(args: {
  camera: PlanarScreenCamera | undefined;
  canvasWidth: number;
  canvasHeight: number;
  maxSize?: number;
}): VolumeSliceGeometry | undefined {
  const {
    camera,
    canvasWidth,
    canvasHeight,
    maxSize = MAX_SCREEN_SLICE_SIZE,
  } = args;

  if (
    !camera?.focalPoint ||
    !camera.viewPlaneNormal ||
    !camera.viewUp ||
    !(camera.parallelScale > 0) ||
    !(canvasWidth >= 1) ||
    !(canvasHeight >= 1)
  ) {
    return;
  }

  const width = Math.min(Math.round(canvasWidth), maxSize);
  const height = Math.min(Math.round(canvasHeight), maxSize);
  const stepX = canvasWidth / width;
  const stepY = canvasHeight / height;
  const toWorld = (column: number, row: number) =>
    canvasToWorldPlanarViewState({
      camera,
      canvasWidth,
      canvasHeight,
      canvasPos: [(column + 0.5) * stepX, (row + 0.5) * stepY],
    });
  return screenSliceGeometry(camera, width, height, toWorld);
}

/**
 * The geometry of a part of a grid: its first pixel moves along the rows and
 * the columns, everything else stays, so every pixel keeps its world position.
 */
function getPartGeometry(
  geometry: VolumeSliceGeometry,
  part: SliceGridPart
): VolumeSliceGeometry {
  const { origin, xDirection, yDirection, spacing } = geometry;
  const stepX = part.column * spacing[0];
  const stepY = part.row * spacing[1];

  return {
    ...geometry,
    origin: [
      origin[0] + yDirection[0] * stepY + xDirection[0] * stepX,
      origin[1] + yDirection[1] * stepY + xDirection[1] * stepX,
      origin[2] + yDirection[2] * stepY + xDirection[2] * stepX,
    ],
    width: part.width,
    height: part.height,
  };
}

/** Count the actual layers intersecting this cut before budgeting in-plane work. */
function getSampleCount(
  volume: IImageVolume,
  geometry: VolumeSliceGeometry,
  inputs: SampledInputs
): number {
  return inputs.slab
    ? getVolumeSliceSampleCount({ volume, geometry, slab: inputs.slab })
    : geometry.width * geometry.height;
}

/**
 * A preview may use a coarser in-plane grid. Keep the ray and slab faces
 * fixed so a preview cannot skip layers while the full cut is sampled.
 */
function coarsenSlab(
  volume: IImageVolume,
  request: Pick<SliceRequest, 'geometry' | 'inputs'>,
  maxSamples: number
): Pick<SliceRequest, 'geometry' | 'inputs'> {
  const { geometry, inputs } = request;
  if (!inputs.slab) return request;
  let samples = getSampleCount(volume, geometry, inputs);

  if (samples <= maxSamples) {
    return request;
  }

  let reduction = samples / maxSamples;
  let coarse = geometry;

  for (let attempt = 0; attempt < 8 && samples > maxSamples; attempt++) {
    coarse = coarsenGeometry(geometry, reduction);
    samples = getSampleCount(volume, coarse, inputs);
    reduction *= Math.max(1.01, samples / maxSamples);
  }

  return { geometry: coarse, inputs };
}

/**
 * A geometry with about `reduction` times fewer pixels over the same part of
 * the plane: the first pixel and the size of a pixel change so that the
 * outer edges of the outer pixels stay where they were, and the slice index
 * stays. The side with the finer pixels gets coarser first, until the pixels
 * are square, then both sides alike. Each side keeps at least one pixel.
 */
function coarsenGeometry(
  geometry: VolumeSliceGeometry,
  reduction: number
): VolumeSliceGeometry {
  const { width, height, spacing, origin, xDirection, yDirection } = geometry;
  const finerX = spacing[0] <= spacing[1];
  const aspect = finerX ? spacing[1] / spacing[0] : spacing[0] / spacing[1];
  const both = reduction > aspect ? Math.sqrt(reduction / aspect) : 1;
  const finer = reduction > aspect ? aspect * both : reduction;
  const xFactor = finerX ? finer : both;
  const yFactor = finerX ? both : finer;
  const newWidth = Math.max(1, Math.ceil(width / xFactor));
  const newHeight = Math.max(1, Math.ceil(height / yFactor));
  const newSpacing: Point2 = [
    (width * spacing[0]) / newWidth,
    (height * spacing[1]) / newHeight,
  ];
  const shiftX = (newSpacing[0] - spacing[0]) / 2;
  const shiftY = (newSpacing[1] - spacing[1]) / 2;

  return {
    ...geometry,
    width: newWidth,
    height: newHeight,
    spacing: newSpacing,
    origin: [
      origin[0] + xDirection[0] * shiftX + yDirection[0] * shiftY,
      origin[1] + xDirection[1] * shiftX + yDirection[1] * shiftY,
      origin[2] + xDirection[2] * shiftX + yDirection[2] * shiftY,
    ],
  };
}

/**
 * Whether two geometries lie in the same plane, whatever their rows and
 * columns: the same normal and no distance between the planes.
 *
 * A slice along an axis of the volume keeps the rows and the columns of the
 * voxels, and the view may be turned against them by as little as rounding
 * turns an axis (`getExactSliceAxis`). Its first pixel then lies off the view
 * plane, the more so the farther it is from the point where the two meet.
 */
function isSameCutPlane(
  previous: VolumeSliceGeometry,
  next: VolumeSliceGeometry
): boolean {
  const reach = Math.hypot(
    ...next.origin.map((value, axis) => value - previous.origin[axis])
  );
  const turn = Math.max(getTurnOfGrid(previous), getTurnOfGrid(next));

  return (
    isSamePoint(previous.zDirection, next.zDirection, DIRECTION_TOLERANCE) &&
    Math.abs(getPlaneDistance(previous, next)) <=
      POSITION_TOLERANCE + turn * reach
  );
}

/** The part of a step along a row or a column that leaves the view plane. */
function getTurnOfGrid(geometry: VolumeSliceGeometry): number {
  const { xDirection, yDirection, zDirection } = geometry;

  return Math.hypot(
    vec3.dot(xDirection as unknown as vec3, zDirection as unknown as vec3),
    vec3.dot(yDirection as unknown as vec3, zDirection as unknown as vec3)
  );
}

/**
 * Whether two screen grids put their samples at the same world positions, up
 * to SCREEN_GRID_TOLERANCE of a pixel: the same size, pixel size, directions
 * and first pixel.
 */
function isSameScreenGrid(
  previous: VolumeSliceGeometry,
  next: VolumeSliceGeometry
): boolean {
  const pixelTolerance =
    SCREEN_GRID_TOLERANCE * Math.min(next.spacing[0], next.spacing[1]);

  return (
    previous.width === next.width &&
    previous.height === next.height &&
    Math.abs(previous.spacing[0] - next.spacing[0]) <= pixelTolerance &&
    Math.abs(previous.spacing[1] - next.spacing[1]) <= pixelTolerance &&
    isSameDirections(previous, next) &&
    isSamePoint(previous.origin, next.origin, pixelTolerance)
  );
}

/**
 * The distance along the normal of `reference` from its plane to the plane of
 * another geometry.
 */
function getPlaneDistance(
  reference: VolumeSliceGeometry,
  other: VolumeSliceGeometry
): number {
  const { origin, zDirection } = reference;

  return (
    (other.origin[0] - origin[0]) * zDirection[0] +
    (other.origin[1] - origin[1]) * zDirection[1] +
    (other.origin[2] - origin[2]) * zDirection[2]
  );
}

/** Whether two geometries have the same row, column and normal directions. */
function isSameDirections(
  previous: VolumeSliceGeometry,
  next: VolumeSliceGeometry
): boolean {
  return (
    isSamePoint(previous.xDirection, next.xDirection, DIRECTION_TOLERANCE) &&
    isSamePoint(previous.yDirection, next.yDirection, DIRECTION_TOLERANCE) &&
    isSamePoint(previous.zDirection, next.zDirection, DIRECTION_TOLERANCE)
  );
}

/**
 * Whether two geometries lie in the same plane, up to the rounding of a
 * camera that moved in its own plane. Two such geometries cut the same part of
 * the volume, whatever their pixel size. The slice index is not compared: for
 * an oblique plane it follows the focal point, which a pan moves.
 */
function isSamePlane(
  previous: VolumeSliceGeometry,
  next: VolumeSliceGeometry
): boolean {
  return (
    isSameDirections(previous, next) &&
    Math.abs(getPlaneDistance(previous, next)) <= POSITION_TOLERANCE
  );
}

/**
 * The sampling inputs that an appearance gives. NEAREST samples the nearest
 * voxel and puts an axis-aligned slice on the centre of its slice of voxels;
 * any other interpolation type samples linearly on the plane of the focal
 * point, as the GPU volume path does, whose default is linear.
 *
 * The slab follows the GPU volume path: `resolveSlabThickness` gives the
 * thickness, and a slab with no blend mode uses the average, the default slab
 * type of the vtk.js reslice mapper.
 */
export function getPlanarCpuSliceInputs(
  volume: IImageVolume,
  appearance: PlanarDisplaySetAppearance | undefined
): PlanarCpuSliceInputs {
  const thickness = resolveSlabThickness(appearance?.slabThickness);

  return {
    interpolationType:
      appearance?.interpolationType === InterpolationType.NEAREST
        ? InterpolationType.NEAREST
        : InterpolationType.LINEAR,
    slab:
      thickness > 0
        ? {
            thickness,
            blendMode:
              appearance?.blendMode ?? BlendModes.AVERAGE_INTENSITY_BLEND,
          }
        : undefined,
    dimensionGroupNumber: getActiveDimensionGroupNumber(volume),
  };
}

/**
 * The active dimension group number of a dynamic volume, or
 * undefined for a volume with one dimension group.
 */
export function getActiveDimensionGroupNumber(
  volume: IImageVolume
): number | undefined {
  if (!volume.isDynamicVolume?.()) {
    return;
  }

  return (volume as unknown as IDynamicImageVolume).dimensionGroupNumber;
}

/**
 * The value of a pixel outside the volume: the lowest value of the volume, as
 * the voxel manager gives its range, or 0 when the volume has no range yet. The clipping planes hide those pixels; this value
 * is the second line of defence. Each component of a colour volume is 0
 * (black) outside the volume.
 */
export function getOutsideValue(volume: IImageVolume): number {
  if (getNumberOfComponents(volume) > 1) {
    return 0;
  }

  const lowest = volume.voxelManager?.getRange?.()?.[0];

  return Number.isFinite(lowest) ? lowest : 0;
}

/**
 * The six planes of the faces of a volume, each keeping the inside. A face
 * lies half a voxel outside the centres of the outer voxels, which is the
 * space that the voxels cover. Each normal is perpendicular to its face also
 * when the axes of the volume are not perpendicular.

 */
export function getVolumeClipPlanes(
  volume: Pick<IImageVolume, 'dimensions' | 'direction' | 'origin' | 'spacing'>
): PlanarSliceClipPlane[] {
  const { dimensions, direction, origin, spacing } = volume;
  const axes = [0, 1, 2].map(
    (axis) =>
      [
        direction[axis * 3],
        direction[axis * 3 + 1],
        direction[axis * 3 + 2],
      ] as Point3
  );
  const planes: PlanarSliceClipPlane[] = [];

  axes.forEach((axisDirection, axis) => {
    const normal = getFaceNormal(
      axisDirection,
      axes[(axis + 1) % 3],
      axes[(axis + 2) % 3]
    );
    const lower = -0.5 * spacing[axis];
    const upper = (dimensions[axis] - 0.5) * spacing[axis];

    planes.push(
      {
        origin: offsetPoint(origin, axisDirection, lower),
        normal,
      },
      {
        origin: offsetPoint(origin, axisDirection, upper),
        normal: [-normal[0], -normal[1], -normal[2]],
      }
    );
  });

  return planes;
}

/**
 * The unit normal of the faces of one axis, perpendicular to the two other
 * axes and pointing along the axis.
 */
function getFaceNormal(
  axisDirection: Point3,
  firstOtherAxis: Point3,
  secondOtherAxis: Point3
): Point3 {
  const normal = vec3.cross(
    vec3.create(),
    firstOtherAxis as unknown as vec3,
    secondOtherAxis as unknown as vec3
  );

  if (vec3.dot(normal, axisDirection as unknown as vec3) < 0) {
    vec3.negate(normal, normal);
  }

  vec3.normalize(normal, normal);

  return [normal[0], normal[1], normal[2]];
}

function offsetPoint(
  point: Point3,
  direction: Point3,
  distance: number
): Point3 {
  return [
    point[0] + direction[0] * distance,
    point[1] + direction[1] * distance,
    point[2] + direction[2] * distance,
  ];
}

function isSamePoint(a: Point3, b: Point3, tolerance: number): boolean {
  return (
    Math.abs(a[0] - b[0]) <= tolerance &&
    Math.abs(a[1] - b[1]) <= tolerance &&
    Math.abs(a[2] - b[2]) <= tolerance
  );
}

function isSameInputs(previous: SampledInputs, next: SampledInputs): boolean {
  return (
    previous.interpolationType === next.interpolationType &&
    previous.dimensionGroupNumber === next.dimensionGroupNumber &&
    !!previous.snapToSlice === !!next.snapToSlice &&
    previous.slab?.thickness === next.slab?.thickness &&
    previous.slab?.blendMode === next.slab?.blendMode &&
    previous.slab?.sampleSpacing === next.slab?.sampleSpacing
  );
}
