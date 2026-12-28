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
  /** Collection that owns the finding, independent of its source image. */
  collectionId?: string;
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
/** Rules that decide what belongs in a viewport. A supplied category replaces its rules. */
export type ScopeRules = {
  default?: SourceRules;
  annotation?: SourceRules;
  segmentation?: SourceRules;
  where?: WhereConditions | null;
};
/** The scope of an initial or saved presentation. */
export type DisplayScope = ScopeRules & {
  /** Findings left out of the viewport, each with its descendants. */
  exclude?: readonly FindingTarget[];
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
    };
  Contour: ContourStyle & MaskStyle;
  Surface: SurfaceStyle & MaskStyle;
};
export type DisplayRepresentation = `${SegmentationRepresentations}`;
/** A default for the application, for one viewport type or for one
 * viewport. `'source'` draws each segmentation as the representation given
 * to addSegmentations, or one its data already has, and never converts. */
export type DefaultRepresentation = 'source' | DisplayRepresentation;
/** The wildcard applies to every annotation tool. */
export type ToolStyleTarget = Readonly<{
  toolName: string;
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
  StyleByRepresentation['Contour'] &
  StyleByRepresentation['Surface'];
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
type WithoutColors<S> = {
  [K in keyof S]: K extends `color${string}` | `${string}Color${string}`
    ? never
    : S[K];
};
type CollectionDisplayStyle = WithoutColors<
  AnnotationDisplayStyle & MaskDisplayStyle
>;
type LayerStyle<T, S> = T extends CollectionTarget
  ? WithoutColors<S>
  : T extends SegmentTarget
    ? Omit<S, 'smoothEdges' | 'blendMode'>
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

/** Pane options. A supplied collection map replaces that choice. */
export type DisplaySettings = {
  editing?: boolean;
  collections?: Readonly<Record<string, CollectionMode>>;
  drawTo?: string;
  /** Without one the viewport follows the application default for its
   * type. A 3D viewport shows segmentations only as surfaces: it refuses
   * `'Labelmap'` and `'Contour'` here, and skips a single application
   * default of either, a preference for planar views. `'source'` draws the
   * source type even when the application prefers another.
   * `resetDefaultRepresentation()` follows the application default again. */
  defaultRepresentation?: DefaultRepresentation;
  /** A single eligible segmentation is selected initially. Pass undefined
   * explicitly to clear the edit target. Omission preserves the choice. */
  activeSegmentationId?: string | undefined;
  renderInactiveSegmentations?: boolean;
};

/** JSON presentation for restoring or capturing a viewport. */
export type DisplaySnapshot = DisplaySettings & {
  scope?: DisplayScope;
  /** Opaque lifetime tokens. A replacement with the same UID is a different item. */
  identities?: Readonly<Record<string, string>>;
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
    /** `'tool'`: the tool group lacks the annotation's tool or holds it
     * `Disabled`. For a contour of a segmentation, its tool was never
     * registered with `addTool`. For a segmentation or segment shown as
     * contours, none of its contours can draw for that reason. */
    reason?: DisplayReason;
    representation?: SegmentationRepresentations | null;
  };

export type ViewportSelector =
  | Types.IViewport
  | Readonly<{ viewportId: string; renderingEngineId: string }>;

type ItemActions<T extends DisplayTarget> = {
  /** This item's own eye, before ancestry, scope and geometry checks. */
  readonly visible: boolean;
  setVisible(visible: boolean): boolean;
  resetVisibility(): boolean;
  setStyle(style: DisplayStyle<T>): boolean;
  /** Without a representation, read the inherited base patch. */
  getStyle(): T extends AnnotationTarget
    ? AnnotationDisplayStyle
    : T extends CollectionTarget
      ? CollectionDisplayStyle
      : LayerStyle<T, MaskDisplayStyle>;
  /** Clear one field or all of this object's style choices at this level. */
  resetStyle(
    field?: keyof DisplayStyle<T>,
    representation?: T extends MaskTarget ? DisplayRepresentation : never
  ): boolean;
} & (T extends MaskTarget
  ? {
      setStyle<R extends DisplayRepresentation>(
        style: StyleInput<LayerStyle<T, StyleByRepresentation[NoInfer<R>]>>,
        representation: R
      ): boolean;
      getStyle<R extends DisplayRepresentation>(
        representation: R
      ): LayerStyle<T, StyleByRepresentation[R]>;
    }
  : {}) &
  (T extends SegmentationTarget
    ? {
        /** A 3D viewport shows segmentations only as surfaces: it refuses
         * `'Labelmap'` and `'Contour'` chosen for it, and skips a shared
         * choice of either, which is for planar viewports. */
        setRepresentation(representation: DisplayRepresentation): boolean;
        resetRepresentation(): boolean;
      }
    : {}) &
  (T extends SegmentTarget
    ? {
        /** Effective RGBA for a panel, excluding temporary highlights. */
        getColor(): Types.Color;
      }
    : {});

export type LocalDisplay<T extends DisplayTarget> = ItemActions<T> & {
  setHighlight(style: DisplayStyle<T> | null): boolean;
};
export type ItemDisplay<T extends DisplayTarget> = ItemActions<T> & {
  forViewport(viewport: ViewportSelector): LocalDisplay<T>;
};

export interface AnnotationDefaults {
  (style: DrawingStyle): boolean;
  (toolName: string, style: DrawingStyle): boolean;
}
export type SegmentationDefaults = <R extends DisplayRepresentation>(
  representation: R,
  style: DisplayStyle<NoInfer<R>>
) => boolean;

/** Bulk style reset leaves eyes, selection and data alone. */
interface PresentationControls {
  resetStyles(): boolean;
  /** Observe the original change event. Call the returned function to stop listening. */
  subscribe(listener: (event: Event) => void): () => void;
}

/** What belongs in one live viewport. The eye is separate. */
export interface ViewportScope {
  /** A detached copy of the rules and exceptions in force. */
  get(): {
    annotation: SourceRules;
    segmentation: SourceRules;
    where?: WhereConditions;
    exclude: FindingTarget[];
  };
  /** A supplied category replaces its rules, and `default` supplies both.
   * Omitted categories and the exceptions stay. */
  configure(rules: ScopeRules): boolean;
  /** Leave one finding and its descendants out of this viewport. */
  exclude(target: FindingTarget): boolean;
  /** Clear this target's exception. The other rules still apply. */
  reset(target: FindingTarget): boolean;
  /** Return to the initial scope, including its exceptions. */
  reset(): boolean;
}

/** Display settings and decisions for one live viewport. */
export interface ViewportDisplay extends PresentationControls {
  readonly scope: ViewportScope;
  setDefaultStyle(target: ToolStyleTarget, style: DrawingStyle): boolean;
  setDefaultStyle<R extends DisplayRepresentation>(
    target: R,
    style: DisplayStyle<NoInfer<R>>
  ): boolean;
  /** Inherit one field or all defaults for this tool or representation. */
  resetDefaultStyle(
    target: ToolStyleTarget,
    field?: keyof AnnotationDisplayStyle
  ): boolean;
  resetDefaultStyle<R extends DisplayRepresentation>(
    target: R,
    field?: keyof StyleByRepresentation[NoInfer<R>] & string
  ): boolean;
  getDefaultStyle(target: ToolStyleTarget): AnnotationDisplayStyle;
  getDefaultStyle<R extends DisplayRepresentation>(
    target: R
  ): StyleByRepresentation[R];
  configure(settings: DisplaySettings): boolean;
  /** Drop this viewport's own `defaultRepresentation`, so it follows the
   * application default for its type again. False when it has none. */
  resetDefaultRepresentation(): boolean;
  snapshot(mode?: 'effective'): DisplaySnapshot;
  /** A stale item refuses the entire restore and emits CHANGE_REFUSED. */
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
  /** Cancel the latest interaction, or all reachable work before replacing content. */
  cancel(options?: { all?: boolean }): boolean;
}

/** Shared presentation and access to stored data. */
export interface Display extends PresentationControls {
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
