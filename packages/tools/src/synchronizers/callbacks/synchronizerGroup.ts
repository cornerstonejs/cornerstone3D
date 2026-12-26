import { viewportKey } from '../../store/viewportKey';
import { vec3 } from 'gl-matrix';
import type { Types } from '@cornerstonejs/core';
import { Enums, getRenderingEngine, utilities } from '@cornerstonejs/core';
import type { Synchronizer } from '../../store';

/** The distance in millimetres under which two positions are one. */
export const POSITION_TOLERANCE = 1e-4;

/** The relative difference under which two parallel scales are one. */
const SCALE_TOLERANCE = 1e-6;

/** The relative difference under which two values of a framing are one. */
const FRAMING_TOLERANCE = 1e-5;

/**
 * What an event of a source asks of the synchronizers that link views:
 *
 * - `join`: the source was mounted or resized. It is no change of the group:
 *   the source takes the view of the group.
 * - `scroll`: the source shows another slice and nothing else changed.
 * - `view`: the view of the source changed: a zoom, a pan, a rotation, a
 *   flip, a jump, a reset.
 */
export type SourceChange = 'join' | 'scroll' | 'view';

/**
 * The targets that are in step with the group of their synchronizer: a
 * viewport that drove the group, or that the group wrote or found in step.
 * Each is the entry of the synchronizer, which goes when the viewport leaves:
 * one that is added again starts out of step.
 */
const targetsInStep = new WeakSet<Types.IViewportId>();

/**
 * The image that a synchronizer asked a stack of its group for last, by the
 * entry of the target.
 */
const askedImages = new WeakMap<Types.IViewportId, number>();

/**
 * The member of the group whose view a source takes for an event of a mount
 * or a resize, by synchronizer and event, so that every target of one
 * event reads the same answer. `null` when there is none.
 */
const groupMemberOfEvent = new WeakMap<
  Synchronizer,
  WeakMap<object, unknown>
>();

/** Whether two parallel scales are one. */
export function isSameScale(scale: number, other: number): boolean {
  return (
    Math.abs(scale - other) <=
    SCALE_TOLERANCE * Math.max(Math.abs(scale), Math.abs(other))
  );
}

export { viewportKey };

/**
 * Whether two framings have the same values, within the rounding of a framing
 * that one viewport took from another. `framing` names the fields.
 */
export function isSameFraming(framing: unknown, other: unknown): boolean {
  if (typeof framing === 'number' && typeof other === 'number') {
    return (
      Math.abs(framing - other) <=
      FRAMING_TOLERANCE * Math.max(1, Math.abs(framing), Math.abs(other))
    );
  }

  if (!framing || !other || typeof framing !== 'object') {
    return framing === other;
  }

  return Object.entries(framing).every(([key, value]) =>
    isSameFraming(value, other[key as keyof typeof other])
  );
}

/** The viewport of the ids of a synchronizer member, when it is enabled. */
export function getViewportOf(
  id: Types.IViewportId
): Types.IViewport | undefined {
  return getRenderingEngine(id.renderingEngineId)?.getViewport(id.viewportId);
}

/** The ids and the viewport of a member, when it shows data. */
export function getMemberShowingData(
  id: Types.IViewportId
): { id: Types.IViewportId; viewport: Types.IViewport } | undefined {
  const viewport = getViewportOf(id);

  return viewport?.getDisplaySets?.().length ? { id, viewport } : undefined;
}

/** The entry of a viewport among the targets of a synchronizer. */
function getTarget(
  synchronizer: Synchronizer,
  viewport: Types.IViewportId
): Types.IViewportId | undefined {
  const key = viewportKey(viewport);

  return synchronizer
    .getTargetViewports()
    .find((target) => viewportKey(target) === key);
}

/** Records that a viewport is in step with the group of a synchronizer. */
export function setInStep(
  synchronizer: Synchronizer,
  viewport: Types.IViewportId
): void {
  const target = getTarget(synchronizer, viewport);

  if (target) {
    targetsInStep.add(target);
  }
}

/**
 * Records that a synchronizer asked a stack of its group for an image. The
 * NEW_IMAGE of that image is the answer of the stack, not a scroll of it.
 */
export function setAskedImage(
  synchronizer: Synchronizer,
  viewport: Types.IViewportId,
  imageIdIndex: number
): void {
  const target = getTarget(synchronizer, viewport);

  if (target) {
    askedImages.set(target, imageIdIndex);
  }
}

/** Forgets the image that a synchronizer asked a viewport for. */
export function clearAskedImage(
  synchronizer: Synchronizer,
  viewport: Types.IViewportId
): void {
  const target = getTarget(synchronizer, viewport);

  if (target) {
    askedImages.delete(target);
  }
}

/**
 * Whether the image that a stack shows now is the one that the synchronizer
 * asked it for. Any other image is one that the viewport went to itself, and
 * the image asked for before counts no longer.
 */
export function isAskedImage(
  synchronizer: Synchronizer,
  viewport: Types.IViewportId,
  imageIdIndex: number
): boolean {
  const target = getTarget(synchronizer, viewport);

  if (!target || !askedImages.has(target)) {
    return false;
  }

  if (askedImages.get(target) === imageIdIndex) {
    return true;
  }

  clearAskedImage(synchronizer, viewport);

  return false;
}

/**
 * Whether the two cameras of a CAMERA_MODIFIED event differ by a move along
 * the normal alone, as after a scroll of a volume.
 */
function movesOnlyAlongNormal({
  camera,
  previousCamera,
}: Partial<Types.EventTypes.CameraModifiedEventDetail>): boolean {
  if (
    !camera?.focalPoint ||
    !camera.viewPlaneNormal ||
    !camera.viewUp ||
    !previousCamera?.focalPoint ||
    !previousCamera.viewPlaneNormal ||
    !previousCamera.viewUp ||
    !isSameScale(camera.parallelScale, previousCamera.parallelScale) ||
    !utilities.isEqual(
      camera.viewPlaneNormal,
      previousCamera.viewPlaneNormal
    ) ||
    !utilities.isEqual(camera.viewUp, previousCamera.viewUp)
  ) {
    return false;
  }

  const move = vec3.sub(
    [0, 0, 0],
    camera.focalPoint,
    previousCamera.focalPoint
  );
  const alongNormal = vec3.dot(move, camera.viewPlaneNormal);
  const inPlane = vec3.scaleAndAdd(
    [0, 0, 0],
    move,
    camera.viewPlaneNormal,
    -alongNormal
  );

  return (
    Math.abs(alongNormal) > POSITION_TOLERANCE &&
    vec3.length(inPlane) <= POSITION_TOLERANCE
  );
}

/**
 * What an event of a source asks of a synchronizer that links views, from the
 * cause that the event names and never from its cameras: the camera of a
 * mount, a resize and a scroll of a stack are the same before and after.
 *
 * A stack that scrolls fires CAMERA_MODIFIED when an image is asked for, with
 * nothing to follow yet, and NEW_IMAGE when the view is at that image. A
 * volume that scrolls has its new camera at once, so its NEW_IMAGE has nothing
 * to add. The NEW_IMAGE of a mount and of a better stage of the image on
 * display move no view.
 *
 * @returns Undefined when the event asks for nothing.
 */
export function getSourceChange(event?: Event): SourceChange | undefined {
  const { detail, type } = (event ?? {}) as CustomEvent;

  if (type === Enums.Events.NEW_IMAGE) {
    const { cause, image } = detail as Types.EventTypes.NewImageEventDetail;

    return cause === 'navigation' && image ? 'scroll' : undefined;
  }

  const { cause } = (detail ??
    {}) as Partial<Types.EventTypes.CameraModifiedEventDetail>;

  if (cause === 'mount' || cause === 'resize') {
    return 'join';
  }

  if (cause === 'imageRequest') {
    return;
  }

  return detail && movesOnlyAlongNormal(detail) ? 'scroll' : 'view';
}

/**
 * The member of the group of a synchronizer whose view a source takes when
 * it joins the group (`getSourceChange`): the first target
 * of the synchronizer other than the source, in the order the viewports
 * were added, that `getMember` gives and that is in step with the group.
 * When none is in step and `getMember` gives one other target alone, the
 * group is that target: a viewport that was placed while it was alone in
 * the group (`Synchronizer.fireEvent` skips the source, so the events of a
 * lone viewport reach no callback), or that was mounted before it was
 * added. Undefined when there is none, or several none of which is in step.
 * The answer is kept for the event, so that the targets of one event read
 * one answer.
 *
 * @param getMember - The member for the ids of a target, undefined for a
 *   target that cannot be the group (it shows no data).
 */
export function getGroupMember<T>(
  synchronizer: Synchronizer,
  sourceId: Types.IViewportId,
  event: object | undefined,
  getMember: (id: Types.IViewportId) => T | undefined
): T | undefined {
  let ofEvent = groupMemberOfEvent.get(synchronizer);

  if (event && ofEvent?.has(event)) {
    return (ofEvent.get(event) as T | null) ?? undefined;
  }

  const sourceKey = viewportKey(sourceId);
  const placed: T[] = [];
  let member: T | undefined;

  for (const id of synchronizer.getTargetViewports()) {
    const key = viewportKey(id);
    const candidate = key === sourceKey ? undefined : getMember(id);

    if (candidate === undefined) {
      continue;
    }

    if (targetsInStep.has(id)) {
      member = candidate;
      break;
    }

    placed.push(candidate);
  }

  member ??= placed.length === 1 ? placed[0] : undefined;

  if (event) {
    if (!ofEvent) {
      ofEvent = new WeakMap();
      groupMemberOfEvent.set(synchronizer, ofEvent);
    }

    ofEvent.set(event, member ?? null);
  }

  return member;
}
