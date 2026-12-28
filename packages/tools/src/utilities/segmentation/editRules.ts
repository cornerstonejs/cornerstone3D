import {
  bindingForEdit,
  getSegmentBinding,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  awaitedEntries,
  checkWrite,
  isHeld,
  type Entry,
} from '../../stateManagement/records';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { replaces, type OverwritePolicy } from './overwritePolicy';

/** What an edit of the target does with a voxel that holds another segment. */
export enum Role {
  /** The value belongs to no segment. The policy decides, see `keeps`. */
  None,
  Self,
  /** Loses the voxel to the target. */
  Replaced,
  /** Keeps the voxel. The target needs a layer of its own there. */
  Kept,
  /** Blocks the mark in every mode. */
  Locked,
}

type Roles = Uint8Array;

/**
 * The one place that decides which segments a mark can change. A brush, a
 * preview, Accept and an application edit all ask the same rules. They map
 * the stored labels of each layer to a role for one target. Whoever stores
 * something checks the access to the target itself.
 */
export class EditRules {
  readonly labelmapId: string;
  readonly label: number;
  /** Other layers that a mark has to look at. */
  readonly others: readonly string[];
  /** A segment on the same layer keeps its voxels under this policy. A layer
   * shows one label for each voxel, so a proposal needs another one. */
  readonly sharesLayer: boolean;
  /** A segment is locked, so it can hold voxels under the marks. */
  readonly locks: boolean;
  readonly segments = new Map<string, Map<number, Entry>>();
  private readonly roles = new Map<string, Roles>();
  private readonly pending = new Map<string, Roles>();
  /** The pending roles on the layer of the target. */
  private readonly own: Roles;

  constructor(
    readonly target: Entry,
    readonly policy: OverwritePolicy
  ) {
    const owner = target.parent;
    const mask = owner.data() as Segmentation;
    const binding = bindingForEdit(mask, target.target.segmentIndex);
    this.labelmapId = binding?.labelmapId;
    this.label = binding?.labelValue ?? target.target.segmentIndex;
    const relevant = new Set<string>();
    this.assign(this.labelmapId, this.label, target, Role.Self, Role.Self);
    let shares = false;
    let locks = false;
    const waiting = awaitedEntries(owner);
    for (const segment of [...owner.children, ...waiting]) {
      const { segmentIndex } = segment.target;
      if (!segmentIndex || segment === target) continue;
      const stored = waiting.includes(segment)
        ? bindingForEdit(mask, segmentIndex)
        : getSegmentBinding(mask, segmentIndex);
      if (!stored) continue;
      const chosen = replaces(policy, segment) ? Role.Replaced : Role.Kept;
      const role = isHeld(segment) ? Role.Locked : chosen;
      this.assign(stored.labelmapId, stored.labelValue, segment, role, chosen);
      locks ||= role === Role.Locked;
      shares ||= stored.labelmapId === this.labelmapId && chosen === Role.Kept;
      if (role !== Role.Kept && stored.labelmapId !== this.labelmapId)
        relevant.add(stored.labelmapId);
    }
    this.own = this.pending.get(this.labelmapId);
    this.others = [...relevant];
    this.sharesLayer = shares;
    this.locks = locks;
  }

  private assign(
    layer: string,
    label: number,
    segment: Entry,
    stored: Role,
    pending: Role
  ) {
    let labels = this.segments.get(layer);
    if (!labels) this.segments.set(layer, (labels = new Map()));
    labels.set(label, segment);
    setRole(this.roles, layer, label, stored);
    setRole(this.pending, layer, label, pending);
  }

  /** Index the result with a stored label. A label without a segment reads
   * 0 or undefined. */
  rolesOn(labelmapId: string): Roles {
    return this.roles.get(labelmapId) ?? NO_ROLES;
  }

  /** The same for voxels that only a proposal has. A lock makes no difference
   * among them, because Accept refuses the marks of a locked segment, and all
   * others with them. */
  pendingRolesOn(labelmapId: string): Roles {
    return this.pending.get(labelmapId) ?? NO_ROLES;
  }

  /** Whether a label on the layer of the target stays where it is, under paint
   * and under an eraser of every segment. One without a segment is data of the
   * application. Only the policy `none` protects it. */
  keeps(label: number): boolean {
    const role = this.own[label] || Role.None;
    return role === Role.None
      ? !!label && this.policy === 'none'
      : role === Role.Kept;
  }
}

function setRole(
  layers: Map<string, Roles>,
  layer: string,
  label: number,
  role: Role
) {
  let roles = layers.get(layer);
  if (!roles || roles.length <= label) {
    const wider = new Uint8Array(Math.max(256, label + 1));
    if (roles) wider.set(roles);
    layers.set(layer, (roles = wider));
  }
  roles[label] = role;
}

const NO_ROLES = new Uint8Array(1);

/** Bindings and protection of every segment. A plan made before an await is
 * only valid while these are unchanged. */
export function captureSegments(owner: Entry): () => boolean {
  const read = () => {
    const mask = owner.data() as Segmentation;
    return [...owner.children]
      .filter((child) => child.target.segmentIndex)
      .map((segment) => {
        const binding = getSegmentBinding(mask, segment.target.segmentIndex);
        return {
          segment,
          writable: checkWrite(segment).allowed,
          labelmapId: binding?.labelmapId,
          labelValue: binding?.labelValue,
        };
      });
  };
  const before = read();
  return () => {
    const now = read();
    return (
      now.length === before.length &&
      now.every((item, i) =>
        Object.entries(item).every(([key, value]) => before[i][key] === value)
      )
    );
  };
}
