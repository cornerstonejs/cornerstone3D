import type {
  SourceScopeKeys,
  RecordScopeKeys,
  CustomToolStyles,
} from '../index';
import type { Annotation } from '../types/AnnotationTypes';
import type { Segmentation, Segment } from '../types/SegmentationStateTypes';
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
export type CollectionMode = 'edit' | 'view';
type FindingByKind = {
  annotation: AnnotationTarget;
  contour: AnnotationTarget;
  segmentation: SegmentationTarget;
  segment: SegmentTarget;
};
export type FindingKind = keyof FindingByKind;
export type ScopeKind = 'annotation' | 'segmentation';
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
export type ScopePair = Readonly<{
  reference: ScopePlace;
  target: ScopePlace;
  /** Undefined when the reference cannot be resolved. */
  sameSource: boolean | undefined;
}>;
export type SourceComparator<T> = {
  matches(context: ScopePair, setting: T): boolean;
  validate?(setting: unknown): boolean;
};
export type RecordConditions<T> = {
  annotation?(item: Readonly<Annotation>, value: T): boolean;
  contour?(item: Readonly<Annotation>, value: T): boolean;
  segmentation?(item: Readonly<Segmentation>, value: T): boolean;
  segment?(item: Readonly<Segment>, value: T): boolean;
  validate?(setting: unknown): boolean;
};
export type SourceRules = Partial<SourceScopeKeys> & {
  displaySet?: 'same';
  dimensionGroup?: 'same';
};
export type WhereConditions = {
  [K in keyof RecordScopeKeys]?: RecordScopeKeys[K] | null;
};
export type DisplayScope = {
  default?: SourceRules;
  annotation?: SourceRules;
  segmentation?: SourceRules;
  where?: WhereConditions | null;
};
type DisplayColor = string | Types.RGB | [number, number, number, number];
export type AnnotationDisplayStyle = Omit<AnnotationStyle, 'color'> & {
  color?: DisplayColor;
} & CustomToolStyles;
type MaskStyle = { color?: DisplayColor };
export type StyleByRepresentation = {
  Labelmap: LabelmapStyle &
    MaskStyle & {
      blendMode?: CoreEnums.BlendModes;
      useSliceRendering?: boolean;
    };
  Contour: ContourStyle & MaskStyle;
  Surface: SurfaceStyle & MaskStyle;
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
/** Prevent mixing renderer fields even when a style arrives in a variable.
 * Tools can declare their own properties through CustomToolStyles. */
type MaskTarget = SegmentationTarget | SegmentTarget | CollectionTarget;
type MaskDisplayStyle = StyleByRepresentation['Labelmap'] &
  StyleByRepresentation['Contour'];
type StyleInput<S> = S &
  Partial<
    Record<
      Exclude<keyof (AnnotationDisplayStyle & MaskDisplayStyle), keyof S>,
      never
    >
  >;
type DrawingStyle = StyleInput<AnnotationDisplayStyle>;
// Collections can contain drawings and segmentations. A member only inherits
// fields belonging to its own family and representation.
type CollectionDisplayStyle = AnnotationDisplayStyle & MaskDisplayStyle;
type LayerStyle<T, S> = T extends SegmentTarget
  ? Omit<S, 'smoothEdges' | 'blendMode' | 'useSliceRendering'>
  : S;

/** A style patch for a specific target, for example DisplayStyle<'Labelmap'>. */
export type DisplayStyle<T extends StyleTarget> =
  T extends DisplayRepresentation
    ? StyleInput<StyleByRepresentation[T]>
    : T extends CollectionTarget
      ? CollectionDisplayStyle
      : T extends MaskTarget
        ? StyleInput<LayerStyle<T, MaskDisplayStyle>>
        : DrawingStyle;

export type RepresentationStyles<T extends MaskTarget = SegmentationTarget> = {
  [K in DisplayRepresentation]?: StyleInput<
    LayerStyle<T, StyleByRepresentation[K]>
  > | null;
};
type MaskSettings<T extends MaskTarget> = {
  target: T;
  visible?: boolean | null;
  style?: DisplayStyle<T> | null;
  styles?: RepresentationStyles<T> | null;
  representation?: T extends SegmentationTarget
    ? DisplayRepresentation | null
    : never;
};

export type TargetSettings =
  | {
      target: ToolStyleTarget;
      style?: DrawingStyle | null;
      visible?: never;
      styles?: never;
      representation?: never;
    }
  | {
      target: AnnotationTarget;
      style?: DrawingStyle | null;
      visible?: boolean | null;
      styles?: never;
      representation?: never;
    }
  | MaskSettings<SegmentationTarget>
  | MaskSettings<SegmentTarget>
  | MaskSettings<CollectionTarget>;

/** Pane options. A supplied collection map or source category replaces that choice. */
export type DisplaySettings = {
  editing?: boolean;
  collections?: Readonly<Record<string, CollectionMode>>;
  drawTo?: string;
  scope?: DisplayScope;
  defaultRepresentation?: DisplayRepresentation;
  activeSegmentationId?: string;
  renderInactiveSegmentations?: boolean;
};

/** JSON presentation for restoring or capturing a viewport. */
export type DisplaySnapshot = DisplaySettings & {
  styles?: RepresentationStyles;
  overrides?: readonly TargetSettings[];
};

export type DisplayAction =
  | 'create'
  | 'edit'
  | 'delete'
  | 'paint'
  | 'addContour'
  | 'lock';
export type DisplayReason =
  | 'editingDisabled'
  | 'noTarget'
  | 'noDestination'
  | 'readOnly'
  | 'locked'
  | 'view'
  | 'collection'
  | 'hidden'
  | 'scope'
  | 'frameOfReference'
  | 'inactive'
  | 'representation'
  | 'position'
  | 'tool'
  | 'changedWhileRunning'
  | 'imageUnavailable'
  | 'maskPending';
export type DisplayDecision =
  | { allowed: true }
  | { allowed: false; reason: DisplayReason; scopeKey?: string };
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
    /** Undefined when this collection is absent from the pane. */
    mode?: CollectionMode;
    scopeKey?: string;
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
  setRepresentation(
    target: SegmentationTarget,
    representation: DisplayRepresentation | null
  ): boolean;
  setVisible(
    targets: DisplayTarget | readonly DisplayTarget[],
    visible: boolean | null
  ): boolean;
  setStyle(
    target: AnnotationTarget | ToolStyleTarget,
    style: DrawingStyle | null
  ): boolean;
  setStyle<R extends DisplayRepresentation>(
    target: R,
    style: StyleInput<StyleByRepresentation[NoInfer<R>]> | null
  ): boolean;
  setStyle<T extends MaskTarget, R extends DisplayRepresentation>(
    target: T,
    style: StyleInput<
      LayerStyle<NoInfer<T>, StyleByRepresentation[NoInfer<R>]>
    > | null,
    representation: R
  ): boolean;
  setStyle<T extends MaskTarget>(
    target: T,
    style: DisplayStyle<NoInfer<T>> | null
  ): boolean;
  getStyle(target: AnnotationTarget | ToolStyleTarget): AnnotationDisplayStyle;
  getStyle<R extends DisplayRepresentation>(
    target: R
  ): StyleByRepresentation[R];
  getStyle<R extends DisplayRepresentation>(
    target: MaskTarget,
    representation: R
  ): StyleByRepresentation[R];
  getStyle(target: CollectionTarget): CollectionDisplayStyle;
  getStyle(target: MaskTarget): MaskDisplayStyle;
  resetStyles(): boolean;
  getSegmentColor(target: SegmentTarget): Types.Color;
  /** Observe the original change event. Call the returned function to stop listening. */
  subscribe(listener: (event: Event) => void): () => void;
}

/** Display settings and decisions for one live viewport. */
export interface ViewportDisplay extends PresentationControls {
  configure(settings: DisplaySettings): boolean;
  snapshot(mode?: 'effective'): DisplaySnapshot;
  restore(snapshot: DisplaySnapshot): boolean;
  readonly collections: Readonly<Record<string, CollectionMode>>;
  readonly editing: boolean;
  readonly renderInactiveSegmentations: boolean;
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
  setHighlight(target: AnnotationTarget, style: DrawingStyle | null): boolean;
  setHighlight<T extends MaskTarget>(
    target: T,
    style: DisplayStyle<NoInfer<T>> | null
  ): boolean;
  /** Cancel the latest interaction, or all reachable work before replacing content. */
  cancel(options?: { all?: boolean }): boolean;
}

/** Shared presentation and access to stored data. */
export interface Display extends PresentationControls {
  forViewport(selector: ViewportSelector): ViewportDisplay;
  addScopeKey<K extends keyof SourceScopeKeys & string>(
    name: K,
    rule:
      | SourceComparator<SourceScopeKeys[K]>
      | (SourceScopeKeys[K] extends 'same' ? ScopeResolver : never)
  ): () => void;
  addScopeKey<K extends keyof RecordScopeKeys & string>(
    name: K,
    rule: RecordConditions<RecordScopeKeys[K]>
  ): () => void;
  addScopeKey<T = string>(
    name: string,
    rule: ScopeResolver | SourceComparator<T> | RecordConditions<T>
  ): () => void;
  list<K extends FindingKind = FindingKind>(
    kind?: K
  ): TargetInspection<FindingTarget<K>>[];
  inspect(target: DisplayTarget): TargetInspection | undefined;
  check(
    action: 'edit' | 'delete' | 'lock',
    target: DisplayTarget
  ): DisplayDecision;
  defaultSegmentColor(index: number): Types.Color;
  cancel(collection: CollectionTarget): boolean;
}
