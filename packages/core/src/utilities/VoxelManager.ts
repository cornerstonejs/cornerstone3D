import getMinMax from './getMinMax';
import cache from '../cache/cache';
import {
  fitsCompactFrame,
  markFrameRangeDirty,
  onVolumePromotion,
  onVolumeWidenedByWrite,
  promoteVolume,
  promoteVoxelManager,
  refreshFrameRange,
  widenFrame,
  widenOwner,
} from '../cache/compactFrame';
import { widenDataType } from '../cache/volumeDataType';
import { InterpolationType } from '../enums';
import { vec3 } from 'gl-matrix';
import { getWorldToIndexTransform } from '../internal/gridTransform';
import type {
  BoundsIJK,
  Mat3,
  Point3,
  PixelDataTypedArray,
  IImage,
  RGB,
  CPUImageData,
  IVolumeVoxelManager,
  IVoxelManager,
  IRLEVoxelMap,
  Point2,
  PixelDataTypedArrayString,
} from '../types';
import { getConstructorFromType } from './getBufferConfiguration';
import RLEVoxelMap from './RLEVoxelMap';
import isEqual from './isEqual';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { iterateOverPointsInShapeVoxelManager } from './pointInShapeCallback';
import { coreLog } from './logger';

const log = coreLog.getLogger('utilities', 'VoxelManager');

/**
 * Have a default size for cached RLE encoded images.  This is hard to guess
 * up front because the RLE is usually used to store new/updated data, but this
 * is a first guess.
 */
export const DEFAULT_RLE_SIZE = 5 * 1024;
const worldToIndexDeltaScratch = [0, 0, 0] as vec3;
const worldToIndexResultScratch = [0, 0, 0] as vec3;

type VoxelVolumeGeometry = {
  origin: Point3;
  spacing: Point3;
  direction: Mat3;
};

type SampleableVoxelVolume = VoxelVolumeGeometry & {
  dimensions: Point3;
  voxelManager?: IVoxelManager<number> | IVoxelManager<RGB>;
};

type SliceRuns<T> = Pick<
  RLEVoxelMap<T>,
  'getRun' | 'forEachRow' | 'updateScalarData'
>;

/**
 * Reads the voxel (i, j) of one slice. When every read only takes the value at
 * `j * rowLength + i` of one array, `getArray` gives the array of this moment, and
 * a caller that copies rows or columns takes them from it without a call for each
 * voxel.
 */
export type SliceReader<T> = {
  (i: number, j: number): T;
  getArray?: () => PixelDataTypedArray | undefined;
  rowLength?: number;
  /** Only for a one-to-one slice with zero outside its stored runs. */
  getRuns?: () => SliceRuns<T> | undefined;
  /** A composed copy for a consumer of a whole image. Never a frame view. */
  copySlice?: () => PixelDataTypedArray;
};

/**
 * The array of each `_get` that only reads this array at the index. The factory
 * that makes such a function says so here. The fields of a voxel manager do not
 * tell: one that keeps runs or a history can also have an array, which its
 * reads do not use.
 */
const arraysBehindGet = new WeakMap<object, () => PixelDataTypedArray>();
// A history can also have a map. Only the getter that reads runs directly
// may expose them to a caller that copies whole rows.
const runsBehindGet = new WeakMap<
  object,
  SliceRuns<unknown> &
    Pick<RLEVoxelMap<unknown>, 'width' | 'depth' | 'defaultValue'>
>();

function imageRuns(get: object, width: number): SliceRuns<number> | undefined {
  const runs = runsBehindGet.get(get);
  if (runs?.defaultValue === 0 && runs.width === width && runs.depth === 1)
    return runs as SliceRuns<number>;
}

/**
 * The lookup that takes a column and a row of a slice of a volume to an index
 * in an image that holds a different number of voxels in the plane.
 *
 * `columns` gives the column of the image, and `rows` gives the start of the
 * row of the image, so the sum of the two is the index of the voxel.
 */
type SliceScaling = {
  columns: Int32Array;
  rows: Int32Array;
};

/**
 * The index in an image axis of `imageSize` voxels for each of the `size` voxels
 * of a volume axis.
 *
 * A decimated volume keeps every nth voxel, and its spacing is n times the one
 * of the images (`inPlaneDecimationModifier`), so voxel i is voxel i * n of the
 * image. Any other size maps the two extents end to end.
 */
function sampleIndices(size: number, imageSize: number): Int32Array {
  const factor = Math.floor(imageSize / size);
  const isDecimated = factor > 1 && Math.floor(imageSize / factor) === size;
  const indices = new Int32Array(size);

  // The first voxel is the first one of the image.
  for (let index = 1; index < size; index++) {
    indices[index] = isDecimated
      ? index * factor
      : Math.floor((index * (imageSize - 1)) / (size - 1));
  }

  return indices;
}

/**
 * This is a simple, standard interface to values associated with a voxel.
 *
 * The class declares `implements IVoxelManager<T>`, so the compiler checks that
 * the class and the interface stay in agreement. `IVoxelManager` is the
 * structural interface, and a composite voxel manager can implement it without
 * a subclass of this class.
 */
export default class VoxelManager<T> implements IVoxelManager<T> {
  private static readonly renderOverlays = new WeakMap<
    object,
    { overlay: object; native: object }
  >();

  /**
   * @internal Rendering reads a temporary view. Analysis, editing, workers
   * and export continue to read the unmodified cache. A late disposer cannot
   * remove a replacement overlay.
   */
  static setRenderOverlay<T>(
    source: IVoxelManager<T>,
    overlay: IVoxelManager<T>,
    native: IVoxelManager<T> = overlay
  ) {
    VoxelManager.renderOverlays.set(source, { overlay, native });
    return () => {
      if (VoxelManager.renderOverlays.get(source)?.overlay === overlay) {
        VoxelManager.renderOverlays.delete(source);
      }
    };
  }

  /** @internal Expand only a slice that reads its values directly from runs.
   * A cached scalar array need not reflect those reads. An edit can need
   * labels wider than the array used to display the slice. */
  static expandRLESlice(pixels: IVoxelManager<number>, k: number) {
    const [width, height] = pixels.dimensions;
    const runs =
      (k === 0 && imageRuns(pixels._get, width)) ||
      (pixels as VoxelManager<number>)._getSliceReader?.(k)?.getRuns?.();
    if (!runs) return;
    const values = new Int32Array(width * height);
    runs.updateScalarData(values);
    return values;
  }

  /** @internal Only for consumers that draw pixels. */
  static forRender<T extends object>(source: T, fixedFormat = false): T {
    const projection = VoxelManager.renderOverlays.get(source);
    if (!projection) return source;
    const rendered = projection.overlay as IVoxelManager<number>;
    // A live texture allocation cannot change its scalar type mid-upload.
    if (
      fixedFormat &&
      rendered.getConstructor?.() !==
        (source as IVoxelManager<number>).getConstructor?.()
    )
      return projection.native as T;
    return projection.overlay as T;
  }

  public modifiedSlices = new Set<number>();
  private boundsIJK = [
    [Infinity, -Infinity],
    [Infinity, -Infinity],
    [Infinity, -Infinity],
  ] as BoundsIJK;

  public map: Map<number, T> | IRLEVoxelMap<T>;
  public sourceVoxelManager: IVoxelManager<T>;
  public isInObject: (pointLPS, pointIJK) => boolean;
  public readonly dimensions: Point3;
  public readonly numberOfComponents: number;
  /**
   * These four members are not methods. A factory installs each one on the
   * instance after the constructor returns, and `createScalarVolumeVoxelManager`
   * and `createImageVoxelManager` install none of the four, so each is optional.
   */
  public getCompleteScalarDataArray?: () => ArrayLike<number>;
  public setCompleteScalarDataArray?: (scalarData: ArrayLike<number>) => void;
  public invalidateCache?: () => void;
  /**
   * Forgets what this voxel manager holds about one slice, so the next read of
   * that slice resolves it again.
   */
  public invalidateSlice?: (sliceIndex: number) => void;
  public getRange?: () => [number, number];
  private scalarData = null as PixelDataTypedArray;
  // True only when `scalarData` is a cached expansion produced by
  // `getScalarData(true)` from `_getScalarData` (e.g. an RLE decode), as opposed
  // to a real backing store. A cached expansion is a snapshot that goes stale
  // after a voxel write, so the setters invalidate it; a backing store must
  // never be invalidated. See `getScalarData` / `invalidateCachedScalarExpansion`.
  private _scalarDataIsCachedExpansion = false;
  // caching for sliceData as it is expensive to get it from the cache
  // I think we need to have a way to invalidate this cache and also have
  // a limit on the number of slices to cache since it can grow indefinitely
  private _sliceDataCache = null as Map<string, PixelDataTypedArray>;

  // The backing field of the `id` getter, and nothing else reads it, so it is
  // private and it stays out of `IVoxelManager`. An implementer of the
  // interface supplies `id` in whatever way suits it.
  private readonly _id: string;

  points: Set<number>;
  width: number;
  frameSize: number;
  readonly _get: (index: number) => T;
  readonly _set: (index: number, v: T) => boolean;
  readonly _getConstructor?: () => new (length: number) => PixelDataTypedArray;
  _getScalarDataLength?: () => number;
  _getScalarData?: () => ArrayLike<number>;
  _updateScalarData?: (scalarData: ArrayLike<number>) => PixelDataTypedArray;
  /**
   * A shorter path to one slice, for a voxel manager that already holds the
   * values of that slice together.
   *
   * `getSliceData` calls this member first, and it composes the slice voxel by
   * voxel only when this member gives nothing back.
   */
  _getSliceData?: (args: {
    sliceIndex: number;
    slicePlane: number;
  }) => PixelDataTypedArray | undefined;
  /**
   * The values of one k slice as the voxel manager already holds them, with no
   * copy, or nothing when it does not hold them together. Read only.
   */
  _getSliceView?: (sliceIndex: number) => PixelDataTypedArray | undefined;

  /** @internal Only the writable backing array of a one-to-one image slice.
   * A scaled or expanded slice view cannot be used for a bulk edit. */
  _getWritableSlice?: (sliceIndex: number) => PixelDataTypedArray | undefined;
  /**
   * A reader of the voxels of one k slice, for a caller that reads many
   * voxels of that slice: what holds the slice is found once, here, and each
   * call of the reader gives the value that `getAtIJK(i, j, sliceIndex)`
   * gives. The voxel manager of an image volume finds the image of the slice
   * and its scaling once, and gives null for a slice that has no image, whose
   * every voxel reads null.
   */
  _getSliceReader?: (sliceIndex: number) => SliceReader<T> | null;

  /**
   * Gets the ID of the voxel manager
   */
  public get id(): string {
    return this._id;
  }

  /**
   * Creates a generic voxel value accessor, with access to the values
   * provided by the _get and optionally _set values.
   * @param dimensions - for the voxel volume
   * @param options._get - called to get a value by index
   * @param options._set  - called when setting a value
   */
  constructor(
    dimensions,
    options: {
      _get: (index: number) => T;
      _set?: (index: number, v: T) => boolean;
      _getScalarData?: () => ArrayLike<number>;
      _id?: string;
      _updateScalarData?: (
        scalarData: ArrayLike<number>
      ) => PixelDataTypedArray;
      numberOfComponents?: number;
      scalarData?: ArrayLike<number>;
      _getConstructor?: () => new (length: number) => PixelDataTypedArray;
    }
  ) {
    this.dimensions = dimensions;
    this.width = dimensions[0];
    this.frameSize = this.width * dimensions[1];
    this._get = options._get;
    this._set = options._set;
    this._id = options._id || '';
    this._getConstructor = options._getConstructor;
    this.numberOfComponents = options.numberOfComponents || 1;
    this.scalarData = options.scalarData as PixelDataTypedArray;
    this._getScalarData = options._getScalarData;
    this._updateScalarData = options._updateScalarData;
  }

  /**
   * Gets the voxel value at position i,j,k.
   * This method should be used in favor of getAtIJKPoint when performance is a concern.
   */
  public getAtIJK = (i, j, k) => {
    return this._get(i + j * this.width + k * this.frameSize);
  };

  /**
   * Sets the voxel value at position i,j,k and records the slice
   * that was modified.
   *
   * This method should be used in favor of setAtIJKPoint when performance is a concern.
   */
  public setAtIJK = (i: number, j: number, k: number, v) => {
    const index = i + j * this.width + k * this.frameSize;
    const changed = this._set(index, v);
    if (changed !== false) {
      this.modifiedSlices.add(k);
      VoxelManager.addBounds(this.boundsIJK, [i, j, k]);
      this.invalidateCachedScalarExpansion();
    }

    return changed;
  };

  /**
   * Gets the voxel value at the given Point3 location.
   */
  public getAtIJKPoint = ([i, j, k]) => this.getAtIJK(i, j, k);

  /**
   * Sets the voxel value at the given point3 location to the specified value.
   * Records the z index modified.
   * Will record the index value if the VoxelManager is backed by a map.
   */
  public setAtIJKPoint = ([i, j, k]: Point3, v) => {
    this.setAtIJK(i, j, k, v);
  };

  /**
   * Gets the value at the given index.
   */
  public getAtIndex = (index) => this._get(index);

  /** Gets the min/max pair - as array for RGB */
  public getMinMax() {
    let min, max;
    const callback = ({ value: v }) => {
      const isArray = Array.isArray(v);
      if (min === undefined) {
        min = isArray ? [...v] : v;
        max = isArray ? [...v] : v;
      }
      if (isArray) {
        for (let i = 0; i < v.length; i++) {
          min[i] = Math.min(min[i], v[i]);
          max[i] = Math.max(max[i], v[i]);
        }
      } else {
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    };
    this.forEach(callback, { boundsIJK: this.getDefaultBounds() });
    return { min, max };
  }

  /**
   * Sets the value at the given index
   */
  public setAtIndex = (index, v) => {
    const changed = this._set(index, v);
    if (changed !== false) this._markModified(index);
    return changed;
  };

  /** @internal Also used for the endpoints of a row written in one pass. */
  public _markModified(index: number) {
    const pointIJK = this.toIJK(index);
    this.modifiedSlices.add(pointIJK[2]);
    VoxelManager.addBounds(this.boundsIJK, pointIJK);
    this.invalidateCachedScalarExpansion();
  }

  /**
   * Drops a cached scalar-data expansion (see `getScalarData(true)`) after a
   * voxel write so the next read re-expands from the mutated backing store.
   * Only a flagged cached expansion is cleared - a real backing store (set via
   * the constructor or `setScalarData`, or kept fresh by `_updateScalarData`)
   * is left untouched - so this is a no-op (one boolean check) on the hot path
   * for the common case where nothing opted into caching.
   */
  private invalidateCachedScalarExpansion() {
    if (this._scalarDataIsCachedExpansion) {
      this.scalarData = null;
      this._scalarDataIsCachedExpansion = false;
    }
  }

  /**
   * Converts an index value to a Point3 IJK value
   */
  public toIJK(index: number): Point3 {
    return [
      index % this.width,
      Math.floor((index % this.frameSize) / this.width),
      Math.floor(index / this.frameSize),
    ];
  }

  public getMiddleSliceData = () => {
    const middleSliceIndex = Math.floor(this.dimensions[2] / 2);
    return this.getSliceData({
      sliceIndex: middleSliceIndex,
      slicePlane: 2,
    });
  };

  /**
   * Converts an IJK Point3 value to an index value
   */
  public toIndex(ijk: Point3) {
    return ijk[0] + ijk[1] * this.width + ijk[2] * this.frameSize;
  }

  public getDefaultBounds() {
    return this.dimensions.map((dimension) => [0, dimension - 1]) as BoundsIJK;
  }

  /**
   * Gets the bounds for the modified set of values.
   */
  public getBoundsIJK(): BoundsIJK {
    if (this.boundsIJK[0][0] < this.dimensions[0]) {
      return this.boundsIJK;
    }
    return this.getDefaultBounds();
  }

  /**
   * Iterates over the voxels in the VoxelManager and applies a callback function to each voxel.
   * It can operate on IJK and LPS coordinate systems, and it can be limited to a specific region
   * of the data if the isInObject function is provided.
   *
   * For the LPS calculations, both direction and spacing should be provided.
   *
   * If the boundsIJK is not provided, the iteration will be over the entire volume/data
   *
   * If the VoxelManager is backed by a Map, it will only iterate over the stored values.
   * Otherwise, it will iterate over all voxels within the specified or default bounds.
   *
   * @param callback - a callback to call with `value, index, pointIJK` for
   *     every point in the scalar data, map or rle map depending on the VoxelManager
   *     type.
   * @param options - has an optional isWIthinObject to test to see if hte callback
   *        should be called or not.
   */
  public forEach = (
    callback: (args: {
      value: unknown;
      index: number;
      pointIJK: Point3;
      pointLPS: Point3;
    }) => void,
    options: {
      boundsIJK?: BoundsIJK;
      isInObject?: (pointLPS, pointIJK) => boolean;
      returnPoints?: boolean;
      imageData?: vtkImageData | CPUImageData;
    } = {}
  ) => {
    const isInObjectBoundsIJK = options.boundsIJK || this.getBoundsIJK();
    const isInObject = options.isInObject || this.isInObject || (() => true);
    const returnPoints = options.returnPoints || false;

    const useLPSTransform = options.imageData;

    const iMin = Math.min(isInObjectBoundsIJK[0][0], isInObjectBoundsIJK[0][1]);
    const iMax = Math.max(isInObjectBoundsIJK[0][0], isInObjectBoundsIJK[0][1]);
    const jMin = Math.min(isInObjectBoundsIJK[1][0], isInObjectBoundsIJK[1][1]);
    const jMax = Math.max(isInObjectBoundsIJK[1][0], isInObjectBoundsIJK[1][1]);
    const kMin = Math.min(isInObjectBoundsIJK[2][0], isInObjectBoundsIJK[2][1]);
    const kMax = Math.max(isInObjectBoundsIJK[2][0], isInObjectBoundsIJK[2][1]);

    const pointsInShape = [];

    if (useLPSTransform) {
      const pointsInShape = iterateOverPointsInShapeVoxelManager({
        voxelManager: this,
        imageData: options.imageData,
        bounds: [
          [iMin, iMax],
          [jMin, jMax],
          [kMin, kMax],
        ],
        pointInShapeFn: isInObject,
        callback,
        returnPoints,
      });
      return pointsInShape;
    }

    // We don't need the complex LPS calculations and we can just iterate over the data
    // in the IJK coordinate system
    if (this.map) {
      if (this.map instanceof RLEVoxelMap) {
        return this.rleForEach(callback, options);
      }
      // Optimize this for only values in the map
      for (const index of this.map.keys()) {
        const pointIJK = this.toIJK(index);
        if (!isInObject(null, pointIJK)) {
          continue;
        }
        const value = this._get(index);

        if (returnPoints) {
          pointsInShape.push({
            value,
            index,
            pointIJK,
            pointLPS: null,
          });
        }

        callback({ value, index, pointIJK, pointLPS: null });
      }

      return pointsInShape;
    } else {
      for (let k = kMin; k <= kMax; k++) {
        const kIndex = k * this.frameSize;
        for (let j = jMin; j <= jMax; j++) {
          const jIndex = kIndex + j * this.width;
          for (let i = iMin, index = jIndex + i; i <= iMax; i++, index++) {
            const value = this.getAtIndex(index);
            const pointIJK = [i, j, k];

            if (!isInObject(null, pointIJK)) {
              continue;
            }

            if (returnPoints) {
              pointsInShape.push({
                value,
                index,
                pointIJK,
                pointLPS: null,
              });
            }
            callback({ value, index, pointIJK: [i, j, k], pointLPS: null });
          }
        }
      }

      return pointsInShape;
    }
  };

  /**
   * Foreach callback optimized for RLE testing
   * @param callback - a callback to call with `value, index, pointIJK` for
   *     every point in the rle map (see the rle map for callbacks that work at
   *     the row or rle level, as those can be faster/more efficient)
   * @param options - has an optional isWIthinObject to test to see if hte callback
   *        should be called or not.
   */
  public rleForEach(callback, options?) {
    const boundsIJK = options?.boundsIJK || this.getBoundsIJK();
    const { isWithinObject } = options || {};
    const map = this.map as RLEVoxelMap<T>;

    if (!map) {
      log.warn(
        'No map found, you need to use a map voxel manager to use rleForEach'
      );
      return;
    }

    // NOTE: this used to reset `map.defaultValue` to undefined. Nothing here
    // reads through `get`, so the reset only had the effect of undoing a
    // default the map's creator had chosen (a labelmap map, for instance, sets
    // 0 so an unsegmented voxel reads as background rather than undefined).
    for (let k = boundsIJK[2][0]; k <= boundsIJK[2][1]; k++) {
      for (let j = boundsIJK[1][0]; j <= boundsIJK[1][1]; j++) {
        const row = map.getRun(j, k);
        if (!row) {
          continue;
        }
        for (const rle of row) {
          const { start, end, value } = rle;
          const baseIndex = this.toIndex([0, j, k]);
          for (let i = start; i < end; i++) {
            const callbackArguments = {
              value,
              index: baseIndex + i,
              pointIJK: [i, j, k],
            };
            if (isWithinObject?.(callbackArguments) === false) {
              continue;
            }
            callback(callbackArguments);
          }
        }
      }
    }
  }

  /**
   * Retrieves the scalar data.
   * If the scalar data is already available, it will be returned.
   * Otherwise, if the `_getScalarData` method is defined, it will be called to retrieve the scalar data.
   * If neither the scalar data nor the `_getScalarData` method is available, an error will be thrown.
   *
   * @param storeScalarData - a parameter to allow storing the scalar data rather than throwing it away
   *     each time.
   * @returns The scalar data.
   * @throws {Error} If no scalar data is available.
   */
  public getScalarData(storeScalarData = false): PixelDataTypedArray {
    if (this.scalarData) {
      this._updateScalarData?.(this.scalarData);
      return this.scalarData;
    }

    if (this._getScalarData) {
      const scalarData = this._getScalarData();
      if (storeScalarData) {
        // Retain the expanded scalar data so subsequent calls return it
        // directly instead of re-expanding (e.g. re-running the RLE decode)
        // on every access. Callers opt in because this trades memory for speed.
        // Flag it so a later voxel write can invalidate this snapshot (the
        // backing store is the source of truth) instead of returning stale data.
        this.scalarData = scalarData as PixelDataTypedArray;
        this._scalarDataIsCachedExpansion = true;
      }
      return scalarData as PixelDataTypedArray;
    }

    throw new Error('No scalar data available');
  }

  public setScalarData(newScalarData: PixelDataTypedArray) {
    // An explicitly installed backing store is the source of truth, not a
    // cached expansion, so it must not be invalidated on later writes.
    this.scalarData = newScalarData;
    this._scalarDataIsCachedExpansion = false;
  }

  /**
   * The backing store that a caller can write into - the array that
   * `getScalarData()` both returns and reads back from - or undefined when this
   * manager has none.
   *
   * A manager that keeps its voxels in something else (an RLE map) can still
   * produce an array from `getScalarData()`, but that is a fresh expansion:
   * reads of it are a snapshot and writes into it are discarded. A caller with
   * a whole frame to read or fill wants to know which one it has, so that it
   * can touch the array directly where that is correct and only fall back to a
   * call per voxel (`getAtIndex` / `setAtIndex`, or `setFromScalarData`) where
   * it is not.
   *
   * Undefined is the normal answer for an RLE labelmap, not an error - every
   * caller needs the per voxel fallback.
   */
  public getWritableScalarData(): PixelDataTypedArray | undefined {
    return this._scalarDataIsCachedExpansion
      ? undefined
      : (this.scalarData ?? undefined);
  }

  /**
   * Copies `scalarData` INTO this voxel manager, replacing what it holds, in
   * whatever representation it actually uses.
   *
   * Use this rather than `getScalarData().set(...)`: on a manager whose data is
   * not a typed array (an RLE map, say) `getScalarData()` returns a throwaway
   * expansion, so writing into it silently discards the update. Unlike
   * `setScalarData`, this does not install `scalarData` as the backing store, so
   * an RLE map stays the source of truth for later reads and edits.
   */
  public setFromScalarData(scalarData: ArrayLike<number>): void {
    const map = this.map;

    if (map instanceof RLEVoxelMap) {
      const [width, height, depth] = this.dimensions;
      // The value an unwritten voxel reads back as, and so the one that costs
      // nothing to leave out of the runs. It is the map's default rather than a
      // literal zero: on a map defaulting to 5, dropping the 0s would make them
      // read back as 5, and it is the 5s that are free to drop instead.
      const sparseValue = (map.defaultValue ?? 0) as number;
      // fillFrom appends runs to the rows it finds, so start from empty to get
      // replace-the-whole-thing semantics.
      map.clear();
      map.fillFrom(
        (i, j, k) => {
          const value = scalarData[i + j * width + k * this.frameSize];
          // fillFrom skips undefined, which is what keeps the map sparse.
          return (value === sparseValue ? undefined : value) as T;
        },
        [
          [0, width - 1],
          [0, height - 1],
          [0, (depth ?? 1) - 1],
        ]
      );
      this.invalidateCachedScalarExpansion();
      return;
    }

    this.getScalarData().set(scalarData);
  }

  /**
   * Gets the length of the scalar data, i.e. of the array `getScalarData()`
   * would produce.
   *
   * A manager that keeps its voxels in something other than an array (an RLE
   * map, say) has nothing to measure, but its length is fixed by the geometry -
   * so it is derived from the dimensions rather than reported as unavailable.
   * Without that, anything sizing a buffer from a voxel manager
   * (`getCompleteScalarDataArray`, and so segmentation statistics) throws for
   * those managers.
   *
   * @returns The length of the scalar data.
   * @throws {Error} If the length can be neither measured nor derived.
   */
  public getScalarDataLength() {
    if (this.scalarData) {
      return this.scalarData.length;
    }

    if (this._getScalarDataLength) {
      return this._getScalarDataLength();
    }

    const [width, height, depth] = this.dimensions ?? [];
    if (width && height) {
      return width * height * (depth || 1) * this.numberOfComponents;
    }

    throw new Error('No scalar data available');
  }

  public get sizeInBytes(): number {
    return this.getScalarDataLength() * this.bytePerVoxel;
  }

  public get bytePerVoxel(): number {
    if (this.scalarData) {
      return this.scalarData.BYTES_PER_ELEMENT;
    }

    // No backing array, but a manager that can say which array type it expands
    // to (again, RLE) knows the width of a voxel from its constructor.
    const Constructor = this._getConstructor?.() as unknown as {
      BYTES_PER_ELEMENT?: number;
    };
    if (Constructor?.BYTES_PER_ELEMENT) {
      return Constructor.BYTES_PER_ELEMENT;
    }

    // An RLE map whose creator chose no type still expands to a known array
    // type, so it still has a voxel width. The `_get(0)` fallback below cannot
    // find that width: an RLE map holds numbers, and a number has no
    // BYTES_PER_ELEMENT, so an empty map throws on `undefined` and a map with a
    // default returns NaN. Both reach `sizeInBytes` now that
    // `getScalarDataLength()` derives a length rather than throwing first.
    if (this.map instanceof RLEVoxelMap) {
      const ExpansionConstructor = this.map.pixelDataConstructor
        ? this.map.pixelDataConstructor
        : Uint8ClampedArray;
      return ExpansionConstructor.BYTES_PER_ELEMENT;
    }

    // The type that `getConstructor` falls back to, as in a volume without a
    // stated type before its first image.
    return Float32Array.BYTES_PER_ELEMENT;
  }

  public clearBounds() {
    this.boundsIJK.map((bound) => {
      bound[0] = Infinity;
      bound[1] = -Infinity;
    });
  }

  /**
   * Clears any map specific data, as well as the modified slices, points and
   * bounds.
   */
  public clear() {
    this.map?.clear();
    this.clearBounds();
    this.modifiedSlices.clear();
    this.points?.clear();
  }

  /**
   * @returns a constructor for a typed array for the pixel data of the given length
   *     and the right type.  Defaults to float32array.
   */
  public getConstructor(): new (length: number) => PixelDataTypedArray {
    if (this.scalarData) {
      return this.scalarData.constructor as new (
        length: number
      ) => PixelDataTypedArray;
    }

    if (this._getConstructor) {
      // A volume that streams its images answers with nothing until the first
      // image is cached, so the fallback below applies to that volume too.
      const Constructor = this._getConstructor();

      if (Constructor) {
        return Constructor as new (length: number) => PixelDataTypedArray;
      }
    }

    log.warn('No scalar data available or can be used to get the constructor');

    // Return a default constructor (e.g., Float32Array) if no constructor is available
    return Float32Array as new (length: number) => PixelDataTypedArray;
  }

  /**
   * @returns The array of modified k indices
   */
  public getArrayOfModifiedSlices(): number[] {
    return Array.from(this.modifiedSlices);
  }

  /**
   * Resets the set of modified slices.
   * This method clears all entries from the `modifiedSlices` set,
   * effectively marking all slices as unmodified.
   */
  public resetModifiedSlices(): void {
    this.modifiedSlices.clear();
  }

  /**
   * Sets the bounds of the voxel manager.
   * @param bounds - The bounds to set.
   */
  public setBounds(bounds: BoundsIJK) {
    this.boundsIJK = bounds;
  }

  /**
   * Extends the bounds of this object to include the specified point
   */
  public static addBounds(bounds: BoundsIJK, point: Point3) {
    if (!bounds) {
      bounds = [
        [Infinity, -Infinity],
        [Infinity, -Infinity],
        [Infinity, -Infinity],
      ];
    }

    // Directly update the bounds for each axis
    bounds[0][0] = Math.min(point[0], bounds[0][0]);
    bounds[0][1] = Math.max(point[0], bounds[0][1]);
    bounds[1][0] = Math.min(point[1], bounds[1][0]);
    bounds[1][1] = Math.max(point[1], bounds[1][1]);
    bounds[2][0] = Math.min(point[2], bounds[2][0]);
    bounds[2][1] = Math.max(point[2], bounds[2][1]);
  }

  /** @throws RangeError when the volume grid has no finite inverse. */
  public static worldToIndexContinuous(
    volumeGeometry: VoxelVolumeGeometry,
    worldPos: Point3
  ): Point3 {
    const transform = getWorldToIndexTransform(volumeGeometry);
    if (!transform) {
      throw new RangeError(
        'Cannot convert world coordinates on a singular volume grid'
      );
    }
    const origin = volumeGeometry.origin;
    worldToIndexDeltaScratch[0] = worldPos[0] - origin[0];
    worldToIndexDeltaScratch[1] = worldPos[1] - origin[1];
    worldToIndexDeltaScratch[2] = worldPos[2] - origin[2];
    const continuousIndex = vec3.transformMat3(
      worldToIndexResultScratch,
      worldToIndexDeltaScratch,
      transform
    );

    return [continuousIndex[0], continuousIndex[1], continuousIndex[2]];
  }

  public static sampleAtWorldCoordinates(
    volume: SampleableVoxelVolume,
    worldX: number,
    worldY: number,
    worldZ: number,
    interpolationType: InterpolationType = InterpolationType.LINEAR
  ): number {
    if (!volume.voxelManager) {
      return NaN;
    }

    const transform = getWorldToIndexTransform(volume);
    if (!transform) {
      return NaN;
    }
    const origin = volume.origin;
    worldToIndexDeltaScratch[0] = worldX - origin[0];
    worldToIndexDeltaScratch[1] = worldY - origin[1];
    worldToIndexDeltaScratch[2] = worldZ - origin[2];
    const continuousIndex = vec3.transformMat3(
      worldToIndexResultScratch,
      worldToIndexDeltaScratch,
      transform
    );

    return VoxelManager.sampleAtContinuousCoordinates(
      volume.voxelManager,
      volume.dimensions,
      continuousIndex[0],
      continuousIndex[1],
      continuousIndex[2],
      interpolationType
    );
  }

  public static sampleAtWorld(
    volume: SampleableVoxelVolume,
    worldPos: Point3,
    interpolationType: InterpolationType = InterpolationType.LINEAR
  ): number {
    return VoxelManager.sampleAtWorldCoordinates(
      volume,
      worldPos[0],
      worldPos[1],
      worldPos[2],
      interpolationType
    );
  }

  public static sampleAtContinuousIndex(
    voxelManager: IVoxelManager<number> | IVoxelManager<RGB>,
    dimensions: Point3,
    continuousIndex: Point3,
    interpolationType: InterpolationType = InterpolationType.LINEAR
  ): number {
    return VoxelManager.sampleAtContinuousCoordinates(
      voxelManager,
      dimensions,
      continuousIndex[0],
      continuousIndex[1],
      continuousIndex[2],
      interpolationType
    );
  }

  private static sampleAtContinuousCoordinates(
    voxelManager: IVoxelManager<number> | IVoxelManager<RGB>,
    dimensions: Point3,
    iC: number,
    jC: number,
    kC: number,
    interpolationType: InterpolationType
  ): number {
    return interpolationType === InterpolationType.NEAREST
      ? VoxelManager.sampleNearestAtContinuousCoordinates(
          voxelManager,
          dimensions,
          iC,
          jC,
          kC
        )
      : VoxelManager.sampleLinearAtContinuousCoordinates(
          voxelManager,
          dimensions,
          iC,
          jC,
          kC
        );
  }

  private static sampleNearestAtContinuousCoordinates(
    voxelManager: IVoxelManager<number> | IVoxelManager<RGB>,
    dimensions: Point3,
    iC: number,
    jC: number,
    kC: number
  ): number {
    const i = Math.floor(iC + 0.5 - 1e-6);
    const j = Math.floor(jC + 0.5 - 1e-6);
    const k = Math.floor(kC + 0.5 - 1e-6);
    const dx = dimensions[0];
    const dy = dimensions[1];
    const dz = dimensions[2];

    if (i < 0 || i >= dx || j < 0 || j >= dy || k < 0 || k >= dz) {
      return NaN;
    }

    return Number(voxelManager.getAtIJK(i, j, k));
  }

  private static sampleLinearAtContinuousCoordinates(
    voxelManager: IVoxelManager<number> | IVoxelManager<RGB>,
    dimensions: Point3,
    i: number,
    j: number,
    k: number
  ): number {
    const dx = dimensions[0];
    const dy = dimensions[1];
    const dz = dimensions[2];

    if (i < 0 || i > dx - 1 || j < 0 || j > dy - 1 || k < 0 || k > dz - 1) {
      return NaN;
    }

    const i0 = Math.floor(i);
    const j0 = Math.floor(j);
    const k0 = Math.floor(k);
    const i1 = Math.min(i0 + 1, dx - 1);
    const j1 = Math.min(j0 + 1, dy - 1);
    const k1 = Math.min(k0 + 1, dz - 1);
    const di = i - i0;
    const dj = j - j0;
    const dk = k - k0;
    const oneMinusDi = 1 - di;
    const oneMinusDj = 1 - dj;
    const oneMinusDk = 1 - dk;
    const c000 = Number(voxelManager.getAtIJK(i0, j0, k0));
    const c100 = Number(voxelManager.getAtIJK(i1, j0, k0));
    const c010 = Number(voxelManager.getAtIJK(i0, j1, k0));
    const c110 = Number(voxelManager.getAtIJK(i1, j1, k0));
    const c001 = Number(voxelManager.getAtIJK(i0, j0, k1));
    const c101 = Number(voxelManager.getAtIJK(i1, j0, k1));
    const c011 = Number(voxelManager.getAtIJK(i0, j1, k1));
    const c111 = Number(voxelManager.getAtIJK(i1, j1, k1));
    const c00 = c000 * oneMinusDi + c100 * di;
    const c10 = c010 * oneMinusDi + c110 * di;
    const c01 = c001 * oneMinusDi + c101 * di;
    const c11 = c011 * oneMinusDi + c111 * di;
    const c0 = c00 * oneMinusDj + c10 * dj;
    const c1 = c01 * oneMinusDj + c11 * dj;

    return c0 * oneMinusDk + c1 * dk;
  }

  /**
   * Adds a point as an array or an index value to the set of points
   * associated with this voxel value.
   * Can be used for tracking clicked points or other modified values.
   */
  public addPoint(point: Point3 | number) {
    const index = Array.isArray(point)
      ? point[0] + this.width * point[1] + this.frameSize * point[2]
      : point;
    if (!this.points) {
      this.points = new Set<number>();
    }
    this.points.add(index);
  }

  /**
   * Gets the list of added points as an array of Point3 values
   */
  public getPoints(): Point3[] {
    return this.points
      ? [...this.points].map((index) => this.toIJK(index))
      : [];
  }

  /**
   * Retrieves the slice data for a given slice view.
   *
   * @param sliceViewInfo - An object containing information about the slice view.
   * @param sliceViewInfo.sliceIndex - The index of the slice.
   * @param sliceViewInfo.slicePlane - The axis of the slice (0 for YZ plane, 1 for XZ plane, 2 for XY plane).
   * @returns A typed array containing the pixel data for the specified slice. A
   * colour voxel takes three values in it, red, green and blue, also when the
   * images store an alpha value.
   * @throws Error if an invalid slice axis is provided.
   */
  public getSliceData = ({
    sliceIndex,
    slicePlane,
  }: {
    sliceIndex: number;
    slicePlane: number;
  }): PixelDataTypedArray => {
    const direct = this._getSliceData?.({ sliceIndex, slicePlane });

    if (direct) {
      return direct;
    }

    const [width, height, depth] = this.dimensions;
    const frameSize = width * height;
    const SliceDataConstructor = this.getConstructor();

    if (typeof SliceDataConstructor !== 'function') {
      // Return an empty typed array instead of an empty regular array
      return new Uint8Array(0) as PixelDataTypedArray;
    }

    let start: number;
    let columns: number;
    let rows: number;
    let columnStep = 1;
    let rowStep = frameSize;

    switch (slicePlane) {
      case 0: // YZ plane
        start = sliceIndex;
        columns = height;
        rows = depth;
        columnStep = width;
        break;
      case 1: // XZ plane
        start = sliceIndex * width;
        columns = width;
        rows = depth;
        break;
      case 2: // XY plane
        start = sliceIndex * frameSize;
        columns = width;
        rows = height;
        rowStep = width;
        break;
      default:
        throw new Error(
          'Oblique plane - todo - implement as ortho normal vector'
        );
    }

    // Todo: optimize it when we have scalar data
    const sliceSize = columns * rows;
    let isColor = this.numberOfComponents > 1;
    let sliceData = new SliceDataConstructor(sliceSize * (isColor ? 3 : 1));

    for (let row = 0, target = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++, target++) {
        const value = this._get(start + row * rowStep + column * columnStep);

        if (Array.isArray(value)) {
          if (!isColor) {
            // The images are in colour although the volume does not say so.
            // Every voxel before this one has no image, and so reads as 0.
            isColor = true;
            sliceData = new SliceDataConstructor(sliceSize * 3);
          }

          for (let i = 0; i < 3; i++) {
            sliceData[target * 3 + i] = this.toNumber(value[i]);
          }
        } else if (!isColor) {
          sliceData[target] = this.toNumber(value);
        }
      }
    }

    return sliceData;
  };

  private toNumber(value: T | number): number {
    if (typeof value === 'number') {
      return value;
    }
    if (Array.isArray(value)) {
      return value[0] || 0;
    }
    return 0;
  }

  /**
   * Creates a voxel manager backed by an array of scalar data having the
   * given number of components.
   * Note that the number of components can be larger than three, in case data
   * is stored in additional pixels.  However, the return type is still RGB.
   */
  private static _createRGBScalarVolumeVoxelManager({
    dimensions,
    scalarData,
    numberOfComponents = 3,
    id,
  }: {
    dimensions: Point3;
    scalarData;
    numberOfComponents;
    id?: string;
  }): VoxelManager<RGB> {
    const voxels = new VoxelManager<RGB>(dimensions, {
      _get: (index) => {
        index *= numberOfComponents;
        return [
          scalarData[index++],
          scalarData[index++],
          scalarData[index++],
        ] as RGB;
      },
      _id: id || '_createRGBScalarVolumeVoxelManager',
      _set: (index, v) => {
        index *= numberOfComponents;
        let isChanged = false;
        // An alpha value stays as it is unless the caller gives one.
        const count = Math.min((v as number[]).length, numberOfComponents);
        for (let i = 0; i < count; i++) {
          isChanged ||= scalarData[index + i] !== v[i];
          scalarData[index + i] = v[i];
        }
        return isChanged;
      },
      numberOfComponents,
      scalarData,
    });

    voxels.clear = () => {
      scalarData.fill(0);
    };
    return voxels;
  }

  /**
   * Creates a VoxelManager for an image volume. which are those volumes
   * that are composed of multiple images, one for each slice.
   *
   * A frame that has not arrived is the ordinary state of a streaming volume,
   * so a missing image logs at the debug level only, once for each image. The
   * absence is cached, because a reduction reads every voxel of a slice and
   * would otherwise ask the cache for the same image for each voxel.
   * `invalidateSlice` clears the entry, and the next image that reaches the
   * cache expires it.
   *
   * `getSliceData` copies a k slice from its cached image in one call, rather
   * than voxel by voxel. The copy keeps the contract of `getSliceData`, which
   * gives the caller an array of its own, and it keeps the cached image
   * unchanged.
   *
   * `getConstructor` answers from `dataType`, before and after the images
   * arrive: an image that a stack loaded holds the smallest array for its own
   * values, so the array of one image is not the type of the volume. Without
   * `dataType` it answers with the array of the first image.
   *
   * @param dimensions - The dimensions of the image volume.
   * @param imageIds - The array of image IDs.
   * @param dataType - the type that the images of this volume hold. The volume
   *     states it from its metadata, so `getConstructor` answers with the right
   *     type before the first image arrives.
   * @returns A VoxelManager instance for the image volume.
   */
  public static createImageVolumeVoxelManager({
    dimensions,
    imageIds,
    numberOfComponents = 1,
    id,
    dataType,
  }: {
    dimensions: Point3;
    imageIds: string[];
    numberOfComponents: number;
    id?: string;
    dataType?: PixelDataTypedArrayString;
  }): IVolumeVoxelManager<number> | IVolumeVoxelManager<RGB> {
    const [width, height, depth] = dimensions;
    const pixelsPerSlice = width * height;
    let floatVolume = dataType === 'Float32Array' && numberOfComponents === 1;
    // Typed as the class, because `setCompleteScalarDataArray` reads the
    // private `scalarData` of a slice voxel manager.
    const sliceVoxelManagers = new Array<
      VoxelManager<number> | VoxelManager<RGB> | null | undefined
    >(depth);
    // The image generation of the cache when a slice found no image, or one that
    // a better image can replace: a reduced stage, or the copy of a neighbour.
    // Such an answer is reused only while no image has reached the cache since,
    // so an image that arrives without a call to invalidateSlice still becomes
    // visible. `undefined` for a slice that has its final image.
    const sliceGenerations = new Array<number | undefined>(depth);
    let lastSliceIndex = -1;
    let lastSliceVoxelManager: VoxelManager<number> | VoxelManager<RGB> | null =
      null;
    const warnedMissingImageIds = new Set<number>();
    const warnedMissingImages = new Set<string>();
    // One entry for each slice whose image holds a different number of voxels
    // in the plane from this volume. `undefined` means that the slice has not
    // been resolved, and `null` that the image matches the volume exactly.
    const sliceScalings = new Array<SliceScaling | null | undefined>(depth);
    const scalingsBySize = new Map<string, SliceScaling>();
    const sliceScaledViews = new Array<
      { source: PixelDataTypedArray; view: PixelDataTypedArray } | undefined
    >(depth);

    /**
     * The lookup that takes a column and a row of this volume to a column and a
     * row of an image of a different size.
     *
     * The image loader gives an image its true decoded size, which a
     * sub-resolution decode and a thumbnail make smaller than the volume. This
     * repeats the arithmetic of the `replicate` scaling of that loader, which
     * maps the two extents end to end, so a read gives the same value that an
     * up-scale at the moment of the decode gave. An image that a decimated
     * volume reads is larger instead, and `sampleIndices` takes every nth voxel.
     */
    const scalingFor = (
      imageWidth: number,
      imageHeight: number
    ): SliceScaling => {
      const key = `${imageWidth}x${imageHeight}`;
      const cached = scalingsBySize.get(key);

      if (cached) {
        return cached;
      }

      const columns = sampleIndices(width, imageWidth);
      const rows = sampleIndices(height, imageHeight).map(
        (row) => row * imageWidth
      );

      const scaling = { columns, rows };
      scalingsBySize.set(key, scaling);

      return scaling;
    };

    /**
     * The values of an image of another size on the grid of one slice of this
     * volume, in the array type of the image: the value that a read of each
     * voxel through the scaling gives, in one pass over the slice.
     */
    const scaleSlice = (
      scalarData: PixelDataTypedArray,
      scaling: SliceScaling
    ): PixelDataTypedArray => {
      const slice = new (scalarData.constructor as new (
        length: number
      ) => PixelDataTypedArray)(pixelsPerSlice);

      for (let j = 0; j < height; j++) {
        const sourceRow = scaling.rows[j];
        const targetRow = j * width;

        for (let i = 0; i < width; i++) {
          slice[targetRow + i] = scalarData[sourceRow + scaling.columns[i]];
        }
      }

      return slice;
    };

    /** The index in the image that holds the value of an index of a slice. */
    const scaleIndex = (scaling: SliceScaling, pixelIndex: number): number => {
      const row = Math.floor(pixelIndex / width);

      return scaling.rows[row] + scaling.columns[pixelIndex - row * width];
    };

    const resolveSliceVoxelManager = (
      sliceIndex: number
    ): VoxelManager<number> | VoxelManager<RGB> | null => {
      if (sliceIndex < 0 || sliceIndex >= depth) {
        return null;
      }

      const cachedVoxelManager = sliceVoxelManagers[sliceIndex];
      const generation = sliceGenerations[sliceIndex];
      if (
        cachedVoxelManager !== undefined &&
        (generation === undefined || generation === cache.getImageGeneration())
      ) {
        return cachedVoxelManager;
      }

      const imageId = imageIds[sliceIndex];
      if (!imageId) {
        if (!warnedMissingImageIds.has(sliceIndex)) {
          warnedMissingImageIds.add(sliceIndex);
          log.warn(`ImageId not found for sliceIndex: ${sliceIndex}`);
        }
        sliceVoxelManagers[sliceIndex] = null;
        sliceGenerations[sliceIndex] = cache.getImageGeneration();
        return null;
      }

      const image = cache.getImage(imageId);
      if (!image?.voxelManager) {
        // A frame that has not arrived is normal while a volume streams.
        if (!warnedMissingImages.has(imageId)) {
          warnedMissingImages.add(imageId);
          log.debug(`Image not found for imageId: ${imageId}`);
        }

        // Cache the absence; `invalidateSlice` or the next cached image
        // expires it.
        sliceVoxelManagers[sliceIndex] = null;
        sliceGenerations[sliceIndex] = cache.getImageGeneration();

        return null;
      }

      const imageVoxelManager = image.voxelManager as
        | VoxelManager<number>
        | VoxelManager<RGB>;
      const imageWidth = image.width ?? imageVoxelManager.dimensions?.[0];
      const imageHeight = image.height ?? imageVoxelManager.dimensions?.[1];

      sliceVoxelManagers[sliceIndex] = imageVoxelManager;
      sliceGenerations[sliceIndex] = cache.isImageComplete(imageId)
        ? undefined
        : cache.getImageGeneration();
      // The image loader gives an image its true decoded size, so a
      // sub-resolution frame and a thumbnail hold fewer voxels than one slice
      // of this volume. The image stays in the cache exactly as the loader
      // provided it, and a read of this volume scales it.
      sliceScalings[sliceIndex] =
        imageWidth === width && imageHeight === height
          ? null
          : scalingFor(imageWidth, imageHeight);

      return imageVoxelManager;
    };

    // A dimension group of a 4D volume can miss slice 0. The first slice that
    // it has then stands for the volume.
    const resolveFirstSlice = () =>
      resolveSliceVoxelManager(Math.max(0, imageIds.findIndex(Boolean)));

    /** The number of values that an image stores for each voxel. */
    const componentsOf = (imageVoxelManager: {
      numberOfComponents?: number;
    }): number => imageVoxelManager.numberOfComponents || 1;

    /**
     * The index in the image of a slice that holds the value of an index in
     * that slice of this volume.
     */
    const imageIndexOf = (sliceIndex: number, pixelIndex: number): number => {
      const scaling = sliceScalings[sliceIndex];

      return scaling ? scaleIndex(scaling, pixelIndex) : pixelIndex;
    };

    /** Resolves a slice, and remembers it for the next voxel when it is final. */
    const resolveLastSlice = (sliceIndex: number) => {
      const imageVoxelManager = resolveSliceVoxelManager(sliceIndex);

      lastSliceIndex = sliceIndex;
      lastSliceVoxelManager =
        sliceGenerations[sliceIndex] === undefined ? imageVoxelManager : null;

      return imageVoxelManager;
    };

    function getVoxelValue(index) {
      const sliceIndex = Math.floor(index / pixelsPerSlice);
      if (sliceIndex < 0 || sliceIndex >= depth) {
        return null;
      }
      let imageVoxelManager: VoxelManager<number> | VoxelManager<RGB> | null;

      if (sliceIndex === lastSliceIndex && lastSliceVoxelManager) {
        imageVoxelManager = lastSliceVoxelManager;
      } else {
        // A slice that holds no image resolves again, which is cheap:
        // `resolveSliceVoxelManager` remembers the miss until an image reaches
        // the cache, and the next image may be the image of this slice.
        imageVoxelManager = resolveLastSlice(sliceIndex);
      }

      if (!imageVoxelManager) {
        return null;
      }

      const pixelIndex = imageIndexOf(
        sliceIndex,
        index - sliceIndex * pixelsPerSlice
      );

      return imageVoxelManager.getAtIndex(pixelIndex) as number | RGB;
    }

    function setVoxelValue(index, v) {
      const sliceIndex = Math.floor(index / pixelsPerSlice);
      if (sliceIndex < 0 || sliceIndex >= depth) {
        return false;
      }
      let imageVoxelManager: VoxelManager<number> | VoxelManager<RGB> | null;

      if (sliceIndex === lastSliceIndex && lastSliceVoxelManager) {
        imageVoxelManager = lastSliceVoxelManager;
      } else {
        imageVoxelManager = resolveLastSlice(sliceIndex);
      }

      if (!imageVoxelManager) {
        return false;
      }

      const pixelIndex = imageIndexOf(
        sliceIndex,
        index - sliceIndex * pixelsPerSlice
      );

      const currentValue = imageVoxelManager.getAtIndex(pixelIndex);
      if (floatVolume) {
        v = Math.fround(v);
        if (v === currentValue) {
          return false;
        }
        const pixels = imageVoxelManager.scalarData;
        if (pixels && !fitsCompactFrame(pixels, v)) {
          widenCompactFrame(sliceIndex, pixels);
        }
        markFrameRangeDirty(imageVoxelManager);
      } else if (
        numberOfComponents === 1 ? v === currentValue : isEqual(v, currentValue)
      ) {
        return false;
      }
      imageVoxelManager.setAtIndex(pixelIndex, v as number);
      sliceScaledViews[sliceIndex] = undefined;

      // An integer array wraps or cuts a value that it cannot hold.
      const stored = imageVoxelManager.scalarData?.[pixelIndex];
      if (
        !floatVolume &&
        numberOfComponents === 1 &&
        stored !== undefined &&
        stored !== v &&
        Number.isFinite(v)
      ) {
        widenSlice(sliceIndex, { min: v, max: v });
        imageVoxelManager.setAtIndex(pixelIndex, v as number);
      }

      return true;
    }

    /** Gives a slice of a float volume, which an integer array holds, floats. */
    function widenCompactFrame(
      sliceIndex: number,
      pixels: PixelDataTypedArray
    ) {
      widenFrame(
        imageIds[sliceIndex],
        sliceVoxelManagers[sliceIndex] as IVoxelManager<number>,
        pixels
      );
      widenOwner(voxelManager, 'Float32Array');
    }

    /**
     * Makes room in one slice for values that its array cannot hold. The slice
     * gets the type of the volume. A stack gives each image the smallest array
     * for its own values, so that type is often enough. When it is not, the
     * volume gets a wider type first.
     */
    function widenSlice(
      sliceIndex: number,
      range: { min: number; max: number; fractional?: boolean }
    ) {
      const imageId = imageIds[sliceIndex];
      const frame = sliceVoxelManagers[sliceIndex] as VoxelManager<number>;
      const frameType = frame.scalarData.constructor
        .name as PixelDataTypedArrayString;
      const type = widenDataType(dataType ?? frameType, range);

      if (dataType && type !== dataType) {
        promote(type);
        widenOwner(voxelManager, type);
        for (const volume of cache.getVolumes()) {
          if (volume.getImageIdIndex(imageId) === undefined) continue;
          const widened = widenDataType(volume.dataType, range);
          if (widened !== volume.dataType) promoteVolume(volume, widened);
        }
      }

      if (frameType !== type) {
        widenFrame(imageId, frame, frame.scalarData, type);
      }
      markFrameRangeDirty(frame);
    }

    function promote(type: PixelDataTypedArrayString) {
      dataType = type;
      floatVolume = type === 'Float32Array' && numberOfComponents === 1;
    }

    const _getConstructor = () => {
      if (dataType) {
        return getConstructorFromType(dataType, false);
      }

      return resolveFirstSlice()?.getConstructor() ?? null;
    };

    const voxelManager = new VoxelManager<number | RGB>(dimensions, {
      _get: getVoxelValue,
      _set: setVoxelValue,
      numberOfComponents,
      _getConstructor,
      _id: id || 'createImageVolumeVoxelManager',
    });

    if (numberOfComponents === 1) {
      onVolumePromotion(voxelManager, promote);
    }

    voxelManager.invalidateCache = () => {
      sliceVoxelManagers.fill(undefined);
      sliceScalings.fill(undefined);
      sliceScaledViews.fill(undefined);
      lastSliceIndex = -1;
      lastSliceVoxelManager = null;
    };

    /**
     * Forgets the voxel manager that this volume holds for one slice.
     *
     * The image of a slice can be replaced. A progressive loader delivers a
     * replicate of a nearby frame first, which the cache holds under the image
     * id of this slice, and it delivers the image of the slice itself later.
     * Without this the volume keeps the voxel manager of the replicate for
     * ever, and the slice shows the voxels of another slice: a sagittal or a
     * coronal view then holds a block of one frame repeated.
     */
    voxelManager.invalidateSlice = (sliceIndex: number) => {
      if (sliceIndex < 0 || sliceIndex >= depth) {
        return;
      }

      sliceVoxelManagers[sliceIndex] = undefined;
      sliceScalings[sliceIndex] = undefined;
      sliceScaledViews[sliceIndex] = undefined;

      if (lastSliceIndex === sliceIndex) {
        lastSliceIndex = -1;
        lastSliceVoxelManager = null;
      }
    };

    // One k slice is one cached image, so copy it in one call.
    voxelManager._getSliceData = ({ sliceIndex, slicePlane }) => {
      if (slicePlane !== 2) {
        // A YZ or an XZ slice reads one voxel of every image, so no image
        // holds the values of that slice together.
        return undefined;
      }

      const imageVoxelManager = resolveSliceVoxelManager(sliceIndex);

      if (
        !imageVoxelManager ||
        numberOfComponents !== 1 ||
        componentsOf(imageVoxelManager) !== 1
      ) {
        // The image has not arrived, or one voxel of it holds more than one
        // value. The caller composes the slice itself.
        return undefined;
      }

      // An image that keeps its values in a run length map (an RLE labelmap)
      // has no array. One expansion of the map is a new array already, and it
      // costs far less than a read per voxel.
      const stored = imageVoxelManager.scalarData;
      const scalarData =
        stored ??
        (imageVoxelManager._getScalarData
          ? imageVoxelManager.getScalarData()
          : undefined);

      if (!scalarData) {
        return undefined;
      }

      const scaling = sliceScalings[sliceIndex];

      if (!scaling) {
        return (stored ? stored.slice() : scalarData) as PixelDataTypedArray;
      }

      // The image holds a different number of voxels from the slice of this
      // volume, so scale it rather than copy it.
      return scaleSlice(scalarData as PixelDataTypedArray, scaling);
    };

    voxelManager._getWritableSlice = (k) => {
      if (numberOfComponents !== 1) return;
      const slice = resolveSliceVoxelManager(k);
      if (!slice || sliceScalings[k] || imageRuns(slice._get, width)) return;
      const pixels = slice.getWritableScalarData?.();
      // A caller writes any value of the volume into the array, so a narrower
      // one needs a write per voxel, which widens it.
      return pixels?.constructor === _getConstructor() ? pixels : undefined;
    };

    // The scalar data of the cached image of one k slice, with no copy, or
    // for an image of another size (a sub-resolution decode) its scaled copy
    // (`scaleSlice`), made at the first read and kept until the image of the
    // slice changes or a voxel of it is set. A caller must not write to it. It
    // gives nothing when the image has not arrived, when the image keeps no
    // array, or when a voxel holds more than one value, and the caller then
    // takes `_getSliceData`.
    voxelManager._getSliceView = (sliceIndex: number) => {
      if (numberOfComponents !== 1) {
        return undefined;
      }

      const image = resolveSliceVoxelManager(sliceIndex);
      const scaling = sliceScalings[sliceIndex];
      // A caller may have attached a scalar copy to an RLE image. Its
      // reader still uses the runs, including edits made since that copy.
      if (image && !scaling && imageRuns(image._get, width)) return;
      const scalarData = image?.scalarData as PixelDataTypedArray | undefined;

      if (!scaling || !scalarData) {
        return scalarData;
      }

      const kept = sliceScaledViews[sliceIndex];

      if (kept?.source === scalarData) {
        return kept.view;
      }

      const view = scaleSlice(scalarData, scaling);

      sliceScaledViews[sliceIndex] = { source: scalarData, view };

      return view;
    };

    voxelManager._getSliceReader = (sliceIndex: number) => {
      const imageVoxelManager = resolveSliceVoxelManager(sliceIndex);

      if (!imageVoxelManager) {
        return null;
      }

      const scaling = sliceScalings[sliceIndex];

      if (!scaling) {
        const read: SliceReader<number | RGB> = (i, j) =>
          imageVoxelManager._get(j * width + i);

        read.getArray = () => arraysBehindGet.get(imageVoxelManager._get)?.();
        read.rowLength = width;
        read.getRuns = () => imageRuns(imageVoxelManager._get, width);

        return read;
      }

      const { rows, columns } = scaling;

      return (i: number, j: number) =>
        imageVoxelManager._get(rows[j] + columns[i]);
    };

    voxelManager.getMiddleSliceData = () => {
      const middleSliceIndex = Math.floor(dimensions[2] / 2);
      return voxelManager.getSliceData({
        sliceIndex: middleSliceIndex,
        slicePlane: 2,
      });
    };

    voxelManager.clear = () => {
      for (const imageId of imageIds) {
        // An image can be evicted before its parent volume is destroyed, and a
        // dimension group of a 4D volume can miss the image of a slice.
        if (imageId) {
          cache.getImage(imageId)?.voxelManager?.clear();
        }
      }
    };

    // Todo: need a way to make it understand dirty status if pixel data is changed
    voxelManager.getRange = () => {
      // get all the pixel data
      let minValue = Infinity;
      let maxValue = -Infinity;
      for (const imageId of imageIds) {
        const image = imageId ? cache.getImage(imageId) : undefined;

        // Skip if image not loaded yet
        if (!image) {
          continue;
        }

        refreshFrameRange(image);
        if (image.minPixelValue < minValue) {
          minValue = image.minPixelValue;
        }
        if (image.maxPixelValue > maxValue) {
          maxValue = image.maxPixelValue;
        }
      }

      // If no images were loaded yet, return default range
      if (minValue === Infinity && maxValue === -Infinity) {
        return [0, 0];
      }

      return [minValue, maxValue];
    };

    // The length comes from the grid of the volume, and not from the image of
    // the first slice, because that image can hold fewer voxels than a slice: a
    // progressive loader delivers a reduced image first.
    voxelManager._getScalarDataLength = () =>
      resolveFirstSlice()
        ? dimensions[0] * dimensions[1] * dimensions[2] * numberOfComponents
        : 0;

    /**
     * Retrieves the scalar data in a memory-inefficient manner.
     * Useful for debugging, testing, or methods requiring all scalar data at once.
     *
     * IMPORTANT: This is READ ONLY. Changes to the returned buffer are never
     * reflected in the underlying data unless individually merged back.
     *
     * @returns {ArrayLike<number>} The scalar data array (read-only)
     */
    voxelManager.getCompleteScalarDataArray = () => {
      const ScalarDataConstructor = voxelManager._getConstructor();
      if (!ScalarDataConstructor) {
        return new Uint8Array(0);
      }

      // A later slice may arrive before slice zero. Allocate the full
      // grid on the first available frame, even if the first slice is absent.
      const sliceSize = pixelsPerSlice * numberOfComponents;
      let scalarData: PixelDataTypedArray;

      for (let sliceIndex = 0; sliceIndex < dimensions[2]; sliceIndex++) {
        const imageVoxelManager = resolveSliceVoxelManager(sliceIndex);

        if (imageVoxelManager) {
          scalarData ??= new ScalarDataConstructor(sliceSize * depth);
          const sliceStart = sliceIndex * sliceSize;
          const pixelData = imageVoxelManager.getScalarData();
          const stride = componentsOf(imageVoxelManager);

          if (!sliceScalings[sliceIndex] && stride === numberOfComponents) {
            scalarData.set(pixelData, sliceStart);
          } else {
            // The image holds another number of voxels than the slice, or
            // other components, such as an alpha value.
            const count = Math.min(stride, numberOfComponents);

            for (let i = 0; i < pixelsPerSlice; i++) {
              const source = imageIndexOf(sliceIndex, i) * stride;
              const target = sliceStart + i * numberOfComponents;

              for (let j = 0; j < count; j++) {
                scalarData[target + j] = pixelData[source + j];
              }
            }
          }
        }
      }

      return scalarData ?? new ScalarDataConstructor(0);
    };

    voxelManager.setCompleteScalarDataArray = (scalarData) => {
      const sliceSize = pixelsPerSlice * numberOfComponents;
      let scratch: Float64Array;

      for (let sliceIndex = 0; sliceIndex < dimensions[2]; sliceIndex++) {
        const imageVoxelManager = resolveSliceVoxelManager(sliceIndex);

        if (!imageVoxelManager) {
          continue;
        }

        const sliceStart = sliceIndex * sliceSize;
        const sliceEnd = sliceStart + sliceSize;
        let sliceData: PixelDataTypedArray;

        if (ArrayBuffer.isView(scalarData) && sliceEnd <= scalarData.length) {
          sliceData = (scalarData as PixelDataTypedArray).subarray(
            sliceStart,
            sliceEnd
          );
        } else {
          // Another ArrayLike, or one that ends early. The rest becomes 0.
          scratch ??= new Float64Array(sliceSize);
          for (let i = 0; i < sliceSize; i++) {
            scratch[i] = scalarData[sliceStart + i] ?? 0;
          }
          sliceData = scratch;
        }

        const pixels = imageVoxelManager.scalarData;
        let min = Infinity;
        let max = -Infinity;
        let compact =
          floatVolume && pixels && !(pixels instanceof Float32Array);

        // Bytes that replace bytes, as in a mask, always fit their storage.
        if (
          !floatVolume &&
          pixels instanceof Uint8Array &&
          sliceData instanceof Uint8Array &&
          sliceData.length
        ) {
          ({ min, max } = getMinMax(sliceData));
        } else {
          for (let i = 0; i < sliceSize; i++) {
            // Choose the storage from the values in the precision of the volume.
            const value = floatVolume
              ? Math.fround(sliceData[i])
              : sliceData[i];
            if (compact && !fitsCompactFrame(pixels, value)) {
              widenCompactFrame(sliceIndex, pixels);
              compact = false;
            }
            if (value < min) min = value;
            if (value > max) max = value;
          }
        }

        const frame = imageVoxelManager.scalarData;

        sliceScaledViews[sliceIndex] = undefined;
        if (
          frame?.length >= sliceSize &&
          !sliceScalings[sliceIndex] &&
          componentsOf(imageVoxelManager) === numberOfComponents
        ) {
          frame.set(sliceData);
          // An integer array wraps or cuts the values that it cannot hold.
          if (
            !floatVolume &&
            numberOfComponents === 1 &&
            frame.constructor !== sliceData.constructor &&
            frame.some(
              (stored, i) =>
                stored !== sliceData[i] && Number.isFinite(sliceData[i])
            )
          ) {
            const fractional = sliceData.some((value) => value % 1 !== 0);
            widenSlice(sliceIndex, { min, max, fractional });
            imageVoxelManager.scalarData.set(sliceData);
          }
          // Ensure the voxel manager knows about the changes
          imageVoxelManager.modifiedSlices.add(sliceIndex);
        } else {
          // The image holds its values another way, or another number of
          // voxels than the slice. A write through this voxel manager maps
          // each voxel into the image, so it fits either case.
          for (let i = 0; i < pixelsPerSlice; i++) {
            const source = i * numberOfComponents;
            voxelManager.setAtIndex(
              sliceIndex * pixelsPerSlice + i,
              numberOfComponents === 1
                ? sliceData[source]
                : Array.from(
                    sliceData.subarray(source, source + numberOfComponents)
                  )
            );
          }
        }

        // Update the image's min/max pixel values
        const image = cache.getImage(imageIds[sliceIndex]);
        if (image && min <= max) {
          image.minPixelValue = min;
          image.maxPixelValue = max;
        }
      }

      // Mark all slices as modified
      for (let k = 0; k < dimensions[2]; k++) {
        voxelManager.modifiedSlices.add(k);
      }

      // Update bounds
      voxelManager.boundsIJK = [
        [0, dimensions[0] - 1],
        [0, dimensions[1] - 1],
        [0, dimensions[2] - 1],
      ];
    };

    // All four optional members are installed above. The compiler cannot see
    // those assignments, and it cannot narrow `VoxelManager<number | RGB>` to
    // the union of the result, so the cast goes through `unknown`.
    return voxelManager as unknown as
      | IVolumeVoxelManager<number>
      | IVolumeVoxelManager<RGB>;
  }

  /**
   *  Creates a volume value accessor, based on a volume scalar data instance.
   * This also works for image value accessors for single plane (k=0) accessors.
   *
   * This should be deprecated in favor of the createImageVolumeVoxelManager
   * method since that one does not need to know the number of scalar data and
   * it creates them on the fly.
   */
  public static createScalarVolumeVoxelManager({
    dimensions,
    scalarData,
    numberOfComponents,
    id,
  }: {
    dimensions: Point3;
    scalarData;
    numberOfComponents?: number;
    id?: string;
  }): IVoxelManager<number> | IVoxelManager<RGB> {
    if (dimensions.length !== 3) {
      throw new Error(
        'Dimensions must be provided as [number, number, number] for [width, height, depth]'
      );
    }

    if (!numberOfComponents) {
      numberOfComponents =
        scalarData.length / dimensions[0] / dimensions[1] / dimensions[2];
      // We only support 1,3,4 component data, and sometimes the scalar data
      // doesn't match for some reason, so throw an exception
      if (
        numberOfComponents > 4 ||
        numberOfComponents < 1 ||
        numberOfComponents === 2
      ) {
        throw new Error(
          `Number of components ${numberOfComponents} must be 1, 3 or 4`
        );
      }
    }
    if (numberOfComponents > 1) {
      return VoxelManager._createRGBScalarVolumeVoxelManager({
        dimensions,
        scalarData,
        numberOfComponents,
        id,
      });
    }
    return VoxelManager._createNumberVolumeVoxelManager({
      dimensions,
      scalarData,
      id,
    });
  }

  /**
   * Creates a voxel manager over a set of dimension groups, and gives the
   * values of the active dimension group.
   *
   * The result is an `IVoxelManager` and not an `IVolumeVoxelManager`. This
   * factory installs `getRange`, `getCompleteScalarDataArray`,
   * `setCompleteScalarDataArray` and `invalidateCache`; each one acts on the
   * active dimension group only. `getScalarDataLength` is the length of one
   * dimension group on the grid, whether or not any of its images has
   * arrived. `dataType` is the array type of every dimension group, as in
   * `createImageVolumeVoxelManager`. A group can have a hole for a slice of which
   * it has no image, which reads as a slice that has not arrived.
   */
  public static createScalarDynamicVolumeVoxelManager({
    imageIdGroups,
    dimensions,
    dimensionGroupNumber = 1,
    numberOfComponents = 1,
    id,
    dataType,
  }: {
    imageIdGroups: string[][];
    dimensions: Point3;
    dimensionGroupNumber?: number;
    numberOfComponents?: number;
    id?: string;
    dataType?: PixelDataTypedArrayString;
  }): IVoxelManager<number> | IVoxelManager<RGB> {
    // Convert to zero-based index for internal use
    let activeDimensionGroup = dimensionGroupNumber - 1;

    if (!numberOfComponents) {
      const firstImage = cache.getImage(imageIdGroups[0].find(Boolean));
      if (!firstImage) {
        throw new Error(
          'Unable to determine number of components: No image found'
        );
      }
      numberOfComponents =
        firstImage.getPixelData().length / (dimensions[0] * dimensions[1]);
      if (
        numberOfComponents > 4 ||
        numberOfComponents < 1 ||
        numberOfComponents === 2
      ) {
        throw new Error(
          `Number of components ${numberOfComponents} must be 1, 3 or 4`
        );
      }
    }

    const voxelGroups = imageIdGroups.map((imageIds) => {
      return VoxelManager.createImageVolumeVoxelManager({
        dimensions,
        imageIds,
        numberOfComponents,
        id,
        dataType,
      });
    });

    // Create a VoxelManager that will manage the active voxel group
    const voxelManager = new VoxelManager<number | RGB>(dimensions, {
      _get: (index) => voxelGroups[activeDimensionGroup]._get(index),
      // @ts-ignore
      _set: (index, v) => voxelGroups[activeDimensionGroup]._set(index, v),
      numberOfComponents,
      _getConstructor: () =>
        voxelGroups[activeDimensionGroup]._getConstructor(),
      _id: id || 'createScalarDynamicVolumeVoxelManager',
    }) as IVoxelManager<number> | IVoxelManager<RGB>;

    onVolumePromotion(voxelManager, (type) => {
      voxelGroups.forEach((group) => promoteVoxelManager(group, type));
    });
    // A write reaches one group, and every group has the type of the volume.
    voxelGroups.forEach((group) =>
      onVolumeWidenedByWrite(group, (type) => {
        promoteVoxelManager(voxelManager, type);
        widenOwner(voxelManager, type);
      })
    );

    // Every dimension group lies on the grid of the volume, so the length is
    // the grid's, whatever group is active and whether its images have
    // arrived. A caller that reads other groups (a sum of groups, a mask's
    // values over the groups) sizes its buffer by this length, and the active
    // group alone reports 0 until its first slice arrives.
    voxelManager.getScalarDataLength = () =>
      dimensions[0] * dimensions[1] * dimensions[2] * numberOfComponents;

    voxelManager.getRange = () => {
      return voxelGroups[activeDimensionGroup].getRange();
    };

    voxelManager.getMiddleSliceData = () => {
      return voxelGroups[activeDimensionGroup].getMiddleSliceData();
    };

    (voxelManager as VoxelManager<number | RGB>)._getSliceView = (
      sliceIndex: number
    ) => {
      return (
        voxelGroups[activeDimensionGroup] as VoxelManager<number | RGB>
      )._getSliceView?.(sliceIndex);
    };

    (voxelManager as VoxelManager<number | RGB>)._getSliceReader = (
      sliceIndex: number
    ) => {
      return (
        voxelGroups[activeDimensionGroup] as VoxelManager<number | RGB>
      )._getSliceReader?.(sliceIndex);
    };

    // Each group remembers a slice that had no image, so an arrival must reach
    // every group and not only the active one.
    voxelManager.invalidateSlice = (sliceIndex: number) => {
      voxelGroups.forEach((group) => group.invalidateSlice?.(sliceIndex));
    };

    // @ts-ignore
    voxelManager.setDimensionGroupNumber = (
      newDimensionGroupNumber: number
    ) => {
      if (!voxelGroups[newDimensionGroupNumber - 1]) return;
      activeDimensionGroup = newDimensionGroupNumber - 1;
      // @ts-ignore
      voxelManager._get = (index) =>
        voxelGroups[activeDimensionGroup]._get(index);
      // @ts-ignore
      voxelManager._set = (index, v) =>
        voxelGroups[activeDimensionGroup]._set(index, v);
    };

    // @ts-ignore
    voxelManager.getAtIndexAndDimensionGroup = (
      index: number,
      dimensionGroupNumber: number
    ) => {
      return voxelGroups[dimensionGroupNumber - 1]?._get(index);
    };

    // @ts-ignore
    voxelManager.getDimensionGroupScalarData = (
      dimensionGroupNumber: number
    ) => {
      return voxelGroups[
        dimensionGroupNumber - 1
      ]?.getCompleteScalarDataArray();
    };

    (
      voxelManager as unknown as {
        getDimensionGroupVoxelManager: (
          dimensionGroupNumber: number
        ) => IVoxelManager<number> | IVoxelManager<RGB> | undefined;
      }
    ).getDimensionGroupVoxelManager = (dimensionGroupNumber: number) => {
      return voxelGroups[dimensionGroupNumber - 1];
    };

    // @ts-ignore
    voxelManager.getCurrentDimensionGroupScalarData = () => {
      return voxelGroups[activeDimensionGroup].getCompleteScalarDataArray();
    };

    // Expose the generic scalar-data accessor so consumers that operate on a plain
    // volume voxel manager (e.g. segmentation statistics) work on dynamic volumes,
    // returning the currently active dimension group's scalar data.
    // @ts-ignore
    voxelManager.getCompleteScalarDataArray = () => {
      return voxelGroups[activeDimensionGroup].getCompleteScalarDataArray();
    };

    voxelManager.setCompleteScalarDataArray = (scalarData) => {
      voxelGroups[activeDimensionGroup].setCompleteScalarDataArray(scalarData);
    };

    voxelManager.invalidateCache = () => {
      voxelGroups[activeDimensionGroup].invalidateCache?.();
    };

    // @ts-ignore
    voxelManager.getCurrentDimensionGroupNumber = () => {
      return activeDimensionGroup + 1;
    };

    return voxelManager as IVoxelManager<number> | IVoxelManager<RGB>;
  }

  public static createImageVoxelManager({
    width,
    height,
    scalarData,
    numberOfComponents = 1,
    id,
  }: {
    width: number;
    height: number;
    scalarData: PixelDataTypedArray;
    numberOfComponents?: number;
    id?: string;
  }): IVoxelManager<number> | IVoxelManager<RGB> {
    const dimensions = [width, height, 1] as Point3;
    if (!numberOfComponents) {
      numberOfComponents = scalarData.length / width / height;
      if (
        numberOfComponents > 4 ||
        numberOfComponents < 1 ||
        numberOfComponents === 2
      ) {
        throw new Error(
          `Number of components ${numberOfComponents} must be 1, 3 or 4`
        );
      }
    }
    if (numberOfComponents > 1) {
      return VoxelManager._createRGBScalarVolumeVoxelManager({
        dimensions,
        scalarData,
        numberOfComponents,
        id,
      });
    }
    return VoxelManager._createNumberVolumeVoxelManager({
      dimensions,
      scalarData,
      id,
    });
  }

  /**
   * Creates a volume voxel manager that works on single numeric values stored
   * in an array like structure of numbers.
   */
  private static _createNumberVolumeVoxelManager({
    dimensions,
    scalarData,
    id,
  }: {
    dimensions: Point3;
    scalarData: PixelDataTypedArray;
    id?: string;
  }): IVoxelManager<number> {
    const voxels = new VoxelManager<number>(dimensions, {
      _get: (index) => voxels.scalarData[index],
      _set: (index, v) => {
        const isChanged = voxels.scalarData[index] !== v;
        voxels.scalarData[index] = v;
        return isChanged;
      },
      _getConstructor: () =>
        voxels.scalarData.constructor as new (
          length: number
        ) => PixelDataTypedArray,
      _id: id || '_createNumberVolumeVoxelManager',
    });
    voxels.scalarData = scalarData;
    arraysBehindGet.set(voxels._get, () => voxels.scalarData);
    voxels.clear = () => {
      // get the latest scalar data and set that to all 0
      voxels.scalarData.fill(0);
    };

    voxels.getMiddleSliceData = () => {
      const middleSliceIndex = Math.floor(dimensions[2] / 2);
      return voxels.getSliceData({
        sliceIndex: middleSliceIndex,
        slicePlane: 2,
      });
    };

    return voxels;
  }

  /**
   * Creates a volume map value accessor.  This is initially empty and
   * the map stores the index to value instances.
   * This is useful for sparse matrices containing pixel data.
   */
  public static createMapVoxelManager<T>({
    dimension,
    id,
  }: {
    dimension: Point3;
    id?: string;
  }): IVoxelManager<T> {
    const map = new Map<number, T>();
    const voxelManager = new VoxelManager<T>(dimension, {
      _get: map.get.bind(map),
      _set: (index, v) => map.set(index, v) && true,
      _id: id || 'createMapVoxelManager',
    });
    voxelManager.map = map;
    return voxelManager;
  }

  /**
   * Creates a history remembering voxel manager.
   * This will remember the original values in the voxels, and will apply the
   * update to the underlying source voxel manager.
   */
  public static createHistoryVoxelManager<T>(
    sourceVoxelManager: IVoxelManager<T>,
    id?: string
  ): IVoxelManager<T> {
    const map = new Map<number, T>();
    const { dimensions } = sourceVoxelManager;
    const voxelManager = new VoxelManager(dimensions, {
      _get: (index) => map.get(index),
      _set: function (index, v) {
        if (!map.has(index)) {
          const oldV = this.sourceVoxelManager.getAtIndex(index);
          if (oldV === v) {
            // No-op
            return false;
          }
          map.set(index, oldV);
        } else if (v === map.get(index)) {
          map.delete(index);
        }
        this.sourceVoxelManager.setAtIndex(index, v);
      },
      _id: id || 'createHistoryVoxelManager',
    });
    voxelManager.map = map;
    // The cast reaches the private backing store of the source. Every voxel
    // manager is an instance of this class, and the assignment must copy the
    // field itself: `getWritableScalarData()` hides a cached expansion, and
    // this code copied a cached expansion before.
    voxelManager.scalarData = (
      sourceVoxelManager as VoxelManager<T>
    ).scalarData;
    voxelManager.sourceVoxelManager = sourceVoxelManager;
    return voxelManager;
  }

  /**
   * Creates a history remembering voxel manager, based on the RLE endpoint
   * rather than a map endpoint.
   * This will remember the original values in the voxels, and will apply the
   * update to the underlying source voxel manager.
   */
  public static createRLEHistoryVoxelManager<T>(
    sourceVoxelManager: IVoxelManager<T>,
    id?: string
  ): IVoxelManager<T> {
    const { dimensions } = sourceVoxelManager;
    const map = new RLEVoxelMap<T>(dimensions[0], dimensions[1], dimensions[2]);
    const voxelManager = new VoxelManager<T>(dimensions, {
      _get: (index) => map.get(index),
      _set: function (index, v) {
        const originalV = map.get(index);
        if (originalV === undefined) {
          const oldV = this.sourceVoxelManager.getAtIndex(index);
          if (oldV === v || (oldV === undefined && v === 0) || v === null) {
            // No-op
            return false;
          }
          map.set(index, oldV ?? 0);
        } else if (v === originalV || v === null) {
          map.delete(index);
          v = originalV;
        }
        this.sourceVoxelManager.setAtIndex(index, v);
      },
      _getScalarData: RLEVoxelMap.getScalarData,
      _updateScalarData: (scalarData) => {
        map.updateScalarData(scalarData as PixelDataTypedArray);
        return scalarData as PixelDataTypedArray;
      },
      _id: id || 'createRLEHistoryVoxelManager',
    });
    voxelManager.map = map;
    voxelManager.sourceVoxelManager = sourceVoxelManager;
    return voxelManager;
  }

  /**
   * Creates a lazy voxel manager that will create an image plane as required
   * for each slice of a volume as it gets changed.  This can be used to
   * store image data that gets created as required.
   */
  public static createLazyVoxelManager<T>({
    dimensions,
    planeFactory,
    id,
  }: {
    dimensions: Point3;
    planeFactory: (width: number, height: number) => T;
    id?: string;
  }): IVoxelManager<T> {
    const map = new Map<number, T>();
    const [width, height] = dimensions;
    const planeSize = width * height;

    const voxelManager = new VoxelManager(dimensions, {
      _get: (index) =>
        map.get(Math.floor(index / planeSize))[index % planeSize],
      _set: (index, v) => {
        const k = Math.floor(index / planeSize);
        let layer = map.get(k);
        if (!layer) {
          layer = planeFactory(width, height);
          map.set(k, layer);
        }
        layer[index % planeSize] = v;
        return true;
      },
      _id: id || 'createLazyVoxelManager',
    });
    voxelManager.map = map;
    return voxelManager;
  }

  /**
   * Creates a RLE based voxel manager.  This is effective for storing
   * segmentation maps or already RLE encoded data such as ultrasounds.
   *
   * `pixelDataConstructor` and `defaultValue` let a caller that is using the
   * RLE map to STAND IN FOR a typed array (a labelmap image, say) match what
   * that array would have done: expanded frames come back as the same type, and
   * an unwritten voxel reads as the array's zero rather than undefined.
   */
  public static createRLEVolumeVoxelManager<T>({
    dimensions,
    id,
    pixelDataConstructor,
    defaultValue,
  }: {
    dimensions: Point3;
    id?: string;
    pixelDataConstructor?: new (length: number) => PixelDataTypedArray;
    defaultValue?: T;
  }): IVoxelManager<T> {
    const [width, height, depth] = dimensions;
    const map = new RLEVoxelMap<T>(width, height, depth);

    if (pixelDataConstructor) {
      map.pixelDataConstructor =
        pixelDataConstructor as typeof map.pixelDataConstructor;
    }

    if (defaultValue !== undefined) {
      map.defaultValue = defaultValue;
    }

    const voxelManager = new VoxelManager<T>(dimensions, {
      _get: (index) => map.get(index),
      _set: (index, v) => {
        map.set(index, v);
        return true;
      },
      _getScalarData: RLEVoxelMap.getScalarData,
      // Only where the caller chose a type. Without this, getConstructor() has
      // no scalar data to read the type from and falls back to Float32Array,
      // which the stack labelmap actor would then build its texture as; but a
      // caller that chose nothing is left on that pre-existing fallback rather
      // than being moved onto a type it never asked for.
      _getConstructor: pixelDataConstructor
        ? () =>
            map.pixelDataConstructor as new (
              length: number
            ) => PixelDataTypedArray
        : undefined,
      _updateScalarData: (scalarData) => {
        map.updateScalarData(scalarData as PixelDataTypedArray);
        return scalarData as PixelDataTypedArray;
      },
      _id: id || 'createRLEVolumeVoxelManager',
    });
    voxelManager.map = map;
    runsBehindGet.set(voxelManager._get, map);
    // @ts-ignore
    voxelManager.getPixelData = map.getPixelData.bind(map);
    // @ts-ignore
    return voxelManager;
  }

  public static createRLEImageVoxelManager<T>({
    dimensions,
    id,
    pixelDataConstructor,
    defaultValue,
  }: {
    dimensions: Point2;
    id?: string;
    pixelDataConstructor?: new (length: number) => PixelDataTypedArray;
    defaultValue?: T;
  }): IVoxelManager<T> {
    const [width, height] = dimensions;
    return VoxelManager.createRLEVolumeVoxelManager<T>({
      dimensions: [width, height, 1],
      id,
      pixelDataConstructor,
      defaultValue,
    });
  }

  /**
   * This method adds a voxelManager instance to the image object
   * where the object added is of type:
   * 1. RLE map if the scalar data is missing or too small (dummy data)
   * 2. Volume VoxelManager scalar data representations
   */
  public static addInstanceToImage(image: IImage) {
    const { width, height } = image;
    const scalarData = image.voxelManager.getScalarData();
    // This test works for single images, or single representations of images
    // from a volume representation, for grayscale, indexed and RGB or RGBA images.
    if (scalarData.length >= width * height) {
      // This case means there is enough scalar data for at least one image,
      // with 1 or more components, and creates a volume voxel manager
      // that can lookup the data
      image.voxelManager = VoxelManager.createScalarVolumeVoxelManager({
        dimensions: [width, height, 1],
        scalarData,
      });
      return;
    }
    // This case occurs when the image data is a dummy image data set
    // created just to prevent exceptions in the caching logic.  Then, the
    // RLE voxel manager can be created to store the data instead.
    image.voxelManager = VoxelManager.createRLEVolumeVoxelManager<number>({
      dimensions: [width, height, 1],
    });
    // The RLE voxel manager knows how to get scalar data pixel data representations.
    // That allows using the RLE representation as a normal pixel data representation
    // for VIEWING purposes.
    // @ts-ignore
    image.getPixelData = image.voxelManager.getPixelData;
    // Assign a different size to the cached data because this is actually
    // storing an RLE representation, which doesn't have an up front size.
    image.sizeInBytes = DEFAULT_RLE_SIZE;
  }
}

export type { VoxelManager };
