import type {
  ActorEntry,
  CPUIImageData,
  ICamera,
  IImageData,
  Point2,
  Point3,
  ViewportFidelityCause,
  VoxelGrid,
  VoxelQualityRecord,
} from '../../types';
import type ImageQualityStatus from '../../enums/ImageQualityStatus';
import type { FidelityIssue } from '../../types/ViewportFidelity';
import type {
  ReferenceCompatibleOptions,
  ReferenceViewableCheck,
  ViewReference,
  ViewReferenceSpecifier,
} from '../../types/IViewport';
import type ViewportType from '../../enums/ViewportType';
import type ResolvedViewportView from './ResolvedViewportView';

/**
 * View ownership contract:
 *
 * ViewState is the mutable viewport-local source of truth for navigation and
 * layout. ViewFraming is persistable look state only: pan, zoom/scale,
 * rotation, flips, and display area. ViewReference is a persistable spatial
 * pointer: frame of reference, data identity, slice locator, and plane
 * restriction; it does not contain pan, zoom, rotation, flips, VOI, or opacity.
 * ResolvedView is an ephemeral snapshot produced from data, canvas geometry,
 * and ViewState; it owns world/canvas transforms and renderer geometry and is
 * never persisted. DisplaySetAppearance is the per-binding render appearance
 * such as VOI, opacity, colormap, interpolation, and visibility.
 */

export type ViewportId = string;
export type DisplaySetId = string;
export type KnownViewportRenderContext =
  | 'planar'
  | 'video'
  | 'ecg'
  | 'wsi'
  | '3d';
export type ExtensionViewportRenderContext = string & {};
export type ViewportRenderContextType =
  | KnownViewportRenderContext
  | ExtensionViewportRenderContext;
export type LogicalDataType = 'image' | 'video' | 'ecg' | 'wsi' | 'geometry';
export type BindingRole = 'source' | 'overlay';
export type ViewportDataReference =
  | { kind: 'data'; displaySetId: string }
  | { kind: 'image'; imageId: string }
  | { kind: 'volume'; volumeId: string }
  | { kind: 'geometry'; geometryId: string }
  | {
      kind: 'segmentation';
      segmentationId: string;
      representationUID?: string;
      labelmapId?: string;
    };

export interface DataAddOptions {
  renderMode: string;
  role?: BindingRole;
}

export interface BaseAppearanceProps {
  visible?: boolean;
  /**
   * The one opacity of the display set, 0 to 1. With a colormap the alpha of
   * a pixel is `opacity * ramp(value)`, the ramp being the `opacityMapping`
   * of the colormap, and 0 below its `threshold`.
   */
  opacity?: number;
}

export type LoadedData<TData extends object = object> = {
  id: DisplaySetId;
  type: LogicalDataType;
  reference?: ViewportDataReference;
} & TData;

/**
 * The fidelity fields that a render path sets on its rendering
 * (GENVIEW-FIDELITY-1, GENVIEW-FIDELITY-2). The base class reads only these
 * fields; it does not reach into a mapper, a volume or an image.
 */
export type RenderingFidelity = {
  /** The quality record of the grid that the render drew. */
  voxelQuality?: VoxelQualityRecord;
  /** The full-resolution grid of the source volume. */
  fullGrid?: VoxelGrid;
  /**
   * Sample distance / distance at a multiplier of 1. 1 for a path with no ray
   * sampling.
   */
  sampleDistanceLod?: number;
  /**
   * The same ratio when no interaction runs (a standing multiplier). A path
   * that samples rays sets it, so that the part of `sampleDistanceLod` above
   * it shows as `lod`. When it is unset, the whole of `sampleDistanceLod`
   * counts as standing, and a ratio above 1 shows `lossy` (FIDELITY-RECORD-6).
   */
  sampleDistanceIdle?: number;
  /** True while the path shows an older or coarser sample during interaction. */
  interactiveReduction?: boolean;
  /**
   * True when a volume path keeps a coarser sample of the view because the full
   * one is over its work limit, and nothing more is to come. It gives `lossy`
   * with the cause `performanceTarget` (FIDELITY-STATE-4).
   */
  standingReduction?: boolean;
  /** The quality of the stack image that the render drew. */
  imageQualityStatus?: ImageQualityStatus;
  /** Display issues of the drawn data (FIDELITY-STATE-13). */
  fidelityIssues?: FidelityIssue[];
  /**
   * True while a load continues, so a later delivery replaces the data. A
   * stack path takes it from `imageQualityPending` of the image that it
   * draws, and draws again when a better stage of that image loads.
   */
  qualityPending?: boolean;
  /** Why the drawn grid is coarser than the volume, from the strategy. */
  reductionCause?: ViewportFidelityCause;
  /**
   * True when there is no texture for the data that the viewport asks for, so
   * the render path draws nothing of it.
   */
  unavailable?: boolean;
  /** True for an overlay that the fidelity ignores, e.g. a labelmap. */
  excludeFromFidelity?: boolean;
  /**
   * Recomputes the fields that a volume data event made stale. The base class
   * calls it before it reads the fields, so a stream of events costs one
   * record for each read, and not one for each event.
   */
  refreshFidelity?: () => void;
};

// Mounted rendering state is render-path-specific; logical dataset identity
// lives on the binding key and the loaded dataset. The controller
// treats this object as opaque even though adapter fields are stored flat.
export type MountedRendering<
  TRendering extends { renderMode: string } = { renderMode: string },
> = Omit<TRendering, 'id'> & RenderingFidelity;

export interface RenderPathAttachment<TAppearance = unknown> {
  rendering: MountedRendering;
  updateAppearance(props: TAppearance): void;
  applyViewState(viewState: unknown): void;
  getFrameOfReferenceUID(): string | undefined;
  getActorEntry?(data: LoadedData): ActorEntry | undefined;
  /**
   * All the actor entries of the attachment, when it has more than one actor.
   * `getActorEntry` stays the default entry.
   */
  getActorEntries?(data: LoadedData): ActorEntry[];
  /**
   * All the renderings of the attachment, when it keeps more than one render
   * path mounted. The fidelity reads each of them. `rendering` stays the
   * rendering that defines the navigation and the render mode.
   */
  getRenderings?(): MountedRendering[];
  /**
   * The image data that the attachment draws, as the legacy viewports give
   * it: the vtk.js image data on the GPU, the CPU image data on the CPU.
   */
  getImageData?(): IImageData | CPUIImageData | undefined;
  render?(): void;
  resize?(): void;
  removeData(): void;
}

export interface BaseViewportRenderContext {
  viewportId: ViewportId;
  renderingEngineId?: string;
  type: ViewportRenderContextType;
}

export interface RenderPath<
  TContext extends BaseViewportRenderContext = BaseViewportRenderContext,
> {
  /**
   * Adds the data to the context and gives its attachment.
   *
   * @param signal - Aborts when a newer `setDisplaySets` of the viewport
   *   supersedes the mount. A path that waits for its data (the video
   *   element of the video path) then stops the wait, removes what it added
   *   and rejects; the viewport ends the superseded mount without a bind.
   */
  addData(
    ctx: TContext,
    data: LoadedData,
    options: DataAddOptions,
    signal?: AbortSignal
  ): Promise<RenderPathAttachment>;
}

export interface RenderPathDefinition<
  TRootContext extends BaseViewportRenderContext = BaseViewportRenderContext,
  TAdapterContext extends BaseViewportRenderContext = TRootContext,
> {
  id: string;
  type: ViewportType;

  matches(data: LoadedData, options: DataAddOptions): boolean;

  createRenderPath(): RenderPath<TAdapterContext>;

  selectContext?(rootContext: TRootContext): TAdapterContext;
}

export interface RenderPathResolver {
  register<
    TRootContext extends BaseViewportRenderContext,
    TAdapterContext extends BaseViewportRenderContext,
  >(
    path: RenderPathDefinition<TRootContext, TAdapterContext>
  ): void;

  resolve<TContext extends BaseViewportRenderContext>(
    type: ViewportType,
    data: LoadedData,
    options: DataAddOptions
  ): RenderPathDefinition<TContext, BaseViewportRenderContext>;
}

export interface DataProvider<
  TData extends object = object,
  TOptions = unknown,
> {
  load(
    displaySetId: DisplaySetId,
    options?: TOptions
  ): Promise<LoadedData<TData>>;
}

export interface ViewportDataBinding<TAppearance = unknown>
  extends RenderPathAttachment<TAppearance> {
  data: LoadedData;
  role: BindingRole;
}

export interface ViewportController<
  TViewState = unknown,
  TAppearance = unknown,
> {
  readonly id: ViewportId;
  readonly type: ViewportType;

  addDisplaySet(
    displaySetId: DisplaySetId,
    options: DataAddOptions
  ): Promise<void>;
  setDisplaySets(
    ...entries: Array<{ displaySetId: DisplaySetId; options?: unknown }>
  ): Promise<void>;
  /**
   * Returns the display sets currently mounted on the viewport, in mount order
   * (the source binding first, then overlays). Mirrors the legacy
   * `Viewport.getDisplaySets()` shape so code can read mounted display sets
   * uniformly across the viewport families.
   */
  getDisplaySets(options?: {
    includeSegmentations?: boolean;
  }): Array<{ displaySetId: DisplaySetId; options?: unknown }>;
  removeDisplaySet(displaySetId: DisplaySetId): void;

  setViewState(viewState: Partial<TViewState>): void;
  getViewState(): TViewState;
  getResolvedView():
    | ResolvedViewportView<unknown, ICamera<unknown>>
    | undefined;
  updateViewState(
    updater:
      | Partial<TViewState>
      | ((viewState: TViewState) => Partial<TViewState> | void)
  ): void;
  resetViewState(options?: unknown): boolean;
  setDisplaySetAppearance(props: Partial<TAppearance>): void;
  setDisplaySetAppearance(
    displaySetId: DisplaySetId,
    props: Partial<TAppearance>
  ): void;
  getDisplaySetAppearance(displaySetId?: DisplaySetId): TAppearance | undefined;
  getEffectiveDisplaySetAppearance(
    displaySetId?: DisplaySetId
  ): TAppearance | undefined;
  resetDisplaySetAppearance(
    displaySetId?: DisplaySetId,
    keys?: ReadonlyArray<keyof TAppearance & string>
  ): void;
  setViewReference(viewReference: ViewReference): void;
  getViewReference(specifier?: ViewReferenceSpecifier): ViewReference;
  getViewReferenceId(specifier?: ViewReferenceSpecifier): string;
  isReferenceViewable(
    viewReference: ViewReference,
    options?: ReferenceCompatibleOptions
  ): boolean;
  getReferenceViewableCheck(): ReferenceViewableCheck;

  render(): void;
  setRendered(): void;
}

export interface ICanvasWorldViewport {
  canvasToWorld(canvasPos: Point2): Point3;
  worldToCanvas(worldPos: Point3): Point2;
}

export interface IZoomViewport {
  getZoom(): number;
  setZoom(zoom: number, canvasPoint?: Point2): void;
}

export interface IPanViewport {
  getPan(): Point2;
  setPan(pan: Point2): void;
}

export interface IFrameOfReferenceViewport {
  getFrameOfReferenceUID(): string;
}

export function viewportHasCanvasWorldTransform(
  viewport: unknown
): viewport is ICanvasWorldViewport {
  return Boolean(
    viewport &&
      typeof (viewport as ICanvasWorldViewport).canvasToWorld === 'function' &&
      typeof (viewport as ICanvasWorldViewport).worldToCanvas === 'function'
  );
}

export function viewportHasZoom(viewport: unknown): viewport is IZoomViewport {
  return Boolean(
    viewport &&
      typeof (viewport as IZoomViewport).getZoom === 'function' &&
      typeof (viewport as IZoomViewport).setZoom === 'function'
  );
}

export function viewportHasPan(viewport: unknown): viewport is IPanViewport {
  return Boolean(
    viewport &&
      typeof (viewport as IPanViewport).getPan === 'function' &&
      typeof (viewport as IPanViewport).setPan === 'function'
  );
}

export function viewportHasFrameOfReferenceUID(
  viewport: unknown
): viewport is IFrameOfReferenceViewport {
  return Boolean(
    viewport &&
      typeof (viewport as IFrameOfReferenceViewport).getFrameOfReferenceUID ===
        'function'
  );
}
