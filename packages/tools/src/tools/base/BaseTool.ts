import {
  cache,
  displaySetRegistry,
  metaData,
  utilities as csUtils,
  viewportHasPan,
  viewportHasZoom,
} from '@cornerstonejs/core';
import type { Types, PlanarViewport, VideoViewport } from '@cornerstonejs/core';
import ToolModes from '../../enums/ToolModes';
import Events from '../../enums/Events';
import {
  MOUSE_PROXIMITY,
  TOUCH_PROXIMITY,
  TOUCH_TAP_MAX_CANVAS_DISTANCE,
  TOUCH_TAP_TOLERANCE_MS,
} from '../../utilities/touch/constants';
import { released } from '../../display/lifetime';
import { recordGesture } from '../../stateManagement/editHistory';
import { drawsVolume } from '../../internal/viewportDrawing';
import {
  applyViewportFraming,
  getViewportFraming,
  getViewportZoomPan,
} from '../../utilities/viewportFraming';
import type StrategyCallbacks from '../../enums/StrategyCallbacks';
import type {
  EventTypes,
  InteractionTypes,
  ToolProps,
  PublicToolProps,
  ToolConfiguration,
  AnnotationData,
  MeasurementTargetCandidate,
} from '../../types';

const { DefaultHistoryMemo } = csUtils.HistoryMemo;

/** The fields of an `IDisplaySet` of `@cornerstonejs/metadata` used here. */
type TypedDisplaySet = {
  displaySetId?: string;
  imageIds?: readonly string[];
  /** The image ids of the files, where `imageIds` has one for each frame. */
  underlyingImageIds?: readonly string[];
  instances?: readonly Record<string, unknown>[];
};

/**
 * Abstract base class from which all tools derive.
 * Deals with cleanly merging custom and default configuration, and strategy
 * application.
 */
abstract class BaseTool {
  static toolName: string;
  /** Only findings belong to reads, filters, history and export. */
  static annotationKind: 'finding' | 'toolState' = 'finding';
  /** Limit temporary input (such as a model prompt) to its drawing viewport. */
  static viewportLocal = false;

  /**
   * Set to the tool that is currently drawing the active cursor.  This
   * will be either primary mouse button tool if no tool is currently
   * being directly interacted with, OR the tool that is directly interacted
   * with.  This logic ensures that there is only a single tool at a time
   * drawing, which prevents tools not getting mouse updates from over-writing
   * the cursor.
   *
   * - If the tool bound to the primary button is a cursor drawing tool,
   *   use that tool and there is NOT a tool currently drawing directly
   * - If there is a tool currently drawing directly, then that tool should
   *   display a cursor EVEN if it normally doesn't have a custom cursor
   * - When a tool finishes drawing direct, it should stop being the active
   *   cursor tool unless it is also the primary tool
   */
  public static activeCursorTool;

  /**
   * Canvas-pixel radius used to hit-test annotations and handles for touch
   * interactions. A fingertip covers far more screen than a cursor hotspot,
   * so touch targets are much larger than {@link BaseTool.MOUSE_PROXIMITY}.
   * Tools that need to widen an in-draw target for touch should use this
   * rather than restating the number.
   */
  public static readonly TOUCH_PROXIMITY = TOUCH_PROXIMITY;

  /**
   * Canvas-pixel radius used to hit-test annotations and handles for mouse
   * interactions.
   */
  public static readonly MOUSE_PROXIMITY = MOUSE_PROXIMITY;

  /**
   * Maximum canvas-pixel distance a gesture may travel and still be counted
   * as a tap by the touch start listener. Tools that commit a gesture on
   * TOUCH_END need this to recognize the trailing TOUCH_TAP echo.
   */
  public static readonly TOUCH_TAP_MAX_CANVAS_DISTANCE =
    TOUCH_TAP_MAX_CANVAS_DISTANCE;

  /**
   * Window in milliseconds within which successive taps are aggregated into a
   * single multi-tap TOUCH_TAP. The tap is emitted one tolerance after the
   * chain's last touchend.
   */
  public static readonly TOUCH_TAP_TOLERANCE_MS = TOUCH_TAP_TOLERANCE_MS;

  /** Supported Interaction Types - currently only Mouse */
  public supportedInteractionTypes: InteractionTypes[];

  /**
   * Whether this tool implements its own handling for touch points that arrive
   * after a gesture has already started.
   *
   * When false (the default), an extra finger during an in-progress gesture
   * releases the tool through `cancel()` so the gesture can re-resolve to the
   * tool bound to the new finger count - normally pinch zoom or multi-finger
   * scroll. See `releaseToolForMultiTouchGesture`.
   *
   * Multi-part tools set this to true: cancelling them would discard points
   * the user has already placed, and they instead ignore the extra finger for
   * the duration of the gesture. Declaring it also keeps the manipulation
   * tools reachable, since the dispatcher bypasses the interaction guard for
   * such tools rather than clearing it.
   */
  public handlesMultiTouchGestures = false;
  /**
   * The configuration for this tool.
   * IBaseTool contains some default configuration values, and you can use
   * configurationTyped to get the typed version of this.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public configuration: Record<string, any>;
  public get configurationTyped() {
    return <ToolConfiguration>this.configuration;
  }

  /** ToolGroup ID the tool instance belongs to */
  public toolGroupId: string;
  /** Tool Mode - Active/Passive/Enabled/Disabled/ */
  public mode: ToolModes;
  /** Primary tool - this is set to true when this tool is primary */
  public isPrimary = false;

  /**
   * A memo recording the starting state of a tool.  This will be updated
   * as changes are made, and reflects the fact that a memo has been created.
   */
  protected memo: csUtils.HistoryMemo.Memo;

  /**
   * Has the defaults associated with the base tool.
   */
  static defaults = {
    configuration: {
      strategies: {},
      defaultStrategy: undefined,
      activeStrategy: undefined,
      strategyOptions: {},
    },
  };

  constructor(toolProps: PublicToolProps, defaultToolProps: ToolProps) {
    const mergedDefaults = BaseTool.mergeDefaultProps(
      BaseTool.defaults,
      defaultToolProps
    );

    const initialProps = csUtils.deepMerge(mergedDefaults, toolProps);

    const {
      configuration = {},
      supportedInteractionTypes,
      toolGroupId,
    } = initialProps;

    this.toolGroupId = toolGroupId;
    this.supportedInteractionTypes = supportedInteractionTypes || [];
    this.configuration = Object.assign({}, configuration);
    this.mode = ToolModes.Disabled;
  }

  /**
   * Does a deep merge of property options.  Allows extending the default values
   * for a child class.
   *
   * @param defaultProps - this is a base set of defaults to merge into
   * @param additionalProps - the additional properties to merge into the default props
   *
   * @returns defaultProps if additional props not defined, or a merge into a new object
   *     containing additionalProps adding onto and overriding defaultProps.
   */
  public static mergeDefaultProps(defaultProps = {}, additionalProps?) {
    if (!additionalProps) {
      return defaultProps;
    }
    return csUtils.deepMerge(defaultProps, additionalProps);
  }

  /**
   * A function generator to test if the target id is the desired one.
   * Used for deciding which set of cached stats is appropriate to display
   * for a given viewport.
   *
   * This relies on the fact that the target id contains a substring which is the
   * desired volume id when the target is a volume.
   * It is also possible to use series query parameters such as `/series/{seriesUID}/`
   * to generate specific series selections within a stack viewport.
   *
   * @deprecated Use the `targetsFilter` configuration option with
   * `measurementTargetFilters.forId` instead.
   */
  public static isSpecifiedTargetId(desiredVolumeId: string) {
    // imageId including the target id is a proxy for testing if the
    // image id is a member of that volume.  This may need to be fixed in the
    // future to add more criteria.
    return (_viewport, { targetId }) => {
      // target ids contain the base information for the volume, so allow specifying
      // preference by desiredVolumeId
      return targetId.includes(desiredVolumeId);
    };
  }

  /**
   * Newer method for getting the tool name as a property
   */
  public get toolName() {
    return this.getToolName();
  }

  /**
   * Returns the name of the tool
   * @returns The name of the tool.
   */
  public getToolName(): string {
    // Since toolName is static we get it from the class constructor
    return (<typeof BaseTool>this.constructor).toolName;
  }

  /**
   * Applies the active strategy function to the enabled element with the specified
   * operation data.
   * @param enabledElement - The element that is being operated on.
   * @param operationData - The data that needs to be passed to the strategy.
   * @returns The result of the strategy.
   */
  public applyActiveStrategy(
    enabledElement: Types.IEnabledElement,
    operationData: unknown
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): any {
    const { strategies, activeStrategy } = this.configuration;
    return strategies[activeStrategy]?.call(
      this,
      enabledElement,
      operationData
    );
  }

  /**
   * Applies the active strategy, with a given event type being applied.
   * The event type function is found by indexing it on the active strategy
   * function.
   *
   * @param enabledElement - The element that is being operated on.
   * @param operationData - The data that needs to be passed to the strategy.
   * @param callbackType - the type of the callback
   *
   * @returns The result of the strategy.
   */
  public applyActiveStrategyCallback(
    enabledElement: Types.IEnabledElement,
    operationData: unknown,
    callbackType: StrategyCallbacks | string,
    ...extraArgs
  ) {
    const { strategies, activeStrategy } = this.configuration;

    if (!strategies[activeStrategy]) {
      throw new Error(
        `applyActiveStrategyCallback: active strategy ${activeStrategy} not found, check tool configuration or spellings`
      );
    }

    return strategies[activeStrategy][callbackType]?.call(
      this,
      enabledElement,
      operationData,
      ...extraArgs
    );
  }

  /**
   * merges the new configuration with the tool configuration
   * @param configuration - toolConfiguration
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public setConfiguration(newConfiguration: Record<string, any>): void {
    this.configuration = csUtils.deepMerge(
      this.configuration,
      newConfiguration
    );
  }

  /**
   * Sets the active strategy for a tool. Strategies are
   * multiple implementations of tool behavior that can be switched by tool
   * configuration.
   *
   * @param strategyName - name of the strategy to be set as active
   */
  public setActiveStrategy(strategyName: string): void {
    this.setConfiguration({ activeStrategy: strategyName });
  }

  /**
   * Get the image that is displayed for the targetId in the cachedStats
   * which can be
   * * `imageId:<imageId>`
   * * `volumeId:<volumeId>`
   * * `videoId:<basePathForVideo>/frames/<frameSpecifier>`
   *
   * @param targetId - annotation targetId stored in the cached stats
   * @returns The image data for the target.
   */
  /**
   * Whether an interaction event came in through the touch pipeline rather
   * than the mouse pipeline.
   *
   * Note this is a property of the *gesture*, not of the device: hybrid
   * hardware (touchscreen laptops, tablets with a mouse attached) delivers
   * both, so tools must branch on the event rather than on a device probe
   * such as `isMobile()`.
   *
   * @param evt - The interaction event, or undefined when a caller has no
   * event to attribute (treated as not-touch).
   */
  protected _isTouchInteraction(
    evt?: EventTypes.InteractionEventType
  ): boolean {
    const eventName = evt?.detail?.eventName;
    return (
      eventName === Events.TOUCH_START ||
      eventName === Events.TOUCH_START_ACTIVATE ||
      eventName === Events.TOUCH_DRAG ||
      eventName === Events.TOUCH_END ||
      eventName === Events.TOUCH_TAP ||
      eventName === Events.TOUCH_PRESS
    );
  }

  protected getTargetImageData(
    targetId: string
  ): Types.IImageData | Types.CPUIImageData {
    // A configured filter can keep no target on a viewport. The tools then keep
    // an empty result under the text of the missing id, and draw no values.
    if (!targetId || targetId === 'undefined') {
      return;
    }

    if (targetId.startsWith('imageId:')) {
      const imageId = targetId.split('imageId:')[1];
      const imageURI = csUtils.imageIdToURI(imageId);
      let viewports = csUtils.getViewportsWithImageURI(imageURI);

      if (!viewports || !viewports.length) {
        return;
      }

      viewports = viewports.filter((viewport) => {
        return viewport.getCurrentImageId() === imageId;
      });

      if (!viewports || !viewports.length) {
        return;
      }

      return (viewports[0] as PlanarViewport).getImageData();
    } else if (targetId.startsWith('volumeId:')) {
      const volumeId = csUtils.getVolumeId(targetId);
      // The image data of the volume comes from a viewport that draws from
      // the volume; one that draws the same images as they are has the image
      // data of the image on display.
      const viewports = csUtils
        .getViewportsWithVolumeId(volumeId)
        .filter((pane) => drawsVolume(pane, volumeId));

      if (!viewports || !viewports.length) {
        return;
      }

      // Pass the volumeId so that a viewport displaying several volumes (eg
      // a fusion viewport) returns the image data of this target's volume
      // rather than of its first/default one - otherwise the statistics of
      // every target would be computed over the same (first) volume.
      const group = csUtils.getTargetDimensionGroup(targetId);
      const volume = cache.getVolume(volumeId);
      const viewport = viewports.find(
        (pane) => csUtils.getViewportDimensionGroup(pane, volume) === group
      );
      return (viewport as PlanarViewport)?.getImageData(volumeId);
    } else if (targetId.startsWith('videoId:')) {
      // Video id can be multi-valued for the frame information
      const imageURI = csUtils.imageIdToURI(targetId.split('videoId:')[1]);
      const viewports = csUtils.getViewportsWithImageURI(
        imageURI
      ) as VideoViewport[];

      // Two panes can show two frames of one video, so the pane that shows the
      // frame of the target is asked. Its frame has no pixels while the browser
      // cannot give them, during a seek for one: it is measured at a later draw.
      for (const viewport of viewports ?? []) {
        if (viewport.getViewReferenceId() !== targetId) {
          continue;
        }

        const image = viewport.getImageData();

        if (image?.voxelManager) {
          return image;
        }
      }

      return;
    } else if (targetId.startsWith('frameOfReference:')) {
      // An imported report can have statistics without a source image.
      return;
    } else {
      throw new Error(
        'getTargetIdImage: targetId must start with "imageId:" or "volumeId:"'
      );
    }
  }

  /**
   * Get the target Id for the viewport which will be used to store the cached
   * statistics scoped to that target in the annotations.
   * In stack mode, targetId is usually derived from the imageId.
   * In volume mode, it's derived from the volumeId.
   *
   * This is the primary (first) entry of {@link getMeasurementTargets}, so it
   * honours the `targetsFilter` tool configuration - configuring, for
   * example, `measurementTargetFilters.forModality('PT')` makes the PT volume of a
   * fusion viewport the target the statistics are stored/read for.
   *
   * @param viewport - viewport to get the targetId for
   * @param data - Optional: The annotation's data object, containing cachedStats.
   * @returns targetId, or undefined when a configured filter selects no
   *   targets for this viewport
   */
  protected getTargetId(
    viewport: Types.IViewport,
    data?: AnnotationData
  ): string | undefined {
    return this.getMeasurementTargets(viewport, data)[0];
  }

  /**
   * Gets the array of targetIds the tool should compute and display
   * measurement statistics for on the given viewport.
   *
   * The targets are selected by the `targetsFilter` tool configuration
   * option (see {@link measurementTargetFilters} for ready made filters).
   * The filter receives the viewport's candidate display sets and the
   * viewport, and returns the subset to measure.
   *
   * Each returned targetId reuses an existing cachedStats key when
   * statistics were already computed for the same volume (possibly by a
   * different viewport), and is otherwise the view reference id of this
   * viewport for that volume - so a single fusion viewport can seed and
   * compute the statistics of every filtered target itself, even when no
   * other viewport has computed them.
   *
   * A configured filter's result is authoritative: when it returns no
   * candidates (eg a PT-only filter on a CT viewport, or the default
   * `allPixelData` filter when only a SEG is shown), an empty array is
   * returned and no statistics are computed or displayed.
   *
   * The deprecated `isPreferredTargetId` configuration is honoured before
   * the filter, so existing configurations keep their behaviour.  When
   * neither selects anything and no filter is configured, the viewport's
   * default view reference id is the single target.
   *
   * **Multi-target selection only works for volumes displayed on screen**
   *
   * TODO: Fix this for other fusion types on stack and also for inclusion
   * of annotation measurements which are not currently on screen.
   */
  protected getMeasurementTargets(
    viewport: Types.IViewport,
    data?: AnnotationData
  ): string[] {
    const { targetsFilter, isPreferredTargetId } = this.configurationTyped;

    // Legacy option (deprecated) choosing the preferred target from already
    // computed stats.  Checked first so configurations predating
    // targetsFilter keep working even for tools with a default filter.
    if (isPreferredTargetId && data?.cachedStats) {
      for (const [targetId, cachedStat] of Object.entries(data.cachedStats)) {
        if (targetId.startsWith('volumeId:')) {
          const volume = cache.getVolume(csUtils.getVolumeId(targetId));
          if (
            volume &&
            csUtils.getTargetDimensionGroup(targetId) !==
              csUtils.getViewportDimensionGroup(viewport, volume)
          )
            continue;
        }
        if (isPreferredTargetId(viewport, { targetId, cachedStat })) {
          return [targetId];
        }
      }
    }

    if (targetsFilter) {
      const candidates = this.getMeasurementTargetCandidates(viewport, data);
      const options = {
        viewport,
        configuration: this.configurationTyped,
        data,
      };
      return targetsFilter(candidates, options).map(
        (candidate) => candidate.targetId
      );
    }

    // An enabled viewport may have no source yet, including during an
    // asynchronous replacement. A missing reference means no targets,
    // just like a configured filter returning an empty list.
    const defaultTargetId = viewport.getViewReferenceId?.();
    return defaultTargetId ? [defaultTargetId] : [];
  }

  /**
   * Builds the list of candidate measurement targets for the given viewport:
   * one per volume actor being displayed (including segmentation
   * representations, which carry a `representationUID` and are excluded by
   * the default filter rather than skipped here), falling back to a single
   * candidate for the default view reference when there are none.  The
   * candidates are what the
   * `targetsFilter` tool configuration chooses from - each carries the
   * display set related parameters (display set, uid, exemplar instance and
   * index) where they are known.
   *
   * The candidate modality is taken from the display set where available -
   * the exemplar instance or volume metadata for volume backed candidates,
   * or the registered display set of the viewport for the fallback
   * candidate.  When the display set is unknown (eg a stack viewport using
   * the legacy set image ids), the candidate has none of the display set
   * fields, and filters can choose whether to include it based on that.
   *
   * When the annotation already has a cachedStats entry for a candidate's
   * volume (possibly created by another viewport with a different view
   * reference), the existing key is reused as the targetId so statistics are
   * shared rather than recomputed per view.
   */
  protected getMeasurementTargetCandidates(
    viewport: Types.IViewport,
    data?: AnnotationData
  ): MeasurementTargetCandidate[] {
    const candidates: MeasurementTargetCandidate[] = [];
    const displaySets = BaseTool.getViewportDisplaySets(viewport);
    const source = displaySets.find(({ isSource }) => isSource);
    const sourceTargetId = source && viewport.getViewReferenceId?.();
    const actors = (viewport as PlanarViewport).getActors?.() || [];
    for (let index = 0; index < actors.length; index++) {
      const { displaySetId, referencedId, representationUID } = actors[index];
      // Skip actors not derived from a cached volume (tool/canvas actors).
      // Segmentation representations (labelmaps etc) are kept as candidates
      // and carry their representationUID, so that the configured
      // targetsFilter decides whether to include them - excluding
      // segmentations is the job of the (default) filter, not baked in here.
      if (!referencedId) {
        continue;
      }
      const volume = cache.getVolume(referencedId);
      if (!volume) {
        continue;
      }
      // A registration needs no volume id, and the mount can use another one,
      // so the actor or else the viewport says whose volume this is.
      const mountedId =
        displaySetId ??
        (viewport as PlanarViewport).getDisplaySetIdForVolumeId?.(referencedId);
      // A viewport that draws the acquired images measures the one that it
      // shows, also after another viewport made a volume of the series.
      const isImageOnDisplay =
        !!mountedId &&
        mountedId === source?.displaySetId &&
        sourceTargetId?.startsWith('imageId:');
      const targetId = isImageOnDisplay
        ? sourceTargetId
        : BaseTool.findCachedStatsTargetId(
            data,
            referencedId,
            csUtils.getViewportDimensionGroup(viewport, volume)
          ) || viewport.getViewReferenceId?.({ volumeId: referencedId });
      if (!targetId) {
        continue;
      }
      const displaySetInfo = displaySets.find((displaySet) =>
        mountedId
          ? displaySet.displaySetId === mountedId
          : displaySet.volumeId === referencedId
      );
      const imageIds =
        displaySetInfo?.imageIds ??
        (volume.imageIds?.length ? volume.imageIds : undefined);
      const instance =
        displaySetInfo?.instance ?? BaseTool.getExemplarInstance(imageIds);
      candidates.push({
        targetId,
        referencedId,
        representationUID: representationUID as string,
        displaySet: displaySetInfo?.displaySet,
        displaySetId: displaySetInfo?.displaySetId,
        displaySetUID: displaySetInfo?.displaySetUID,
        instance,
        modality: (instance?.Modality as string) ?? volume.metadata?.Modality,
        imageIds,
        index,
      });
    }
    if (!candidates.length) {
      const targetId = viewport.getViewReferenceId?.();
      if (targetId) {
        // The view reference is the one of the source.
        const displaySetInfo = source ?? displaySets[0];
        candidates.push({
          targetId,
          index: 0,
          displaySet: displaySetInfo?.displaySet,
          displaySetId: displaySetInfo?.displaySetId,
          displaySetUID: displaySetInfo?.displaySetUID,
          instance: displaySetInfo?.instance,
          modality: displaySetInfo?.modality,
          imageIds: displaySetInfo?.imageIds,
        });
      }
    }
    return candidates;
  }

  /**
   * Resolves the display sets a viewport is displaying, when known.
   * A display set that is registered as an `IDisplaySet` of
   * `@cornerstonejs/metadata` (it names its `displaySetId`) is that display
   * set, also when others share its images. A plain registration of images
   * takes the `IDisplaySet` that has all of them, if there is one (see
   * `findTypedDisplaySet`). A display set id with no registration (a video or
   * an ECG shown by its image id) has no display set, so its candidates carry
   * no display set fields.
   */
  protected static getViewportDisplaySets(viewport: Types.IViewport): Array<{
    /** The id that the viewport shows the display set under. */
    displaySetId: string;
    /** Whether it is the source of the viewport. */
    isSource?: boolean;
    displaySetUID: string;
    displaySet?: unknown;
    instance?: Record<string, unknown>;
    imageIds?: string[];
    volumeId?: string;
    modality?: string;
  }> {
    const displaySets = (
      viewport as unknown as {
        getDisplaySets?: () => Array<{
          displaySetId: string;
          options?: { role?: string };
        }>;
      }
    ).getDisplaySets?.();
    if (!displaySets?.length) {
      return [];
    }
    return displaySets.map(({ displaySetId, options }) => {
      const registryEntry = displaySetRegistry.get(displaySetId);
      const registeredImageIds = registryEntry?.imageIds;
      const typedDisplaySet = registryEntry?.displaySetId
        ? (registryEntry as TypedDisplaySet)
        : BaseTool.findTypedDisplaySet(registeredImageIds);
      const imageIds = typedDisplaySet?.imageIds?.length
        ? Array.from(typedDisplaySet.imageIds)
        : registeredImageIds;
      const registered = typedDisplaySet ?? registryEntry;
      const instance =
        typedDisplaySet?.instances?.[0] ??
        BaseTool.getExemplarInstance(imageIds);
      return {
        displaySetId,
        isSource: options?.role === 'source',
        displaySetUID: typedDisplaySet?.displaySetId ?? displaySetId,
        displaySet: registered,
        instance,
        imageIds,
        // The typed IDisplaySet owns the rich metadata, while the registry
        // entry carries the volume binding used to match viewport
        // actors back to that display set.
        volumeId: registryEntry?.volumeId,
        modality:
          (instance?.Modality as string) ??
          (imageIds?.length
            ? (metaData.get('generalSeriesModule', imageIds[0])?.modality as
                | string
                | undefined)
            : undefined),
      };
    });
  }

  /**
   * The `IDisplaySet` of images that are registered with no display set of
   * their own. `registerDisplaySetMetadata` stores it under image ids. Several
   * display sets can share images, and the last one keeps the image id, so
   * only a display set that has all of the images counts, and of those the one
   * with the fewest others.
   */
  private static findTypedDisplaySet(
    imageIds: string[] | undefined
  ): TypedDisplaySet | undefined {
    if (!imageIds?.length) {
      return;
    }
    const candidates = new Set<TypedDisplaySet>(
      [
        metaData.get('displaySetModule', imageIds[0]),
        ...displaySetRegistry
          .findIds(imageIds[0])
          .map((displaySetId) => displaySetRegistry.get(displaySetId)),
      ].filter((displaySet) => displaySet?.displaySetId)
    );
    let closest: TypedDisplaySet | undefined;
    let fewest = Infinity;
    for (const displaySet of candidates) {
      for (const ids of [displaySet.imageIds, displaySet.underlyingImageIds]) {
        if (!(ids?.length < fewest)) {
          continue;
        }
        const own = new Set(ids);
        if (imageIds.every((imageId) => own.has(imageId))) {
          closest = displaySet;
          fewest = ids.length;
        }
      }
    }
    return closest;
  }

  /**
   * Resolves an exemplar (first) instance - naturalized DICOM metadata -
   * from the image ids of a display set/volume, when available.
   */
  protected static getExemplarInstance(
    imageIds?: string[]
  ): Record<string, unknown> | undefined {
    if (!imageIds?.length) {
      return;
    }
    return metaData.get('instance', imageIds[0]) as
      | Record<string, unknown>
      | undefined;
  }

  /**
   * Finds an existing cachedStats key for the given referenced volume id, if
   * statistics were already computed for that volume - the keys are view
   * reference ids of the form `volumeId:<volumeId>?...`, so entries created
   * by other viewports (with a different slice/orientation) still match.
   */
  protected static findCachedStatsTargetId(
    data: AnnotationData | undefined,
    referencedId: string,
    dimensionGroupNumber?: number
  ): string | undefined {
    if (!data?.cachedStats) {
      return;
    }
    return Object.keys(data.cachedStats).find(
      (key) =>
        key.startsWith('volumeId:') &&
        csUtils.getVolumeId(key) === referencedId &&
        csUtils.getTargetDimensionGroup(key) === dimensionGroupNumber
    );
  }

  /**
   * Ensures a cachedStats entry exists for every measurement target, so that
   * the tool stats calculators (which iterate the cachedStats keys) compute
   * statistics for each of them.  This is what allows a single fusion
   * viewport to compute the statistics of several display sets at once, even
   * when no other viewport has computed them.
   *
   * @param data - the annotation data containing the cachedStats
   * @param targetIds - the targets to seed (see getMeasurementTargets)
   * @param needsUpdate - optional test flagging an existing entry as
   *   incomplete (eg hydrated annotations missing units) and needing to be
   *   recalculated
   * @returns true if any entry was added or flagged, meaning the stats need
   *   to be (re)calculated
   */
  protected ensureCachedStatsTargets(
    data: AnnotationData,
    targetIds: string[],
    needsUpdate?: (stats) => boolean
  ): boolean {
    let missing = false;
    const cachedStats = (data.cachedStats ??= {}) as Record<string, unknown>;
    for (const targetId of targetIds) {
      const stats = cachedStats[targetId];
      if (!stats || needsUpdate?.(stats)) {
        cachedStats[targetId] = {};
        missing = true;
      }
    }
    return missing;
  }

  /**
   * The recompute gate of the ROI tools: true when a cachedStats entry must
   * be computed from the handles before it is shown.
   *
   * - A stored entry (eg restored from an SR) that has its unit and every
   *   statistic in statKeys is shown as stored, and is not recomputed.
   * - A stored entry with a missing unit or statistic (eg an SR written
   *   before the intensity statistics were stored) is recomputed, and the
   *   computed entry replaces it as a whole, so values are never mixed.
   * - A computed entry has a statsArray, so a statistic that the tool could
   *   not compute (eg mean outside the image) does not recompute it again.
   *
   * An edit sets annotation.invalidated, which the tools recompute apart
   * from this gate.  A tool that computes the stats of an annotation that is
   * not invalidated sends the StatsUpdated event itself, because
   * _calculateCachedStats sends it only for an invalidated annotation.
   *
   * Known limitation: a restored Rectangle/Elliptical ROI outside the image
   * never gets a statsArray, so it reruns the calculation on every render;
   * that pass returns at the bounds test, before sampling.  Record an
   * "outside for this geometry" state if it ever shows up in a profile.
   *
   * @param stats - the cachedStats entry of one target
   * @param unitKey - the unit that every entry of the tool has
   * @param statKeys - the statistics that a complete entry has
   */
  protected statsNeedUpdate = (
    stats,
    unitKey = 'areaUnit',
    statKeys: string[] = ['mean', 'max', 'stdDev']
  ): boolean =>
    stats?.[unitKey] == null ||
    (!stats.statsArray && statKeys.some((key) => stats[key] == null));

  /**
   * Creates a zoom/pan memo that remembers the original zoom/pan position for
   * the given viewport. A viewport of any family is read and restored
   * through the projection service. A viewport that the projection service
   * knows and that has no zoom there, as a 3D viewport that shows nothing,
   * gets no memo. The zoom and pan members are for a viewport that the
   * projection service does not know.
   */
  public static createZoomPanMemo(viewport) {
    if (released(viewport)) return;
    const zoomPan = getViewportZoomPan(viewport);
    if (
      !zoomPan &&
      (getViewportFraming(viewport) ||
        !viewportHasPan(viewport) ||
        !viewportHasZoom(viewport))
    ) {
      return;
    }

    const state = zoomPan
      ? { pan: zoomPan.pan, zoom: zoomPan.zoom }
      : { pan: viewport.getPan(), zoom: viewport.getZoom() };
    const owner = new WeakRef(viewport);
    const current = () => {
      const live = owner.deref();
      return released(live) ? undefined : live;
    };
    const zoomPanMemo = {
      restoreMemo: () => {
        const target = current();
        if (!target) return;
        const values = zoomPan
          ? getViewportZoomPan(target)
          : { pan: target.getPan(), zoom: target.getZoom() };
        if (!values) return;
        if (zoomPan) {
          applyViewportFraming(target, state);
        } else {
          target.setZoom(state.zoom);
          target.setPan(state.pan);
        }
        target.render?.();
        state.pan = values.pan;
        state.zoom = values.zoom;
      },
    };
    DefaultHistoryMemo.push({
      ...zoomPanMemo,
      canRestore: () => {
        const live = current();
        if (!live) return 'retired';
        return !zoomPan || !!getViewportZoomPan(live);
      },
    });
    return zoomPanMemo;
  }

  /**
   * This clears and edit memo storage to allow for further history functions
   * to be called.  Calls the complete function if present, and pushes the
   * memo to the history memo stack.
   *
   * This should be called when a tool has finished making a change which should be
   * separated from future/other changes in terms of the history.
   * Usually that means on endCallback (mouse up), but some tools also make changes
   * on the initial creation of an object or have alternate flows and the doneEditMemo
   * has to be called on mouse down or other initiation events to ensure that new
   * changes are correctly recorded.
   *
   * If the tool has no end callback, then the doneEditMemo is called from the
   * pre mouse down callback.  See ZoomTool for an example of this usage.
   */
  public doneEditMemo() {
    recordGesture(this.memo);
    this.memo = null;
  }

  /** Starts a group recording of history memo, so that with a single undo you can undo multiple actions that are related to each other */
  public static startGroupRecording() {
    DefaultHistoryMemo.startGroupRecording();
  }

  /** Ends a group recording of history memo */
  public static endGroupRecording() {
    DefaultHistoryMemo.endGroupRecording();
  }

  /**
   * Calculates the length between two index coordinates using the calibrate
   * information for scaling information.
   * @param closed - set to true to calculate the closed length,
   *    including the line between the first/last index
   */
  public static calculateLengthInIndex(calibrate, indexPoints, closed = false) {
    const scale = calibrate?.scale || 1;
    const scaleY = calibrate?.scaleY || scale;
    const scaleZ = calibrate?.scaleZ || scale;
    let length = 0;
    const count = indexPoints.length;
    const start = closed ? 0 : 1;
    let lastPoint = closed ? indexPoints[count - 1] : indexPoints[0];
    for (let i = start; i < count; i++) {
      const point = indexPoints[i];
      const dx = (point[0] - lastPoint[0]) / scale;
      const dy = (point[1] - lastPoint[1]) / scaleY;
      const dz = (point[2] - lastPoint[2]) / scaleZ;
      length += Math.sqrt(dx * dx + dy * dy + dz * dz);
      lastPoint = point;
    }
    return length;
  }

  /**
   * Return true if all the index points are within the dimensions provided.
   */
  public static isInsideVolume(dimensions, indexPoints) {
    const { length: count } = indexPoints;
    for (let i = 0; i < count; i++) {
      if (!csUtils.indexAlmostWithinDimensions(indexPoints[i], dimensions)) {
        return false;
      }
    }
    return true;
  }
}

// Note: this is a workaround since terser plugin does not support static blocks
// yet and we can't easily say static toolName = "BaseTool" in the class definition.
BaseTool.toolName = 'BaseTool';
export default BaseTool;
