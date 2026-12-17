import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type {
  BlendModes,
  InterpolationType,
  OrientationAxis,
  RenderBackendValue,
  VOILUTFunctionType,
} from '../../../enums';
import type {
  ActorEntry,
  ActorRenderMode,
  ColormapPublic,
  IImage,
  IImageVolume,
  OrientationVectors,
  Point2,
  Point3,
  VOIRange,
} from '../../../types';
import type { ViewportInput } from '../../../types/IViewport';
import type ViewportInputOptions from '../../../types/ViewportInputOptions';
import type {
  ViewPresentation,
  ViewPresentationSelector,
} from '../../../types';
import type {
  BaseViewportRenderContext,
  BasePresentationProps,
  BindingRole,
  DataProvider,
  LoadedData,
  RenderPathResolver,
  ViewportDataReference,
} from '../ViewportArchitectureTypes';
import type ICamera from '../../../types/ICamera';
import type { CameraScaleMode, ViewAnchor } from '../ViewportCameraTypes';
import type DisplayArea from '../../../types/displayArea';
import type { PlanarScaleInput } from './planarCameraScale';

export type PlanarRenderMode =
  | ActorRenderMode.CPU_IMAGE
  | 'webgl2d'
  | ActorRenderMode.VTK_IMAGE
  | ActorRenderMode.VTK_VOLUME_SLICE;
/**
 * A render mode a planar viewport can mount: the built-in modes plus any mode
 * declared by an extension backend registered via `registerRenderBackend()`
 * (the trailing `string & {}` keeps the union open without erasing the
 * built-in literals from completion).
 * @internal
 */
export type PlanarEffectiveRenderMode =
  | ActorRenderMode.CPU_IMAGE
  | 'webgl2d'
  | ActorRenderMode.VTK_IMAGE
  | ActorRenderMode.VTK_VOLUME_SLICE
  | ActorRenderMode.CPU_VOLUME
  | (string & {});
export type PlanarOrientation =
  | OrientationAxis.ACQUISITION
  | OrientationAxis.AXIAL
  | OrientationAxis.CORONAL
  | OrientationAxis.SAGITTAL
  | OrientationVectors;

/** @internal */
export interface PlanarRegisteredDataSet {
  imageIds: string[];
  initialImageIdIndex?: number;
  volumeId?: string;
  image?: IImage;
  imageData?: vtkImageData;
  useWorldCoordinateImageData?: boolean;
  reference?: ViewportDataReference;
  /** The display set flag: false keeps an oblique data set on its acquired frames. */
  isReconstructable?: boolean;
}

export interface PlanarSetDataOptions {
  orientation?: PlanarOrientation;
  /**
   * Per-display-set render backend override, taking precedence over the
   * global `rendering.planar.renderBackend` configuration. 'cpu' pins this
   * display set to CPU rendering (e.g. to bound GPU memory for a thumbnail
   * viewport mounted next to GPU viewports); 'gpu' pins it to the GPU;
   * 'auto' resolves from capability detection even when the global backend
   * is pinned. Pinned display sets keep their backend across global
   * setRenderBackend() switches. When omitted, the global configuration
   * decides.
   */
  renderBackend?: RenderBackendValue;
  role?: BindingRole;
}

/** @internal */
export interface PlanarDataLoadOptions {
  acquisitionOrientation?: PlanarViewState['orientation'];
  orientation: PlanarOrientation;
  renderMode: PlanarEffectiveRenderMode;
  volumeId: string;
}

/** @internal */
export interface PlanarPayload {
  imageIds: string[];
  // Undefined means "no initial slice was requested" - the volume acquisition
  // view centers in that case (see createInitialVolumeSliceState). A concrete
  // number (including an explicit 0) is honored. Consumers that need a scalar
  // placeholder index default it locally with `?? 0`.
  initialImageIdIndex?: number;
  volumeId: string;
  renderMode: PlanarEffectiveRenderMode;
  acquisitionOrientation?: PlanarViewState['orientation'];
  imageVolume?: IImageVolume;
  image?: IImage;
  imageData?: vtkImageData;
  useWorldCoordinateImageData?: boolean;
  reference?: ViewportDataReference;
}

export interface PlanarPresentationProps extends BasePresentationProps {
  colormap?: ColormapPublic;
  voiRange?: VOIRange;
  voiLUTFunction?: VOILUTFunctionType;
  /**
   * The use of the VOI LUT Sequence (0028,3010) of the image. If this property
   * is undefined, the viewport uses the sequence when the image has one. If it
   * is false, the viewport ignores the sequence and uses the VOI LUT Function.
   */
  useVOILUTSequence?: boolean;
  invert?: boolean;
}

export type PlanarDisplayArea = Omit<DisplayArea, 'scale'> & {
  scale?: PlanarScaleInput;
  scaleMode?: CameraScaleMode;
};

export type PlanarViewportInputOptions = Omit<
  ViewportInputOptions,
  'displayArea' | 'renderMode'
> & {
  displayArea?: PlanarDisplayArea;
};

export interface PlanarViewPresentation
  extends Omit<ViewPresentation, 'displayArea'> {
  displayArea?: PlanarDisplayArea;
  scale?: Point2;
}

export interface PlanarViewPresentationSelector
  extends ViewPresentationSelector {
  scale?: boolean;
}

export type PlanarSliceState =
  | { kind: 'stackIndex'; imageIdIndex: number }
  | { kind: 'volumePoint'; sliceWorldPoint: Point3 };

export interface PlanarViewState {
  orientation?: PlanarOrientation;
  slice?: PlanarSliceState;
  anchorWorld?: Point3;
  anchorCanvas?: ViewAnchor;
  scale?: PlanarScaleInput;
  scaleMode?: CameraScaleMode;
  rotation?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
  displayArea?: PlanarDisplayArea;
}

export interface PlanarResolvedICamera extends ICamera<PlanarScaleInput> {
  presentationScale?: Point2;
  scaleMode?: CameraScaleMode;
}

export interface PlanarProperties {
  blendMode?: BlendModes;
  interpolationType?: InterpolationType;
  slabThickness?: number;
}

export type PlanarDataPresentation = PlanarPresentationProps & PlanarProperties;

/** @internal */
export interface PlanarRenderPathRuntime {
  renderMode: PlanarEffectiveRenderMode;
}

/** @internal */
export interface PlanarActiveViewRuntime {
  activeSourceICamera?: PlanarResolvedICamera;
}

/** @internal */
export interface PlanarDataProvider extends DataProvider {
  load(
    dataId: string,
    options?: PlanarDataLoadOptions
  ): Promise<LoadedData<PlanarPayload>>;
}

export interface PlanarViewportInput
  extends Omit<ViewportInput, 'defaultOptions'> {
  defaultOptions: PlanarViewportInputOptions;
  dataProvider?: DataProvider;
  renderPathResolver?: RenderPathResolver;
}

/** @internal */
export interface PlanarViewportRenderContext extends BaseViewportRenderContext {
  renderingEngineId: string;
  type: 'planar';
  viewport: {
    element: HTMLDivElement;
    getActiveDataId(): string | undefined;
    invalidateResolvedView(): void;
    getViewState(): PlanarViewState;
    isCurrentDataId(dataId: string): boolean;
    getOverlayActors(): ActorEntry[];
    /**
     * Whether the volume slice path of `dataId` may draw the acquired frames in
     * place of a reduced slice. The render path adds the check of the
     * acquisition plane.
     */
    canDrawAcquiredFrames?(dataId: string): boolean;
  };
  renderPath: PlanarRenderPathRuntime;
  view: PlanarActiveViewRuntime;
  display: {
    requestRender(): void;
    renderNow(): void;
    setNeedsRender(): void;
    markRendered(): void;
    activateRenderMode(renderMode: PlanarEffectiveRenderMode): void;
  };
  cpu: {
    canvas: HTMLCanvasElement;
    composition: {
      clearedRenderPassId: number;
      renderPassId: number;
    };
    context: CanvasRenderingContext2D;
  };
  vtk: {
    renderer: vtkRenderer;
    canvas: HTMLCanvasElement;
  };
}

type PlanarContextBase = Pick<
  PlanarViewportRenderContext,
  'viewportId' | 'renderingEngineId' | 'type'
>;

/** @internal */
export type PlanarCpuImageAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'cpu'
  >;

/** @internal */
export type PlanarCpuVolumeAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'cpu'
  >;

/** @internal */
export type PlanarVtkImageAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'vtk'
  >;

/** @internal */
export type PlanarVtkVolumeAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'vtk'
  >;
