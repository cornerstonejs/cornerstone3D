import type { Annotation, ContourSegmentationData } from './types';
import type { Types } from '@cornerstonejs/core';
import type { LabelmapSegmentationData } from './types/LabelmapTypes';
import type { SurfaceSegmentationData } from './types/SurfaceTypes';
import type SegmentationRepresentations from './enums/SegmentationRepresentations';
import type { OverwriteMode } from './utilities/segmentation/overwritePolicy';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

export type SurfacesInfo = {
  id: string;
  points: Types.SurfaceData['points'];
  polys: Types.SurfaceData['polys'];
  segmentIndex: number;
};

/**
 * Options for converting between segmentation representations using PolySeg
 * set
 */
export type PolySegConversionOptions = {
  /** Optional array of segment indices to convert */
  segmentIndices?: number[];
  /** ID of the segmentation to convert */
  segmentationId?: string;
  /** Viewport to use for conversion */
  viewport?: Types.IViewport;
  /**
   * The phase of a 4D series whose contours to convert. The default is the
   * phase of the reference, else the one that the viewport shows.
   */
  dimensionGroupNumber?: number;
  /** Choose one loaded reference for rasterizing a contour or surface. */
  reference?:
    | { volumeId: string; imageIds?: never }
    | { imageIds: string[]; volumeId?: never };
  /** Ignore a conversion whose input was replaced while the worker ran. */
  isCurrent?: () => boolean;
};

/**
 * Interface for the PolySeg add-on that handles segmentation representation conversions
 */
type ComputeRepresentationFn<T> = (
  segmentationId: string,
  options: PolySegConversionOptions
) => Promise<T>;

/**
 * The result of the surface clipping
 */
export type SurfaceClipResult = {
  points: number[];
  lines: number[];
  numberOfCells: number;
  /** The slice of the viewport whose plane gave the contours. */
  sliceIndex?: number;
};

type PolySegAddOn = {
  /** Checks if a representation type can be computed for a segmentation */
  canComputeRequestedRepresentation: (
    segmentationId: string,
    representationType: SegmentationRepresentations
  ) => boolean;

  /** Initializes the PolySeg add-on */
  init: () => void;

  /** Computes different segmentation representation data */
  computeContourCuts: (
    segmentationId: string,
    options: PolySegConversionOptions & { viewport: Types.IViewport }
  ) => Promise<Map<number, SurfaceClipResult[]>>;
  /** Undefined when the input or the phase changed while the worker ran. */
  computeLabelmapData: ComputeRepresentationFn<
    LabelmapSegmentationData | undefined
  >;
  computeSurfaceData: ComputeRepresentationFn<SurfaceSegmentationData>;

  /** Updates different segmentation representation data */
  updateSurfaceData: ComputeRepresentationFn<void>;

  /** Clips and caches surfaces for a viewport */
  clipAndCacheSurfacesForViewport: (
    surfacesInfo: SurfacesInfo[],
    viewport: Types.IViewport
  ) => Promise<Map<number, Map<string, SurfaceClipResult>>>;

  /** Extracts contour data from the given polyDataCache */
  extractContourData: (
    polyDataCache: Map<number, Map<string, SurfaceClipResult>>
  ) => Map<number, SurfaceClipResult[]>;

  /** The input may contain only the contours of the current phase. */
  convertContourToSurface: (
    data: ContourSegmentationData,
    segmentIndex: number,
    options?: Pick<PolySegConversionOptions, 'isCurrent'>
  ) => Promise<Types.SurfaceData | undefined>;

  /** Construct temporary cuts without modifying the segmentation. */
  createContourAnnotations: (
    rawContourData: Map<number, SurfaceClipResult[]>,
    options: { viewport: Types.IViewport; segmentationId: string }
  ) => Annotation[];
};

/**
 * Available add-ons that can be configured
 */
type AddOns = {
  polySeg: PolySegAddOn;
};

type ComputeWorkerConfig = {
  /** Create a module worker from the application when its bundler (e.g.
   * Angular) cannot discover a worker URL inside a dependency. The worker
   * entry must import @cornerstonejs/tools/workers/compute. */
  createWorker?: () => Worker;
  autoTerminateOnIdle?: {
    enabled: boolean;
    idleTimeThreshold?: number;
  };
};

type SegmentationConfig = {
  /**
   * Controls how labelmap editing interacts with other segments.
   * - all: erase all other unlocked segments under the edit footprint
   * - visible: erase only visible unlocked segments
   * - none: do not erase other segments, allowing overlap. Labels in the mask
   *   that belong to no segment stay too
   *
   * A segment that is not overwritten keeps its voxels: when a stroke would
   * overwrite it, the edited segment moves to a new labelmap layer. A locked
   * segment never causes that move; the brush skips its voxels.
   *
   * This is the mode at the start. `segmentation.setOverwriteMode` changes it
   * while the application runs, and `modifySegment` can take one for a call.
   */
  overwriteMode?: OverwriteMode;
};

/**
 * Configuration type containing add-ons
 */
export type Config = {
  addons?: AddOns;
  display?: {
    scope?: import('./display/types').DisplayScope;
    /** The default of every viewport that sets none of its own. The built-in
     * `'source'` draws each segmentation as the type it was added with, or
     * one its data has, and never converts.
     *
     * One value applies to every viewport. A 3D viewport skips `'Labelmap'`
     * and `'Contour'`, preferences for planar views, and draws the source
     * type.
     *
     * An object gives one value per viewport type, for example
     * `{ planar: 'source', volume3d: 'Surface' }`. A missing type draws
     * `'source'`, and an unknown type throws. The value for a type is the
     * application's own choice for it: `volume3d: 'Surface'` converts a
     * labelmap or contours with the PolySeg add-on. A 3D viewport shows
     * segmentations only as surfaces, so the type of `volume3d` takes only
     * `'Surface'` and `'source'`. `'Labelmap'` or `'Contour'` there from
     * JavaScript or a saved configuration throws. */
    defaultRepresentation?:
      | import('./display/types').DefaultRepresentation
      | {
          planar?: import('./display/types').DefaultRepresentation;
          volume3d?: 'source' | 'Surface';
          video?: import('./display/types').DefaultRepresentation;
        };
  };
  computeWorker?: ComputeWorkerConfig;
  segmentation?: SegmentationConfig;
};

let config = {} as Config;

/**
 * Gets the current configuration
 */
export function getConfig(): Config {
  return config;
}

/**
 * Sets a new configuration
 */
export function setConfig(newConfig: Config): void {
  config = newConfig;
}

/**
 * Gets configured add-ons
 */
export function getAddOns(): AddOns {
  return config.addons;
}

// A new tools session can supply a different add-on. Its worker must be
// initialized even when a previous implementation has already run.
const initializedPolySeg = new WeakSet<PolySegAddOn>();

/**
 * Gets the PolySeg add-on, initializing it if needed
 * @returns The PolySeg add-on instance or null if not configured
 */
export function getPolySeg() {
  if (!config.addons?.polySeg) {
    cornerstoneUtilities.logger.toolsLog
      .getLogger('config')
      .warn(
        'PolySeg add-on not configured. This will prevent automatic conversion between segmentation representations (labelmap, contour, surface). To enable these features, install @cornerstonejs/polymorphic-segmentation and register it during initialization: cornerstoneTools.init({ addons: { polySeg } }).'
      );

    return null;
  }

  const polyseg = config.addons.polySeg;
  if (!initializedPolySeg.has(polyseg)) {
    polyseg.init();
    initializedPolySeg.add(polyseg);
  }

  return polyseg;
}
