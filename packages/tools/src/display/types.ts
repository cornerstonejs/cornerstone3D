import type { Enums as CoreEnums, Types } from '@cornerstonejs/core';
import type { SegmentationRepresentations } from '../enums';
import type { AnnotationStyle } from '../types/AnnotationStyle';
import type { LabelmapStyle } from '../types/LabelmapTypes';
import type { ContourStyle } from '../types/ContourTypes';
import type { SurfaceStyle } from '../types/SurfaceTypes';

/** The kind of the reference is part of its identity. */
export type AnnotationTarget = Readonly<{
  annotationUID: string;
  segmentationId?: undefined;
  segmentIndex?: undefined;
  collectionId?: undefined;
}>;
export type SegmentationTarget = Readonly<{
  segmentationId: string;
  segmentIndex?: undefined;
  annotationUID?: undefined;
  collectionId?: undefined;
}>;
export type SegmentTarget = Readonly<{
  segmentationId: string;
  segmentIndex: number;
  annotationUID?: undefined;
  collectionId?: undefined;
}>;
export type CollectionTarget = Readonly<{
  collectionId: string;
  annotationUID?: undefined;
  segmentationId?: undefined;
  segmentIndex?: undefined;
}>;
export type FindingTarget<K extends FindingKind = FindingKind> =
  FindingByKind[K];
export type DisplayTarget = FindingTarget | CollectionTarget;
export type CollectionMode = 'edit' | 'view' | 'hidden';
type FindingByKind = {
  measurement: AnnotationTarget;
  contour: AnnotationTarget;
  segmentation: SegmentationTarget;
  segment: SegmentTarget;
};
export type FindingKind = keyof FindingByKind;
export type ScopeKind = 'measurement' | 'contour' | 'labelmap';
export type ScopePlace = Readonly<{
  displaySetId?: string;
  dimensionGroupNumber?: number;
  volumeId?: string;
  referencedImageId?: string;
  FrameOfReferenceUID?: string;
}>;
export type ScopeResolver = (
  place: ScopePlace
) => string | number | boolean | undefined;
export type DisplayScope = Partial<Record<ScopeKind, readonly string[] | null>>;
export type DisplayStyle = Omit<Partial<AnnotationStyle>, 'color'> &
  LabelmapStyle &
  ContourStyle &
  SurfaceStyle & {
    blendMode?: CoreEnums.BlendModes;
    useSliceRendering?: boolean;
    color?: string | Types.RGB | [number, number, number, number];
  };
export type DisplayRepresentation = `${SegmentationRepresentations}`;
/** The wildcard applies to every annotation tool. */
export type ToolStyleTarget = Readonly<{
  toolName: string;
  toolGroupId?: string;
  annotationUID?: undefined;
  segmentationId?: undefined;
  segmentIndex?: undefined;
  collectionId?: undefined;
}>;
export type StyleTarget =
  | DisplayTarget
  | DisplayRepresentation
  | ToolStyleTarget;
export type RepresentationStyles = Partial<
  Record<DisplayRepresentation, DisplayStyle | null>
>;
export type TargetSettings = {
  target: DisplayTarget | ToolStyleTarget;
  visible?: boolean | null;
  style?: DisplayStyle | null;
  styles?: RepresentationStyles | null;
  representation?: DisplayRepresentation | null;
};

/** A map replaces its predecessor. Scope patches merge by kind. Null resets an override. */
export type DisplaySettings = {
  styles?: RepresentationStyles | null;
  collections?: Readonly<Record<string, CollectionMode>> | null;
  drawTo?: string | null;
  scope?: DisplayScope | null;
  representation?: DisplayRepresentation | null;
  activeSegmentationId?: string | null;
  renderInactiveSegmentations?: boolean | null;
  overrides?: readonly TargetSettings[] | null;
};

export type DisplayAction =
  | 'create'
  | 'edit'
  | 'delete'
  | 'paint'
  | 'addContour'
  | 'lock';
export type DisplayReason =
  | 'noTarget'
  | 'noDestination'
  | 'readOnly'
  | 'locked'
  | 'view'
  | 'hidden'
  | 'scope'
  | 'frameOfReference'
  | 'inactive'
  | 'representation'
  | 'position'
  | 'tool'
  | 'changedWhileRunning'
  | 'imageUnavailable'
  | 'maskPending'
  | 'previewShown';
export type DisplayDecision =
  | { allowed: true }
  | { allowed: false; reason: DisplayReason };
export type TargetInspection<T extends DisplayTarget = DisplayTarget> = {
  target: T;
  collectionId: string;
  /** This target's eye before applying ancestor eyes. */
  eye: boolean;
  /** Includes protection inherited from an owner. */
  locked: boolean;
  readOnly: boolean;
};

export type DisplayInspection<T extends DisplayTarget = DisplayTarget> =
  TargetInspection<T> & {
    mode: CollectionMode;
    /** Meets the collection and scope checks even if currently hidden by its eye. */
    eligible: boolean;
    visible: boolean;
    position?: 'onSlice' | 'otherSlice' | 'otherPlane';
    wouldDraw: boolean;
    reason?: DisplayReason;
    representation?: SegmentationRepresentations | null;
  };

export type ViewportSelector =
  | Types.IViewport
  | Readonly<{ viewportId: string; renderingEngineId: string }>;

/** Available on the shared display and on a single viewport. */
interface PresentationControls {
  /** Replace this level. Omitted fields use their inherited value. */
  set(settings: DisplaySettings): void;
  /** Change only the supplied fields. Use null to inherit again. */
  update(patch: DisplaySettings): void;
  /** Save presentation without access policy, data, highlights or drafts. */
  snapshot(mode?: 'overrides' | 'effective'): DisplaySettings;
  readonly collections: Readonly<Record<string, CollectionMode>>;
  readonly renderInactiveSegmentations: boolean;
  setRepresentation(
    target: SegmentationTarget,
    representation: DisplayRepresentation | null
  ): void;
  setVisible(
    targets: DisplayTarget | readonly DisplayTarget[],
    visible: boolean | null
  ): void;
  setStyle(
    target: StyleTarget,
    style: DisplayStyle | null,
    representation?: DisplayRepresentation
  ): void;
  getStyle(
    target: StyleTarget,
    representation?: DisplayRepresentation
  ): DisplayStyle;
  resetStyles(): void;
  getSegmentColor(target: SegmentTarget): Types.Color;
  /** Observe the original change event. Call the returned function to stop listening. */
  subscribe(listener: (event: Event) => void): () => void;
}

/** Display settings and decisions for one live viewport. */
export interface ViewportDisplay extends PresentationControls {
  /** The destination for new drawings. Undefined when the choice is ambiguous. */
  readonly drawTo: string | undefined;
  readonly activeSegmentationId: string | undefined;
  /** An eligible row can have its eye closed or be off the current slice. */
  list<K extends FindingKind = FindingKind>(
    kind?: K
  ): DisplayInspection<FindingTarget<K>>[];
  inspect(target: DisplayTarget): DisplayInspection | undefined;
  check(action: 'create', target?: CollectionTarget): DisplayDecision;
  check(action: 'paint' | 'addContour', target: SegmentTarget): DisplayDecision;
  check(
    action: 'edit' | 'delete' | 'lock',
    target: DisplayTarget
  ): DisplayDecision;
  setHighlight(target: DisplayTarget, style: DisplayStyle | null): boolean;
  readonly preview: {
    readonly pending: boolean;
    accept(): boolean;
    reject(): boolean;
  };
  /** Cancel the latest interaction, or all reachable work before replacing content. */
  cancel(options?: { all?: boolean }): boolean;
}

/** Shared presentation and access to stored data. */
export interface Display extends PresentationControls {
  forViewport(selector: ViewportSelector): ViewportDisplay;
  addScopeKey(name: string, resolver: ScopeResolver): () => void;
  list<K extends FindingKind = FindingKind>(
    kind?: K
  ): TargetInspection<FindingTarget<K>>[];
  inspect(target: DisplayTarget): TargetInspection | undefined;
  check(
    action: 'edit' | 'delete' | 'lock',
    target: DisplayTarget
  ): DisplayDecision;
  /** A user action recorded in history. */
  setLocked(
    targets: DisplayTarget | readonly DisplayTarget[],
    locked: boolean
  ): boolean;
  /** An application restriction that survives undo and preserves the user's lock. */
  setReadOnly(target: DisplayTarget, readOnly: boolean): boolean;
  defaultSegmentColor(index: number): Types.Color;
  cancel(collection: CollectionTarget): boolean;
  /** Unload an entire collection, including protected content, and clear shared history. */
  unload(collection: CollectionTarget): boolean;
}
