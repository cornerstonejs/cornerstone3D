import type { Types } from '@cornerstonejs/core';
import {
  utilities,
  eventTarget,
  Enums,
  triggerEvent,
  cache,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import type { Types as cstTypes } from '@cornerstonejs/tools';

import {
  segmentation as cstSegmentation,
  LabelmapBaseTool,
} from '@cornerstonejs/tools';
import { Events as aiEvents } from './enums';
import {
  MarkerIncludeTool,
  MarkerExcludeTool,
  BoxPromptTool,
} from './PromptTools';
import { ofThisPhase } from './utils/ofThisPhase';
import { projectPrompts } from './utils/projectPrompts';
import { propagationPoints } from './utils/propagationPoints';
import { predictedVoxels } from './utils/predictedVoxels';
import getOrtWasmPaths from './utils/getOrtWasmPaths';

const { strategies } = cstSegmentation;
const { fillInsideCircle } = strategies;

// @ts-ignore
import ort from 'onnxruntime-web/webgpu';
import { vec3 } from 'gl-matrix';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.aiLog.getLogger(
  'ONNXSegmentationController'
);

const { annotation } = cornerstoneTools;
const { state: annotationState } = annotation;
const { Events } = Enums;
const { ChangeTypes, Events: toolsEvents } = cornerstoneTools.Enums;

const { filterAnnotationsForDisplay } = cornerstoneTools.utilities.planar;
type MaskRequest = ReturnType<LabelmapBaseTool['prepareMask']>;
type Prompt = cstTypes.Annotation;

/** An application can name a measurement tool for its prompts. Those records are
 * findings of a reader, so they never come and go with a mask. */
const isMarker = (record: Prompt) => record.collectionId === undefined;
const toolOf = (record: Prompt) => record.metadata.toolName;
const markerTools = [MarkerIncludeTool, MarkerExcludeTool, BoxPromptTool].map(
  ({ toolName }) => toolName
);

function promptKey(annotations: Prompt[]) {
  return JSON.stringify(
    annotations.map((a) => [
      a.annotationUID,
      a.metadata.toolName,
      a.data.handles.points,
    ])
  );
}
const promptEvents = [
  toolsEvents.ANNOTATION_ADDED,
  toolsEvents.ANNOTATION_MODIFIED,
  toolsEvents.ANNOTATION_COMPLETED,
  toolsEvents.ANNOTATION_REMOVED,
];

export type ModelType = {
  name: string;
  key: string;
  url: string;
  size: number;
  opt?: Record<string, unknown>;
};

/**
 * clone tensor
 */
function cloneTensor(t) {
  return new ort.Tensor(t.type, Float32Array.from(t.data), t.dims);
}

/*
 * create feed for the original facebook model
 */
function feedForSam(emb, points, labels, modelSize = [1024, 1024]) {
  const maskInput = new ort.Tensor(
    new Float32Array(256 * 256),
    [1, 1, 256, 256]
  );
  const hasMask = new ort.Tensor(new Float32Array([0]), [1]);
  const originalImageSize = new ort.Tensor(new Float32Array(modelSize), [2]);
  const pointCoords = new ort.Tensor(new Float32Array(points), [
    1,
    points.length / 2,
    2,
  ]);
  const pointLabels = new ort.Tensor(new Float32Array(labels), [
    1,
    labels.length,
  ]);

  const key = (emb.image_embeddings && 'image_embeddings') || 'embeddings';
  return {
    image_embeddings: cloneTensor(emb[key]),
    point_coords: pointCoords,
    point_labels: pointLabels,
    mask_input: maskInput,
    has_mask_input: hasMask,
    orig_im_size: originalImageSize,
  };
}

/** One run of the decoder. A mask that has to wait keeps it. */
type Answer = {
  decoder: unknown;
  /** A copy, because a run can take the buffers of its input away. */
  input: ReturnType<typeof feedForSam>;
  result;
  generation: number;
};

/** Whether the decoder would get the same numbers again, all of them. */
function sameInput(
  one: Record<string, ort.Tensor>,
  other: Record<string, ort.Tensor>
) {
  return Object.entries(one).every(([name, { type, dims, data }]) => {
    const tensor = other[name];
    if (type !== tensor.type || String(dims) !== String(tensor.dims))
      return false;
    for (let i = 0; i < data.length; i++)
      if (!Object.is(data[i], tensor.data[i])) return false;
    return data.length === tensor.data.length;
  });
}

/*
    Create a function which will be passed to the promise
    and resolve it when FileReader has finished loading the file.
  */
function getBuffer(fileData) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.readAsArrayBuffer(fileData);
    reader.onload = function () {
      const arrayBuffer = reader.result as ArrayBuffer;
      const bytes = new Float32Array(arrayBuffer);
      resolve(bytes);
    };
  });
}

export enum Loggers {
  Log = 'status',
  Encoder = 'encoder',
  Decoder = 'decoder',
}

type LogListener = (message: string, ...args: unknown[]) => void;

/**
 * The ONNXController handles the interaction between CS3D viewports and ONNX segmentation
 * models to allow segmentation of volume and stack viewports using browser local
 * data models.  The process is that a particular view of the viewport is rendered
 * using the loadImageToCanvas to generate the required model size.  This will render
 * without annotations/segmentation.  Then, this view is passed to the encoder model which
 * transforms the data into a set of information about the overall image.  This encoding
 * can take a while, so it is cached.
 *
 * To generate segmentations, the encoded model data is combined with information from the
 * user in the form of annotations on the image to include or exclude regions from the segmentation,
 * and allow the segmentation to be guided.
 *
 * Once the segmentation data has been generated, it is converted from the overlay/bitmap model into
 * a CS3D segmentation map, in the segment index currently being worked on.
 *
 * The encoded model data is stored in browser local storage, and each model
 *  typically consumes about 4 mb per frame.  The path for the storage is
 * based on the target id and the study/series/instance attributes.  That
 * path is:
 *
 * `<modelName>/<studyUID>/<seriesUID>/<filePath>`
 * where the file path is the instance UID, or a made up name based on the
 * slice index and view normal for orthographic images.
 *
 * For encoding images, there are two sessions to consider.  The currently
 * displaying session has information about the image being worked on, while a
 * second session allows encoding images not being currently viewed.  This allows
 * for background encoding of images.  However, note the library does NOT allow
 * encoding two images at the same time, it is merely that two images can be
 * queued up for encoding at the same time and can have non-overlapping results.
 */
export default class ONNXSegmentationController {
  /** Default name for a tool for inclusion points */
  public static MarkerInclude = MarkerIncludeTool.toolName;
  /** Default name for a tool for exclusion points */
  public static MarkerExclude = MarkerExcludeTool.toolName;
  /** Default name for a tool for box prompt */
  public static BoxPrompt = BoxPromptTool.toolName;

  /** Some viewport options for loadImageToCanvas */
  public static viewportOptions = {
    displayArea: {
      storeAsInitialCamera: true,
      // Use nearest neighbour for better results on the model
      interpolationType: Enums.InterpolationType.NEAREST,
      imageArea: [1, 1],
      imageCanvasPoint: {
        // TODO - fix this so top left corner works
        imagePoint: [0.5, 0.5],
        canvasPoint: [0.5, 0.5],
      },
    } as Types.DisplayArea,
    background: <Types.Point3>[0, 0, 0.2],
  };
  // the image size on canvas
  maxWidth = 1024;
  maxHeight = 1024;

  // the image size supported by the model
  modelWidth = 1024;
  modelHeight = 1024;

  tool: LabelmapBaseTool;
  private restoring = false;
  private inFlight?: string;
  /** The prompts on display at the last look. */
  private seen?: string;
  private retry = () => {
    if (
      !this.viewport ||
      this.viewport.isDestroyed ||
      !this.enabled ||
      this._autoSegmentMode
    )
      return;
    this.annotationsNeedUpdating = true;
    this.updateAnnotations();
  };
  /**
   * Defines the URL endpoints and render sizes/setup for the various models that
   * can be used.
   */
  static MODELS = {
    sam_l: [
      {
        name: 'sam-l-encoder',
        url: '/sam_l/vit_l_encoder.onnx',
        size: 1224,
        key: 'encoder',
        feedType: 'images',
      },
      {
        name: 'sam-l-decoder',
        url: '/sam_l/vit_l_decoder.onnx',
        size: 17,
        key: 'decoder',
      },
    ],
    sam_h: [
      {
        name: 'sam-h-encoder',
        url: '/sam_h/vit_h_encoder.onnx',
        size: 18,
        key: 'encoder',
        feedType: 'images',
      },
      {
        name: 'sam-h-decoder',
        url: '/sam_h/vit_h_decoder.onnx',
        size: 1,
        key: 'decoder',
      },
    ],
  };

  public canvas = document.createElement('canvas');
  public canvasMask = document.createElement('canvas');

  /** Store other sessions to be used for next images. */
  private sessions = [];
  private config;
  private points = [];
  private labels = [];
  private worldPoints = new Array<Types.Point3>();
  private randomPoints;
  private _searchBreadth = 3;
  private loadingAI: Promise<unknown>;

  protected viewport;
  /** Counts the initViewport calls, so a decode can tell that it is stale. */
  private viewportGeneration = 0;
  protected excludeTool = ONNXSegmentationController.MarkerExclude;
  protected currentImage;
  private listeners: LogListener[] = [
    (message, ...args) => cs3dLogger.info(message, ...args),
  ];
  protected desiredImage = {
    imageId: null,
    sampleImageId: null,
    imageIndex: -1,
    decoder: null,
    encoder: null,
  };

  protected imageEncodings = new Map();
  protected sharedImageEncoding;
  protected boxRadius = 5;
  protected imageImageData;
  protected isGpuInUse = false;
  protected annotationsNeedUpdating = false;
  protected maskImageData;
  protected promptAnnotationTypes = [
    ONNXSegmentationController.MarkerInclude,
    ONNXSegmentationController.MarkerExclude,
    ONNXSegmentationController.BoxPrompt,
  ];
  private cachedPrompts = new WeakMap<Types.IViewport, Prompt[]>();
  private carried = new WeakMap<
    Types.IViewport,
    { key: string; mask?: ReadonlySet<number> }
  >();

  // autoSegment mode properties
  protected _enabled = false;
  protected _autoSegmentMode = false;
  protected imageIdsRunAgainst = new Map();
  protected numRandomPoints = 25; // Default number of random points to sample

  /**
   * Fill internal islands by size, and consider islands at the edge to
   * be included as internal.
   */
  protected islandFillOptions: {
    maxInternalRemove: number;
    fillInternalEdge: boolean;
  } = {
    maxInternalRemove: 16,
    fillInternalEdge: true,
  };

  /**
   * The p cutoff to apply, values p and above are included.
   * The values are pixel values, so 0 means everything, while 255 means
   * only certainly included.  A value of 64 seems reasonable as it omits low probability areas,
   * but most areas are >190 in actual practice.
   */
  protected pCutoff = 64;
  /**
   * Configure the ML Controller.  No parameters are required, and will default
   * to the basic set of controls using MarkerInclude/Exclude and the default SAM
   * model for segmentation.
   *
   * The plan is to add additional prompt types and default models which can be
   * applied, but this version is a simple/basic version.
   *
   * @param options - a set of options to configure this with
   *    * listeners - a set of functions to call to get log type feedback on the status of the segmentation
   *    * getPromptAnnotations - a function to get the annotations which are used as input to the AI segmentation
   *    * promptAnnotationTypes - a list of annotation type names to use to generate the prompts.  This is an
   *      alternate to the getPromptAnnotations
   *    * models - a set of model configurations to run - note these are added globally to the static models
   *    * modelName - the specific model name to choose.  Must exist in models.
   *    * autoSegmentMode - whether to enable autoSegment mode by default
   *    * numRandomPoints - the number of random points to sample for autoSegment mode
   */
  constructor(
    options: {
      listeners?: LogListener[];
      getPromptAnnotations?: (
        viewport?: Types.IViewport
      ) => cornerstoneTools.Types.Annotation[];
      promptAnnotationTypes?: string[];
      models?: Record<string, ModelType[]>;
      modelName?: string;
      islandFillOptions?: {
        maxInternalRemove?: number;
        fillInternalEdge?: boolean;
      };
      autoSegmentMode?: boolean;
      numRandomPoints?: number;
      searchBreadth?: number;
    } = {
      listeners: null,
      getPromptAnnotations: null,
      promptAnnotationTypes: null,
      models: null,
      modelName: null,
      islandFillOptions: {
        maxInternalRemove: 16,
        fillInternalEdge: true,
      },
      autoSegmentMode: false,
      numRandomPoints: 2,
      searchBreadth: 3,
    }
  ) {
    for (const Tool of [MarkerIncludeTool, MarkerExcludeTool, BoxPromptTool]) {
      cornerstoneTools.addTool(Tool);
    }
    if (options.listeners) {
      this.listeners = [...options.listeners];
    }
    if (options.getPromptAnnotations) {
      this.getPromptAnnotations = options.getPromptAnnotations;
    }
    this.promptAnnotationTypes =
      options.promptAnnotationTypes || this.promptAnnotationTypes;
    if (options.models) {
      Object.assign(ONNXSegmentationController.MODELS, options.models);
    }
    this.config = this.getConfig(options.modelName);

    // Ensure we have non-optional properties when assigning
    if (options.islandFillOptions) {
      this.islandFillOptions = {
        maxInternalRemove:
          options.islandFillOptions.maxInternalRemove ??
          this.islandFillOptions.maxInternalRemove,
        fillInternalEdge:
          options.islandFillOptions.fillInternalEdge ??
          this.islandFillOptions.fillInternalEdge,
      };
    }

    // Initialize autoSegment mode
    this._autoSegmentMode = options.autoSegmentMode || false;
    this.numRandomPoints = options.numRandomPoints || this.numRandomPoints;

    // Set search breadth for neighbor slices
    this._searchBreadth = options.searchBreadth || this._searchBreadth;
  }

  /**
   * Enable or disable the controller
   */
  public set enabled(enabled: boolean) {
    if (this._enabled !== enabled) this.viewportGeneration++;
    this._enabled = enabled;
    if (enabled && this.viewport) this.retry();
  }

  public get enabled() {
    return this._enabled;
  }

  /**
   * Enable or disable autoSegment mode
   */
  public set autoSegmentMode(enabled: boolean) {
    this._autoSegmentMode = enabled;
    // Automatically enable the controller when autoSegment mode is enabled
    if (enabled) {
      this._enabled = true;
    }
  }

  public get autoSegmentMode() {
    return this._autoSegmentMode;
  }

  /**
   * Set the number of random points to sample in autoSegment mode
   */
  public set numSamplePoints(num: number) {
    this.numRandomPoints = num;
  }

  /**
   * Loads the AI model.  This can take a while and will return a promise
   * which resolves when the model is completed.  If the model is already loaded,
   * then the promise returned will be resolved already.  Can safely be called multiple
   * times to allow starting the model load early, and then waiting for it when done.
   * The promise gives false when the model did not load, and a new call tries again.
   */
  public initModel(): Promise<unknown> {
    if (!this.loadingAI) {
      this.loadingAI = this.load();
    }
    return this.loadingAI;
  }

  public setPCutoff(cutoff: number) {
    this.pCutoff = cutoff;
    this.annotationsNeedUpdating = true;
    this.tryLoad();
  }

  /**
   * Connects a viewport up to get annotations and updates
   * Note that only one viewport at a time is permitted as the model needs to
   * load data about the active viewport.  This method will disconnect a previous
   * viewport automatically.
   *
   * The viewport needs an active labelmap segmentation to preview into; until
   * it has one, the controller encodes images but does not decode them (see
   * getActiveSegmentation).  A
   * tool which extends LabelmapBaseTool is used for setting the preview view
   * once the decode is completed.  This is provided as toolForPreview
   *
   * @param viewport - a viewport to listen for annotations and rendered events
   * @param toolForPreview - this tool is used to access the preview object and
   *     create a new preview instance.
   */
  public initViewport(viewport) {
    this.viewportGeneration++;
    const { desiredImage } = this;
    if (this.viewport) {
      this.disconnectViewport(this.viewport);
    }
    this.currentImage = null;
    // An earlier encode may still own the GPU, even after switching away
    // and back to exactly the same markers. Its result cannot satisfy this view.
    this.inFlight = undefined;
    // These are world points on the previous viewport's segmentation; decoding
    // them against this viewport would preview into a segmentation it lacks.
    this.randomPoints = [];
    this.viewport = viewport;
    this.annotationsNeedUpdating = true;

    const brushInstance = new LabelmapBaseTool(
      {},
      {
        configuration: {
          strategies: {
            FILL_INSIDE_CIRCLE: fillInsideCircle,
          },
          activeStrategy: 'FILL_INSIDE_CIRCLE',
          preview: {
            enabled: true,
          },
        },
      }
    );

    this.tool = brushInstance;

    desiredImage.imageId =
      viewport.getCurrentImageId?.() || viewport.getViewReferenceId();
    if (desiredImage.imageId?.startsWith('volumeId:')) {
      desiredImage.sampleImageId = this.getVolumeSampleImageId(viewport);
    } else {
      desiredImage.sampleImageId = desiredImage.imageId;
    }

    viewport.element.addEventListener(
      Events.IMAGE_RENDERED,
      this.viewportRenderedListener
    );
    if (!this._autoSegmentMode)
      for (const event of promptEvents) {
        eventTarget.addEventListener(event, this.annotationModifiedListener);
      }
    if (desiredImage.imageId) {
      this.tryLoad();
    }
  }

  public acceptPreview(element) {
    return this.tool?.acceptPreview(element) ?? false;
  }

  public rejectPreview(element) {
    return this.tool?.rejectPreview(element) ?? false;
  }

  restoreCachedPromptAnnotations(viewport: Types.IViewport) {
    return projectPrompts(
      this.cachedPrompts.get(viewport) ?? [],
      viewport.getViewReference()
    );
  }

  /** Cache only this pane's first include and exclude, never another reader's. */
  removePromptAnnotationsWithCache(viewport: Types.IViewport) {
    const records = this.getPromptAnnotations(viewport);
    const saved = [
      ONNXSegmentationController.MarkerInclude,
      ONNXSegmentationController.MarkerExclude,
    ]
      .map((name) => records.find((r) => r.metadata.toolName === name))
      .filter(Boolean);
    this.cachedPrompts.set(viewport, structuredClone(saved));
    this.clear(viewport);
    viewport.render();
  }

  /** Accept and advance as one history entry. The carry keeps its decoder
   * result across undo and redo, and remains provisional until accepted. */
  public interpolateScroll(viewport = this.viewport, dir = 1) {
    if (!this.tool || !viewport || viewport.isDestroyed) return false;
    const index = viewport.getCurrentImageIdIndex() + dir;
    const next =
      index >= 0 && index < viewport.getNumberOfSlices()
        ? viewport.getViewReference({ sliceIndex: index })
        : undefined;
    const records = this.getPromptAnnotations(viewport);
    const prompts = records.length
      ? records
      : (this.cachedPrompts.get(viewport) ?? []);
    if (!next || !prompts.length) return this.tool.advanceMask(viewport, next);
    // Crossing a phase boundary can still advance the view. Never seed the
    // other phase with the previous group's prompts.
    if (
      next.dimensionGroupNumber !==
        viewport.getViewReference().dimensionGroupNumber ||
      prompts.some(
        ({ metadata }) =>
          metadata.dimensionGroupNumber !== undefined &&
          metadata.dimensionGroupNumber !== next.dimensionGroupNumber
      )
    ) {
      return this.tool.advanceMask(viewport, next);
    }
    const moved = projectPrompts(prompts, next, next.referencedImageId);
    if (!moved.length) return false;
    const carry = { key: promptKey(moved) };
    return this.tool.advanceMask(viewport, next, (show) => {
      if (show) this.carried.set(viewport, carry);
      else this.carried.delete(viewport);
      this.changePrompts(viewport, show ? structuredClone(moved) : [], moved);
      if (show && this.viewport === viewport) this.retry();
    });
  }

  /**
   * Logs the message to the given log level
   */
  protected log(logger: Loggers, ...args: unknown[]) {
    for (const listener of this.listeners) {
      listener(logger, ...args);
    }
  }

  /**
   * Gets a list of the include/exclude orientation annotations applying to the
   * current image id. Those of another open mask are no input for this one.
   */
  private readonly readPrompts = (viewport = this.viewport) =>
    ofThisPhase(
      viewport,
      filterAnnotationsForDisplay(
        viewport,
        LabelmapBaseTool.promptsIn(viewport, this.promptAnnotationTypes)
      )
    );

  protected getPromptAnnotations = this.readPrompts;

  /** Whether these are the markers of this package, read by this controller. An
   * application can choose its own prompts by what is in the mask. */
  private areMarkers(prompts: Prompt[]) {
    return (
      this.getPromptAnnotations === this.readPrompts &&
      prompts.every(
        (record) => isMarker(record) && markerTools.includes(toolOf(record))
      )
    );
  }

  /** The markers of the open mask that are still in the pane, also those on a
   * slice that is not on display. */
  private placedPrompts(viewport: Types.IViewport) {
    return LabelmapBaseTool.askedIn(viewport).flatMap(
      ({ annotationUID }) => annotationState.getAnnotation(annotationUID) ?? []
    );
  }

  /** Take markers away without asking for another mask. */
  private removePrompts(records: Prompt[]) {
    this.restoring = true;
    try {
      for (const record of records)
        annotationState.removeAnnotation(record.annotationUID);
    } finally {
      this.restoring = false;
    }
  }

  /**
   * Gets the active segmentation of the connected viewport.
   *
   * The controller follows whichever viewport the tool was pointed at, and that
   * viewport need not have a segmentation.  Without one there is nothing to
   * preview into, so the controller does not decode: no preview and no
   * propagation.  It still encodes the image, so the first marker after a
   * segmentation is added does not wait for an encode.
   */
  protected getActiveSegmentation(viewport = this.viewport) {
    if (!viewport) {
      return;
    }
    const { activeSegmentationId } =
      cornerstoneTools.context.forViewport(viewport);
    return (
      activeSegmentationId &&
      cornerstoneTools.segmentation.state.getSegmentation(activeSegmentationId)
    );
  }

  /**
   * The first image id of the volume that the viewport shows: the sample
   * image for a view of a volume that names no single image. The image ids
   * come from the volume of the cache, so `getImageIds` gets no argument,
   * which a next viewport does not take. A viewport whose volume is not in
   * the cache, or that gives no volume id, gives its own first image id.
   */
  protected getVolumeSampleImageId(viewport): string | undefined {
    const volumeId = viewport.getVolumeId?.();
    const volume = volumeId ? cache.getVolume(volumeId) : undefined;

    const shown = volume && utilities.getViewportVolume(viewport, volume);
    return shown?.imageIds?.[0] ?? viewport.getImageIds()[0];
  }

  /**
   * A listener for viewport being rendered that tried loading/encoding the
   * new image if it is different from the previous image.  Will return before
   * the image is encoded.  Can be called without binding as it is already
   * bound to the this object.
   * The behaviour of the callback is that if the image has changed in terms
   * of which image (new view reference), then that image is set as the
   * currently desired encoded image, and a new encoding will be read from
   * cache or one will be created and stored in cache.
   *
   * This does not need to be manually bound, the initViewport will bind
   * this to the correct rendering messages.
   */
  protected viewportRenderedListener = (_event) => {
    const { viewport, currentImage, desiredImage } = this;
    desiredImage.imageId =
      viewport.getCurrentImageId() || viewport.getViewReferenceId();
    desiredImage.imageIndex = viewport.getCurrentImageIdIndex();
    if (!desiredImage.imageId) {
      return;
    }
    if (desiredImage.imageId.startsWith('volumeId:')) {
      desiredImage.sampleImageId = this.getVolumeSampleImageId(viewport);
    } else {
      desiredImage.sampleImageId = desiredImage.imageId;
    }
    // Without a segmentation there is nothing to propagate into.
    const segmentation = this.getActiveSegmentation();
    if (!segmentation) {
      this.randomPoints = [];
    }
    if (desiredImage.imageId === currentImage?.imageId) {
      return;
    }

    // Undo and Redo show a slice again, with the masks that it had.
    const replay = LabelmapBaseTool.showsReplay(viewport);
    this.seen = promptKey(this.getPromptAnnotations(viewport));
    if (segmentation && this._enabled && this._autoSegmentMode) {
      if (!utilities.isInAcquisitionPlane(viewport)) {
        cs3dLogger.warn(
          'Non acquisition plane viewports and auto segment mode is not yet supported'
        );
        return;
      }

      this.randomPoints = replay
        ? []
        : propagationPoints(
            viewport,
            segmentation,
            this._searchBreadth,
            this.numRandomPoints
          );
    }

    const { canvasMask } = this;
    const ctxMask = canvasMask.getContext('2d');
    ctxMask.clearRect(0, 0, canvasMask.width, canvasMask.height);

    this.annotationsNeedUpdating = true;
    this.tryLoad({ resetImage: true });
  };

  /**
   * This is an already bound annotation modified listener, that is added/removed
   * from the viewport by the initViewport method.
   * This listener does the following:
   *   * Gets the annotations, returning immediately if there are no annotations
   *   * Marks the annotations as needing an update
   *   * Starts an encoding on the current image if it is not already encoded
   *   * When the image is encoded, runs the decoder
   *   * Once the decoder has completed, converts the results into a CS3D segmentation preview
   *
   * Note that the decoder run will not occur if the image is changed before the
   * decoder starts running, and that encoding a new image may not start until
   * an ongoing decoder operations has completed.
   */
  protected annotationModifiedListener = (event: CustomEvent) => {
    if (!this.enabled || this.restoring || !this.viewport) return;
    const { annotation, viewportId, renderingEngineId, changeType } =
      event.detail;
    if (!this.promptAnnotationTypes.includes(annotation?.metadata?.toolName))
      return;
    if (
      (viewportId && viewportId !== this.viewport.id) ||
      (renderingEngineId &&
        renderingEngineId !== this.viewport.renderingEngineId)
    )
      return;
    // A draw can also calculate the statistics of a finding that did not move.
    const last = this.seen;
    this.seen = promptKey(this.getPromptAnnotations(this.viewport));
    if (changeType === ChangeTypes.StatsUpdated && this.seen === last) return;
    if (!LabelmapBaseTool.promptChanged(this.viewport)) return;
    // A tool adds a marker before the user finishes it.
    if (event.type === toolsEvents.ANNOTATION_ADDED) queueMicrotask(this.retry);
    else this.retry();
  };

  public disconnectViewport(viewport) {
    if (this.viewport !== viewport) return;
    this.viewportGeneration++;
    viewport.element.removeEventListener(
      Events.IMAGE_RENDERED,
      this.viewportRenderedListener
    );
    for (const event of promptEvents) {
      eventTarget.removeEventListener(event, this.annotationModifiedListener);
    }
    this.viewport = undefined;
  }

  // A history entry may outlive both the controller and its original pane.
  private promptRestorer(viewport: Types.IViewport) {
    const origin = new WeakRef(viewport);
    const controller = new WeakRef(this);
    return (enter: Prompt[], leave: Prompt[]) => {
      const pane = origin.deref();
      if (pane) controller.deref()?.changePrompts(pane, enter, leave);
    };
  }

  /** Put markers in a pane and take others away, without asking for a mask. */
  private changePrompts(
    viewport: Types.IViewport,
    enter: Prompt[],
    leave: Prompt[]
  ) {
    const placed = [...leave, ...enter].flatMap(
      ({ annotationUID }) => annotationState.getAnnotation(annotationUID) ?? []
    );
    this.removePrompts([...new Set(placed)].filter(isMarker));
    this.restoring = true;
    try {
      if (!viewport.isDestroyed) {
        for (const record of enter.filter(isMarker))
          annotationState.addAnnotation(record, { viewport });
        viewport.render();
      }
    } finally {
      this.restoring = false;
    }
    if (viewport === this.viewport)
      this.seen = promptKey(this.getPromptAnnotations(viewport));
  }

  protected async load() {
    // A new attempt does not go on with the sessions of a failed one.
    const sessions = (this.sessions = []);
    let loaded = true;
    this.canvas.style.cursor = 'wait';

    let loader;
    // Create two sessions, one for the current images, and a second session
    // for caching non-visible images.  This doesn't create two GPU sessions,
    // but does create two sessions for storage of encoded results.
    for (let i = 0; i < 2; i++) {
      sessions.push({
        sessionIndex: i,
        encoder: null,
        decoder: null,
        imageEmbeddings: null,
        isLoading: false,
        canvas: i === 0 ? this.canvas : document.createElement('canvas'),
      });
      if (i === 0) {
        loader = this.loadModels(
          ONNXSegmentationController.MODELS[this.config.model],
          sessions[i]
        ).catch((e) => {
          this.log(Loggers.Log, "Couldn't load models", e);
          loaded = false;
          this.loadingAI = undefined;
          // An encoder is of no use without its decoder.
          sessions[0].encoder = null;
          triggerEvent(eventTarget, aiEvents.MODEL_LOADING_ERROR, {
            modelConfig: this.config.model,
            error: e,
          });
        });
        // An image that is asked for meanwhile waits for the model.
        sessions[i].loader = loader;
        await loader;
      } else {
        // Only the encoder is needed otherwise
        sessions[i].encoder = sessions[0].encoder;
        sessions[i].loader = loader;
      }
    }
    // A viewport that was connected after a failed attempt.
    if (loaded) this.tryLoad();
    return loaded;
  }

  /**
   * Clears the points, labels and annotations related to the ML model from the
   * viewport.
   */
  public clear(viewport) {
    this.points = [];
    this.labels = [];
    // The user can have scrolled away from the markers of the open mask.
    const records = new Set([
      ...this.placedPrompts(viewport).filter(isMarker),
      ...this.getPromptAnnotations(viewport),
    ]);
    if (!records.size) return;
    this.removePrompts([...records]);
    LabelmapBaseTool.promptChanged(viewport);
    this.retry();
  }

  /**
   * Cache the next image encoded.  This will start at the current image id,
   * and will keep on fetching additional images, wrapping round to the 0...current
   * position-1 so as to fetch all images.
   * Works with both volume (orthographic) and stack viewports.
   * This will interfere with any image navigation
   *
   * @param current - the starting image near which other images should be cached.
   * @param offset - what offset to the current image should be used, that is,
   *     for 125 images, if the current was 5, and the offset is 6, then the
   *     image at sliceIndex 5+6+1 will be used.
   * @param length - the number of images.  This will be determined dynamically
   *     based on when the view reference for the next slice returns undefined.
   *     Defaults to 1,000,000 to start with.
   */
  public async cacheImageEncodings(
    current = this.viewport.getCurrentImageIdIndex(),
    offset = 0,
    length = 1000_000
  ) {
    const { viewport, imageEncodings } = this;
    if (!viewport || offset >= length) {
      // We are done, or the pane has closed.
      return;
    }
    const index = (offset + current) % length;
    const view = viewport.getViewReference({ sliceIndex: index });
    if (!view) {
      length = index;
      return this.cacheImageEncodings(current, offset, length);
    }
    const imageId =
      view.referencedImageId ||
      viewport.getViewReferenceId({ sliceIndex: index });
    if (!imageEncodings.has(imageId)) {
      // Try loading from storage
      await this.loadStorageImageEncoding(current, imageId, index);
    }
    if (imageEncodings.has(imageId)) {
      this.cacheImageEncodings(current, offset + 1, length);
      return;
    }
    // Try doing a load, so that UI has priority
    this.tryLoad();
    if (this.isGpuInUse) {
      setTimeout(() => this.cacheImageEncodings(current, offset), 500);
      return;
    }

    this.log(Loggers.Log, 'Caching', index, imageId);
    const sampleImageId = viewport.getImageIds()[0];
    this.handleImage({ imageId, sampleImageId }, this.sessions[1]).then(
      (encoded) => {
        if (encoded === false) return;
        this.cacheImageEncodings(current, offset + 1, length);
      }
    );
  }

  /**
   * Handles a new image.  This will render the image to a separate canvas
   * using the load image to canvas, and then will load or generate encoder
   * values into the imageSession provided.
   * If there is already an image being handled or worked on, returns immediately.
   *
   * At the end of the handle, tries calling the tryLoad method to see if there
   * are other high priority tasks to complete.
   *
   * After a failure the session no longer has the image. A new connection or
   * another visit to the image tries it once more, a draw does not.
   *
   * @returns false when the image failed.
   */
  protected async handleImage({ imageId, sampleImageId }, imageSession) {
    if (imageId === imageSession.imageId || this.isGpuInUse || !this.enabled) {
      return;
    }
    const { viewport, desiredImage, viewportGeneration } = this;
    const { failure } = imageSession;
    if (
      failure?.imageId === imageId &&
      failure.viewportGeneration === viewportGeneration
    ) {
      return;
    }
    imageSession.failure = undefined;
    this.isGpuInUse = true;
    imageSession.imageId = imageId;
    imageSession.sampleImageId = sampleImageId;
    try {
      const isCurrent = desiredImage.imageId === imageId;
      const { canvas } = imageSession;
      if (isCurrent) {
        this.log(
          Loggers.Encoder,
          `Loading image on ${imageSession.sessionIndex}`
        );
        this.log(Loggers.Decoder, 'Awaiting image');
        canvas.style.cursor = 'wait';
      }
      this.points = [];
      this.labels = [];
      const width = this.maxWidth;
      const height = this.maxHeight;
      canvas.width = width;
      canvas.height = height;
      imageSession.imageEmbeddings = undefined;
      const size = canvas.style.width;

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, width, height);

      const renderArguments = {
        canvas,
        imageId,
        viewportOptions: {
          ...viewport.defaultOptions,
          ...ONNXSegmentationController.viewportOptions,
        },
        viewReference: null,
        renderingEngineId: viewport.getRenderingEngine().id,
      };
      if (imageId.startsWith('volumeId:')) {
        const viewRef = viewport.getViewReference();
        renderArguments.viewReference = viewRef;
        renderArguments.imageId = null;
      }
      imageSession.canvasPosition =
        await utilities.loadImageToCanvas(renderArguments);
      canvas.style.width = size;
      canvas.style.height = size;
      if (isCurrent) {
        this.log(
          Loggers.Encoder,
          `Rendered image on ${imageSession.sessionIndex}`
        );
      }

      this.imageImageData = ctx.getImageData(0, 0, width, height);

      const data = await this.restoreImageEncoding(imageSession, imageId);
      if (data) {
        imageSession.imageEmbeddings = data;
        if (desiredImage.imageId === imageId) {
          this.log(Loggers.Encoder, 'Cached Image');
          canvas.style.cursor = 'default';
        }
      } else {
        // The model says how it takes the image, so it has to be there first.
        await imageSession.loader;
        const session = await imageSession.encoder;
        if (!session) throw new Error('The model is not loaded');
        const t = await ort.Tensor.fromImage(this.imageImageData, {
          resizedWidth: this.modelWidth,
          resizedHeight: this.modelHeight,
        });
        const { feedType = 'input_image' } = this.config.encoder;
        const feed = (feedType === 'images' && { images: t }) ||
          (feedType === 'pixelValues' && { pixel_values: t }) || {
            input_image: t,
          };
        const start = performance.now();
        imageSession.imageEmbeddings = session.run(feed);
        const data = await imageSession.imageEmbeddings;
        this.storeImageEncoding(imageSession, imageId, data);
        if (desiredImage.imageId === imageId) {
          this.log(
            Loggers.Encoder,
            `Image Ready ${imageSession.sessionIndex} ${(
              performance.now() - start
            ).toFixed(1)} ms`
          );
          canvas.style.cursor = 'default';
        }
      }
    } catch (error) {
      // No other image starts before this one ends, so the session is its own.
      imageSession.imageId = undefined;
      imageSession.failure = { imageId, viewportGeneration };
      this.log(Loggers.Encoder, 'Unable to encode', imageId, error);
      // A pane that closes takes its drawing along, and that is no error.
      if (!viewport.isDestroyed)
        cs3dLogger.error('Unable to encode', imageId, error);
    } finally {
      this.isGpuInUse = false;
    }

    const encoded = !imageSession.failure;
    this.tryLoad();
    return encoded;
  }

  /**
   * This method tries to run the decode that wraps the decode operation in
   * checks for whether hte GPU is in use, whether the decode has otherwise completed,
   * and a general try/catch around the decode.
   */
  protected async runDecode(request?: MaskRequest, prompts?: Prompt[]) {
    if (
      this.isGpuInUse ||
      !this.currentImage?.imageEmbeddings ||
      !this.getActiveSegmentation()
    )
      return;
    const input = request ?? this.tool?.prepareMask(this.viewport);
    if (!input?.needsMask) return;
    const generation = this.viewportGeneration;
    this.isGpuInUse = true;
    this.inFlight = prompts && promptKey(prompts);
    try {
      this.canvas.style.cursor = 'wait';
      await this.decode(
        this.points,
        this.labels,
        this.currentImage,
        input,
        prompts
      );
    } finally {
      this.canvas.style.cursor = 'default';
      this.isGpuInUse = false;
      this.inFlight = undefined;
      if (
        this.viewport &&
        this.enabled &&
        (generation !== this.viewportGeneration ||
          (this.annotationsNeedUpdating && !this._autoSegmentMode) ||
          this.desiredImage.imageId !== this.currentImage?.imageId)
      ) {
        this.tryLoad();
      }
    }
  }

  /**
   * This function will try setting the current image to the desired loading image
   * if it isn't already the desired one, and invoke the handleImage.
   * If the desired image is already the right one, then it will try to run
   * and outstanding decoder task.
   * This sequence allows out of order decodes to happen and to start the latest
   * encode/decode at the time the last operation has completed.  If the user
   * performs multiple operations, then only the last set is handled.
   */
  public tryLoad(options = { resetImage: false }) {
    const { viewport, desiredImage } = this;
    if (!viewport || !this.enabled || !this.sessions.length) return;
    if (!desiredImage.imageId || options.resetImage) {
      desiredImage.imageId =
        viewport.getCurrentImageId() || viewport.getViewReferenceId();
      this.currentImage = null;
    }
    // Always use session 0 for the current session
    const [session] = this.sessions;

    if (session?.imageId === desiredImage.imageId) {
      if (this.currentImage !== session) {
        this.currentImage = session;
      }

      if (this._enabled && this._autoSegmentMode) {
        this.points = [];
        this.labels = [];

        // Process random points from previous segmentation if available
        if (this.randomPoints?.length) {
          this.randomPoints.forEach((point) => {
            const mappedPoint = this.mapAnnotationPoint(
              point,
              this.currentImage.canvasPosition
            );
            this.points.push(...mappedPoint);
            this.labels.push(1);
          });

          this.runDecode();
        }
      } else {
        // Regular mode - process annotations
        this.updateAnnotations();
      }

      return;
    }

    this.handleImage(desiredImage, session);
  }

  /**
   * Maps world points to destination points.
   * Assumes the destination canvas is defined by the canvasPosition value
   */
  mapAnnotationPoint(worldPoint, canvasPosition) {
    const { origin, downVector, rightVector } = canvasPosition;
    // Vectors are scaled to unit vectors in canvas index space

    const deltaOrigin = vec3.sub([0, 0, 0], worldPoint, origin);
    const x = Math.round(
      vec3.dot(deltaOrigin, rightVector) / vec3.sqrLen(rightVector)
    );
    const y = Math.round(
      vec3.dot(deltaOrigin, downVector) / vec3.sqrLen(downVector)
    );
    return [x, y];
  }

  /**
   * Updates annotations when they have changed in some way, running the decoder.
   * This will mark the annotations as needing update, so that if the
   * encoding of the image isn't ready yet, or the encoder is otherwise busy,
   * it will run the update again once the tryLoad is done at the end of the task.
   */
  updateAnnotations(useSession = this.currentImage) {
    const { viewport } = this;
    if (
      viewport?.isDestroyed ||
      !this.annotationsNeedUpdating ||
      !viewport ||
      !this.tool ||
      this._autoSegmentMode
    )
      return;
    const promptAnnotations = this.getPromptAnnotations(viewport);
    // Only taking markers away asks for an empty mask. Scrolling away from them
    // does not, and neither does a mask that has none in this pane.
    if (
      !promptAnnotations.length &&
      (!LabelmapBaseTool.askedIn(viewport).length ||
        this.placedPrompts(viewport).length)
    ) {
      this.annotationsNeedUpdating = false;
      return;
    }
    const key = promptKey(promptAnnotations);
    const carry = this.carried.get(viewport);
    const request = this.tool.prepareMask(
      viewport,
      {
        key,
        carry: carry?.key === key ? carry : undefined,
        annotations: promptAnnotations,
        restore: this.promptRestorer(viewport),
      },
      this.retry
    );
    if (request && carry) this.carried.delete(viewport);
    if (!request?.needsMask) {
      this.annotationsNeedUpdating = false;
      return;
    }
    const shown =
      viewport.getCurrentImageId?.() || viewport.getViewReferenceId?.();
    if (
      shown !== this.desiredImage.imageId ||
      this.isGpuInUse ||
      !useSession?.canvasPosition ||
      !useSession.imageEmbeddings ||
      useSession.imageId !== this.desiredImage.imageId
    ) {
      this.annotationsNeedUpdating = this.inFlight !== key;
      return;
    }
    this.annotationsNeedUpdating = false;
    this.points = [];
    this.labels = [];
    this.worldPoints = [];

    for (const annotation of promptAnnotations) {
      const { points } = annotation.data.handles;
      const mapped = points.map((point) =>
        this.mapAnnotationPoint(point, useSession.canvasPosition)
      );
      if (
        annotation.metadata.toolName === ONNXSegmentationController.BoxPrompt
      ) {
        // 2 and 3 are the codes for the top left and the bottom right corner
        // of a box. Order them in the image, where the axes are the same in
        // every plane, since the drag can start at any corner.
        const xs = mapped.map(([x]) => x);
        const ys = mapped.map(([, y]) => y);
        this.points.push(Math.min(...xs), Math.min(...ys));
        this.points.push(Math.max(...xs), Math.max(...ys));
        this.labels.push(2, 3);
      } else {
        const label = annotation.metadata.toolName === this.excludeTool ? 0 : 1;
        this.points.push(...mapped[0]);
        if (label) {
          this.worldPoints.push(points[0]);
        }
        this.labels.push(label);
      }
    }
    this.runDecode(request, promptAnnotations);
  }

  /**
   * Restores a stored image encoding from memory cache first, and from
   * the browser storage secondly.  This is much faster than re-generating it
   * all the time.
   */
  async restoreImageEncoding(session, imageId) {
    if (!this.sharedImageEncoding) {
      return;
    }
    if (!this.imageEncodings.has(imageId)) {
      await this.loadStorageImageEncoding(session, imageId);
    }
    const floatData = this.imageEncodings.get(imageId);
    if (floatData) {
      const key =
        (this.sharedImageEncoding.image_embeddings && 'image_embeddings') ||
        'embeddings';
      this.sharedImageEncoding[key].cpuData.set(floatData);
      return this.sharedImageEncoding;
    }
  }

  /**
   * Loads the image encoding from browser storage.
   */
  async loadStorageImageEncoding(session, imageId, index = null) {
    try {
      const root = await this.getDirectoryForImageId(session, imageId);
      const name = this.getFileNameForImageId(imageId, this.config.model);
      if (!root || !name) {
        return null;
      }
      const fileHandle = await findFileEntry(root, name);
      if (!fileHandle) {
        return null;
      }
      this.log(Loggers.Log, 'Loading from storage', index || imageId, name);
      const file = await fileHandle.getFile();
      if (file) {
        const buffer = await getBuffer(file);
        this.imageEncodings.set(imageId, buffer);
      }
    } catch (e) {
      this.log(Loggers.Log, 'Unable to fetch file', imageId, e);
    }
  }

  /**
   * Stores the image encoding to both memory cache and browser storage.
   */
  async storeImageEncoding(session, imageId, data) {
    if (!this.sharedImageEncoding) {
      this.sharedImageEncoding = data;
    }
    const storeData = (data.image_embeddings || data.embeddings)?.cpuData;
    if (!storeData) {
      cs3dLogger.info('Unable to store data', data);
      return;
    }
    const writeData = new Float32Array(storeData);
    this.imageEncodings.set(imageId, writeData);
    try {
      const root = await this.getDirectoryForImageId(session, imageId);
      const name = this.getFileNameForImageId(imageId, this.config.model);
      if (!root || !name) {
        return;
      }
      const fileHandle = await root.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(writeData);
      await writable.close();
      // Note, this data is not considered for persistence as it is assumed multiple
      // series are being worked on.  See the persistence model for adding ahead of
      // time caching.
    } catch (e) {
      this.log(Loggers.Log, 'Unable to write', imageId, e);
    }
  }

  /**
   * Given the mask created by the AI model, assigns the data to a new preview
   * instance of a labelmap and triggers the modified event so that the new
   * segmentation data is visible.  Replaces existing segmentation on that
   * image.
   */
  createLabelmap(mask: ImageData, canvasPosition, request: MaskRequest) {
    const indices = predictedVoxels(
      this.viewport,
      mask,
      canvasPosition,
      request.dimensions,
      request.worldToIndex,
      this.pCutoff,
      this.worldPoints,
      this.islandFillOptions
    );
    return request.publish(indices);
  }

  async decode(
    points,
    labels,
    useSession = this.currentImage,
    request?: MaskRequest,
    prompts?: Prompt[]
  ) {
    const key = prompts && promptKey(prompts);
    const {
      canvas,
      canvasMask,
      imageImageData,
      desiredImage,
      boxRadius,
      viewport,
      viewportGeneration,
    } = this;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.width = imageImageData.width;
    canvas.height = imageImageData.height;
    canvasMask.width = imageImageData.width;
    canvasMask.height = imageImageData.height;

    if (
      !request ||
      !useSession ||
      useSession.imageId !== desiredImage.imageId
    ) {
      this.log(
        Loggers.Log,
        '***** Image not current, need to wait for current image'
      );
      return;
    }

    // Comment this line out to draw just the overlay mask data
    ctx.putImageData(imageImageData, 0, 0);

    if (points.length) {
      const imageId = useSession.imageId;
      const current = () =>
        this.enabled &&
        viewport === this.viewport &&
        viewportGeneration === this.viewportGeneration &&
        imageId === desiredImage.imageId &&
        imageId === useSession.imageId &&
        request.isShown() &&
        // The user can work on another mask by now, so read these markers only.
        (!key || promptKey(prompts) === key);
      let decoded = false;
      const calculate = () =>
        this.tool.runPreview(
          viewport,
          async (signal) => {
            // Escape takes the markers back along with the calculation.
            signal.addEventListener('abort', () => request.cancel());
            // Wait for the encoder and decoder without holding a pixel writer.
            if (!useSession.imageEmbeddings) {
              await useSession.encoder;
            }

            // wait for encoder to deliver embeddings
            const emb = await useSession.imageEmbeddings;

            // the decoder
            const session = useSession.decoder;

            const feed = feedForSam(emb, points, labels);
            const kept = request.kept() as Answer;
            if (
              kept?.decoder === session &&
              kept.generation === viewportGeneration &&
              sameInput(kept.input, feed)
            )
              return kept.result;
            const input = feedForSam(emb, points, labels);
            const result = await session.run(feed);
            request.keep({
              decoder: session,
              input,
              result,
              generation: viewportGeneration,
            } satisfies Answer);
            return result;
          },
          (res) => {
            if (!current()) return;
            for (let i = 0; i < points.length; i += 2) {
              const label = labels[i / 2];
              ctx.fillStyle = label ? 'blue' : 'pink';

              ctx.fillRect(
                points[i] - boxRadius,
                points[i + 1] - boxRadius,
                2 * boxRadius,
                2 * boxRadius
              );
            }
            const mask = res.masks;
            this.maskImageData = mask.toImageData();
            decoded = this.createLabelmap(
              this.maskImageData,
              useSession.canvasPosition,
              request
            );
          },
          key ? request.target : undefined
        );
      // An edit during the calculation refuses the result before it arrives.
      let arrived: boolean;
      do {
        arrived = await calculate();
        if (!arrived && key && request.isShown() && !this.areMarkers(prompts))
          request.keep(undefined);
      } while (!arrived && key && current() && request.afterRefusal());
      if (!decoded) return;
      ctx.globalAlpha = 0.3;
      const { data } = this.maskImageData;
      const counts = [];
      for (let i = 0; i < data.length; i += 4) {
        const v = data[i];
        if (v > 0) {
          if (v < 255) {
            data[i] = 0;
            if (v > 192) {
              data[i + 1] = 255;
            } else {
              data[i + 2] = v + 64;
            }
          }
          counts[v] = 1 + (counts[v] || 0);
        }
      }
      const bitmap = await createImageBitmap(this.maskImageData);
      if (!current()) {
        bitmap.close();
        return;
      }
      ctx.drawImage(bitmap, 0, 0);

      const ctxMask = canvasMask.getContext('2d');
      ctxMask.globalAlpha = 0.9;
      ctxMask.drawImage(bitmap, 0, 0);
      bitmap.close();
    }
  }

  /*
   * fetch and cache the ONNX model at the given url/name.
   */
  async fetchAndCacheModel(url, name) {
    try {
      const cache = await caches.open('onnx');
      let cachedResponse = await cache.match(url);
      if (cachedResponse == undefined) {
        // Trigger event when model component starts loading from network
        triggerEvent(eventTarget, aiEvents.MODEL_COMPONENT_LOADED, {
          name,
          url,
          status: 'loading',
          source: 'network',
        });

        await cache.add(url);
        cachedResponse = await cache.match(url);
        this.log(Loggers.Log, `${name} (network)`);
      } else {
        // Trigger event when model component is loaded from cache
        triggerEvent(eventTarget, aiEvents.MODEL_COMPONENT_LOADED, {
          name,
          url,
          status: 'loaded',
          source: 'cache',
        });

        this.log(Loggers.Log, `${name} (cached)`);
      }
      const data = await cachedResponse.arrayBuffer();
      return data;
    } catch (error) {
      this.log(Loggers.Log, `${name} (network)`);

      // Trigger event when model component has an error
      triggerEvent(eventTarget, aiEvents.MODEL_COMPONENT_LOADED, {
        name,
        url,
        status: 'error',
        error,
      });

      const response = await fetch(url);
      // The page of a missing file is no model.
      if (!response.ok) {
        throw new Error(`${url}: HTTP status ${response.status}`);
      }
      return await response.arrayBuffer();
    }
  }

  /*
   * load model cache data and creates an instance.  This calls fetchAndCacheModle
   * once for the decoder and encoder, and then instantiates an instance.
   */
  async loadModels(models, imageSession = this.currentImage) {
    const cache = await caches.open('onnx');
    let missing = 0;
    const urls = [];
    // Get the list of urls to download
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const model of Object.values(models) as ModelType[]) {
      const cachedResponse = await cache.match(model.url);
      if (cachedResponse === undefined) {
        missing += model.size;
      }
      urls.push(model.url);
    }

    // Trigger event for model loading started
    triggerEvent(eventTarget, aiEvents.MODEL_LOADING_STARTED, {
      modelConfig: this.config.model,
      totalSize: missing,
      urls,
    });

    if (missing > 0) {
      this.log(
        Loggers.Log,
        `downloading ${missing} MB from network ... it might take a while`
      );
    } else {
      this.log(Loggers.Log, 'loading...');
    }
    const start = performance.now();
    for (const model of Object.values(models) as ModelType[]) {
      const opt = {
        executionProviders: [this.config.provider],
        enableMemPattern: false,
        enableCpuMemArena: false,
        extra: {
          session: {
            disable_prepacking: '1',
            use_device_allocator_for_initializers: '1',
            use_ort_model_bytes_directly: '1',
            use_ort_model_bytes_for_initializers: '1',
          },
        },
        interOpNumThreads: 4,
        intraOpNumThreads: 2,
      };
      const model_bytes = await this.fetchAndCacheModel(model.url, model.name);
      const extra_opt = model.opt || {};
      const sessionOptions = { ...opt, ...extra_opt };
      this.config[model.key] = model;
      imageSession[model.key] = await ort.InferenceSession.create(
        model_bytes,
        sessionOptions
      );
    }
    const stop = performance.now();
    const loadTime = stop - start;

    // Trigger event for model loading completed
    triggerEvent(eventTarget, aiEvents.MODEL_LOADING_COMPLETED, {
      modelConfig: this.config.model,
      loadTimeMs: loadTime,
      urls,
    });

    this.log(Loggers.Log, `ready, ${loadTime.toFixed(1)}ms`, urls.join(', '));
  }

  /**
   * Gets the storage directory for storing the given image id
   */
  async getDirectoryForImageId(session, imageId) {
    if (
      imageId.indexOf('/studies/') === -1 ||
      imageId.indexOf('/instances/') === -1
    ) {
      imageId = session.sampleImageId;
      if (
        !imageId ||
        imageId.indexOf('/studies/') === -1 ||
        imageId.indexOf('/instances/') === -1
      ) {
        return null;
      }
    }
    const studySeriesUids = imageId
      .split('/studies/')[1]
      .split('/instances/')[0]
      .split('/');
    const [studyUID, _series, seriesUID] = studySeriesUids;
    const root = await window.navigator.storage.getDirectory();
    const modelRoot = await getOrCreateDir(root, this.config.model);
    const studyRoot = await getOrCreateDir(modelRoot, studyUID);
    const seriesRoot = await getOrCreateDir(studyRoot, seriesUID);
    return seriesRoot;
  }

  /**
   * Gets the storage file name for the given imageId
   */
  getFileNameForImageId(imageId, extension) {
    if (imageId.startsWith('volumeId:')) {
      const sliceIndex = imageId.indexOf('sliceIndex=');
      const focalPoint = imageId.indexOf('&focalPoint=');
      const name = imageId
        .substring(sliceIndex, focalPoint)
        .replace('&', '.')
        .replace('sliceIndex=', 'volume.');
      return name + extension;
    }
    const instancesLocation = imageId.indexOf('/instances/');
    if (instancesLocation != -1) {
      const sopLocation = instancesLocation + 11;
      const nextSlash = imageId.indexOf('/', sopLocation);
      return imageId.substring(sopLocation, nextSlash) + extension;
    }
  }

  /**
   * Creates a configuration for which encoder/decoder to run.  TODO - move
   * this into the constructor.
   */
  getConfig(modelName = 'sam_b') {
    if (this.config) {
      return this.config;
    }
    const query = window.location.search.substring(1);
    const config = {
      model: modelName,
      provider: 'webgpu',
      device: 'gpu',
      threads: 4,
      local: null,
      isSlimSam: false,
    };
    const vars = query.split('&');
    for (let i = 0; i < vars.length; i++) {
      const pair = vars[i].split('=');
      if (pair[0] in config) {
        config[pair[0]] = decodeURIComponent(pair[1]);
      }
    }
    config.threads = parseInt(String(config.threads));
    config.local = parseInt(config.local);
    // Leave a location the application assigned alone. Otherwise take the
    // system-level wasm directory, or resolve the copy of
    // `onnxruntime-web/dist` against the application rather than against the
    // current route. See `getOrtWasmPaths`.
    if (!ort.env.wasm.wasmPaths) {
      ort.env.wasm.wasmPaths = getOrtWasmPaths();
    }
    ort.env.wasm.numThreads = config.threads;
    ort.env.wasm.proxy = config.provider == 'wasm';

    this.config = config;
    return config;
  }
}

/** Gets or creates a storage directory */
async function getOrCreateDir(dir, name) {
  return (
    (await findFileEntry(dir, name)) ||
    dir.getDirectoryHandle(name, { create: true })
  );
}

/** Finds a file entry in the given directory. */
async function findFileEntry(dir, name) {
  for await (const [key, value] of dir) {
    if (key === name) {
      return value;
    }
  }
}
