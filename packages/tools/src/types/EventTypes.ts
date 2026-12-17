import type { DisplayTarget, DisplayReason } from '../display/types';

export type DisplayModifiedEventDetail = {
  target?: DisplayTarget;
  viewportId?: string;
  renderingEngineId?: string;
};
export type DisplayModifiedEventType =
  Types.CustomEventType<DisplayModifiedEventDetail>;
export type ChangeRefusedEventDetail = DisplayModifiedEventDetail & {
  reason: DisplayReason;
  collectionId?: string;
};
export type ChangeRefusedEventType =
  Types.CustomEventType<ChangeRefusedEventDetail>;
import type { Types } from '@cornerstonejs/core';
import type { Annotation } from './AnnotationTypes';
import type IPoints from './IPoints';
import type ITouchPoints from './ITouchPoints';
import type IDistance from './IDistance';
import type { SetToolBindingsType } from './ISetToolModeOptions';
import type { Swipe } from '../enums/Touch';
import type { ToolModes, ChangeTypes } from '../enums';
import type { InterpolationROIAnnotation } from './ToolSpecificAnnotationTypes';

/**
 * The normalized interaction event detail
 */
type NormalizedInteractionEventDetail = {
  /** The normalized event name. */
  eventName: string;
  /** The unique identifier of the rendering engine. */
  renderingEngineId: string;
  /** The unique identifier of the viewport that the event was fired in. */
  viewportId: string;
  /** The camera at the time of the event. */
  camera: Record<string, unknown>;
  /** The element that the event was fired on. */
  element: HTMLDivElement;
};

type MouseCustomEventDetail = NormalizedInteractionEventDetail & {
  /** The original event object. */
  event: Record<string, unknown> | MouseEvent;
  /** An override for the buttons to allow setting them separately */
  buttons?: number;
};

type TouchCustomEventDetail = NormalizedInteractionEventDetail & {
  /** The original event object. */
  event: Record<string, unknown> | TouchEvent;
};

type MousePointsDetail = {
  /** The starting points of the mouse event. */
  startPoints: IPoints;
  /** The last points of the mouse. */
  lastPoints: IPoints;
  /** The current mouse position. */
  currentPoints: IPoints;
  /** The difference between the current and last points. */
  deltaPoints: IPoints;
};

type TouchPointsDetail = {
  /** The starting points of the touch event. */
  startPoints: ITouchPoints;
  /** The last points of the touch. */
  lastPoints: ITouchPoints;
  /** The current touch position. */
  currentPoints: ITouchPoints;

  startPointsList: ITouchPoints[];
  /** The last points of the touch. */
  lastPointsList: ITouchPoints[];
  /** The current touch position. */
  currentPointsList: ITouchPoints[];

  /** The difference between the current and last points. */
  deltaPoints: IPoints;
  /** The difference between distances between the current and last points. */
  deltaDistance: IDistance;
};

type InteractionEventDetail = NormalizedInteractionEventDetail &
  (MouseCustomEventDetail | TouchCustomEventDetail) &
  (MousePointsDetail | TouchPointsDetail);

type InteractionStartEventDetail = InteractionEventDetail;

type InteractionEndEventDetail = InteractionEventDetail;

/**
 * The data that is passed to the event handler when tool mode changes
 */
type ToolModeChangedEventDetail = {
  /** unique id of the toolGroup */
  toolGroupId: string;
  /** Tool name */
  toolName: string;
  /** Tool mode */
  mode: ToolModes;
  /** Tool binding options */
  toolBindingsOptions?: SetToolBindingsType;
};

/**
 * The data that is passed to the event handler when a tool is activated.
 */
type ToolActivatedEventDetail = {
  /** unique id of the toolGroup */
  toolGroupId: string;
  /** Tool name */
  toolName: string;
  /** Tool binding options */
  toolBindingsOptions: SetToolBindingsType;
};

/**
 * The data that is passed to the event handler when a new annotation is added
 * to the annotations.
 */
type AnnotationAddedEventDetail = {
  /** unique id of the viewport */
  viewportId?: string;
  /** unique id of the rendering engine */
  renderingEngineId?: string;
  /** The annotation that is being added to the annotations manager. */
  annotation: Annotation;
};

export type AnnotationsAddedEventDetail = {
  annotations: Annotation[];
  collectionIds: string[];
};
export type AnnotationsAddedEventType =
  Types.CustomEventType<AnnotationsAddedEventDetail>;
export type CollectionRemovedEventDetail = {
  collectionId: string;
  annotationUIDs: string[];
  segmentationIds: string[];
};
export type CollectionRemovedEventType =
  Types.CustomEventType<CollectionRemovedEventDetail>;

/**
 * The data that is passed to the event handler when a new annotation is completed
 * drawing on the viewport.
 */
type AnnotationCompletedEventDetail = {
  /** Present for a gesture. A viewport ID is local to its engine. */
  viewportId?: string;
  renderingEngineId?: string;
  /** The annotation that is being added to the annotations manager. */
  annotation: Annotation;
  changeType?: ChangeTypes.Completed;
};

/**
 * The data that is passed to the event handler when an annotation is modified.
 */
type AnnotationModifiedEventDetail = {
  /** The annotation that is being added to the annotations manager. */
  annotation: Annotation;
  /** The type of this change */
  changeType?: ChangeTypes;
  /**
   * unique id of the viewport.  Note this is optional and only included if the
   * element is known/being modified on a given viewport
   */
  viewportId?: string;
  /** unique id of the rendering engine */
  renderingEngineId?: string;
};

/**
 * The data that is passed to the event handler when an annotation is completed drawing.
 */
type AnnotationRemovedEventDetail = {
  /** Present for a gesture. A viewport ID is local to its engine. */
  viewportId?: string;
  renderingEngineId?: string;
  /** The annotation that is being added to the annotations manager. */
  annotation: Annotation;
};

/**
 * The data that is passed to the event handler when an annotation selection status changes.
 */
type AnnotationSelectionChangeEventDetail = {
  /** AnnotationUID added to the selection */
  added: Array<string>;
  /** AnnotationUID removed from the selection */
  removed: Array<string>;
  /** Updated selection */
  selection: Array<string>;
};

/**
 * The data that is passed to the event handler when an annotation lock status changes.
 */
type AnnotationLockChangeEventDetail = {
  // List of instances changed to locked state by the last operation.
  added: Array<string>;
  // List of instances removed from locked state by the last operation.
  removed: Array<string>;
  // Updated list of currently locked instances
  locked: Array<string>;
};

type AnnotationVisibilityChangeEventDetail = {
  // List of instances uids changed to NOT visible (hidden) state by the last operation.
  lastHidden: Array<string>;
  // List of instances uids removed from Hidden state by the last operation.
  lastVisible: Array<string>;
  // Updated list of currently hidden instances uids
  hidden: Array<string>;
};

/**
 * The data that is passed to the event handler when an annotation selection status changes.
 */
type AnnotationRenderedEventDetail = {
  /** The HTML element that the annotation was rendered on. */
  element: HTMLDivElement;
  /** unique id of the viewport */
  viewportId: string;
  /** unique id of the rendering engine */
  renderingEngineId: string;
};

type AnnotationInterpolationCompletedEventDetail = {
  /** The annotation that is being updated with a change in label. */
  annotation: InterpolationROIAnnotation;
  /** The HTML element that the annotation was rendered on. */
  element: HTMLDivElement;
  /** unique id of the viewport */
  viewportId: string;
  /** unique id of the rendering engine */
  renderingEngineId: string;
};

type AnnotationInterpolationRemovedEventDetail = {
  /** The annotations that is being removed . */
  annotations: Array<InterpolationROIAnnotation>;
  /** The HTML element that the annotation was rendered on. */
  element: HTMLDivElement;
  /** unique id of the viewport */
  viewportId: string;
  /** unique id of the rendering engine */
  renderingEngineId: string;
};

/**
 * The data that is passed to the event handler when a new contour annotation is
 * completed drawing on the viewport.
 */
type ContourAnnotationCompletedEventDetail = AnnotationCompletedEventDetail & {
  contourHoleProcessingEnabled: boolean;
};

/**
 * EventDetail for when a Segmentation Data is modified by a tool
 */
type SegmentationDataModifiedEventDetail = {
  /** Count of protected source locations skipped by the current copy operation. */
  skippedVoxelCount?: number;
  /** unique id of the segmentationData */
  segmentationId: string;
  /** Changed zero-based spatial slices in the edited labelmap grid for this
   * operation, in volume order. Input images may have arrived in another
   * order. An omitted list requires refreshing the whole affected layer. */
  modifiedSlicesToUse?: number[];
  /**
   * The segment index being modified as a primary action - other segments
   * indices may also be modified as a side affect of the primary change.
   */
  segmentIndex?: number;
  /**
   * True when the event only announces a new view of the segmentation, such as
   * a labelmap representation added to a viewport: no voxel changed. A volume
   * labelmap then skips its re-reduction and only renders.
   */
  voxelsUnchanged?: boolean;
  /**
   * For a segmentation of a 4D series: the dimension group number (from 1)
   * of the modified data, or of the image volume that the labelmap now
   * follows. Undefined for a segmentation of a 3D series.
   */
  dimensionGroupNumber?: number;
};

/**
 * EventDetail for when a Segmentation is rendered by segmentation rendering engine
 */
type SegmentationRenderedEventDetail = {
  renderingEngineId?: string;
  /** unique id of the viewport */
  viewportId: string;
  /** unique id of the segmentation */
  segmentationId: string;
  /** type of the segmentation */
  type: string;
};

/**
 * EventDetail for when the cuts of a contour segmentation in a viewport are
 * all drawn (`Events.SEGMENTATION_CONTOUR_CUTS_COMPLETED`)
 */
type SegmentationContourCutsCompletedEventDetail = {
  renderingEngineId: string;
  /** unique id of the viewport */
  viewportId: string;
  /** unique id of the segmentation */
  segmentationId: string;
  /**
   * The segments whose surface is cut with the slices of the plane on
   * display, in ascending order. Empty for a viewport in the plane of the
   * contours, which needs no cut.
   */
  segmentIndices: number[];
  /**
   * The segments that need a cut in the plane on display and get none,
   * because the conversion of their contours to a surface failed or gave no
   * surface, their contours lie on planes that are not parallel, the PolySeg
   * add-on is not registered, or the cut failed. Each is reported once in the
   * log with the reason. In ascending order.
   */
  failedSegmentIndices: number[];
};

/**
 * EventDetail for when a Segmentation is removed
 */
type SegmentationRemovedEventDetail = {
  /** the id of the removed segmentation */
  segmentationId: string;
};

/**
 * EventDetail for when a Segmentation Global State is modified
 */
type SegmentationModifiedEventDetail = {
  /** unique id of segmentation (not segmentationData), for volumes (labelMaps) it is volumeId */
  segmentationId: string;
};

/**
 * EventDetail for when a Segmentation is added
 */
type SegmentationAddedEventDetail = {
  /** unique id of the segmentation */
  segmentationId: string;
};

/**
 * EventDetail for keyDown event
 */
type KeyDownEventDetail = Pick<
  KeyboardEvent,
  'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'repeat'
> & {
  /** html element */
  element: HTMLDivElement;
  /** unique id of the viewport */
  viewportId: string;
  /** unique id of the rendering engine */
  renderingEngineId: string;
  /** The key that was pressed */
  key: string;
  /** key code */
  keyCode: number;
};

/** EventDetail for keyDown event */
type KeyUpEventDetail = KeyDownEventDetail;

/**
 * EventDetail for mouseDown event
 */
type MouseDownEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail &
  MousePointsDetail & {
    /** The mouse button that was pressed. */
    mouseButton: number;
  };

/**
 * EventDetail for touchstart event
 */
type TouchStartEventDetail = NormalizedInteractionEventDetail &
  TouchCustomEventDetail &
  TouchPointsDetail;
/**
 * EventDetail for mouseDrag event
 */
type MouseDragEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail &
  MousePointsDetail & {
    /** The mouse button that was pressed. */
    mouseButton: number;
  };

/**
 * EventDetail for touch drag event
 */
type TouchDragEventDetail = NormalizedInteractionEventDetail &
  TouchCustomEventDetail &
  TouchPointsDetail;

/**
 * EventDetail mouseMove event
 */
type MouseMoveEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail & {
    /** The current mouse position. */
    currentPoints: IPoints;
  };

/**
 * EventDetail for mouseUp event
 */
type MouseUpEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail &
  MousePointsDetail & {
    /** The mouse button that was pressed. */
    mouseButton: number;
  };

/**
 * EventDetail for touch end event
 */
type TouchEndEventDetail = NormalizedInteractionEventDetail &
  TouchPointsDetail &
  TouchCustomEventDetail;

/**
 * EventDetail for mouseDown Activate, it is triggered when mouseDown event is fired
 * but stopPropagation is not called, used for creating new annotation
 */
type MouseDownActivateEventDetail = NormalizedInteractionEventDetail &
  MousePointsDetail &
  MouseCustomEventDetail & {
    /** The mouse button that was pressed. */
    mouseButton: number;
  };

/**
 * EventDetail for touchStart Activate, it is triggered when touchStart event is fired
 * but stopPropagation is not called, used for creating new annotation
 */
type TouchStartActivateEventDetail = NormalizedInteractionEventDetail &
  TouchCustomEventDetail &
  TouchPointsDetail;

/**
 * EventDetail mouseClick (a mouse down which is followed by a mouse up)
 */
type MouseClickEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail &
  MousePointsDetail & {
    /** The mouse button that was pressed. */
    mouseButton: number;
  };

/**
 * EventDetail mouseClick (a mouse down which is followed by a mouse up)
 */
type MouseDoubleClickEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail &
  MousePointsDetail;

/**
 * EventDetail touchTap (successive taps which do not trigger touchstart)
 */
type TouchTapEventDetail = NormalizedInteractionEventDetail &
  TouchCustomEventDetail & {
    currentPointsList: ITouchPoints[];
    currentPoints: ITouchPoints;
    taps: number;
  };

type TouchSwipeEventDetail = NormalizedInteractionEventDetail &
  TouchCustomEventDetail & {
    /** Swipe direction  */
    swipe: Swipe;
  };

/**
 * EventDetail touchPress (a longer press in the same spot)
 */
type TouchPressEventDetail = NormalizedInteractionEventDetail &
  TouchCustomEventDetail & {
    /** The starting points of the touch event. */
    startPointsList: ITouchPoints[];
    /** The last points of the touch. */
    lastPointsList: ITouchPoints[];
    /** The starting points of the touch event. */
    startPoints: ITouchPoints;
    /** The last points of the touch. */
    lastPoints: ITouchPoints;
  };

/**
 * Mouse Wheel event detail
 */
type MouseWheelEventDetail = NormalizedInteractionEventDetail &
  MouseCustomEventDetail & {
    /** wheel detail */
    detail: Record<string, unknown>;
    /** wheel information */
    wheel: {
      spinX: number;
      spinY: number;
      pixelX: number;
      pixelY: number;
      direction: number;
    };
    /** Mouse Points */
    points: IPoints;
  };

/**
 * Event detail for STACK_PREFETCH_COMPLETE events
 */
type StackPrefetchCompleteEventDetail = {
  /** The viewport element that requested the prefetch */
  element: HTMLDivElement;
  /** The imageId of the last prefetched image before completion */
  lastPrefetchedImageId: string;
};

/////////////////////////////
//
//
//     Event Types
//
//
/////////////////////////////

/**
 * The Normalized mouse event type
 */
type NormalizedMouseEventType = Types.CustomEventType<MouseCustomEventDetail>;

/**
 * The Normalized mouse event type
 */
type NormalizedTouchEventType = Types.CustomEventType<TouchCustomEventDetail>;

/**
 * The ToolModeChanged event type
 */
type ToolModeChangedEventType =
  Types.CustomEventType<ToolModeChangedEventDetail>;

/**
 * The ToolActivated event type
 */
type ToolActivatedEventType = Types.CustomEventType<ToolActivatedEventDetail>;

/**
 * The AnnotationAdded event type
 */
type AnnotationAddedEventType =
  Types.CustomEventType<AnnotationAddedEventDetail>;

/**
 * The AnnotationCompleted event type
 */
type AnnotationCompletedEventType =
  Types.CustomEventType<AnnotationCompletedEventDetail>;

/**
 * The AnnotationModified event type
 */
type AnnotationModifiedEventType =
  Types.CustomEventType<AnnotationModifiedEventDetail>;

/**
 * The AnnotationRemoved event type
 */
type AnnotationRemovedEventType =
  Types.CustomEventType<AnnotationRemovedEventDetail>;

/**
 * The AnnotationSelectionChange event type
 */
type AnnotationSelectionChangeEventType =
  Types.CustomEventType<AnnotationSelectionChangeEventDetail>;

/**
 * The AnnotationRendered event type
 */
type AnnotationRenderedEventType =
  Types.CustomEventType<AnnotationRenderedEventDetail>;

/**
 * The AnnotationLockChange event type
 */
type AnnotationLockChangeEventType =
  Types.CustomEventType<AnnotationLockChangeEventDetail>;

/**
 * The AnnotationVisibilityChange event type
 */
type AnnotationVisibilityChangeEventType =
  Types.CustomEventType<AnnotationVisibilityChangeEventDetail>;

/**
 * The Annotation interpolation process completed event type
 */
type AnnotationInterpolationCompletedEventType =
  Types.CustomEventType<AnnotationInterpolationCompletedEventDetail>;

/**
 * The Annotation interpolation removed event type
 */
type AnnotationInterpolationRemovedEventType =
  Types.CustomEventType<AnnotationInterpolationRemovedEventDetail>;

/**
 * Event for when SegmentationData is modified
 */
type SegmentationDataModifiedEventType =
  Types.CustomEventType<SegmentationDataModifiedEventDetail>;

/**
 * Event for when Segmentation is removed
 */
type SegmentationRemovedEventType =
  Types.CustomEventType<SegmentationRemovedEventDetail>;

/**
 * Event for when Segmentation is rendered
 */
type SegmentationRenderedEventType =
  Types.CustomEventType<SegmentationRenderedEventDetail>;

/**
 * Event for when the cuts of a contour segmentation in a viewport are all drawn
 */
type SegmentationContourCutsCompletedEventType =
  Types.CustomEventType<SegmentationContourCutsCompletedEventDetail>;

/**
 * Event for when Segmentation Global State is modified
 */
type SegmentationModifiedEventType =
  Types.CustomEventType<SegmentationModifiedEventDetail>;

/**
 * Event for when Segmentation is added
 */
type SegmentationAddedEventType =
  Types.CustomEventType<SegmentationAddedEventDetail>;

/**
 * Event for when a key is pressed
 */
type KeyDownEventType = Types.CustomEventType<KeyDownEventDetail>;

/**
 * Event for when a key is released
 */
type KeyUpEventType = Types.CustomEventType<KeyUpEventDetail>;

/**
 * Event for when a mouse button is pressed
 */
type MouseDownEventType = Types.CustomEventType<MouseDownEventDetail>;

/**
 * Event for when a touch is tapped
 */
type TouchTapEventType = Types.CustomEventType<TouchTapEventDetail>;

/**
 * Event for when a touch is swiped
 */
type TouchSwipeEventType = Types.CustomEventType<TouchSwipeEventDetail>;

/**
 * Event for when a touch is long pressed
 */
type TouchPressEventType = Types.CustomEventType<TouchPressEventDetail>;

/**
 * Event for when a touch starts
 */
type TouchStartEventType = Types.CustomEventType<TouchStartEventDetail>;

/**
 * Event for interaction
 */
type InteractionEventType = Types.CustomEventType<InteractionEventDetail>;

/**
 * Event for interaction start
 */
type InteractionStartType = Types.CustomEventType<InteractionStartEventDetail>;

/**
 * Event for interaction end
 */
type InteractionEndType = Types.CustomEventType<InteractionEndEventDetail>;

/**
 * Event for mouse down event
 */
type MouseDownActivateEventType =
  Types.CustomEventType<MouseDownActivateEventDetail>;

/**
 * Event for touch start event
 */
type TouchStartActivateEventType =
  Types.CustomEventType<TouchStartActivateEventDetail>;

/**
 * Event for mouse drag
 */
type MouseDragEventType = Types.CustomEventType<MouseDragEventDetail>;

/**
 * Event for touch drag
 */
type TouchDragEventType = Types.CustomEventType<TouchDragEventDetail>;

/**
 * Event for mouse up
 */
type MouseUpEventType = Types.CustomEventType<MouseUpEventDetail>;

/**
 * Event for touch end
 */
type TouchEndEventType = Types.CustomEventType<TouchEndEventDetail>;

/**
 * Event for mouse click
 */
type MouseClickEventType = Types.CustomEventType<MouseClickEventDetail>;

/**
 * Event for mouse move
 */
type MouseMoveEventType = Types.CustomEventType<MouseMoveEventDetail>;

/**
 * Event for mouse double click
 */
type MouseDoubleClickEventType =
  Types.CustomEventType<MouseDoubleClickEventDetail>;

/**
 * Event for mouse wheel
 */
type MouseWheelEventType = Types.CustomEventType<MouseWheelEventDetail>;

export type {
  InteractionStartType,
  InteractionEndType,
  InteractionEventType,
  NormalizedInteractionEventDetail,
  NormalizedMouseEventType,
  NormalizedTouchEventType,
  ToolModeChangedEventDetail,
  ToolModeChangedEventType,
  ToolActivatedEventDetail,
  ToolActivatedEventType,
  AnnotationAddedEventDetail,
  AnnotationAddedEventType,
  AnnotationCompletedEventDetail,
  AnnotationCompletedEventType,
  AnnotationModifiedEventDetail,
  AnnotationModifiedEventType,
  AnnotationRemovedEventDetail,
  AnnotationRemovedEventType,
  AnnotationSelectionChangeEventDetail,
  AnnotationSelectionChangeEventType,
  AnnotationRenderedEventDetail,
  AnnotationRenderedEventType,
  AnnotationLockChangeEventDetail,
  AnnotationVisibilityChangeEventDetail,
  AnnotationLockChangeEventType,
  AnnotationVisibilityChangeEventType,
  AnnotationInterpolationCompletedEventDetail,
  AnnotationInterpolationCompletedEventType,
  AnnotationInterpolationRemovedEventDetail,
  AnnotationInterpolationRemovedEventType,
  ContourAnnotationCompletedEventDetail,
  SegmentationDataModifiedEventType,
  SegmentationRemovedEventType,
  SegmentationRemovedEventDetail,
  SegmentationDataModifiedEventDetail,
  SegmentationRenderedEventType,
  SegmentationRenderedEventDetail,
  SegmentationContourCutsCompletedEventType,
  SegmentationContourCutsCompletedEventDetail,
  SegmentationModifiedEventType,
  SegmentationModifiedEventDetail,
  KeyDownEventDetail,
  KeyDownEventType,
  KeyUpEventDetail,
  KeyUpEventType,
  MouseDownEventDetail,
  TouchStartEventDetail,
  MouseDownEventType,
  TouchStartEventType,
  MouseDownActivateEventDetail,
  TouchStartActivateEventDetail,
  MouseDownActivateEventType,
  TouchStartActivateEventType,
  MouseDragEventDetail,
  TouchDragEventDetail,
  MouseDragEventType,
  TouchDragEventType,
  MouseUpEventDetail,
  TouchEndEventDetail,
  MouseUpEventType,
  TouchEndEventType,
  MouseClickEventDetail,
  MouseClickEventType,
  TouchTapEventDetail,
  TouchTapEventType,
  TouchSwipeEventDetail,
  TouchSwipeEventType,
  TouchPressEventDetail,
  TouchPressEventType,
  MouseMoveEventDetail,
  MouseMoveEventType,
  MouseDoubleClickEventDetail,
  MouseDoubleClickEventType,
  MouseWheelEventDetail,
  MouseWheelEventType,
  SegmentationAddedEventDetail,
  SegmentationAddedEventType,
  StackPrefetchCompleteEventDetail,
};
