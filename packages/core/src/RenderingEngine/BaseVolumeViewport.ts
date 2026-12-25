import type vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';

import { vec2, vec3 } from 'gl-matrix';
import type { mat4 } from 'gl-matrix';
import cache from '../cache/cache';
import { coreLog } from '../utilities/logger';
import {
  MPR_CAMERA_VALUES,
  RENDERING_DEFAULTS,
  VIEWPORT_PRESETS,
} from '../constants';
import type { BlendModes, InterpolationType } from '../enums';
import {
  Events,
  MetadataModules,
  OrientationAxis,
  ViewportStatus,
  VOILUTFunctionType,
} from '../enums';
import ViewportType from '../enums/ViewportType';
import eventTarget from '../eventTarget';
import { getShouldUseCPURendering } from '../init';
import type {
  IDynamicImageVolume,
  IImageVolume,
  ActorEntry,
  ColormapPublic,
  FlipDirection,
  IImageData,
  IVolumeInput,
  OrientationVectors,
  Point2,
  Point3,
  VOIRange,
  VOILUTState,
  EventTypes,
  VolumeViewportProperties,
  ViewReferenceSpecifier,
  ReferenceCompatibleOptions,
  ViewReference,
  IVolumeViewport,
  ICamera,
  ViewportPreset,
} from '../types';
import type { VoiModifiedEventDetail } from '../types/EventTypes';
import type { PlaneRestriction, ViewportInput } from '../types/IViewport';
import triggerEvent from '../utilities/triggerEvent';
import * as colormapUtils from '../utilities/colormap';
import invertRgbTransferFunction from '../utilities/invertRgbTransferFunction';
import createLinearRGBTransferFunction from '../utilities/createLinearRGBTransferFunction';
import { getValidVOILUTFunction } from '../utilities/voiLUTFunction';
import { isRenderableVOILUT } from '../utilities/createVOILUTSequenceTransferFunction';
import transformWorldToIndex from '../utilities/transformWorldToIndex';
import {
  findMatchingColormap,
  updateOpacity as colormapUpdateOpacity,
  updateThreshold as colormapUpdateThreshold,
  updateOpacityMapping as colormapUpdateOpacityMapping,
  getOpacityState,
} from '../utilities/colormap';
import getAcquisitionPlaneOrientation from '../utilities/getAcquisitionPlaneOrientation';
import {
  getTransferFunctionNodes,
  setTransferFunctionNodes,
} from '../utilities/transferFunctionUtils';
import type { TransferFunctionNodes } from '../types/ITransferFunctionNode';
import type vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';

import { createAndCacheVolume } from '../loaders/volumeLoader';
import resolveViewportVolumeId from './helpers/resolveViewportVolumeId';
import { getGenericViewportImageDisplaySet } from './GenericViewport/genericViewportDisplaySetAccess';
import createVolumeActor from './helpers/createVolumeActor';
import {
  applyDefaultVolumeVOI,
  createVolumeVOITransferFunction,
  getDefaultVolumeVOI,
  getDefaultVolumeVOISync,
  getVolumeVOIShape,
  isVolumeVOICurve,
  volumeVOIIsCurve,
} from './helpers/setDefaultVolumeVOI';
import type { VolumeVOIShape } from './helpers/setDefaultVolumeVOI';
import volumeNewImageEventDispatcher, {
  resetVolumeNewImageState,
} from './helpers/volumeNewImageEventDispatcher';
import Viewport from './Viewport';
import type { vtkSlabCamera as vtkSlabCameraType } from './vtkClasses/vtkSlabCamera';
import vtkSlabCamera from './vtkClasses/vtkSlabCamera';
import getVolumeViewportScrollInfo from '../utilities/getVolumeViewportScrollInfo';
import getViewSlabDepth from '../utilities/getViewSlabDepth';
import { actorIsA, isImageActor } from '../utilities/actorCheck';
import type { ImageActor } from '../types/IActor';
import snapFocalPointToSlice from '../utilities/snapFocalPointToSlice';
import getVoiFromSigmoidRGBTransferFunction from '../utilities/getVoiFromSigmoidRGBTransferFunction';
import isEqual, { isEqualAbs, isEqualNegative } from '../utilities/isEqual';
import applyPreset from '../utilities/applyPreset';
import uuidv4 from '../utilities/uuidv4';
import * as metaData from '../metaData';
import { getCameraVectors } from './helpers/getCameraVectors';
import { isContextPoolRenderingEngine } from './helpers/isContextPoolRenderingEngine';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import mprCameraValues from '../constants/mprCameraValues';
import { isInvalidNumber } from './helpers/isInvalidNumber';
import getVolumeViewReferenceId from '../utilities/getVolumeViewReferenceId';
import {
  createSharpeningRenderPass,
  createSmoothingRenderPass,
} from './renderPasses';
import type { FidelityLine } from './helpers/fidelityIndicator/fidelityIndicatorState';
import {
  type CachedRecord,
  fidelityLinesFromVolumeActors,
} from './helpers/fidelityIndicator/collectFidelityLines';
/**
 * Abstract base class for volume viewports. VolumeViewports are used to render
 * 3D volumes from which various orientations can be viewed. Since VolumeViewports
 * use SharedVolumeMappers behind the scene, memory footprint of visualizations
 * of the same volume in different orientations is very small.
 *
 * For setting volumes on viewports you need to use addVolumesToViewports
 * which will add volumes to the specified viewports.
 */
const log = coreLog.getLogger('RenderingEngine', 'BaseVolumeViewport');

abstract class BaseVolumeViewport extends Viewport {
  useCPURendering = false;
  private _FrameOfReferenceUID: string;
  private sharpening: number = 0;
  private smoothing: number = 0;

  /**
   * @deprecated The viewport no longer reads this value. A reset uses the
   * nodes of each volume (initialVolumeTransferFunctionNodes).
   */
  protected initialTransferFunctionNodes: TransferFunctionNodes;
  /** The number of VOI changes of each volume, for a late reset. */
  private voiChangeCounts = new Map<string, number>();
  /** The transfer function nodes of each volume at its load, for a reset. */
  private initialVolumeTransferFunctionNodes = new Map<
    string,
    TransferFunctionNodes
  >();
  // Viewport Properties
  private globalDefaultProperties: VolumeViewportProperties;
  private perVolumeIdDefaultProperties = new Map<
    string,
    VolumeViewportProperties
  >();
  // Camera properties
  protected initialViewUp: Point3;
  protected viewportProperties: VolumeViewportProperties = {};
  private volumeIds = new Set<string>();
  /**
   * The VOI LUT Function and the VOI LUT Sequence that the file of each volume
   * specifies, by volumeId, together with the load state of the volume that the
   * shape was read under. The shape is kept because a window level drag asks
   * for it on every mouse move, and the load state lets one more read happen
   * after the load completes. Refer to _getVolumeVOIShape.
   */
  private volumeVOIShapes = new Map<
    string,
    { shape: VolumeVOIShape; loaded: boolean }
  >();
  /**
   * The curve on the transfer function of each volume at the moment: the VOI
   * LUT Sequence, a sigmoid, or false for none. A curve cannot become a window
   * by a change of the range, because vtk.js rescales the nodes that it holds.
   * Thus the transition needs a new transfer function.
   */
  private volumeVOICurveApplied = new Map<
    string,
    'sequence' | 'sigmoid' | false
  >();
  /**
   * True when an application asked for a VOI LUT Function that is different
   * from the function of the volume. Only one of the function and the VOI LUT
   * Sequence can control the display.
   */
  private voiLUTFunctionSetByUser = false;
  /** The `useVOILUTSequence` property, when an application set it. */
  private useVOILUTSequence: boolean;
  /** Quality-record cache for fidelity lines; cleared on volume data events. */
  private _fidelityRecords = new Map<string, CachedRecord>();
  private _fidelityRecordListenersAttached = false;
  /** Set on ELEMENT_DISABLED of this element; the listeners never return. */
  private _fidelityRecordsDisposed = false;
  /** The pending animation frame of a coalesced fidelity notification. */
  private _fidelityNotifyFrame = 0;

  public canReportFidelity(): boolean {
    return true;
  }

  protected collectFidelityLines(): FidelityLine[] {
    this.ensureFidelityRecordInvalidation();
    return fidelityLinesFromVolumeActors(this, this._fidelityRecords);
  }

  /**
   * Adds the global listeners that clear the record cache on volume data
   * events and fire `VIEWPORT_FIDELITY_CHANGED` when the state changed. The
   * listeners are removed on ELEMENT_DISABLED of this element, so
   * a disabled viewport does not stay in memory. `_reset` fires that event
   * without `isDisabled`, so a disposed flag stops a later attach.
   *
   * A streaming load fires `IMAGE_VOLUME_MODIFIED` once for each image, and
   * each state computation reads the quality record of the volume. The
   * notification of that event therefore runs at most once for each animation
   * frame, after the last event of the frame, so no update is lost.
   * `IMAGE_VOLUME_LOADING_COMPLETED` notifies at once, and a render notifies
   * through the rendering engine, so a user interaction is not delayed.
   */
  private ensureFidelityRecordInvalidation(): void {
    if (
      this._fidelityRecordListenersAttached ||
      this._fidelityRecordsDisposed ||
      this.isDisabled
    ) {
      return;
    }
    this._fidelityRecordListenersAttached = true;

    const cancelFrame = () => {
      cancelAnimationFrame(this._fidelityNotifyFrame);
      this._fidelityNotifyFrame = 0;
    };

    const invalidate = (evt: Event) => {
      const { volumeId } = (evt as CustomEvent<{ volumeId?: string }>).detail;
      if (volumeId) {
        this._fidelityRecords.delete(volumeId);
      } else {
        this._fidelityRecords.clear();
      }
      // A volume event can change the state with no render after it.
      if (evt.type !== Events.IMAGE_VOLUME_MODIFIED) {
        cancelFrame();
        this.notifyFidelityStateChanged();
      } else if (!this._fidelityNotifyFrame) {
        this._fidelityNotifyFrame = requestAnimationFrame(() => {
          this._fidelityNotifyFrame = 0;
          if (!this._fidelityRecordsDisposed && !this.isDisabled) {
            this.notifyFidelityStateChanged();
          }
        });
      }
    };

    const cleanUp = (evt: Event) => {
      // Match the element: a viewport of another engine can share the id.
      if (
        (evt as EventTypes.ElementDisabledEvent).detail?.element !==
        this.element
      ) {
        return;
      }

      eventTarget.removeEventListener(Events.IMAGE_VOLUME_MODIFIED, invalidate);
      eventTarget.removeEventListener(
        Events.IMAGE_VOLUME_LOADING_COMPLETED,
        invalidate
      );
      eventTarget.removeEventListener(Events.ELEMENT_DISABLED, cleanUp);
      cancelFrame();
      this._fidelityRecords.clear();
      this._fidelityRecordsDisposed = true;
    };

    eventTarget.addEventListener(Events.IMAGE_VOLUME_MODIFIED, invalidate);
    eventTarget.addEventListener(
      Events.IMAGE_VOLUME_LOADING_COMPLETED,
      invalidate
    );
    eventTarget.addEventListener(Events.ELEMENT_DISABLED, cleanUp);
  }

  constructor(props: ViewportInput) {
    super(props);

    this.useCPURendering = getShouldUseCPURendering();

    if (this.useCPURendering) {
      throw new Error(
        'VolumeViewports cannot be used whilst CPU Fallback Rendering is enabled.'
      );
    }

    this._configureRenderingPipeline();

    const renderer = this.getRenderer();

    const camera = vtkSlabCamera.newInstance();
    renderer.setActiveCamera(camera as unknown as vtkCamera);

    switch (this.type) {
      case ViewportType.ORTHOGRAPHIC:
        camera.setParallelProjection(true);
        break;
      case ViewportType.VOLUME_3D:
        camera.setParallelProjection(true);
        break;
      case ViewportType.PERSPECTIVE:
        camera.setParallelProjection(false);
        break;
      default:
        throw new Error(`Unrecognized viewport type: ${this.type}`);
    }

    this.initializeVolumeNewImageEventDispatcher();
    this.initializeVolumeModifiedRenderDispatcher();
  }

  static get useCustomRenderingPipeline(): boolean {
    return false;
  }

  override isOrientationChangeable(): boolean {
    return true;
  }

  public getSliceViewInfo(): {
    width: number;
    height: number;
    sliceIndex: number;
    slicePlane: number;
    sliceToIndexMatrix: mat4;
    indexToSliceMatrix: mat4;
  } {
    throw new Error('Method not implemented.');
  }

  protected applyViewOrientation(
    orientation: OrientationAxis | OrientationVectors,
    resetCamera = true,
    suppressEvents = false
  ) {
    const { viewPlaneNormal, viewUp } =
      this._getOrientationVectors(orientation) || {};
    if (!viewPlaneNormal || !viewUp) {
      return;
    }
    const camera = this.getVtkActiveCamera();
    camera.setDirectionOfProjection(
      -viewPlaneNormal[0],
      -viewPlaneNormal[1],
      -viewPlaneNormal[2]
    );
    camera.setViewUpFrom(viewUp);
    this.initialViewUp = viewUp;

    if (resetCamera) {
      const t = this as unknown as IVolumeViewport;
      t.resetCamera({
        resetOrientation: false,
        resetRotation: false,
        suppressEvents,
      });
    }
  }

  private initializeVolumeNewImageEventDispatcher(): void {
    const volumeNewImageHandlerBound = volumeNewImageHandler.bind(this);
    const volumeNewImageCleanUpBound = volumeNewImageCleanUp.bind(this);

    function volumeNewImageHandler(event: Event) {
      const cameraEvent = event as EventTypes.CameraModifiedEvent;
      const { viewportId } = cameraEvent.detail;

      if (viewportId !== this.id || this.isDisabled) {
        return;
      }

      const viewportImageData = this.getImageData();

      if (!viewportImageData) {
        return;
      }

      volumeNewImageEventDispatcher(cameraEvent);
    }

    function volumeNewImageCleanUp(evt) {
      const { viewportId } = evt.detail;

      if (viewportId !== this.id) {
        return;
      }

      this.element.removeEventListener(
        Events.CAMERA_MODIFIED,
        volumeNewImageHandlerBound
      );

      eventTarget.removeEventListener(
        Events.ELEMENT_DISABLED,
        volumeNewImageCleanUpBound
      );

      resetVolumeNewImageState(viewportId);
    }

    this.element.removeEventListener(
      Events.CAMERA_MODIFIED,
      volumeNewImageHandlerBound
    );
    this.element.addEventListener(
      Events.CAMERA_MODIFIED,
      volumeNewImageHandlerBound
    );

    eventTarget.addEventListener(
      Events.ELEMENT_DISABLED,
      volumeNewImageCleanUpBound
    );
  }

  /**
   * Requests a render when a streaming volume that this viewport holds
   * receives new frames. Legacy VolumeViewports otherwise never hear
   * IMAGE_VOLUME_MODIFIED (GenericViewport paths do), so dirties piled up and
   * rare paints uploaded hundreds of texture slices at once.
   *
   * While the volume loads, the loader renders every 2% of its frames
   * (`autoRenderOnLoad`), and this dispatcher stays out of the way. It renders
   * for a change after the load, such as a labelmap edit.
   */
  private initializeVolumeModifiedRenderDispatcher(): void {
    const handleVolumeModified = (evt: Event) => {
      const detail = (evt as CustomEvent<{ volumeId?: string }>).detail;
      const volumeId = detail?.volumeId;

      if (!volumeId || !this.volumeIds.has(volumeId) || this.isDisabled) {
        return;
      }

      // A volume that is still loading renders through the throttle of its
      // loader, so a 3D viewport does not ray cast on every frame.
      if (cache.getVolume(volumeId)?.loadStatus?.loading) {
        return;
      }

      this.renderVolumeModified(volumeId);
    };

    eventTarget.addEventListener(
      Events.IMAGE_VOLUME_MODIFIED,
      handleVolumeModified
    );

    const cleanUp = (evt: Event) => {
      // Match the element: a viewport of another engine can share the id.
      if (
        (evt as EventTypes.ElementDisabledEvent).detail?.element !==
        this.element
      ) {
        return;
      }

      eventTarget.removeEventListener(
        Events.IMAGE_VOLUME_MODIFIED,
        handleVolumeModified
      );
      eventTarget.removeEventListener(Events.ELEMENT_DISABLED, cleanUp);
    };

    eventTarget.addEventListener(Events.ELEMENT_DISABLED, cleanUp);
  }

  private renderVolumeModified(volumeId: string): void {
    if (this.isDisabled) {
      return;
    }

    const actors = this.getActors();

    for (const entry of actors) {
      const referencedId = entry.referencedId ?? entry.uid;

      if (referencedId !== volumeId && entry.uid !== volumeId) {
        continue;
      }

      const mapper = entry.actor?.getMapper?.();

      mapper?.modified?.();
    }

    this.render();
  }

  /**
   * Sets the properties for the volume viewport on the volume
   * Sets the VOILUTFunction property for the volume viewport on the volume
   *
   * @param VOILUTFunction - Sets the voi mode (LINEAR or SAMPLED_SIGMOID)
   * @param volumeId - The volume id to set the properties for (if `undefined`, the first volume)
   * @param suppressEvents - If `true`, the viewport will not emit events
   * @param voiRange - The window to keep, read before a change of
   *   `useVOILUTSequence`. Default: the current window of the viewport.
   */
  private setVOILUTFunction(
    voiLUTFunction: VOILUTFunctionType,
    volumeId?: string,
    suppressEvents?: boolean,
    voiRange = this.getProperties(volumeId)?.voiRange
  ): void {
    // Normalize rather than test for a member of the enum: the value reaches us
    // as a padded, lower case or single element array attribute from the
    // providers as well as from an application, and an unknown value must
    // become LINEAR rather than break the render.
    const newVOILUTFunction = getValidVOILUTFunction(voiLUTFunction);

    // Only a function that is different from the function of the volume stops
    // the use of the VOI LUT Sequence. An absent (0028,1056) becomes LINEAR,
    // and getProperties gives that value to the application. Thus an
    // application that keeps the properties and sets them again must not stop
    // the sequence with a LINEAR value that no person selected. This is the
    // same rule as StackViewport and applyPlanarImagePresentation use.
    this.voiLUTFunctionSetByUser =
      newVOILUTFunction !==
      getValidVOILUTFunction(this._getVolumeVOIShape(volumeId).voiLUTFunction);

    // The property has to hold the new function before the transfer function is
    // made from it. The old order built the transfer function from the previous
    // function, so a request for SIGMOID had no effect until the next change of
    // the VOI.
    this.viewportProperties.VOILUTFunction = newVOILUTFunction;
    this.setVOI(voiRange, volumeId, suppressEvents);
  }

  /**
   * The VOI LUT Function and the VOI LUT Sequence of the file of a volume.
   */
  private _getVolumeVOIShape(volumeId?: string): VolumeVOIShape {
    const volumeIdToUse =
      volumeId ?? this._getApplicableVolumeActor(volumeId)?.volumeId;

    if (!volumeIdToUse) {
      return {};
    }

    const volume = cache.getVolume(volumeIdToUse);
    // The wadouri provider reads the VOI from the file of the instance, and
    // that file arrives after the volume. Thus a shape that was read while the
    // volume still loaded can be empty, and an empty shape is not yet the
    // answer. Read the shape one more time when the load completes, and keep
    // that second answer. Without this the volume lost the VOI LUT Sequence of
    // the file for the life of the viewport.
    const loaded = !!volume?.loadStatus?.loaded;
    const cached = this.volumeVOIShapes.get(volumeIdToUse);

    if (cached && (cached.loaded || !loaded)) {
      return cached.shape;
    }

    const shape = getVolumeVOIShape(volume);

    this.volumeVOIShapes.set(volumeIdToUse, { shape, loaded });

    return shape;
  }

  /**
   * The VOI LUT Sequence (0028,3010) of a volume, when it should control the
   * display instead of an analytic VOI LUT Function. Refer to
   * resolveVOILUTSequenceToApply for the rule. A colormap also stops it, which
   * setVOI does for the sigmoid also.
   */
  private _getVOILUTSequenceToApply(volumeId?: string) {
    if (this.useVOILUTSequence === false) {
      return undefined;
    }

    if (this.useVOILUTSequence !== true && this.voiLUTFunctionSetByUser) {
      return undefined;
    }

    const { voiLUT } = this._getVolumeVOIShape(volumeId);

    return isRenderableVOILUT(voiLUT) ? voiLUT : undefined;
  }

  /**
   * The VOI LUT Function in effect: the one that an application set, or the one
   * that the file of the volume carries.
   */
  private _getVOILUTFunctionToApply(volumeId?: string): VOILUTFunctionType {
    return getValidVOILUTFunction(
      this.viewportProperties.VOILUTFunction ??
        this._getVolumeVOIShape(volumeId).voiLUTFunction
    );
  }

  /**
   * Sets the colormap for the volume with the given ID and optionally suppresses events.
   *
   * @param colormap - The colormap to apply (e.g., "hsv").
   * @param volumeId - The ID of the volume to set the colormap for.
   * @param suppressEvents - If `true`, events will not be emitted during the colormap a
   *
   * @returns void
   */
  private setColormap(
    colormap: ColormapPublic,
    volumeId: string,
    suppressEvents?: boolean
  ) {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);
    if (!applicableVolumeActorInfo) {
      return;
    }

    const { volumeActor } = applicableVolumeActorInfo;

    const cfun = vtkColorTransferFunction.newInstance();
    const colormapObj = colormapUtils.resolveColormap(colormap.name);

    if (!colormapObj) {
      throw new Error(`Colormap ${colormap} not found`);
    }

    const range = volumeActor
      .getProperty()
      .getRGBTransferFunction(0)
      .getRange();

    cfun.applyColorMap(colormapObj);
    cfun.setMappingRange(range[0], range[1]);
    volumeActor.getProperty().setRGBTransferFunction(0, cfun);
    // The colormap replaces the transfer function. Thus a curve of a VOI LUT
    // Sequence or of a sigmoid is no longer on the actor, and a later change of
    // the VOI keeps the colors of the colormap.
    this.volumeVOICurveApplied.set(applicableVolumeActorInfo.volumeId, false);

    // This configures the viewport to use the most recently applied colormap.
    // However, this approach is not optimal when dealing with two volumes, as it prevents retrieval of the
    // colormap for Volume A if Volume B's colormap was the last one applied.
    this.viewportProperties.colormap = colormap;

    // Seed the opacity spec from the incoming colormap (if it carries opacity/mapping) BEFORE the
    // events below fire. setColormap emits VOI_MODIFIED/COLORMAP_MODIFIED ahead of setProperties'
    // separate setOpacity call, so without this getColormap would report a flattened fallback and
    // any synchronizer listening to those events would propagate a flattened opacity to the other
    // viewports — re-introducing the TMTV fusion red background.
    this._applyColormapOpacity(colormap, volumeActor);

    if (!suppressEvents) {
      const completeColormap = this.getColormap(volumeId);

      const eventDetail = {
        viewportId: this.id,
        colormap: completeColormap,
        volumeId,
        ...this.getVOILUTState(volumeId),
      };
      triggerEvent(this.element, Events.VOI_MODIFIED, eventDetail);
      triggerEvent(this.element, Events.COLORMAP_MODIFIED, eventDetail);
    }
  }

  /**
   * Applies the opacity carried by a public colormap to the volume actor. Opacity has two
   * orthogonal parts that must not overwrite each other:
   *  - a scalar "overall" level (e.g. the fusion/master slider), and
   *  - a per-value mapping (e.g. a hanging-protocol opacity array).
   * For backward compatibility an array passed in `opacity` is treated as the mapping. The
   * rendered function is overall * mapping(v), derived from a per-actor spec so a later slider or
   * threshold change re-derives instead of flattening (see utilities/colormap). If the colormap
   * carries neither, the existing spec is left untouched (e.g. a pure LUT-name change).
   */
  private _applyColormapOpacity(colormap: ColormapPublic, volumeActor): void {
    const mapping = Array.isArray(colormap.opacityMapping)
      ? colormap.opacityMapping
      : Array.isArray(colormap.opacity)
        ? colormap.opacity
        : undefined;
    const overall =
      typeof colormap.opacity === 'number' ? colormap.opacity : undefined;

    if (mapping !== undefined) {
      colormapUpdateOpacityMapping(volumeActor, mapping, overall);
    } else if (overall !== undefined) {
      colormapUpdateOpacity(volumeActor, overall);
    }
  }

  /**
   * Sets the opacity for the volume with the given ID.
   *
   * @param colormap - An object containing opacity that can be a number or an array of OpacityMapping
   * @param volumeId - The ID of the volume to set the opacity for.
   *
   * @returns void
   */
  private setOpacity(colormap: ColormapPublic, volumeId: string) {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);
    if (!applicableVolumeActorInfo) {
      return;
    }
    const { volumeActor } = applicableVolumeActorInfo;

    this._applyColormapOpacity(colormap, volumeActor);

    if (!this.viewportProperties.colormap) {
      this.viewportProperties.colormap = {};
    }

    // Mirror the resolved state (scalar opacity + per-value mapping) into the stored colormap.
    const { opacity, opacityMapping } = getOpacityState(volumeActor);
    this.viewportProperties.colormap.opacity = opacity;
    this.viewportProperties.colormap.opacityMapping = opacityMapping;

    const matchedColormap = this.getColormap(volumeId);
    const eventDetail = {
      viewportId: this.id,
      colormap: matchedColormap,
      volumeId,
    };
    triggerEvent(this.element, Events.COLORMAP_MODIFIED, eventDetail);
  }

  /**
   * Sets the inversion for the volume transfer function
   *
   * @param inverted - Should the transfer function be inverted?
   * @param volumeId - volumeId
   * @param suppressEvents - If `true`, events will not be published
   *
   * @returns void
   */
  private setInvert(
    inverted: boolean,
    volumeId?: string,
    suppressEvents?: boolean
  ) {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      return;
    }

    const volumeIdToUse = applicableVolumeActorInfo.volumeId;

    const cfun = this._getOrCreateColorTransferFunction(volumeIdToUse);
    invertRgbTransferFunction(cfun);

    this.viewportProperties.invert = inverted;

    if (!suppressEvents) {
      const eventDetail: VoiModifiedEventDetail = {
        ...this.getVOIModifiedEventDetail(volumeIdToUse),
        invertStateChanged: true,
      };

      triggerEvent(this.element, Events.VOI_MODIFIED, eventDetail);
    }
  }

  protected getVOIModifiedEventDetail(
    volumeId: string
  ): VoiModifiedEventDetail {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      throw new Error(`No actor found for the given volumeId: ${volumeId}`);
    }

    const matchedColormap = this.getColormap(volumeId);
    // The mapping range of the transfer function is only the VOI for a linear
    // function. A sampled sigmoid bakes its curve into the nodes, so its
    // mapping range is the whole node domain (~3.3x the window width, and
    // off-center) - getProperties decodes the real window back out of it.
    const { invert, voiRange } = this.getProperties(volumeId);

    return {
      viewportId: this.id,
      range: {
        lower: voiRange.lower,
        upper: voiRange.upper,
      },
      volumeId: applicableVolumeActorInfo.volumeId,
      ...this.getVOILUTState(volumeId),
      colormap: matchedColormap,
      invert,
    };
  }

  /**
   * The VOI LUT state of a volume: the VOI LUT Function in effect, and whether
   * the VOI LUT Sequence of the volume draws the display. The values are the
   * values that the VOI_MODIFIED event carries, so an application can read the
   * state when a viewport mounts, before any event fires. When the sequence
   * draws the display, the window width and center do not describe it.
   *
   * `voiLUTSequenceApplied` tells what the volume shows, not what the file asks
   * for: a colormap or a preset replaces the sequence, so the value is then
   * `false`.
   *
   * `voiLUTSequenceApplied` is per volume, but the VOI LUT Function is one value
   * for the whole viewport. Thus after addVolumes, a function that the
   * application set before applies to the new volume at its next VOI change.
   *
   * The state is valid when setVolumes or addVolumes fires the load
   * VOI_MODIFIED event, and after. A volume input `callback` that replaces the
   * transfer function of the actor also removes the sequence, and the state
   * shows that. A callback that changes the nodes of the transfer function in
   * place is not part of the state.
   *
   * @param volumeId - The volume to read. Default: the volume of the first actor.
   * @returns The state, or undefined when the viewport has no actor for the volume.
   */
  public getVOILUTState(volumeId?: string): VOILUTState | undefined {
    const actorVolumeId = this._getApplicableVolumeActor(volumeId)?.volumeId;

    if (!actorVolumeId) {
      return undefined;
    }

    return {
      VOILUTFunction: this._getVOILUTFunctionToApply(actorVolumeId),
      // Per volume record: the viewport-wide flags can change for another volume.
      voiLUTSequenceApplied:
        this.volumeVOICurveApplied.get(actorVolumeId) === 'sequence',
    };
  }

  private _getOrCreateColorTransferFunction(
    volumeId?: string
  ): vtkColorTransferFunction {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      return null;
    }

    const { volumeActor } = applicableVolumeActorInfo;

    const rgbTransferFunction = volumeActor
      .getProperty()
      .getRGBTransferFunction(0);

    if (rgbTransferFunction) {
      return rgbTransferFunction;
    }

    const newRGBTransferFunction = vtkColorTransferFunction.newInstance();
    volumeActor.getProperty().setRGBTransferFunction(0, newRGBTransferFunction);

    return newRGBTransferFunction;
  }

  protected setInterpolationType(
    interpolationType: InterpolationType,
    volumeId?: string
  ) {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      return;
    }

    const { volumeActor } = applicableVolumeActorInfo;
    const volumeProperty = volumeActor.getProperty();

    // @ts-ignore
    volumeProperty.setInterpolationType(interpolationType);
    this.viewportProperties.interpolationType = interpolationType;
  }

  /**
   * Sets the properties for the volume viewport on the volume
   * (if fusion, it sets it for the first volume in the fusion)
   *
   * @param voiRange - Sets the lower and upper voi
   * @param volumeId - The volume id to set the properties for (if undefined, the first volume)
   * @param suppressEvents - If true, the viewport will not emit events
   */
  private setVOI(
    voiRange: VOIRange,
    volumeId?: string,
    suppressEvents = false
  ): void {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      return;
    }

    const { volumeActor } = applicableVolumeActorInfo;
    const volumeIdToUse = applicableVolumeActorInfo.volumeId;

    this._countVOIChange(volumeIdToUse);

    const voiRangeToUse = voiRange;
    // Todo: not sure why this is needed, in the new model this will not work for sure
    if (typeof voiRangeToUse === 'undefined') {
      throw new Error(
        'voiRangeToUse is undefined, need to implement this in the new volume model'
      );
    }

    if ([voiRangeToUse.lower, voiRangeToUse.upper].some(isInvalidNumber)) {
      log.warn(
        'VOI range contains invalid values, ignoring setVOI request',
        voiRangeToUse
      );
      return;
    }

    // scaling logic here
    // https://github.com/Kitware/vtk-js/blob/c6f2e12cddfe5c0386a73f0793eb6d9ab20d573e/Sources/Rendering/OpenGL/VolumeMapper/index.js#L957-L972
    // A VOI LUT Sequence of the file and the SIGMOID function are curves. Thus
    // they need their own transfer function. The curve of a sequence is
    // stretched over the range. Thus window level reshapes the curve and does
    // not replace it, as on the stack and the generic viewports.
    //
    // A colormap stops both curves. A colormap is a choice of a person, and it
    // fills the transfer function with its own colors. The generic viewports
    // use the same rule (refer to createPlanarRGBTransferFunction).
    let curve;
    const voiLUT = this._getVOILUTSequenceToApply(volumeIdToUse);

    if (!this.viewportProperties.colormap?.name) {
      curve = createVolumeVOITransferFunction({
        voiRange: voiRangeToUse,
        voiLUT,
        voiLUTFunction: this._getVOILUTFunctionToApply(volumeIdToUse),
      });
    }

    const { lower, upper } = voiRangeToUse;

    if (curve) {
      // A transfer function that is made anew carries no inversion, and
      // setInvert inverts only the one that is on the actor at the time. Thus
      // carry the inversion over here, or a window level drag on a curve loses
      // the inversion of a MONOCHROME1 volume and the inversion that a person
      // chose. StackViewport.setVOIGPU does the same on the stack path.
      if (this.viewportProperties.invert) {
        invertRgbTransferFunction(curve);
      }

      volumeActor.getProperty().setRGBTransferFunction(0, curve);
      // createVolumeVOITransferFunction prefers the sequence over a sigmoid.
      this.volumeVOICurveApplied.set(
        volumeIdToUse,
        voiLUT ? 'sequence' : 'sigmoid'
      );
    } else if (this.volumeVOICurveApplied.get(volumeIdToUse)) {
      // A curve holds hundreds of nodes, and setRange only rescales them. Thus
      // the shape of the curve stays after the reason for it goes away
      // (`useVOILUTSequence: false`, or a move back to LINEAR). Make the window
      // again from nothing.
      this.volumeVOICurveApplied.set(volumeIdToUse, false);
      volumeActor
        .getProperty()
        .setRGBTransferFunction(
          0,
          createLinearRGBTransferFunction(voiRangeToUse)
        );

      if (this.viewportProperties.invert) {
        invertRgbTransferFunction(
          volumeActor.getProperty().getRGBTransferFunction(0)
        );
      }
    } else {
      // Todo: refactor and make it work for PET series (inverted/colormap)
      // A range on the existing transfer function keeps the colormap and the
      // inversion that it carries.
      volumeActor
        .getProperty()
        .getRGBTransferFunction(0)
        .setRange(lower, upper);
    }

    if (!suppressEvents) {
      const eventDetail: VoiModifiedEventDetail = {
        ...this.getVOIModifiedEventDetail(volumeIdToUse),
      };

      triggerEvent(this.element, Events.VOI_MODIFIED, eventDetail);
    }

    this.viewportProperties.voiRange = voiRangeToUse;
  }

  protected setRotation = (rotation: number) => {
    const panFit = this.getPan(this.fitToCanvasCamera);
    const pan = this.getPan();
    const previousCamera = this.getCamera();
    const panSub = vec2.sub([0, 0], panFit, pan) as Point2;
    this.setPan(panSub, false);
    const { flipVertical } = this.getCamera();

    // Moving back to zero rotation, for new scrolled slice rotation is 0 after camera reset
    const initialViewUp = flipVertical
      ? vec3.negate([0, 0, 0], this.initialViewUp)
      : this.initialViewUp;

    this.setCameraNoEvent({
      viewUp: initialViewUp as Point3,
    });

    // rotating camera to the new value
    this.rotateCamera(rotation);
    const afterPan = this.getPan();
    const afterPanFit = this.getPan(this.fitToCanvasCamera);
    const newCenter = vec2.sub([0, 0], afterPan, afterPanFit);
    const newOffset = vec2.add([0, 0], panFit, newCenter) as Point2;
    this.setPan(newOffset, false);

    if (this._suppressCameraModifiedEvents) {
      return;
    }

    // New camera after rotation
    const camera = this.getCamera();

    const eventDetail: EventTypes.CameraModifiedEventDetail = {
      previousCamera,
      camera,
      element: this.element,
      viewportId: this.id,
      renderingEngineId: this.renderingEngineId,
    };

    triggerEvent(this.element, Events.CAMERA_MODIFIED, eventDetail);
  };

  private rotateCamera(rotation: number): void {
    const rotationToApply = rotation - this.getRotation();
    // rotating camera to the new value
    this.getVtkActiveCamera().roll(-rotationToApply);
  }

  /**
   * Update the default properties for the volume viewport on the volume
   * @param ViewportProperties - The properties to set
   * @param volumeId - The volume id to set the default properties for (if `undefined`, we set the global default viewport properties)
   */
  public setDefaultProperties(
    ViewportProperties: VolumeViewportProperties,
    volumeId?: string
  ): void {
    if (volumeId == null) {
      this.globalDefaultProperties = ViewportProperties;
    } else {
      this.perVolumeIdDefaultProperties.set(volumeId, ViewportProperties);
    }
  }

  /**
   * Remove the global default properties of the viewport or remove default properties for a volumeId if specified
   * @param volumeId If given, we remove the default properties only for this volumeId, if not
   * the global default properties will be removed
   */
  public clearDefaultProperties(volumeId?: string): void {
    if (volumeId == null) {
      this.globalDefaultProperties = {};
      this.resetProperties();
    } else {
      this.perVolumeIdDefaultProperties.delete(volumeId);
      this.resetToDefaultProperties(volumeId);
    }
  }

  /**
   * Gets a view target, allowing comparison between view positions as well
   * as restoring views later.
   */
  public getViewReference(
    viewRefSpecifier: ViewReferenceSpecifier = {}
  ): ViewReference {
    const target = super.getViewReference(viewRefSpecifier);
    const volumeId = this.getVolumeId(viewRefSpecifier);
    // Include the volumeId unless a frame-of-reference reference was
    // explicitly requested (forFrameOfReference === true), since such a
    // reference is not volume specific and must not carry a volumeId.  The
    // default and forFrameOfReference === false both bind to this volume.
    // Keep this in sync with planarViewReference (the generic viewports).
    if (viewRefSpecifier?.forFrameOfReference !== true) {
      target.volumeId = volumeId;
    }
    const dimensionGroupNumber = this._getDimensionGroupNumber(volumeId);
    if (dimensionGroupNumber) {
      target.dimensionGroupNumber = dimensionGroupNumber;
    }
    if (typeof viewRefSpecifier?.sliceIndex !== 'number') {
      return target;
    }
    const { viewPlaneNormal } = target;
    const delta = viewRefSpecifier?.sliceIndex - this.getSliceIndex();
    // Calculate a camera focal point and position
    const { sliceRangeInfo } = getVolumeViewportScrollInfo(
      this as unknown as IVolumeViewport,
      volumeId,
      true
    );

    const { sliceRange, spacingInNormalDirection, camera } = sliceRangeInfo;
    const { focalPoint, position } = camera;
    const { newFocalPoint } = snapFocalPointToSlice(
      focalPoint,
      position,
      sliceRange,
      viewPlaneNormal,
      spacingInNormalDirection,
      delta
    );
    target.cameraFocalPoint = newFocalPoint;

    return target;
  }

  /**
   * Find out if this viewport would show this view
   *
   * @param options - allows specifying whether the view COULD display this with
   *                  some modification - either navigation or displaying as volume.
   * @returns true if the target is compatible with this view
   */
  public isReferenceViewable(
    viewRef: ViewReference,
    options?: ReferenceCompatibleOptions
  ): boolean {
    if (!viewRef.FrameOfReferenceUID) {
      return false;
    }
    if (!super.isReferenceViewable(viewRef, options)) {
      return false;
    }
    const dimensionGroupNumber = this._getDimensionGroupNumber(
      this.getVolumeId({ volumeId: viewRef.volumeId })
    );
    if (
      !options?.withNavigation &&
      viewRef.dimensionGroupNumber &&
      dimensionGroupNumber &&
      viewRef.dimensionGroupNumber !== dimensionGroupNumber
    ) {
      return false;
    }
    if (options?.withNavigation) {
      const { referencedImageId } = viewRef;
      return !referencedImageId || this.hasImageURI(referencedImageId);
    }
    const currentSliceIndex = this.getSliceIndex();
    const { sliceIndex } = viewRef;
    if (Array.isArray(sliceIndex)) {
      return (
        sliceIndex[0] <= currentSliceIndex && currentSliceIndex <= sliceIndex[1]
      );
    }
    return sliceIndex === undefined || sliceIndex === currentSliceIndex;
  }

  /**
   * Scrolls the viewport in the given direction/amount
   */
  public scroll(delta = 1) {
    const volumeId = this.getVolumeId();
    const { sliceRangeInfo } = getVolumeViewportScrollInfo(
      this as unknown as IVolumeViewport,
      volumeId,
      true
    );

    if (!sliceRangeInfo) {
      return;
    }

    const { sliceRange, spacingInNormalDirection, camera } = sliceRangeInfo;
    const { focalPoint, viewPlaneNormal, position } = camera;

    const { newFocalPoint, newPosition } = snapFocalPointToSlice(
      focalPoint,
      position,
      sliceRange,
      viewPlaneNormal,
      spacingInNormalDirection,
      delta
    );

    this.setCamera({
      focalPoint: newFocalPoint,
      position: newPosition,
    });
    this.render();
  }

  abstract isInAcquisitionPlane(): boolean;

  /**
   * This will apply a camera orientation that is compatible with inPlaneVector1 and 2
   *
   * 1. If inPlaneVector1 and inPlaneVector2 are compatible with, no change.
   * 2. If dot products of the current view plane normal and inPlaneVector 1 and 2 are zero, no change
   *
   */
  public setBestOrentation(inPlaneVector1: Point3, inPlaneVector2: Point3) {
    if (!inPlaneVector1 && !inPlaneVector2) {
      // Any view is compatible with a point position
      return;
    }
    const { viewPlaneNormal } = this.getCamera();
    if (
      isCompatible(viewPlaneNormal, inPlaneVector2) &&
      isCompatible(viewPlaneNormal, inPlaneVector1)
    ) {
      // Orthogonal view to the current view, so no change.
      return;
    }

    const acquisition = this._getAcquisitionPlaneOrientation();
    if (
      isCompatible(acquisition.viewPlaneNormal, inPlaneVector2) &&
      isCompatible(acquisition.viewPlaneNormal, inPlaneVector1)
    ) {
      // Orthogonal view to the current view, so no change.
      this.setOrientation(acquisition);
      return;
    }
    for (const orientation of <{ viewPlaneNormal: Point3 }[]>(
      Object.values(mprCameraValues)
    )) {
      if (
        isCompatible(orientation.viewPlaneNormal, inPlaneVector2) &&
        isCompatible(orientation.viewPlaneNormal, inPlaneVector1)
      ) {
        // Orthogonal view to the current view, so no change.
        this.setOrientation(orientation);
        return;
      }
    }

    const planeNormal = <Point3>(
      vec3.cross(
        vec3.create(),
        inPlaneVector2 || acquisition.viewPlaneNormal,
        inPlaneVector1
      )
    );
    vec3.normalize(planeNormal, planeNormal);
    this.setOrientation({ viewPlaneNormal: planeNormal });
  }

  /**
   * Sets the view reference given a referenced plane and the current
   * view plane normal being applied.
   * This will use the existing normal if compatible, otherwise will calculate
   * a new view plane normal as the referenced plane normal, or else the
   * cross product of the existing view plane normal and the inPlaneVector1
   */
  public setViewPlane(planeRestriction: PlaneRestriction) {
    const { point, inPlaneVector1, inPlaneVector2, FrameOfReferenceUID } =
      planeRestriction;

    this.setBestOrentation(inPlaneVector1, inPlaneVector2);

    const { focalPoint, viewPlaneNormal } = this.getCamera();
    const deltaFocal = vec3.subtract(vec3.create(), point, focalPoint);
    const alongNormal = vec3.dot(deltaFocal, viewPlaneNormal);
    const deltaNormal = vec3.scaleAndAdd(
      vec3.create(),
      focalPoint,
      viewPlaneNormal,
      alongNormal
    ) as Point3;
    this.setViewReference({
      FrameOfReferenceUID,
      cameraFocalPoint: deltaNormal,
      viewPlaneNormal: viewPlaneNormal,
    });
  }

  /**
   * Navigates to the specified view reference.
   */
  public setViewReference(viewRef: ViewReference): void {
    if (!viewRef) {
      return;
    }
    const volumeId = this.getVolumeId();
    const {
      FrameOfReferenceUID: refFrameOfReference,
      cameraFocalPoint,
      referencedImageId,
      planeRestriction,
      viewPlaneNormal: refViewPlaneNormal,
      viewUp,
    } = viewRef;
    let { sliceIndex } = viewRef;

    // The time point belongs to the referenced volume, for example the PET of a fusion.
    const timePointVolumeId = this.getVolumeId({ volumeId: viewRef.volumeId });
    const timePointVolume =
      timePointVolumeId &&
      this._getDimensionGroupNumber(timePointVolumeId) &&
      (cache.getVolume(timePointVolumeId) as IDynamicImageVolume);
    if (
      timePointVolume &&
      viewRef.dimensionGroupNumber &&
      viewRef.dimensionGroupNumber <= timePointVolume.numDimensionGroups &&
      refFrameOfReference === this.getFrameOfReferenceUID()
    ) {
      timePointVolume.dimensionGroupNumber = viewRef.dimensionGroupNumber;
    }

    if (planeRestriction && !refViewPlaneNormal) {
      return this.setViewPlane(planeRestriction);
    }

    const { focalPoint, viewPlaneNormal, position } = this.getCamera();

    const isNegativeNormal = isEqualNegative(
      viewPlaneNormal,
      refViewPlaneNormal
    );
    const isSameNormal = isEqual(viewPlaneNormal, refViewPlaneNormal);

    // Handle slices
    if (
      typeof sliceIndex === 'number' &&
      volumeId !== undefined &&
      viewRef.volumeId === volumeId &&
      (isNegativeNormal || isSameNormal)
    ) {
      const { currentStepIndex, sliceRangeInfo, numScrollSteps } =
        getVolumeViewportScrollInfo(
          this as unknown as IVolumeViewport,
          volumeId,
          true
        );

      const { sliceRange, spacingInNormalDirection } = sliceRangeInfo;
      if (isNegativeNormal) {
        // Convert opposite orientation view refs to normal orientation
        sliceIndex = numScrollSteps - sliceIndex - 1;
      }
      const delta = sliceIndex - currentStepIndex;
      const { newFocalPoint, newPosition } = snapFocalPointToSlice(
        focalPoint,
        position,
        sliceRange,
        viewPlaneNormal,
        spacingInNormalDirection,
        delta
      );
      this.setCamera({ focalPoint: newFocalPoint, position: newPosition });
    } else if (refFrameOfReference === this.getFrameOfReferenceUID()) {
      // Handle same frame of reference navigation

      if (refViewPlaneNormal && !isNegativeNormal && !isSameNormal) {
        // Need to update the orientation vectors correctly for this case
        // this.setCameraNoEvent({ viewPlaneNormal: refViewPlaneNormal, viewUp });
        this.setOrientation(
          { viewPlaneNormal: refViewPlaneNormal, viewUp },
          true,
          true
        );
        this.setViewReference(viewRef);
        return;
      }
      if (referencedImageId && this.isInAcquisitionPlane()) {
        // we can't simply use the scroll function since the order of image
        // ids is not guaranteed to be the same as the order of the slices
        // so we just need to get the referencedImageId origin from the cache
        // and align it with the current focal point and then set cameraFocalPoint
        const imagePlaneModule = metaData.get(
          MetadataModules.IMAGE_PLANE,
          referencedImageId
        );

        const { imagePositionPatient } = imagePlaneModule;
        const { focalPoint } = this.getCamera();
        // move the imagePositionPatient in the direction of the viewPlaneNormal
        // to the focalPoint
        const diffVector = vec3.subtract(
          vec3.create(),
          focalPoint,
          imagePositionPatient
        );
        // projected distance
        const projectedDistance = vec3.dot(diffVector, viewPlaneNormal);
        const newImagePositionPatient = vec3.scaleAndAdd(
          vec3.create(),
          focalPoint,
          [-viewPlaneNormal[0], -viewPlaneNormal[1], -viewPlaneNormal[2]],
          projectedDistance
        );
        const focalShift = vec3.subtract(
          vec3.create(),
          newImagePositionPatient,
          focalPoint
        );
        const newPosition = vec3.add(vec3.create(), position, focalShift);
        // this.setViewReference({
        //   ...viewRef,
        //   cameraFocalPoint: newImagePositionPatient as Point3,
        // });
        this.setCamera({
          focalPoint: newImagePositionPatient as Point3,
          position: newPosition as Point3,
        });
        this.render();
        return;
      }
      if (cameraFocalPoint) {
        const focalDelta = vec3.subtract(
          [0, 0, 0],
          cameraFocalPoint,
          focalPoint
        );
        const useNormal = refViewPlaneNormal ?? viewPlaneNormal;
        const normalDot = vec3.dot(focalDelta, useNormal);
        if (!isEqual(normalDot, 0)) {
          // Gets the portion of the focal point in the normal direction
          vec3.scale(focalDelta, useNormal, normalDot);
        }
        const newFocal = vec3.add([0, 0, 0], focalPoint, focalDelta) as Point3;
        const newPosition = vec3.add([0, 0, 0], position, focalDelta) as Point3;
        this.setCamera({ focalPoint: newFocal, position: newPosition });
      }
    } else {
      throw new Error(
        `Incompatible view refs: ${refFrameOfReference}!==${this.getFrameOfReferenceUID()}`
      );
    }
  }

  /**
   * Sets the opacity threshold for a volume with the given ID.
   * Values below the threshold will be transparent.
   *
   * @param colormap - An object containing threshold property
   * @param volumeId - The ID of the volume to set the threshold for.
   *
   * @returns void
   */
  private setThreshold(colormap: ColormapPublic, volumeId: string) {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);
    if (!applicableVolumeActorInfo) {
      return;
    }
    const { volumeActor } = applicableVolumeActorInfo;

    // Use the new utility to update threshold while preserving opacity
    colormapUpdateThreshold(volumeActor, colormap.threshold);

    if (!this.viewportProperties.colormap) {
      this.viewportProperties.colormap = {};
    }

    this.viewportProperties.colormap.threshold = colormap.threshold;

    // Trigger COLORMAP_MODIFIED event with threshold information
    const matchedColormap = this.getColormap(volumeId);
    const eventDetail = {
      viewportId: this.id,
      colormap: matchedColormap,
      volumeId,
    };
    triggerEvent(this.element, Events.COLORMAP_MODIFIED, eventDetail);
  }

  /**
   * Sets the properties for the volume viewport on the volume
   * and if setProperties is called for the first time, the properties will also become the default one.
   * (if fusion, it sets it for the first volume in the fusion)
   *
   * @param VolumeViewportProperties - The properties to set
   * @param [VolumeViewportProperties.voiRange] - Sets the lower and upper voi
   * @param [VolumeViewportProperties.VOILUTFunction] - Sets the voi mode (LINEAR, or SAMPLED_SIGMOID)
   * @param [VolumeViewportProperties.invert] - Inverts the color transfer function
   * @param [VolumeViewportProperties.colormap] - Sets the colormap
   * @param [VolumeViewportProperties.preset] - Sets the colormap preset
   * @param volumeId - The volume id to set the properties for (if undefined, the first volume)
   * @param suppressEvents - If true, the viewport will not emit events
   */
  public setProperties(
    {
      voiRange,
      VOILUTFunction,
      useVOILUTSequence,
      invert,
      colormap,
      preset,
      interpolationType,
      slabThickness,
      sampleDistanceMultiplier,
      sharpening,
      smoothing,
    }: VolumeViewportProperties = {},
    volumeId?: string,
    suppressEvents = false
  ): void {
    const applicableVolumeId =
      this._getApplicableVolumeActor(volumeId)?.volumeId;
    const changesVOI = [
      voiRange,
      VOILUTFunction,
      useVOILUTSequence,
      invert,
      colormap,
      preset,
    ].some((value) => value !== undefined);

    if (applicableVolumeId && changesVOI) {
      this._countVOIChange(applicableVolumeId);
    }

    //If the viewport hasn't been initialized, we need to set the default properties
    if (this.globalDefaultProperties == null) {
      this.setDefaultProperties({
        voiRange,
        VOILUTFunction,
        useVOILUTSequence,
        invert,
        colormap,
        preset,
        slabThickness,
        sampleDistanceMultiplier,
      });
    }

    // invert should be set first, since if we set colormap then we invert
    // we basically are doing a reset which is not what we want
    if (invert !== undefined && this.viewportProperties.invert !== invert) {
      this.setInvert(invert, volumeId, suppressEvents);
    }

    // Note: colormap should always be done first, since we can then
    // modify the voiRange
    if (colormap?.name) {
      this.setColormap(colormap, volumeId, suppressEvents);
    }
    if (colormap?.opacity != null || colormap?.opacityMapping != null) {
      this.setOpacity(colormap, volumeId);
    }
    if (colormap?.threshold != null) {
      this.setThreshold(colormap, volumeId);
    }

    // Read the window before the sequence setting changes how getProperties
    // decodes it: a sigmoid read as a sequence gives its wide node domain.
    const currentVOIRange =
      useVOILUTSequence !== undefined && voiRange === undefined
        ? this.getProperties(volumeId)?.voiRange
        : undefined;

    if (useVOILUTSequence !== undefined) {
      this.useVOILUTSequence = useVOILUTSequence;
    }

    if (voiRange !== undefined) {
      this.setVOI(voiRange, volumeId, suppressEvents);
    }

    if (typeof interpolationType !== 'undefined') {
      this.setInterpolationType(interpolationType);
    }

    if (VOILUTFunction !== undefined) {
      this.setVOILUTFunction(
        VOILUTFunction,
        volumeId,
        suppressEvents,
        currentVOIRange
      );
    } else if (useVOILUTSequence !== undefined && voiRange === undefined) {
      // A change of useVOILUTSequence changes the transfer function, but it
      // does not change the VOI LUT Function or the range. Thus set the current
      // function again to make the new transfer function.
      this.setVOILUTFunction(
        this._getVOILUTFunctionToApply(volumeId),
        volumeId,
        suppressEvents,
        currentVOIRange
      );
    }

    if (preset !== undefined) {
      this.setPreset(preset, volumeId, suppressEvents);
    }

    if (slabThickness !== undefined) {
      this.setSlabThickness(slabThickness);
    }
    if (sampleDistanceMultiplier !== undefined) {
      this.setSampleDistanceMultiplier(sampleDistanceMultiplier);
    }

    if (typeof sharpening !== 'undefined') {
      this.setSharpening(sharpening);
    }
    if (typeof smoothing !== 'undefined') {
      this.setSmoothing(smoothing);
    }
  }

  /**
   * Sets the sharpening for the current viewport.
   * @param sharpening - The sharpening configuration to use.
   */
  private setSharpening = (sharpening: number): void => {
    // Store sharpening settings directly on the class
    this.sharpening = sharpening;
    this.render();
  };
  /**
   * Sets the smoothing for the current viewport.
   * @param smoothing - The smoothing configuration to use.
   */
  private setSmoothing = (smoothing: number): void => {
    // Store smoothing settings directly on the class
    this.smoothing = smoothing;
    this.render();
  };

  /**
   * Check if custom render passes should be used for this viewport.
   * @returns True if custom render passes should be used, false otherwise
   */
  protected shouldUseCustomRenderPass(): boolean {
    return !this.useCPURendering;
  }

  /**
   * Get render passes for this viewport.
   * If sharpening or smoothing is enabled, returns appropriate render passes.
   * @returns Array of VTK render passes or null if no custom passes are needed
   */
  public getRenderPasses = () => {
    if (!this.shouldUseCustomRenderPass()) {
      return null;
    }

    const renderPasses = [];

    try {
      if (this.smoothing > 0) {
        renderPasses.push(createSmoothingRenderPass(this.smoothing));
      }
      if (this.sharpening > 0) {
        renderPasses.push(createSharpeningRenderPass(this.sharpening));
      }

      return renderPasses.length ? renderPasses : null;
    } catch (e) {
      log.warn('Failed to create custom render passes:', e);
      return null;
    }
  };

  /**
   * Restores the default visual transfer function for a volume actor on reset.
   * If the viewport has a configured default preset or colormap, it re-applies
   * them via setProperties to restore the full visual state (color TF, opacity,
   * lighting). Otherwise, it falls back to the initial transfer function nodes
   * captured at volume load time.
   *
   * @param volumeActor - The actor entry for the volume
   * @param volumeId - The id of the volume
   */
  protected _restoreVolumeRenderingDefaults(
    volumeActor: ActorEntry,
    volumeId: string
  ): void {
    if (!isImageActor(volumeActor)) {
      return;
    }

    const properties = this.getDefaultProperties(volumeId);

    if (properties?.preset || properties?.colormap) {
      this.setProperties(properties, volumeId, true);
    } else if (!this.volumeVOICurveApplied.get(volumeId)) {
      // A curve is a new transfer function already: nodes would replace it.
      const transferFunction = (volumeActor.actor as ImageActor)
        .getProperty()
        .getRGBTransferFunction(0);

      setTransferFunctionNodes(
        transferFunction,
        this.initialVolumeTransferFunctionNodes.get(volumeId)
      );
    }
  }

  /**
   * Reset the viewport properties to the default values
   */
  public resetToDefaultProperties(volumeId: string): void {
    const properties = this.globalDefaultProperties;
    const currentVOIRange = this.getProperties(volumeId)?.voiRange;

    this.voiLUTFunctionSetByUser = false;
    this.useVOILUTSequence = properties.useVOILUTSequence;
    this.viewportProperties.VOILUTFunction = properties.VOILUTFunction;

    if (properties.colormap?.name) {
      this.setColormap(properties.colormap, volumeId);
    }
    if (properties.colormap?.opacity != null) {
      this.setOpacity(properties.colormap, volumeId);
    }

    if (properties.voiRange !== undefined) {
      this.setVOI(properties.voiRange, volumeId);
    }

    if (properties.VOILUTFunction !== undefined) {
      this.setVOILUTFunction(properties.VOILUTFunction, volumeId);
    } else if (properties.voiRange === undefined && currentVOIRange) {
      // The cleared flags can change the required transfer function even when
      // no saved default has a VOI value.
      this.setVOI(currentVOIRange, volumeId);
    }

    if (properties.invert !== undefined) {
      this.setInvert(properties.invert, volumeId);
    }

    if (properties.slabThickness !== undefined) {
      this.setSlabThickness(properties.slabThickness);
      //We need to set the current slabThickness here since setSlabThickness is define in VolumeViewport
      this.viewportProperties.slabThickness = properties.slabThickness;
    }

    if (properties.sampleDistanceMultiplier !== undefined) {
      this.setSampleDistanceMultiplier(properties.sampleDistanceMultiplier);
    }

    if (properties.preset !== undefined) {
      this.setPreset(properties.preset, volumeId, false);
    }
    this.render();
  }

  /**
   * Sets the specified preset for the volume with the given ID
   *
   * @param presetNameOrObj - The preset to apply, either as a name (e.g. "CT-Bone") or as a ViewportPreset object.
   * @param volumeId - The ID of the volume to set the preset for.
   * @param suppressEvents - If `true`, events will not be emitted during the preset application.
   *
   * @returns void
   */
  private setPreset(
    presetNameOrObj: string | ViewportPreset,
    volumeId: string,
    suppressEvents: boolean
  ) {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      return;
    }

    const { volumeActor } = applicableVolumeActorInfo;

    const viewportPreset: ViewportPreset | undefined =
      typeof presetNameOrObj === 'string'
        ? VIEWPORT_PRESETS.find((preset) => preset.name === presetNameOrObj)
        : presetNameOrObj;

    if (!viewportPreset) {
      return;
    }

    applyPreset(volumeActor, viewportPreset);
    // The preset replaces the transfer function, as a colormap does.
    this.volumeVOICurveApplied.set(applicableVolumeActorInfo.volumeId, false);

    this.viewportProperties.preset = viewportPreset.name;
    this.render();

    if (!suppressEvents) {
      triggerEvent(this.element, Events.PRESET_MODIFIED, {
        viewportId: this.id,
        volumeId: applicableVolumeActorInfo.volumeId,
        actor: volumeActor,
        presetName: viewportPreset.name,
      });
    }
  }

  public setSampleDistanceMultiplier(_multiplier: number): void {}

  /**
   * Retrieve the viewport default properties
   * @param volumeId If given, we retrieve the default properties of a volumeId if it exists
   * If not given,we return the global properties of the viewport
   * @returns default viewport properties including voi, invert, interpolation type, colormap
   */
  public getDefaultProperties = (
    volumeId?: string
  ): VolumeViewportProperties => {
    let volumeProperties: VolumeViewportProperties | undefined;
    if (volumeId !== undefined) {
      volumeProperties = this.perVolumeIdDefaultProperties.get(volumeId);
    }

    if (volumeProperties !== undefined) {
      return volumeProperties;
    }

    return {
      ...this.globalDefaultProperties,
    };
  };

  /**
   * Retrieve the viewport properties
   * @param volumeId - The volume id to get the properties for (if undefined, the first volume)
   * @returns viewport properties including voi, interpolation type: TODO: slabThickness, invert
   */
  public getProperties = (
    volumeId?: string
  ): VolumeViewportProperties | undefined | null => {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);
    if (!applicableVolumeActorInfo) {
      return;
    }

    const {
      colormap: latestColormap,
      interpolationType,
      invert,
      slabThickness,
      preset,
    } = this.viewportProperties;
    // The function of the file when no application set one, as on the stack
    // viewport. An application that reads the properties and sets them again
    // then keeps the VOI LUT Sequence of the file.
    const VOILUTFunction = this._getVOILUTFunctionToApply(volumeId);

    volumeId ||= this.getVolumeId();
    const volume = cache.getVolume(volumeId);

    if (!volume) {
      return null;
    }

    const volumeActorEntry = this.getActors().find((actorEntry) => {
      return actorEntry.referencedId === volumeId;
    });

    if (!volumeActorEntry) {
      return;
    }

    const volumeActor = volumeActorEntry.actor as vtkVolume;
    const cfun = volumeActor.getProperty().getRGBTransferFunction(0);
    // Solve the transfer function for a window only when a sigmoid is what the
    // actor holds. The function in effect is not enough to know that: a
    // colormap and a VOI LUT Sequence each replace the curve (refer to
    // setVOI), while a SIGMOID value of (0028,1056) stays in effect over both.
    // Solving a colormap ramp for a window takes log((1 - y) / y) of 0 or of 1,
    // thus an infinite width and a range of NaN, and the next setVOI then
    // rejects that range and leaves window level inert on the viewport.
    const sigmoidApplied =
      this.volumeVOICurveApplied.get(volumeId) === 'sigmoid';
    const [lower, upper] = sigmoidApplied
      ? getVoiFromSigmoidRGBTransferFunction(cfun)
      : cfun.getRange();

    const voiRange = { lower, upper };

    const volumeColormap = this.getColormap(volumeId);

    const colormap =
      volumeId && volumeColormap ? volumeColormap : latestColormap;

    return {
      colormap: colormap,
      voiRange: voiRange,
      VOILUTFunction: VOILUTFunction,
      voiLUTFunctionSetByUser: this.voiLUTFunctionSetByUser,
      useVOILUTSequence: this.useVOILUTSequence,
      interpolationType: interpolationType,
      invert: invert,
      slabThickness: slabThickness,
      preset,
      sharpening: this.sharpening,
      smoothing: this.smoothing,
    };
  };

  /**
   * This function extracts the nodes from the RGB Transfer Function, transforming each node's x, r, g, b properties
   * into a unified array "RGB Points." Then, it compares these RGB Points—specifically the r, g, b values—with
   * those in the predefined vtk colormap presets. Upon finding a matching set of r, g, b values, the function identifies and selects the
   * corresponding colormap.
   *
   * Next, the function extracts an array of opacity points, formatted as a sequence of `[x,y]` pairs, where `x` represents a value and
   * `y` represents its opacity. It iterates through this array to construct an opacity object that maps each value to its opacity.
   *
   * The function returns an object that includes the name of the identified colormap and the constructed opacity object.
   * @param applicableVolumeActorInfo  - The volume actor information for the volume
   * @returns colormap information for the volume if identified
   */
  private getColormap = (volumeId: string) => {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      return;
    }

    const { volumeActor } = applicableVolumeActorInfo;
    const cfun = this._getOrCreateColorTransferFunction(volumeId);
    // @ts-expect-error vtkColorTransferFunction is not typed
    const { nodes } = cfun.getState();
    const RGBPoints = nodes.reduce((acc, node) => {
      acc.push(node.x, node.r, node.g, node.b);
      return acc;
    }, []);

    const matchedColormap = findMatchingColormap(RGBPoints, volumeActor) || {};

    // Report the scalar overall opacity (as a number, for the slider) alongside the per-value
    // mapping, so both can be read back and synchronized without one collapsing the other.
    const { opacity, opacityMapping, threshold } = getOpacityState(volumeActor);
    matchedColormap.opacity = opacity;
    matchedColormap.opacityMapping = opacityMapping;
    matchedColormap.threshold = threshold;

    return matchedColormap;
  };

  /**
   * Creates volume actors for all volumes defined in the `volumeInputArray`.
   * For each entry, if a `callback` is supplied, it will be called with the new volume actor as input.
   * For each entry, if a `blendMode` and/or `slabThickness` is defined, this will be set on the actor's
   * `VolumeMapper`.
   *
   * @param volumeInputArray - The array of `VolumeInput`s which define the volumes to add.
   * @param immediate - Whether the `Viewport` should be rendered as soon as volumes are added.
   */
  public async setVolumes(
    volumeInputArray: IVolumeInput[],
    immediate = false,
    suppressEvents = false
  ): Promise<void> {
    // Setting raw volumes directly resets any display-set bookkeeping; the
    // setDisplaySets override re-records after calling this.
    this.clearDisplaySets();

    const volumeId = volumeInputArray[0].volumeId;
    const firstImageVolume = cache.getVolume(volumeId);

    if (!firstImageVolume) {
      throw new Error(
        `imageVolume with id: ${volumeId} does not exist, you need to create/allocate the volume first`
      );
    }

    const FrameOfReferenceUID = firstImageVolume.metadata.FrameOfReferenceUID;

    this._isValidVolumeInputArray(volumeInputArray, FrameOfReferenceUID);

    this._FrameOfReferenceUID = FrameOfReferenceUID;
    volumeInputArray.forEach((volumeInput) => {
      this._addVolumeId(volumeInput.volumeId);
    });

    const volumeActors = [];

    // One actor per volume
    for (let i = 0; i < volumeInputArray.length; i++) {
      const { volumeId, actorUID, slabThickness, ...rest } =
        volumeInputArray[i];

      // The viewport fires the load VOI_MODIFIED after it records the actors.
      const actor = await createVolumeActor(
        volumeInputArray[i],
        this.element,
        this.id,
        true
      );

      // We cannot use only volumeId since then we cannot have for instance more
      // than one representation of the same volume (since actors would have the
      // same name, and we don't allow that) AND We cannot use only any uid, since
      // we rely on the volume in the cache for mapper. So we prefer actorUID if
      // it is defined, otherwise we use volumeId for the actor name.
      const uid = actorUID || uuidv4();
      volumeActors.push({
        uid,
        actor,
        slabThickness,
        referencedId: volumeId,
        ...rest,
      });
    }

    this._setVolumeActors(volumeActors);
    this.viewportStatus = ViewportStatus.PRE_RENDER;

    this.initializeColorTransferFunction(volumeInputArray);

    if (!suppressEvents) {
      this._triggerLoadVOIModified(volumeActors);
    }

    triggerEvent(this.element, Events.VOLUME_VIEWPORT_NEW_VOLUME, {
      viewportId: this.id,
      volumeActors,
    });

    if (immediate) {
      this.render();
    }
  }

  /**
   * Mounts display sets on the viewport, mirroring the GenericViewport
   * `setDisplaySets` API. The `displaySetId` is resolved through the registered
   * generic-viewport dataset metadata (see `genericViewportDisplaySetMetadataProvider`)
   * to its `imageIds`; a volume is created/cached from them (if not already
   * present) and loaded via `setVolumes`. Per-entry `options` (e.g. `callback`,
   * `blendMode`, `slabThickness`) are forwarded to the volume input. Resolution
   * and loading run inside {@link mountDisplaySets}, which records the mounted
   * entries after `setVolumes` so {@link getDisplaySets} reports them.
   *
   * @param entries - display set entries to mount; the first provides the volume.
   */
  public async setDisplaySets(
    ...entries: Array<{ displaySetId: string; options?: unknown }>
  ): Promise<void> {
    await this.mountDisplaySets(entries, async (entry) => {
      const dataSet = getGenericViewportImageDisplaySet(entry.displaySetId);
      if (!dataSet?.imageIds?.length) {
        throw new Error(
          `[VolumeViewport] No registered imageIds for display set ${entry.displaySetId}`
        );
      }

      const volumeId = resolveViewportVolumeId(
        (dataSet.volumeId as string) ?? entry.displaySetId
      );

      if (!cache.getVolume(volumeId)) {
        const volume = await createAndCacheVolume(volumeId, {
          imageIds: dataSet.imageIds,
        });
        volume.load();
      }

      const volumeInput = {
        volumeId,
        ...((entry.options as Record<string, unknown>) ?? {}),
      } as IVolumeInput;

      await this.setVolumes([volumeInput]);
    });
  }

  /**
   * Creates and adds volume actors for all volumes defined in the `volumeInputArray`.
   * For each entry, if a `callback` is supplied, it will be called with the new volume actor as input.
   *
   * @param volumeInputArray - The array of `VolumeInput`s which define the volumes to add.
   * @param immediate - Whether the `Viewport` should be rendered as soon as volumes are added.
   */
  public async addVolumes(
    volumeInputArray: IVolumeInput[],
    immediate = false,
    suppressEvents = false
  ): Promise<void> {
    const firstImageVolume = cache.getVolume(volumeInputArray[0].volumeId);

    if (!firstImageVolume) {
      throw new Error(
        `imageVolume with id: ${firstImageVolume.volumeId} does not exist`
      );
    }
    const volumeActors = [];

    this._isValidVolumeInputArray(volumeInputArray, this._FrameOfReferenceUID);

    volumeInputArray.forEach((volumeInput) => {
      this._addVolumeId(volumeInput.volumeId);
    });

    // One actor per volume
    for (let i = 0; i < volumeInputArray.length; i++) {
      const { volumeId, visibility, actorUID, slabThickness, ...rest } =
        volumeInputArray[i];

      // The viewport fires the load VOI_MODIFIED after it records the actors.
      const actor = await createVolumeActor(
        volumeInputArray[i],
        this.element,
        this.id,
        true
      );

      if (!visibility) {
        actor.setVisibility(false);
      }

      // We cannot use only volumeId since then we cannot have for instance more
      // than one representation of the same volume (since actors would have the
      // same name, and we don't allow that) AND We cannot use only any uid, since
      // we rely on the volume in the cache for mapper. So we prefer actorUID if
      // it is defined, otherwise we use volumeId for the actor name.
      const uid = actorUID || uuidv4();
      volumeActors.push({
        uid,
        actor,
        slabThickness,
        // although the actor UID is defined, we need to use the volumeId for the
        // referencedId, since the actor is created from its volumeId
        // and if later we need to grab the referenced volume from cache,
        // we can use the referencedId to get the volume from the cache
        referencedId: volumeId,
        ...rest,
      });
    }

    this.addActors(volumeActors);

    // Before initializeColorTransferFunction, and before any colormap: a
    // colormap replaces the curve, and setColormap records that itself.
    this._recordVolumeVOICurves(volumeActors);

    this.initializeColorTransferFunction(volumeInputArray);

    if (!suppressEvents) {
      this._triggerLoadVOIModified(volumeActors);
    }

    if (immediate) {
      // render
      this.render();
    }
  }

  /**
   * It removes the volume actor from the Viewport. If the volume actor is not in
   * the viewport, it does nothing.
   * @param actorUIDs - Array of actor UIDs to remove. In case of simple volume it will
   * be the volume Id, but in case of Segmentation it will be `{volumeId}-{representationType}`
   * since the same volume can be rendered in multiple representations.
   * @param immediate - If true, the Viewport will be rendered immediately
   */
  public removeVolumeActors(actorUIDs: string[], immediate = false): void {
    // Todo: This is actually removeActors
    const removedVolumeIds = this.getActors()
      .filter(({ uid }) => actorUIDs.includes(uid))
      .map(({ referencedId }) => referencedId);

    this.removeActors(actorUIDs);

    for (const volumeId of removedVolumeIds) {
      if (!this._getApplicableVolumeActor(volumeId)) {
        this.initialVolumeTransferFunctionNodes.delete(volumeId);
        this.volumeVOICurveApplied.delete(volumeId);
        this.volumeVOIShapes.delete(volumeId);
      }
    }

    if (immediate) {
      this.render();
    }
  }

  /**
   * It sets the orientation for the camera, the orientation can be one of the
   * following: axial, sagittal, coronal, acquisition. Use the `Enums.OrientationAxis`
   * to set the orientation. The "acquisition" orientation is the orientation that
   * the volume was acquired in (scan axis).
   *
   * @param orientation - The orientation to set the camera to.
   * @param immediate - Whether the `Viewport` should be rendered as soon as the camera is set.
   */
  public setOrientation(
    _orientation: OrientationAxis | OrientationVectors,
    _immediate = true,
    _suppressEvents = false
  ): void {
    log.warn('Method "setOrientation" needs implementation');
  }

  /**
   * Initializes the color transfer function nodes for a given volume.
   *
   * @param volumeInputArray - Array of volume inputs.
   * @param getTransferFunctionNodes - Function to get the transfer function nodes.
   * @returns void
   */
  private initializeColorTransferFunction(volumeInputArray: IVolumeInput[]) {
    for (const { volumeId } of volumeInputArray) {
      const colorTransferFunction =
        this._getOrCreateColorTransferFunction(volumeId);

      if (colorTransferFunction) {
        this.initialVolumeTransferFunctionNodes.set(
          volumeId,
          getTransferFunctionNodes(colorTransferFunction)
        );
      }
    }

    this.initialTransferFunctionNodes ??=
      this.initialVolumeTransferFunctionNodes.get(volumeInputArray[0].volumeId);
  }

  private _getApplicableVolumeActor(volumeId?: string) {
    const actorEntries = this.getActors();

    if (!actorEntries?.length) {
      return;
    }

    if (volumeId) {
      const actorEntry = actorEntries.find(
        (actor) => actor.referencedId === volumeId
      );

      if (!actorEntry) {
        return;
      }

      return {
        volumeActor: actorEntry.actor as vtkVolume,
        volumeId,
        actorUID: actorEntry.uid,
      };
    }

    const defaultActorEntry = actorEntries[0];

    return {
      volumeActor: defaultActorEntry.actor as vtkVolume,
      volumeId: defaultActorEntry.referencedId,
      actorUID: defaultActorEntry.uid,
    };
  }

  private async _isValidVolumeInputArray(
    volumeInputArray: IVolumeInput[],
    FrameOfReferenceUID: string
  ): Promise<boolean> {
    const numVolumes = volumeInputArray.length;

    // Check all other volumes exist and have the same FrameOfReference
    for (let i = 1; i < numVolumes; i++) {
      const imageVolume = cache.getVolume(volumeInputArray[i].volumeId);

      if (FrameOfReferenceUID !== imageVolume.metadata.FrameOfReferenceUID) {
        throw new Error(
          `Volumes being added to viewport ${this.id} do not share the same FrameOfReferenceUID. This is not yet supported`
        );
      }
    }

    return true;
  }

  /**
   * Gets the rotation resulting from the value set in setRotation AND taking into
   * account any flips that occurred subsequently from the camera provided or the viewport.
   *
   * @returns the rotation resulting from the value set in setRotation AND taking into
   * account any flips that occurred subsequently.
   */
  public getRotation = (): number => {
    const {
      viewUp: currentViewUp,
      viewPlaneNormal,
      flipVertical,
    } = this.getCameraNoRotation();

    // The initial view up vector without any rotation, but incorporating vertical flip.
    const initialViewUp = flipVertical
      ? vec3.negate([0, 0, 0], this.initialViewUp)
      : this.initialViewUp;

    if (!initialViewUp) {
      return 0;
    }

    // The angle between the initial and current view up vectors.
    // TODO: check with VTK about rounding errors here.
    const initialToCurrentViewUpAngle =
      (vec3.angle(initialViewUp, currentViewUp) * 180) / Math.PI;

    // Now determine if initialToCurrentViewUpAngle is positive or negative by comparing
    // the direction of the initial/current view up cross product with the current
    // viewPlaneNormal.

    const initialToCurrentViewUpCross = vec3.cross(
      [0, 0, 0],
      initialViewUp,
      currentViewUp
    );

    // The sign of the dot product of the start/end view up cross product and
    // the viewPlaneNormal indicates a positive or negative rotation respectively.
    const normalDot = vec3.dot(initialToCurrentViewUpCross, viewPlaneNormal);

    const value =
      normalDot >= 0
        ? initialToCurrentViewUpAngle
        : (360 - initialToCurrentViewUpAngle) % 360;

    return value;
  };

  /**
   * gets the visible bounds of the viewport in the world coordinate system
   */
  public getBounds(): number[] {
    const renderer = this.getRenderer();
    const bounds = renderer.computeVisiblePropBounds();
    return bounds;
  }

  /**
   * Flip the viewport along the desired axis
   * @param flipDirection - FlipDirection
   */
  public flip(flipDirection: FlipDirection): void {
    super.flip(flipDirection);
  }

  public getFrameOfReferenceUID = (): string => {
    return this._FrameOfReferenceUID;
  };

  /**
   * Checks if the viewport has a volume actor with the given volumeId
   * @param volumeId - the volumeId to look for
   * @returns Boolean indicating if the volume is present in the viewport
   */
  public hasVolumeId(volumeId: string): boolean {
    // Note: this assumes that the uid of the volume is the same as the volumeId
    // which is not guaranteed to be the case for SEG.
    return this.volumeIds.has(volumeId);
  }

  /**
   * Checks if the viewport has a volume with the given volumeURI.
   *
   * @param volumeURI - The URI of the volume to check for.
   * @returns A boolean indicating whether the viewport contains a volume with the given URI.
   */
  public hasVolumeURI(volumeURI: string): boolean {
    // loop through this.volumeIds and check if any volumeId contains the volumeURI
    for (const volumeId of this.volumeIds) {
      if (volumeId.includes(volumeURI)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns the image and its properties that is being shown inside the
   * stack viewport. It returns, the image dimensions, image direction,
   * image scalar data, vtkImageData object, metadata, and scaling (e.g., PET suvbw)
   * Note: since the volume viewport supports fusion, to get the
   * image data for a specific volume, use the optional volumeId
   * argument.
   *
   * @param volumeId - The volumeId of the volume to get the image for.
   * @returns IImageData
   */
  public getImageData(volumeId?: string): IImageData | undefined {
    const defaultActor = this.getDefaultActor();
    if (!defaultActor) {
      return;
    }

    volumeId ||= this.getVolumeId();

    const actorEntry = this.getActors()?.find(
      (actor) => actor.referencedId === volumeId
    );

    if (!actorEntry || !actorIsA(actorEntry, 'vtkVolume')) {
      return;
    }

    const actor = actorEntry.actor;
    const volume = cache.getVolume(volumeId);

    const vtkImageData = actor.getMapper().getInputData();

    return {
      dimensions: vtkImageData.getDimensions(),
      spacing: vtkImageData.getSpacing(),
      origin: vtkImageData.getOrigin(),
      direction: vtkImageData.getDirection(),
      imageData: actor.getMapper().getInputData(),
      metadata: {
        Modality: volume?.metadata?.Modality,
        FrameOfReferenceUID: volume?.metadata?.FrameOfReferenceUID,
      },
      get scalarData() {
        return volume?.voxelManager?.getScalarData();
      },
      scaling: volume?.scaling,
      hasPixelSpacing: true,
      voxelManager: volume?.voxelManager,
    };
  }

  protected setCameraClippingRange() {
    throw new Error('Method not implemented.');
  }

  public getSliceIndex(): number {
    throw new Error('Method not implemented.');
  }

  public setCamera(
    cameraInterface: ICamera,
    storeAsInitialCamera?: boolean
  ): void {
    super.setCamera(cameraInterface, storeAsInitialCamera);
    // This is very important to set the clipping range for the camera
    // for volume viewport, since we are doing slab rendering
    this.setCameraClippingRange();
  }

  /**
   * Attaches the volume actors to the viewport.
   *
   * @param volumeActorEntries - The volume actors to add the viewport.
   *
   */
  private _setVolumeActors(volumeActorEntries: ActorEntry[]): void {
    // New volume actors implies resetting the inverted flag (i.e. like starting from scratch).

    for (let i = 0; i < volumeActorEntries.length; i++) {
      this.viewportProperties.invert = false;
    }

    // A new set of volumes replaces every volume. Thus drop what the previous
    // volumes recorded before the new actors are recorded.
    this._clearVOILUTChoices();
    this.volumeVOICurveApplied.clear();
    this.volumeVOIShapes.clear();
    this.initialTransferFunctionNodes = undefined;
    this.initialVolumeTransferFunctionNodes.clear();

    this._recordVolumeVOICurves(volumeActorEntries);

    this.setActors(volumeActorEntries);
  }

  /**
   * Drops the VOI LUT Function and the VOI LUT Sequence choice of the
   * application, as setStack and resetProperties of StackViewport do. The actor
   * then shows the VOI of the file, and getVOILUTState and the next VOI change
   * agree with it.
   */
  private _clearVOILUTChoices(): void {
    this.voiLUTFunctionSetByUser = false;
    this.useVOILUTSequence = undefined;
    this.viewportProperties.VOILUTFunction = undefined;
  }

  /**
   * Puts the default VOI of the file back on a volume for resetProperties,
   * records the curve that the actor then shows, renders and fires
   * VOI_MODIFIED. When the metadata gives the VOI, all of this happens before
   * the call returns, so getVOILUTState is correct at once.
   *
   * A volume without VOI metadata has no sequence and no sigmoid, so only its
   * range waits for the middle slice, as before. The reset does the rest at
   * once. When the slice loads, the range, the record, the render and the event
   * follow, unless the viewport was disabled, the volume left it, or a VOI
   * change or another reset came during the wait: the newer change wins. A
   * changed inversion does not wait: it fires its own event at once.
   *
   * The VOI LUT Function and the useVOILUTSequence choice are one value for the
   * whole viewport. Thus the reset drops them only when the viewport holds one
   * image volume; segmentation actors (a `representationUID`) and other
   * non-image actors do not count. In a fusion the choices stay, because the
   * other volumes still show them. The reset applies them to the reset volume
   * again when a curve is involved (before or after the reset) and the defaults
   * hold no preset or colormap, so a restored colormap or preset stays.
   */
  protected _resetVolumeVOI(
    volumeActor: ActorEntry,
    volumeId: string,
    imageVolume: IImageVolume
  ): void {
    const actor = volumeActor.actor as vtkVolume;
    const voi = getDefaultVolumeVOISync(imageVolume);
    const wasInverted = !!this.viewportProperties.invert;

    if (voi) {
      applyDefaultVolumeVOI(actor, voi);
    }

    const invertsByDefault = this._resetVolumeVOIChoices(volumeActor, volumeId);
    const invertStateChanged = wasInverted !== !!this.viewportProperties.invert;

    if (voi) {
      this._announceVolumeVOIReset(volumeId, invertStateChanged);
      return;
    }

    if (invertStateChanged) {
      // The inversion is back already, and a newer VOI change can cancel the
      // late event.
      this._announceVolumeVOIReset(volumeId, invertStateChanged);
    }

    const change = this._countVOIChange(volumeId);

    getDefaultVolumeVOI(imageVolume)
      .then((lateVOI) => {
        if (
          this.isDisabled ||
          !this.getRenderingEngine() ||
          this._getApplicableVolumeActor(volumeId)?.volumeActor !== actor ||
          this.voiChangeCounts.get(volumeId) !== change
        ) {
          return;
        }

        if (isVolumeVOICurve(actor.getProperty().getRGBTransferFunction(0))) {
          // The actor holds a curve object: setVOI rebuilds or rescales it, and records it.
          this.setVOI(lateVOI.voiRange, volumeId, true);
        } else {
          applyDefaultVolumeVOI(actor, lateVOI);
          this._recordVolumeVOICurves([volumeActor]);

          // A late curve is a new transfer function, which is not inverted.
          const curve = actor.getProperty().getRGBTransferFunction(0);

          if (invertsByDefault && isVolumeVOICurve(curve)) {
            invertRgbTransferFunction(curve);
          }
        }

        this._announceVolumeVOIReset(volumeId);
      })
      .catch((error) => log.warn('The reset of the default VOI failed', error));
  }

  /**
   * Counts a VOI change of a volume. A late reset of the volume compares the
   * count, so that a newer change wins.
   */
  private _countVOIChange(volumeId: string): number {
    const count = (this.voiChangeCounts.get(volumeId) ?? 0) + 1;

    this.voiChangeCounts.set(volumeId, count);

    return count;
  }

  /**
   * The steps of a reset that do not need the default range.
   *
   * @returns whether the reset inverted the transfer function by default
   */
  private _resetVolumeVOIChoices(
    volumeActor: ActorEntry,
    volumeId: string
  ): boolean {
    const imageVolumeCount = this.getActors().filter(
      (actorEntry) => isImageActor(actorEntry) && !actorEntry.representationUID
    ).length;

    if (imageVolumeCount <= 1) {
      this._clearVOILUTChoices();
    }

    const hadCurve = !!this.volumeVOICurveApplied.get(volumeId);
    this._recordVolumeVOICurves([volumeActor]);
    // After the record: a default colormap replaces the curve and records that.
    this._restoreVolumeRenderingDefaults(volumeActor, volumeId);

    const defaults = this.getDefaultProperties(volumeId);

    // Without a default colormap or preset, the restored transfer function is
    // not inverted. The invert flag is one value for the whole viewport, so a
    // fusion keeps it.
    const restoresInvert =
      imageVolumeCount <= 1 &&
      isImageActor(volumeActor) &&
      !defaults?.preset &&
      !defaults?.colormap;

    if (restoresInvert) {
      this.viewportProperties.invert = !!defaults?.invert;

      if (this.viewportProperties.invert) {
        invertRgbTransferFunction(
          (volumeActor.actor as ImageActor)
            .getProperty()
            .getRGBTransferFunction(0)
        );
      }
    }

    const choicesKept =
      this.voiLUTFunctionSetByUser || this.useVOILUTSequence !== undefined;
    const curveInvolved =
      hadCurve || !!this.volumeVOICurveApplied.get(volumeId);

    // Only a curve can differ from the kept choices; a restored colormap or
    // preset must stay.
    if (
      choicesKept &&
      curveInvolved &&
      !defaults?.preset &&
      !defaults?.colormap
    ) {
      this.setVOI(this.getProperties(volumeId).voiRange, volumeId, true);
    }

    return restoresInvert && !!defaults?.invert;
  }

  private _announceVolumeVOIReset(
    volumeId: string,
    invertStateChanged = false
  ): void {
    const eventDetail: VoiModifiedEventDetail = {
      ...this.getVOIModifiedEventDetail(volumeId),
      // voiSyncCallback copies the inversion only when this is true.
      ...(invertStateChanged && { invertStateChanged }),
    };

    this.render();
    triggerEvent(this.element, Events.VOI_MODIFIED, eventDetail);
  }

  /**
   * The VOI_MODIFIED event of a load, fired after the actors and their curves
   * are recorded, so that getVOILUTState in a listener gives the same values.
   */
  private _triggerLoadVOIModified(volumeActorEntries: ActorEntry[]): void {
    for (const { referencedId: volumeId } of volumeActorEntries) {
      // getProperties decodes the window of a sigmoid from its nodes. Not
      // getVOIModifiedEventDetail: its colormap makes voiSyncCallback with
      // syncColormap copy a colormap at load.
      const eventDetail: VoiModifiedEventDetail = {
        viewportId: this.id,
        range: this.getProperties(volumeId)?.voiRange,
        volumeId,
        ...this.getVOILUTState(volumeId),
      };

      triggerEvent(this.element, Events.VOI_MODIFIED, eventDetail);
    }
  }

  /**
   * Records which of the given actors setDefaultVolumeVOI gave a curve to, so
   * that a later change of the VOI knows that a range on that transfer function
   * cannot remove the curve.
   *
   * Both _setVolumeActors and addVolumes call this. addVolumes adds an actor to
   * the actors that are already on the viewport, and it must not drop what the
   * other volumes recorded. Without the call from addVolumes, a fusion volume
   * whose file gives a sigmoid or a VOI LUT Sequence had no record. Then
   * getProperties reported the whole node domain of the curve as the VOI, which
   * is about 3.3 times the window width for a sigmoid, and the window level tool
   * and setVOILUTFunction both start from that value.
   */
  private _recordVolumeVOICurves(volumeActorEntries: ActorEntry[]): void {
    for (const actorEntry of volumeActorEntries) {
      const volumeId = actorEntry.referencedId;

      const shape = this._getVolumeVOIShape(volumeId);
      // No curve when the VOI range was unusable, or a callback replaced it.
      const hasCurve = isVolumeVOICurve(
        (actorEntry.actor as vtkVolume).getProperty().getRGBTransferFunction(0)
      );

      this.volumeVOICurveApplied.set(
        volumeId,
        !hasCurve
          ? false
          : isRenderableVOILUT(shape.voiLUT)
            ? 'sequence'
            : volumeVOIIsCurve(shape)
              ? 'sigmoid'
              : false
      );
    }
  }

  /**
   * canvasToWorld Returns the world coordinates of the given `canvasPos`
   * projected onto the plane defined by the `Viewport`'s `vtkCamera`'s focal point
   * and the direction of projection.
   *
   * @param canvasPos - The position in canvas coordinates.
   * @returns The corresponding world coordinates.
   * @public
   */

  public canvasToWorldTiled = (canvasPos: Point2): Point3 => {
    const vtkCamera = this.getVtkActiveCamera() as vtkSlabCameraType;

    /**
     * NOTE: this is necessary because we want the coordinate transformation
     * respect to the view plane (plane orthogonal to the camera and passing to
     * the focal point).
     *
     * When vtk.js computes the coordinate transformations, it simply uses the
     * camera matrix (no ray casting).
     *
     * However for the volume viewport the clipping range is set to be
     * (-RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE, RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE).
     * The clipping range is used in the camera method getProjectionMatrix().
     * The projection matrix is used then for viewToWorld/worldToView methods of
     * the renderer. This means that vkt.js will not return the coordinates of
     * the point on the view plane (i.e. the depth coordinate will correspond
     * to the focal point).
     *
     * Therefore the clipping range has to be set to (distance, distance + 0.01),
     * where now distance is the distance between the camera position and focal
     * point. This is done internally, in our camera customization when the flag
     * isPerformingCoordinateTransformation is set to true.
     */

    vtkCamera.setIsPerformingCoordinateTransformation?.(true);

    const renderer = this.getRenderer();
    const displayCoords = this.getVtkDisplayCoordsTiled(canvasPos);
    const offscreenMultiRenderWindow =
      this.getRenderingEngine().offscreenMultiRenderWindow;
    const openGLRenderWindow =
      offscreenMultiRenderWindow.getOpenGLRenderWindow();
    const worldCoord = openGLRenderWindow.displayToWorld(
      displayCoords[0],
      displayCoords[1],
      displayCoords[2],
      renderer
    );

    vtkCamera.setIsPerformingCoordinateTransformation?.(false);

    return [worldCoord[0], worldCoord[1], worldCoord[2]];
  };

  public canvasToWorldContextPool = (canvasPos: Point2): Point3 => {
    const vtkCamera = this.getVtkActiveCamera() as vtkSlabCameraType;

    /**
     * NOTE: this is necessary because we want the coordinate transformation
     * respect to the view plane (plane orthogonal to the camera and passing to
     * the focal point).
     *
     * When vtk.js computes the coordinate transformations, it simply uses the
     * camera matrix (no ray casting).
     *
     * However for the volume viewport the clipping range is set to be
     * (-RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE, RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE).
     * The clipping range is used in the camera method getProjectionMatrix().
     * The projection matrix is used then for viewToWorld/worldToView methods of
     * the renderer. This means that vkt.js will not return the coordinates of
     * the point on the view plane (i.e. the depth coordinate will correspond
     * to the focal point).
     *
     * Therefore the clipping range has to be set to (distance, distance + 0.01),
     * where now distance is the distance between the camera position and focal
     * point. This is done internally, in our camera customization when the flag
     * isPerformingCoordinateTransformation is set to true.
     */

    vtkCamera.setIsPerformingCoordinateTransformation?.(true);

    const renderer = this.getRenderer();
    const devicePixelRatio = window.devicePixelRatio || 1;
    const { width, height } = this.getRenderedCanvasSize();
    const aspectRatio = width / height;

    // Get the actual renderer viewport bounds
    const [xMin, yMin, xMax, yMax] =
      renderer.getViewport() as unknown as number[];
    const viewportWidth = xMax - xMin;
    const viewportHeight = yMax - yMin;

    // Convert canvas coordinates to normalized display coordinates
    const canvasPosWithDPR = [
      canvasPos[0] * devicePixelRatio,
      canvasPos[1] * devicePixelRatio,
    ];

    // Normalize to [0,1] range within the actual viewport bounds
    const normalizedDisplay = [
      xMin + (canvasPosWithDPR[0] / width) * viewportWidth,
      yMin + (1 - canvasPosWithDPR[1] / height) * viewportHeight, // Flip Y axis
      0,
    ];

    // Transform from normalized display to world coordinates
    const projCoords = renderer.normalizedDisplayToProjection(
      normalizedDisplay[0],
      normalizedDisplay[1],
      normalizedDisplay[2]
    );
    const viewCoords = renderer.projectionToView(
      projCoords[0],
      projCoords[1],
      projCoords[2],
      aspectRatio
    );
    const worldCoord = renderer.viewToWorld(
      viewCoords[0],
      viewCoords[1],
      viewCoords[2]
    );

    vtkCamera.setIsPerformingCoordinateTransformation?.(false);

    return [worldCoord[0], worldCoord[1], worldCoord[2]];
  };

  /**
   * Returns the VTK.js display coordinates of the given `canvasPos` projected onto the
   * `Viewport`'s `vtkCamera`'s focal point and the direction of projection.
   * @param canvasPos - The position in canvas coordinates.
   * @returns The corresponding display coordinates.
   *
   */
  public getVtkDisplayCoordsTiled = (canvasPos: Point2): Point3 => {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const canvasPosWithDPR = [
      canvasPos[0] * devicePixelRatio,
      canvasPos[1] * devicePixelRatio,
    ];
    const offscreenMultiRenderWindow =
      this.getRenderingEngine().offscreenMultiRenderWindow;
    const openGLRenderWindow =
      offscreenMultiRenderWindow.getOpenGLRenderWindow();
    const size = openGLRenderWindow.getSize();
    const displayCoord = [
      canvasPosWithDPR[0] + this.sx,
      canvasPosWithDPR[1] + this.sy,
    ];

    // The y axis display coordinates are inverted with respect to canvas coords
    displayCoord[1] = size[1] - displayCoord[1];
    return [displayCoord[0], displayCoord[1], 0];
  };

  public getVtkDisplayCoordsContextPool = (canvasPos: Point2): Point3 => {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const canvasPosWithDPR = [
      canvasPos[0] * devicePixelRatio,
      canvasPos[1] * devicePixelRatio,
    ];

    const renderer = this.getRenderer();
    const { width, height } = this.getRenderedCanvasSize();

    // Get the actual renderer viewport bounds
    const [xMin, yMin, xMax, yMax] =
      renderer.getViewport() as unknown as number[];
    const viewportWidth = xMax - xMin;
    const viewportHeight = yMax - yMin;

    // Scale the canvas position to the actual viewport size
    const scaledX = (canvasPosWithDPR[0] / width) * viewportWidth * width;
    const scaledY = (canvasPosWithDPR[1] / height) * viewportHeight * height;

    // Canvas coordinates with origin at top-left
    // VTK display coordinates have origin at bottom-left
    const displayCoord = [scaledX, viewportHeight * height - scaledY];

    return [displayCoord[0], displayCoord[1], 0];
  };

  /**
   * Returns the canvas coordinates of the given `worldPos`
   * projected onto the `Viewport`'s `canvas`.
   *
   * @param worldPos - The position in world coordinates.
   * @returns The corresponding canvas coordinates.
   * @public
   */
  public worldToCanvasTiled = (worldPos: Point3): Point2 => {
    const vtkCamera = this.getVtkActiveCamera() as vtkSlabCameraType;

    /**
     * NOTE: this is necessary because we want the coordinate transformation
     * respect to the view plane (plane orthogonal to the camera and passing to
     * the focal point).
     *
     * When vtk.js computes the coordinate transformations, it simply uses the
     * camera matrix (no ray casting).
     *
     * However for the volume viewport the clipping range is set to be
     * (-RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE, RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE).
     * The clipping range is used in the camera method getProjectionMatrix().
     * The projection matrix is used then for viewToWorld/worldToView methods of
     * the renderer. This means that vkt.js will not return the coordinates of
     * the point on the view plane (i.e. the depth coordinate will corresponded
     * to the focal point).
     *
     * Therefore the clipping range has to be set to (distance, distance + 0.01),
     * where now distance is the distance between the camera position and focal
     * point. This is done internally, in our camera customization when the flag
     * isPerformingCoordinateTransformation is set to true.
     */

    vtkCamera.setIsPerformingCoordinateTransformation?.(true);

    const renderer = this.getRenderer();
    const offscreenMultiRenderWindow =
      this.getRenderingEngine().offscreenMultiRenderWindow;
    const openGLRenderWindow =
      offscreenMultiRenderWindow.getOpenGLRenderWindow();
    const size = openGLRenderWindow.getSize();
    const displayCoord = openGLRenderWindow.worldToDisplay(
      ...worldPos,
      renderer
    );

    // The y axis display coordinates are inverted with respect to canvas coords
    displayCoord[1] = size[1] - displayCoord[1];

    const canvasCoord = [
      displayCoord[0] - this.sx,
      displayCoord[1] - this.sy,
    ] as Point2;

    const devicePixelRatio = window.devicePixelRatio || 1;
    const canvasCoordWithDPR = [
      canvasCoord[0] / devicePixelRatio,
      canvasCoord[1] / devicePixelRatio,
    ] as Point2;

    vtkCamera.setIsPerformingCoordinateTransformation(false);

    return canvasCoordWithDPR;
  };

  public worldToCanvasContextPool = (worldPos: Point3): Point2 => {
    const vtkCamera = this.getVtkActiveCamera() as vtkSlabCameraType;

    /**
     * NOTE: this is necessary because we want the coordinate transformation
     * respect to the view plane (plane orthogonal to the camera and passing to
     * the focal point).
     *
     * When vtk.js computes the coordinate transformations, it simply uses the
     * camera matrix (no ray casting).
     *
     * However for the volume viewport the clipping range is set to be
     * (-RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE, RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE).
     * The clipping range is used in the camera method getProjectionMatrix().
     * The projection matrix is used then for viewToWorld/worldToView methods of
     * the renderer. This means that vkt.js will not return the coordinates of
     * the point on the view plane (i.e. the depth coordinate will corresponded
     * to the focal point).
     *
     * Therefore the clipping range has to be set to (distance, distance + 0.01),
     * where now distance is the distance between the camera position and focal
     * point. This is done internally, in our camera customization when the flag
     * isPerformingCoordinateTransformation is set to true.
     */

    vtkCamera.setIsPerformingCoordinateTransformation?.(true);

    const renderer = this.getRenderer();
    const { width, height } = this.getRenderedCanvasSize();
    const aspectRatio = width / height;

    // Get the actual renderer viewport bounds
    const [xMin, yMin, xMax, yMax] =
      renderer.getViewport() as unknown as number[];
    const viewportWidth = xMax - xMin;
    const viewportHeight = yMax - yMin;

    // Transform from world to view coordinates
    const viewCoords = renderer.worldToView(
      worldPos[0],
      worldPos[1],
      worldPos[2]
    );

    // Transform from view to projection coordinates
    const projCoords = renderer.viewToProjection(
      viewCoords[0],
      viewCoords[1],
      viewCoords[2],
      aspectRatio
    );

    // Transform from projection to normalized display coordinates
    const normalizedDisplay = renderer.projectionToNormalizedDisplay(
      projCoords[0],
      projCoords[1],
      projCoords[2]
    );

    // Unscale from the viewport bounds to get canvas-relative normalized coordinates
    const canvasNormalizedX = (normalizedDisplay[0] - xMin) / viewportWidth;
    const canvasNormalizedY = (normalizedDisplay[1] - yMin) / viewportHeight;

    // Convert normalized display [0,1] to canvas pixels
    const canvasX = canvasNormalizedX * width;
    const canvasY = (1 - canvasNormalizedY) * height; // Flip Y axis

    const devicePixelRatio = window.devicePixelRatio || 1;
    const canvasCoordWithDPR = [
      canvasX / devicePixelRatio,
      canvasY / devicePixelRatio,
    ] as Point2;

    vtkCamera.setIsPerformingCoordinateTransformation(false);

    return canvasCoordWithDPR;
  };

  /**
   * Get the renderer for this viewport - handles ContextPoolRenderingEngine
   */
  public getRendererContextPool(): vtkRenderer {
    const renderingEngine = this.getRenderingEngine();
    return renderingEngine.getRenderer(this.id);
  }

  /**
   * Returns the `vtkRenderer` responsible for rendering the `Viewport`.
   *
   * @returns The `vtkRenderer` for the `Viewport`.
   */
  public getRendererTiled(): vtkRenderer {
    const renderingEngine = this.getRenderingEngine();

    if (!renderingEngine || renderingEngine.hasBeenDestroyed) {
      throw new Error('Rendering engine has been destroyed');
    }

    return renderingEngine.offscreenMultiRenderWindow?.getRenderer(this.id);
  }

  /*
   * Checking if the imageURI (as a URI or an ID) is in the volumes that are being
   * rendered by the viewport.
   *
   * @param imageURI - The imageURI or imageID to check
   * @returns True if the image is in the volumes that are being rendered by the viewport
   */
  public hasImageURI = (imageURI: string): boolean => {
    const volumeActors = this.getActors().filter((actorEntry) =>
      actorIsA(actorEntry, 'vtkVolume')
    );

    return volumeActors.some(({ uid, referencedId }) => {
      const volume = cache.getVolume(referencedId || uid);

      if (!volume?.getImageIdIndex) {
        return false;
      }

      return (
        volume.getImageIdIndex(imageURI) !== undefined ||
        volume.getImageURIIndex(imageURI) !== undefined
      );
    });
  };

  /**
   * Gets a view up given a view plane normal and the current orientation
   * Chooses the current view up if orthogonal, otherwise the default view ups
   * for axial, sagittal and coronal
   * Otherwise runs the Gram-Schmidt algorithm with the current viewUp
   */
  protected _getViewUp(viewPlaneNormal: Point3): Point3 {
    const { viewUp } = this.getCamera();
    const dot = vec3.dot(viewUp, viewPlaneNormal);
    if (isEqual(dot, 0)) {
      // Don't change the view up if not needed
      return viewUp;
    }
    if (isEqualAbs(viewPlaneNormal[0], 1)) {
      return [0, 0, 1];
    }
    if (isEqualAbs(viewPlaneNormal[1], 1)) {
      return [0, 0, 1];
    }
    if (isEqualAbs(viewPlaneNormal[2], 1)) {
      return [0, -1, 0];
    }
    const vupOrthogonal = <Point3>(
      vec3.scaleAndAdd(vec3.create(), viewUp, viewPlaneNormal, -dot)
    );
    vec3.normalize(vupOrthogonal, vupOrthogonal);
    return vupOrthogonal;
  }

  protected _getOrientationVectors(
    orientation: OrientationAxis | OrientationVectors
  ): OrientationVectors {
    if (typeof orientation === 'object') {
      if (orientation.viewPlaneNormal) {
        return {
          ...orientation,
          viewUp:
            orientation.viewUp || this._getViewUp(orientation.viewPlaneNormal),
        };
      } else {
        throw new Error(
          'Invalid orientation object. It must contain viewPlaneNormal'
        );
      }
    } else if (typeof orientation === 'string') {
      if (orientation === OrientationAxis.ACQUISITION) {
        return this._getAcquisitionPlaneOrientation();
      } else if (orientation === OrientationAxis.REFORMAT) {
        // Generic reformat - auto-detect closest orientation
        return getCameraVectors(this, {
          useViewportNormal: true,
        });
      } else if (
        orientation === OrientationAxis.AXIAL_REFORMAT ||
        orientation === OrientationAxis.SAGITTAL_REFORMAT ||
        orientation === OrientationAxis.CORONAL_REFORMAT
      ) {
        // Extract base orientation from reformat type
        let baseOrientation: OrientationAxis;
        if (orientation === OrientationAxis.AXIAL_REFORMAT) {
          baseOrientation = OrientationAxis.AXIAL;
        } else if (orientation === OrientationAxis.SAGITTAL_REFORMAT) {
          baseOrientation = OrientationAxis.SAGITTAL;
        } else {
          baseOrientation = OrientationAxis.CORONAL;
        }

        // Use viewport normal (for reformat) but specify base orientation (for reference)
        return getCameraVectors(this, {
          useViewportNormal: true,
          orientation: baseOrientation,
        });
      } else if (MPR_CAMERA_VALUES[orientation]) {
        this.viewportProperties.orientation = orientation;
        return MPR_CAMERA_VALUES[orientation];
      }
    }

    throw new Error(
      `Invalid orientation: ${orientation}. Valid orientations are: ${Object.keys(
        MPR_CAMERA_VALUES
      ).join(
        ', '
      )}, ${OrientationAxis.ACQUISITION}, ${OrientationAxis.REFORMAT}, ${OrientationAxis.AXIAL_REFORMAT}, ${OrientationAxis.SAGITTAL_REFORMAT}, ${OrientationAxis.CORONAL_REFORMAT}`
    );
  }

  protected _getAcquisitionPlaneOrientation(): OrientationVectors {
    const actorEntry = this.getDefaultActor();

    if (!actorEntry) {
      return;
    }

    // Todo: fix this after we add the volumeId reference to actorEntry later
    // in the segmentation refactor
    const volumeId = this.getVolumeId();

    const imageVolume = cache.getVolume(volumeId);

    if (!imageVolume) {
      throw new Error(
        `imageVolume with id: ${volumeId} does not exist in cache`
      );
    }

    return getAcquisitionPlaneOrientation(imageVolume);
  }

  /**
   * Gets the largest slab thickness from all actors in the viewport.
   *
   * @returns slabThickness - The slab thickness.
   */
  public getSlabThickness(): number {
    const actors = this.getActors();
    let slabThickness = RENDERING_DEFAULTS.MINIMUM_SLAB_THICKNESS;
    actors.forEach((actor) => {
      if (actor.slabThickness > slabThickness) {
        slabThickness = actor.slabThickness;
      }
    });

    return slabThickness;
  }

  /**
   * Get the geometric thickness in mm that an annotation applies to.
   *
   * This method does NOT return the slab thickness. `getSlabThickness` returns
   * a half thickness on this render path, so this method doubles that value,
   * and it maps the rendering minimum to undefined. See
   * `docs/docs/concepts/cornerstone-tools/annotation/voxel-statistics.md`.
   */
  protected getReferencePlaneThickness(): number | undefined {
    return getViewSlabDepth(this.getSlabThickness() * 2);
  }

  /**
   * Given a point in world coordinates, return the intensity at that point
   * @param point - The point in world coordinates to get the intensity
   * from.
   * @returns The intensity value of the voxel at the given point.
   */
  public getIntensityFromWorld(point: Point3): number {
    const actorEntry = this.getDefaultActor();
    if (!actorIsA(actorEntry, 'vtkVolume')) {
      return;
    }

    const { actor } = actorEntry;
    const imageData = actor.getMapper().getInputData();

    const volume = cache.getVolume(this.getVolumeId());
    const index = transformWorldToIndex(imageData, point);

    return volume.voxelManager.getAtIJKPoint(index) as number;
  }

  /**
   * Returns the list of image Ids for the current viewport
   *
   * @param volumeId - volumeId
   * @returns list of strings for image Ids
   */
  public getImageIds = (volumeId?: string): string[] => {
    const applicableVolumeActorInfo = this._getApplicableVolumeActor(volumeId);

    if (!applicableVolumeActorInfo) {
      throw new Error(`No actor found for the given volumeId: ${volumeId}`);
    }

    const volumeIdToUse = applicableVolumeActorInfo.volumeId;

    const imageVolume = cache.getVolume(volumeIdToUse);
    if (!imageVolume) {
      throw new Error(
        `imageVolume with id: ${volumeIdToUse} does not exist in cache`
      );
    }

    return imageVolume.imageIds;
  };

  abstract getCurrentImageId(): string | undefined;

  /**
   * Gets the volumeId to use for references.
   * Returns undefined if the specified volume is NOT in this viewport.
   */
  public getVolumeId(specifier?: ViewReferenceSpecifier) {
    const actorEntries = this.getActors();
    if (!actorEntries) {
      return;
    }
    if (!specifier?.volumeId) {
      // find the first image actor of instance type vtkVolume
      const found = actorEntries.find(
        (actorEntry) => actorEntry.actor.getClassName() === 'vtkVolume'
      );

      return found?.referencedId || found?.uid;
    }

    // See if this volumeId can be found in one of the actors for this
    // viewport.  This check will cause undefined to be returned when the
    // volumeId isn't currently shown in this viewport.
    const found = actorEntries.find(
      (actorEntry) =>
        actorEntry.actor.getClassName() === 'vtkVolume' &&
        actorEntry.referencedId === specifier?.volumeId
    );

    return found?.referencedId || found?.uid;
  }

  /**
   * For a volume viewport, the reference id will be a URN starting with
   * `volumeId:<volumeId>`, followed by additional arguments to specify
   * the view orientation.  This will end up being a unique string that
   * identifies the view reference being shown.  It is different from the
   * view reference in that the values are all incorporated into a string to
   * allow using it as a parameter key.
   */
  public getViewReferenceId(specifier: ViewReferenceSpecifier = {}): string {
    let { volumeId, sliceIndex } = specifier;
    if (!volumeId) {
      const actorEntries = this.getActors();
      if (!actorEntries) {
        return;
      }
      // find the first image actor of instance type vtkVolume
      volumeId = actorEntries.find(
        (actorEntry) => actorEntry.actor.getClassName() === 'vtkVolume'
      )?.referencedId;
      if (!volumeId) {
        return;
      }
    }

    const currentIndex = this.getSliceIndex();
    sliceIndex ??= currentIndex;
    const { viewPlaneNormal } = this.getCamera();

    return getVolumeViewReferenceId({
      sliceIndex,
      viewPlaneNormal,
      volumeId,
    });
  }

  /** The time point of a dynamic volume, or undefined for a 3D volume. */
  private _getDimensionGroupNumber(
    volumeId = this.getVolumeId()
  ): number | undefined {
    const volume =
      volumeId && (cache.getVolume(volumeId) as IDynamicImageVolume);
    return volume?.isDynamicVolume?.()
      ? volume.dimensionGroupNumber
      : undefined;
  }

  private _addVolumeId(volumeId: string): void {
    this.volumeIds.add(volumeId);
  }

  abstract setBlendMode(
    blendMode: BlendModes,
    filterActorUIDs?: string[],
    immediate?: boolean
  ): void;

  abstract setSlabThickness(
    slabThickness: number,
    filterActorUIDs?: string[]
  ): void;

  abstract resetSlabThickness(): void;

  abstract resetProperties(volumeId?: string): void;

  /**
   * Returns an array of all volumeIds currently in the viewport.
   *
   * @returns An array of strings representing all volumeIds.
   */
  public getAllVolumeIds(): string[] {
    return Array.from(this.volumeIds);
  }

  private _configureRenderingPipeline() {
    const isContextPool = isContextPoolRenderingEngine();

    for (const key in this.renderingPipelineFunctions) {
      if (
        Object.prototype.hasOwnProperty.call(
          this.renderingPipelineFunctions,
          key
        )
      ) {
        const functions = this.renderingPipelineFunctions[key];

        this[key] = isContextPool ? functions.contextPool : functions.tiled;
      }
    }
  }

  protected renderingPipelineFunctions = {
    worldToCanvas: {
      tiled: this.worldToCanvasTiled,
      contextPool: this.worldToCanvasContextPool,
    },
    canvasToWorld: {
      tiled: this.canvasToWorldTiled,
      contextPool: this.canvasToWorldContextPool,
    },
    getVtkDisplayCoords: {
      tiled: this.getVtkDisplayCoordsTiled,
      contextPool: this.getVtkDisplayCoordsContextPool,
    },
    getRenderer: {
      tiled: this.getRendererTiled,
      contextPool: this.getRendererContextPool,
    },
  };
}

/** Checks of a vector is compatible with the view plane normal */
function isCompatible(viewPlaneNormal: Point3, vector: Point3) {
  return !vector || isEqual(vec3.dot(viewPlaneNormal, vector), 0);
}

export default BaseVolumeViewport;
