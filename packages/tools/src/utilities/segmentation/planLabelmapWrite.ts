import { fitsLabel } from '../../stateManagement/segmentation/labelmapModel/normalizeLabelmapSegmentationData';
import type { Entry } from '../../stateManagement/records';
import { captureSegments, EditRules, Role } from './editRules';
import { wordsOf, type Marks, type Pen } from './editRegions';
import { GridMismatch, type LabelmapFrame } from './labelmapFrame';
import {
  storedSlice,
  type SliceStore,
  type SliceValues,
} from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import { MaskCode, MaskDelta } from './maskDelta';
import type { OverwritePolicy } from './overwritePolicy';
import { VoxelRuns } from './voxelRuns';

/** What one action does to one segment. */
export type LabelmapEdit = {
  target: Entry;
  policy: OverwritePolicy;
  marks: Marks;
  /** `background` paints only voxels without a label on the target's layer.
   * `everySegment` makes an erase mark take the voxel from the target and from
   * every segment that the policy replaces, as a paint mark does. */
  scope?: 'background' | 'everySegment';
  /** A locked segment holds this voxel of the frame. */
  onBlocked?(index: number): void;
  /** Every mark that no lock blocks, whether or not it changes a voxel. */
  onMark?(index: number, inside: boolean): void;
};

/** Edits of one time point or one image. The later edit wins a shared voxel
 * under the same overwrite policy as two separate actions. */
export type FrameEdits = { frame: LabelmapFrame; edits: LabelmapEdit[] };

/** Changed voxels of one layer. `split` marks the future layer of a segment
 * that has to leave a shared one. Its indices refer to the frame. */
export type LayerWrite = {
  frame: LabelmapFrame;
  labelmapId: string;
  runs: VoxelRuns;
  stores: SliceStore[];
  /** The slice of the frame that each store holds. */
  slices: number[];
  split?: Entry;
};

/** What a preview shows for one edit. The claimed voxels are also what
 * Accept plans again. Displaced voxels belong to segments on other layers. */
export type EditRecord = {
  changes: MaskDelta;
  displaced: DisplacedVoxels[];
  /** The storage of every slice, first the one of the target. */
  stores: SliceStore[];
};

export type DisplacedVoxels = {
  store: SliceStore;
  changes: MaskDelta;
  /** Leads from an index of the target's layer to this layer. */
  shift: number;
};

export type LabelmapPlan = {
  writes: LayerWrite[];
  /** Segments that need a layer of their own, because they now overlap a
   * segment that keeps its voxels on the shared layer. */
  splits: ReadonlySet<Entry>;
  /** Every segment that gains or loses a voxel. */
  affected: ReadonlySet<Entry>;
  /** Changed slices of the grid. Undefined when they need a full refresh. */
  slices?: number[];
  /** No segment gains or loses a voxel. */
  empty: boolean;
  /** One for each edit, in order, of a plan for a preview. Such a plan has no
   * writes. */
  records: (EditRecord | undefined)[];
  /** False when a lock or a binding changed after planning. */
  valid(): boolean;
};

/** Raised inside a pass. The next pass gives the segment its own layer. */
class Overlap {
  constructor(readonly target: Entry) {}
}

/** One slice of one layer while the edits run. The stored voxels stay as
 * they are. The first change copies the slice. */
class Slot {
  values: SliceValues;
  constructor(
    readonly before: SliceValues,
    readonly labelmapId: string,
    readonly store: SliceStore,
    readonly split?: Entry
  ) {
    this.values = before;
  }

  /** The copy that takes the changes. */
  edited(): SliceValues {
    if (this.values === this.before) this.values = this.before.slice();
    return this.values;
  }

  set(offset: number, value: number) {
    this.edited()[offset] = value;
  }
}

class SliceSlots {
  private readonly slots = new Map<string | Entry, Slot[]>();
  private readonly moving = new Map<string, EditRules[]>();

  constructor(
    private readonly frame: LabelmapFrame,
    private readonly slice: number,
    private readonly splits: readonly EditRules[]
  ) {
    for (const rules of splits) {
      const list = this.moving.get(rules.labelmapId) ?? [];
      list.push(rules);
      this.moving.set(rules.labelmapId, list);
    }
  }

  all() {
    return [...this.slots.values()].flat();
  }

  /** The place where the target is stored, or will be after its move. */
  own({ target, labelmapId }: EditRules): Slot | undefined {
    const stored = this.on(labelmapId);
    const [moved] = this.slots.get(target) ?? [];
    if (moved) return moved;
    if (stored.length > 1) throw new GridMismatch();
    return stored[0];
  }

  /** Every other layer that a mark of this target has to look at. */
  besides(rules: EditRules): { slot: Slot; roles: Uint8Array }[] {
    const { labelmapId, target } = rules;
    const moves = this.splits.some((other) => other.target === target);
    // Once the target has moved, its former neighbors are on another layer.
    const layers = moves ? [...rules.others, labelmapId] : rules.others;
    const siblings = layers.flatMap((id) =>
      this.on(id).map((slot) => ({ slot, roles: rules.rolesOn(id) }))
    );
    for (const other of this.splits) {
      if (other.target === target) continue;
      this.on(other.labelmapId);
      const [slot] = this.slots.get(other.target) ?? [];
      const role = rules.rolesOn(other.labelmapId)[other.label];
      if (slot) siblings.push({ slot, roles: Uint8Array.of(0, role) });
    }
    return siblings;
  }

  on(labelmapId: string): Slot[] {
    let slots = this.slots.get(labelmapId);
    if (slots) return slots;
    const { frame, slice } = this;
    slots = frame.at(slice, labelmapId).map((store) => {
      const stored = storedSlice(store, frame.size);
      const moving = this.moving.get(labelmapId);
      if (!moving) return new Slot(stored, labelmapId, store);
      // Plan on the state after the move. A segment that leaves takes its
      // stored voxels along, so they are no part of the difference.
      const rest = stored.slice() as SliceValues;
      for (const { target, label } of moving) {
        // The voxels of several images for a slice come together.
        const before = this.slots.get(target)?.[0].before;
        const alone = (before as Uint8Array) ?? new Uint8Array(frame.size);
        for (let i = 0; i < alone.length; i++) {
          if (stored[i] !== label) continue;
          alone[i] = SPLIT_LABEL;
          rest[i] = 0;
        }
        this.slots.set(target, [new Slot(alone, labelmapId, store, target)]);
      }
      return new Slot(rest, labelmapId, store);
    });
    this.slots.set(labelmapId, slots);
    return slots;
  }
}

/** A segment that is alone on a layer is stored as 1. */
const SPLIT_LABEL = 1;
const NO_ROLES = new Uint8Array(1);
/** Four marked voxels of a binary image. */
const FULL = 0x01010101;

/** A native fill costs more than it saves on the short runs of a noisy mask. */
function fillRun(values: SliceValues, value: number, from: number, to: number) {
  if (to - from > 16) values.fill(value, from, to);
  else for (let i = from; i < to; i++) values[i] = value;
}

/** What one edit does within one slice, for its preview. */
class Recorder {
  codes?: Uint8Array;
  readonly displaced = new Map<Slot, Uint8Array>();
  constructor(private readonly size: number) {}

  mark(offset: number, code: MaskCode) {
    (this.codes ??= new Uint8Array(this.size))[offset] = code;
  }

  fill(from: number, to: number, code: MaskCode) {
    fillRun((this.codes ??= new Uint8Array(this.size)), code, from, to);
  }

  displace(slot: Slot, offset: number) {
    let codes = this.displaced.get(slot);
    if (!codes) this.displaced.set(slot, (codes = new Uint8Array(this.size)));
    codes[offset] = MaskCode.Erase;
  }
}

/** The rules for one voxel. Each mark sees the marks before it. */
function penFor(
  edit: LabelmapEdit,
  rules: EditRules,
  slots: SliceSlots,
  base: number,
  recorder?: Recorder
): Pen {
  const own = slots.own(rules);
  const label = own?.split ? SPLIT_LABEL : rules.label;
  const ownRoles = own?.split ? NO_ROLES : rules.rolesOn(rules.labelmapId);
  const siblings = slots.besides(rules);

  function blocked(offset: number) {
    // A sparse layer can have no image for this slice.
    let locked = !own || ownRoles[own.values[offset]] === Role.Locked;
    for (let n = 0; !locked && n < siblings.length; n++)
      locked =
        siblings[n].roles[siblings[n].slot.values[offset]] === Role.Locked;
    if (locked) edit.onBlocked?.(base + offset);
    return locked;
  }

  const pen: Pen = {
    paint(offset) {
      if (blocked(offset)) return;
      edit.onMark?.(base + offset, true);
      const occupant = own.values[offset];
      if (edit.scope === 'background') {
        if (!occupant) own.set(offset, label);
        return;
      }
      let claimed = occupant !== label;
      if (claimed) {
        if (ownRoles[occupant] === Role.Kept) throw new Overlap(rules.target);
        own.set(offset, label);
      }
      // The target can hold the voxel already and still displace others.
      for (const { slot, roles } of siblings) {
        if (roles[slot.values[offset]] !== Role.Replaced) continue;
        slot.set(offset, 0);
        claimed = true;
        // On its own layer the paint of the target covers the other label.
        if (slot.labelmapId !== rules.labelmapId)
          recorder?.displace(slot, offset);
      }
      if (claimed) recorder?.mark(offset, MaskCode.Paint);
    },
    erase(offset) {
      const every = edit.scope === 'everySegment';
      if (every && blocked(offset)) return;
      edit.onMark?.(base + offset, false);
      if (every) {
        const held = own.values[offset];
        if (held && ownRoles[held] !== Role.Kept) own.set(offset, 0);
        for (const { slot, roles } of siblings)
          if (roles[slot.values[offset]] === Role.Replaced) slot.set(offset, 0);
      } else if (own?.values[offset] === label) {
        own.set(offset, 0);
        recorder?.mark(offset, MaskCode.Erase);
      }
    },
    stamp(image, operation) {
      const { length } = image;
      const removes = operation === 'remove';
      const whole = operation === 'set';
      if (!own || siblings.length || edit.scope || edit.onMark) {
        for (let i = 0; i < length; i++) {
          if (image[i]) (removes ? pen.erase : pen.paint)(i);
          else if (whole) pen.erase(i);
        }
        return;
      }
      // Only the layer of the target counts. Handle runs of empty and of own
      // voxels here, and leave another segment to the rules above.
      let values = own.values;
      const marks = wordsOf(image);
      const stored = marks && wordsOf(values);
      for (let i = 0; i < length; ) {
        if (stored && !(i & 3) && !marks[i >> 2] && !stored[i >> 2]) {
          i += 4;
          continue;
        }
        const from = i++;
        const inside = image[from];
        const held = values[from];
        const paints = !!inside && !removes;
        if (paints ? held === label : held !== label || !(inside || whole))
          continue;
        if (held && paints) {
          pen.paint(from);
          values = own.values;
          continue;
        }
        while (i < length && image[i] === inside && values[i] === held) {
          const full = paints && stored && !(i & 3);
          i += full && marks[i >> 2] === FULL && !stored[i >> 2] ? 4 : 1;
        }
        values = own.edited();
        fillRun(values, paints ? label : 0, from, i);
        recorder?.fill(from, i, paints ? MaskCode.Paint : MaskCode.Erase);
      }
    },
  };
  return pen;
}

function record(
  records: EditRecord[],
  n: number,
  frame: LabelmapFrame,
  rules: EditRules,
  slots: SliceSlots,
  { codes, displaced }: Recorder
) {
  if (!codes) return;
  const { width, size } = frame;
  const height = size / width;
  const [{ store }] = slots.on(rules.labelmapId);
  const entry = (records[n] ??= {
    changes: new MaskDelta(width, height, rules.label),
    displaced: [],
    stores: [],
  });
  entry.stores.push(store, ...[...displaced.keys()].map((slot) => slot.store));
  entry.changes.appendSlice(store.offset, codes);
  for (const [slot, erased] of displaced) {
    let part = entry.displaced.find(
      ({ store: { pixels } }) => pixels === slot.store.pixels
    );
    if (!part)
      entry.displaced.push(
        (part = {
          store: slot.store,
          changes: new MaskDelta(width, height, 1),
          shift: slot.store.offset - store.offset,
        })
      );
    part.changes.appendSlice(slot.store.offset, erased);
  }
}

/** Add the difference of one slice to the writes of each layer. */
function collect(
  slots: Slot[],
  frame: LabelmapFrame,
  slice: number,
  writes: Map<object, LayerWrite>,
  touched: (slot: Slot, labels: ReadonlySet<number>) => void
) {
  let changed = false;
  for (const slot of slots) {
    const { before, values, store, labelmapId, split } = slot;
    if (before === values) continue;
    const key = split ?? store.pixels;
    const base = split ? slice * frame.size : store.offset;
    const labels = new Set<number>();
    let write: LayerWrite;
    let lastFrom: number, lastTo: number;
    for (let i = 0; i < values.length; i++) {
      const from = before[i],
        to = values[i];
      if (from === to) continue;
      if (!write) {
        write = writes.get(key);
        if (!write)
          writes.set(
            key,
            (write = {
              frame,
              labelmapId,
              split,
              runs: new VoxelRuns(split ? undefined : store.pixels),
              stores: [],
              slices: [],
            })
          );
        write.stores.push(store);
        write.slices.push(slice);
      }
      if (from !== lastFrom || to !== lastTo) {
        labels.add((lastFrom = from)).add((lastTo = to));
      }
      write.runs.add(base + i, from, to);
    }
    if (!write) continue;
    changed = true;
    touched(slot, labels);
  }
  return changed;
}

/** One pass over the marks with a known set of segments that move. */
function* simulate(
  groups: readonly FrameEdits[],
  splits: ReadonlySet<Entry>,
  recording: boolean
): Generator<void, Omit<LabelmapPlan, 'valid' | 'splits'>> {
  const writes: LayerWrite[] = [];
  const affected = new Set<Entry>();
  const records: EditRecord[] = [];
  const changedSlices: number[] = [];
  let first = 0;
  for (const { frame, edits } of groups) {
    const rules = edits.map(({ target, policy }) => {
      const rule = new EditRules(target, policy);
      const [store] = frame.at(0, rule.labelmapId);
      if (store && !fitsLabel(store.pixels, rule.label))
        throw new RangeError('Label does not fit the target voxel type');
      return rule;
    });
    const moving = rules.filter(
      (rule, n) =>
        splits.has(rule.target) &&
        rules.findIndex(({ target }) => target === rule.target) === n
    );
    const layers = new Map<object, LayerWrite>();
    const touched = (slot: Slot, labels: ReadonlySet<number>) => {
      if (slot.split) affected.add(slot.split);
      else
        for (const { segments } of rules)
          segments.get(slot.labelmapId)?.forEach((segment, label) => {
            if (labels.has(label)) affected.add(segment);
          });
    };
    const every = edits.some(({ marks }) => !marks.slices);
    const slices = every
      ? Array.from({ length: frame.depth }, (_, k) => k)
      : [...new Set(edits.flatMap(({ marks }) => [...marks.slices]))].sort(
          (a, b) => a - b
        );
    for (const slice of slices) {
      if (slice >= frame.depth)
        throw new RangeError('Voxel outside the labelmap');
      const slots = new SliceSlots(frame, slice, moving);
      for (const [n, edit] of edits.entries()) {
        if (edit.marks.slices && !edit.marks.slices.has(slice)) continue;
        const recorder = recording ? new Recorder(frame.size) : undefined;
        edit.marks.visit(
          slice,
          penFor(edit, rules[n], slots, slice * frame.size, recorder)
        );
        if (recorder)
          record(records, first + n, frame, rules[n], slots, recorder);
      }
      if (!recording && collect(slots.all(), frame, slice, layers, touched))
        changedSlices.push(slice);
      yield;
    }
    writes.push(...layers.values());
    first += edits.length;
  }
  return {
    writes,
    affected,
    empty: !writes.length && !records.some((item) => item?.changes.size),
    records,
    slices: groups.length === 1 && !splits.size ? changedSlices : undefined,
  };
}

/**
 * Resolve every membership before anything is written. The plan holds the
 * storage values of all layers that change, including the layer that an
 * overlapping segment will get. `moving` names segments that get one in any
 * case. Nothing visible changes here.
 */
export function* planning(
  groups: readonly FrameEdits[],
  recording = false,
  moving: Iterable<Entry> = []
): Generator<void, LabelmapPlan> {
  const splits = new Set(moving);
  const valid = groups.length
    ? captureSegments(groups[0].edits[0].target.parent)
    : () => true;
  for (;;) {
    try {
      const plan = yield* simulate(groups, splits, recording);
      return { ...plan, splits, valid };
    } catch (error) {
      if (!(error instanceof Overlap) || splits.has(error.target)) throw error;
      splits.add(error.target);
    }
  }
}

export function planLabelmapWrite(
  groups: readonly FrameEdits[],
  recording = false,
  moving?: Iterable<Entry>
): LabelmapPlan {
  const steps = planning(groups, recording, moving);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value as LabelmapPlan;
  }
}

/** Yield between slices, so the user can scroll, revoke access or cancel a
 * large result. The caller compares the stored voxels again afterwards. */
export async function planInTurns(
  groups: readonly FrameEdits[],
  recording: boolean,
  signal: AbortSignal
): Promise<LabelmapPlan | undefined> {
  const scheduler = (globalThis as { scheduler?: { yield(): Promise<void> } })
    .scheduler;
  const steps = planning(groups, recording);
  let deadline = performance.now() + 10;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value as LabelmapPlan;
    if (performance.now() < deadline) continue;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal.aborted) return;
    deadline = performance.now() + 10;
  }
}
