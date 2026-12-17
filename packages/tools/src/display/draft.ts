import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { commitDrafts } from './commitDrafts';
import { PreviewStep } from './previewSteps';
import type { PromptSteps } from './maskPreview';
import { inputHeld } from '../eventListeners/pointerState';
import { activeSegmentationEntry } from './evaluation';
import { scopeContext } from './scope';
import {
  getLabelmapForSegment,
  getLabelmap,
  bindingForEdit,
} from '../stateManagement/segmentation/labelmapModel';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import { addPreviewColor, removePreviewColor } from './previewColors';
import { DraftProjection, draftPixels } from './draftProjection';
import {
  getDynamicLabelmapDimensionGroup,
  getVoxelManagerDimensionGroup,
} from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { released } from './lifetime';
import {
  allowed,
  checkWrite,
  displayChanged,
  editEntry,
  isCurrent,
  onAttach,
  onDetach,
  refused,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import type { SegmentTarget } from './types';

type Pixels = Types.IVoxelManager<number>;
type Viewport = Types.IViewport;
type DraftOptions = {
  target: SegmentTarget;
  viewport: Viewport;
  pixels: Pixels;
  imageId?: string;
  volumeId?: string;
  color?: Types.Color;
  hover?: boolean;
};
const drafts = new Set<LabelmapDraft>();
const writing = new WeakMap<Pixels, LabelmapDraft>();
// A pending preview is the set of strokes for one live segmentation and
// dimension group. The set itself is the handle's lifetime token. Removing
// the last stroke retires it even if Undo later restores the same pixels.
type Session = Set<LabelmapDraft>;
const sessions = new WeakMap<Entry, Map<number | undefined, Session>>();

/**
 * An edit stores only differences. The read side overlays them on the live
 * buffer. A zero is a real erase and a missing entry reads the committed data.
 * No preview value is allocated in the label space or in a shared color table.
 */
export class LabelmapDraft {
  readonly entry: Entry;
  readonly pixels: Pixels;
  readonly view: Pixels;
  readonly options: DraftOptions;
  readonly memo: ReturnType<typeof createDraftMemo>;
  readonly group?: number;
  readonly reference: Types.ViewReference;
  private shown = false;
  private readonly volume?: Types.IImageVolume;
  private updateQueued = false;
  private reopened?: Types.Memo;
  private step?: PreviewStep;
  private prediction = false;
  private predictionSlices?: ReadonlySet<number>;
  prompts?: PromptSteps;
  private closed = false;
  private readonly binding?: string;
  private readonly labelValue?: number;
  private readonly projection: DraftProjection;
  private readonly layer: ReturnType<typeof getLabelmap>;
  private swatch?: ReturnType<typeof addPreviewColor>;
  private readonly storage?: Types.IImage | Types.IImageVolume;

  constructor(
    options: DraftOptions,
    readonly changes: Map<number, number> | MaskDelta = new Map()
  ) {
    // An accepted edit may outlive every pane that showed it.
    const origin = new WeakRef(options.viewport);
    this.options = {
      ...options,
      get viewport() {
        return origin.deref();
      },
    };
    const { target, pixels, viewport, imageId, volumeId } = options;
    this.entry = editEntry(target);
    if (!this.entry) throw new Error('Cannot preview an unknown segment');
    this.pixels = pixels;
    const mask = this.entry.parent.data() as Segmentation;
    const layer = getLabelmapForSegment(mask, target.segmentIndex);
    const id = volumeId ?? layer?.volumeId ?? layer?.geometryVolumeId;
    const volume = id && cache.getVolume(id);
    this.volume = volume;
    this.group =
      getVoxelManagerDimensionGroup(pixels) ??
      getDynamicLabelmapDimensionGroup(volume, viewport)?.dimensionGroupNumber;
    this.reference = viewport.getViewReference?.();
    this.storage = volumeId
      ? cache.getVolume(volumeId)
      : imageId
        ? cache.getImage(imageId)
        : undefined;
    const binding = bindingForEdit(
      this.entry.parent.data() as Segmentation,
      target.segmentIndex
    );
    this.binding = binding?.labelmapId;
    this.labelValue = binding?.labelValue ?? target.segmentIndex;
    this.layer = layer ?? (binding && getLabelmap(mask, binding.labelmapId));
    this.view = new utilities.VoxelManager<number>(pixels.dimensions, {
      _get: (i) => draftPixels(pixels).getAtIndex(i),
      _set: (i, value) => this.write(i, value),
      _getConstructor: () => pixels.getConstructor(),
      _getScalarData: () => draftPixels(pixels).getScalarData(),
      _id: 'draft-' + utilities.uuidv4(),
    });
    this.projection = new DraftProjection(
      pixels,
      this.changes,
      volume,
      imageId,
      this.group,
      () => this.invalidate()
    );
    this.memo = createDraftMemo(this.view);
  }

  private write(index: number, value: number) {
    if (
      this.changes instanceof MaskDelta ||
      this.closed ||
      this.step ||
      released(this.options.viewport) ||
      !isCurrent(this.entry) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.pixels.getScalarDataLength()
    )
      return false;
    if (value == null) value = this.pixels.getAtIndex(index);
    if (this.view.getAtIndex(index) === value) return false;
    if (
      value !== 0 &&
      value !== this.labelValue &&
      value !== this.pixels.getAtIndex(index)
    )
      return false;
    // Painting over a previous stroke can mean putting back the committed
    // value. It still belongs to this stroke and must be undoable.
    this.changes.set(index, value);
    if (!this.shown) {
      if (!this.options.hover) clearHover(this.options.viewport);
      this.open();
    } else this.projection.changed(index);
    this.invalidate();
    return true;
  }

  private invalidate() {
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      this.projection.flush();
      if (this.shown) displayChanged(undefined, this.entry.target);
    });
  }

  get active() {
    return !!this.shown;
  }
  get finished() {
    return !!this.step || !!this.prompts;
  }
  get automatic() {
    return this.prediction || !!this.prompts?.carried;
  }
  matches(viewport: Viewport) {
    return (
      this.group === undefined ||
      getDynamicLabelmapDimensionGroup(this.volume, viewport)
        ?.dimensionGroupNumber === this.group
    );
  }
  get order() {
    return this.projection.order;
  }

  get singleMask() {
    if (this.changes instanceof MaskDelta && this.projection.isSoleWriter())
      return this.changes;
  }

  owns(index: number, omit: (index: number) => void) {
    if (!this.projection.owns(index)) return false;
    if (this.projection.backgroundOnly && this.pixels.getAtIndex(index)) {
      omit(index);
      return false;
    }
    return true;
  }

  /** The model supplies only foreground indices. Paint underneath an input
   * stays visible, including voxels a later edit fills after inference. */
  showMask(indices: ReadonlySet<number>, automatic = false) {
    if (this.changes instanceof MaskDelta || !this.sameStorage()) return false;
    this.prediction = automatic;
    this.projection.backgroundOnly = true;
    this.projection.close();
    this.changes.clear();
    for (const index of indices) {
      if (
        Number.isSafeInteger(index) &&
        index >= 0 &&
        index < this.pixels.getScalarDataLength()
      )
        this.changes.set(index, this.labelValue);
    }
    if (!this.active) this.open();
    else {
      this.projection.open();
      this.invalidate();
    }
    if (automatic) this.finishStroke();
    return true;
  }

  hideMask() {
    this.hide();
  }

  private open() {
    if (this.active) return;
    this.closed = false;
    this.shown = true;
    drafts.add(this);
    if (!this.options.hover) {
      const owner = this.entry.parent;
      let groups = sessions.get(owner);
      if (!groups) sessions.set(owner, (groups = new Map()));
      let session = groups.get(this.group);
      if (!session) groups.set(this.group, (session = new Set()));
      session.add(this);
    }
    if (!this.finished) writing.set(this.pixels, this);
    const { color, target } = this.options;
    this.swatch = addPreviewColor(
      this.layer,
      target.segmentIndex,
      this.labelValue,
      color
    );
    this.projection.color = this.swatch;
    this.projection.open(this.predictionSlices);
    this.projection.flush();
    displayChanged(undefined, this.entry.target);
  }

  private hide() {
    if (!this.shown) return;
    this.shown = false;
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    const groups = sessions.get(this.entry.parent);
    const session = groups?.get(this.group);
    if (session?.delete(this) && !session.size) groups.delete(this.group);
    this.projection.close();
    removePreviewColor(this.layer, this.swatch);
    this.swatch = undefined;
    this.projection.color = undefined;
    displayChanged(undefined, this.entry.target);
  }

  /** The tool calls this once on release, regardless of the number of
   * pointer moves. A hover never owns a step or ends a redo. */
  finishStroke() {
    if (!this.active || this.step || this.options.hover) return;
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    const { target } = this.options;
    this.step = new PreviewStep({
      viewport: () => this.options.viewport,
      target,
      check: (undo) =>
        !this.sameStorage()
          ? refused('changedWhileRunning')
          : undo
            ? allowed
            : checkWrite(this.entry),
      move: (undo) => {
        if (undo) this.hide();
        else this.showAgain();
      },
      cancel: () => this.cancel(),
    });
    this.step.record(!this.prediction);
  }

  private showAgain() {
    if (this.changes.size || this.prompts) this.open();
  }

  /** Suspend a step as part of an accept or segment delete. Its new owner
   * keeps its changes until replay or retirement of the committed edit. */
  suspend() {
    this.closed = true;
    drafts.delete(this);
    this.step?.forget();
    this.prompts?.suspend();
    this.hide();
  }

  resume(memo?: Types.Memo) {
    this.reopened = memo;
    if (!this.changes.size && !this.prompts) return;
    this.showAgain();
    this.step?.record(false);
    this.prompts?.resume();
  }

  cancel() {
    this.suspend();
    // Reject is not an edit. An accepted stroke restored by Undo may still
    // be needed for another Redo and Undo, without another model call.
    if (!this.reopened) this.changes.clear();
  }

  sameStorage(moved = false) {
    if (!isCurrent(this.entry)) return false;
    const { volumeId, imageId, target } = this.options;
    const layer = bindingForEdit(
      this.entry.parent.data() as Segmentation,
      target.segmentIndex
    );
    if (
      !moved &&
      this.binding &&
      (layer?.labelmapId !== this.binding ||
        layer.labelValue !== this.labelValue)
    )
      return false;
    if (!this.storage) return true;
    return (
      this.storage ===
      (volumeId ? cache.getVolume(volumeId) : cache.getImage(imageId))
    );
  }

  /** Publish an already validated mask in one render pass. */
  static show(
    options: DraftOptions,
    changes: MaskDelta | Map<number, number>,
    slices?: ReadonlySet<number>
  ) {
    const { viewport } = options;
    if (!changes.size || inputHeld() || released(viewport)) return false;
    const draft = new LabelmapDraft(options, changes);
    const current = [
      ...(sessions.get(draft.entry.parent)?.get(draft.group) ?? []),
    ];
    if (current.some((d) => d.prompts || (!d.options.hover && !d.automatic)))
      return false;
    for (const prior of current) prior.cancel();
    clearHover(viewport);
    draft.prediction = true;
    draft.predictionSlices = slices;
    draft.open();
    draft.finishStroke();
    return true;
  }

  /** Paint fill and flood fill commit directly, without showing a preview. */
  static commit(options: DraftOptions, changes: ReadonlyMap<number, number>) {
    if (!changes.size) return false;
    const edit = new LabelmapDraft(options, new Map(changes));
    return commitDrafts([edit], false);
  }

  accept() {
    if (!this.active) return false;
    return commitDrafts([this], true, this.options.viewport);
  }
}

export function sessionFor(viewport: Viewport): Session | undefined {
  if (released(viewport)) return;
  const owner = activeSegmentationEntry(scopeContext(viewport));
  const groups = owner && sessions.get(owner);
  if (!groups) return;
  for (const session of groups.values()) {
    const draft = session.values().next().value;
    if (draft.matches(viewport)) return session;
  }
}

export function visibleIn(viewport: Viewport) {
  return [...(sessionFor(viewport) ?? [])];
}

export function clearHover(viewport?: Viewport) {
  for (const d of drafts) {
    if (d.options.hover && (!viewport || d.options.viewport === viewport))
      d.cancel();
  }
}

export function hasDraft(viewport: Viewport) {
  return !!sessionFor(viewport);
}

/** Only transient feedback and a stroke still in progress belong to a pane.
 * Navigation and tool changes never decide what to do with finished work. */
export function leaveDrafts(viewport?: Viewport) {
  for (const draft of drafts) {
    if (!viewport || (!draft.finished && draft.options.viewport === viewport))
      draft.cancel();
  }
}

/** A rejected review also retires its undone corrections. Committed
 * history retains the accepted result independently of these steps. */
export function rejectSession(session: Session) {
  const { entry, group } = session.values().next().value;
  for (const draft of [...drafts]) {
    if (draft.entry.parent === entry.parent && draft.group === group)
      draft.cancel();
  }
}

export function cancelDrafts(collectionId: string) {
  let changed = false;
  for (const draft of drafts) {
    if (draft.entry.collectionId !== collectionId) continue;
    draft.cancel();
    changed = true;
  }
  return changed;
}

const removed = new WeakMap<Entry, LabelmapDraft[]>();
onDetach((entry, remember) => {
  const pending: LabelmapDraft[] = [];
  for (const draft of drafts) {
    if (draft.entry !== entry) continue;
    if (remember && draft.active && !draft.options.hover) {
      draft.suspend();
      pending.push(draft);
    } else draft.cancel();
  }
  if (pending.length) removed.set(entry, pending);
});
onAttach((entry) => {
  const pending = removed.get(entry);
  if (!pending) return;
  removed.delete(entry);
  for (const draft of pending) draft.resume();
});

// A strategy can use its normal history writer, but the only buffer it
// can mutate is the sparse view. Accept owns the sole committed history entry.
function createDraftMemo(view: Pixels) {
  return {
    id: utilities.uuidv4(),
    operationType: 'preview',
    segmentationVoxelManager: view,
    voxelManager: utilities.VoxelManager.createRLEHistoryVoxelManager(view),
    commitMemo: () => false,
    restoreMemo: () => {},
  };
}

export function draftFor(options: DraftOptions) {
  const current = writing.get(options.pixels);
  if (
    current?.entry === editEntry(options.target) &&
    current?.options.viewport === options.viewport &&
    !!current.options.hover === !!options.hover
  ) {
    return current;
  }
  return new LabelmapDraft(options);
}

/** Called only by rendering. Readers of cached images and volumes are unaffected. */
export function renderPixels(pixels: Pixels): Pixels {
  return utilities.VoxelManager.forRender(pixels);
}

export function renderImage(image: Types.IImage) {
  const voxelManager = utilities.VoxelManager.forRender(image?.voxelManager);
  if (!image || voxelManager === image.voxelManager) return image;
  return {
    ...image,
    voxelManager,
    getPixelData: () => voxelManager.getScalarData(),
  } as Types.IImage;
}
