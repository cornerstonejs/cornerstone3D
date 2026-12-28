import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import {
  contourPhase,
  contourPhaseReader,
  shownPhase,
} from '../../utilities/contourSegmentation/contourPhases';
import { annotationEntry, type Entry } from '../records';

type Phase = number | undefined;
type Contours = {
  revision: number;
  data: unknown;
  /** The contours of each phase, with those that belong to every phase. */
  byPhase: Map<Phase, readonly string[]>;
  /** One contour of a 4D series, to ask which phase a viewport shows of it. */
  phased?: Annotation;
  /** One contour of each series that has no phase. */
  unphased: Map<string, Annotation>;
};

const read = new WeakMap<Entry, Contours>();

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * The contours of a segmentation by the phase that they were drawn on. A list
 * keeps its identity until a contour joins or leaves it. It says nothing about
 * the points of the contours.
 */
function contoursOf(owner: Entry): Contours {
  const data = (owner.data() as Segmentation).representationData.Contour;
  const known = read.get(owner);
  if (
    known?.revision === owner.revision &&
    known.data === data &&
    // The headers that tell the phase of a series can arrive later.
    [...known.unphased.values()].every((c) => !contourPhase(c.metadata))
  )
    return known;

  const lists = new Map<Phase, string[]>();
  const unphased = new Map<string, Annotation>();
  let phased: Annotation;
  const phaseOf = contourPhaseReader();
  // Reading the map walks all contours, and a viewport asks at each render. The
  // revision changes when a contour joins or leaves.
  for (const uids of data?.annotationUIDsMap?.values() ?? []) {
    for (const uid of uids) {
      const contour = annotationEntry(uid)?.data() as Annotation;
      if (!contour) continue;
      const phase = phaseOf(contour.metadata);
      if (phase) phased ??= contour;
      else unphased.set(contour.metadata?.displaySetId ?? '', contour);
      if (!lists.has(phase)) lists.set(phase, []);
      lists.get(phase).push(uid);
    }
  }
  const everywhere = lists.get(undefined);
  if (phased && everywhere)
    for (const [phase, uids] of lists)
      if (phase !== undefined) uids.push(...everywhere);

  const byPhase = new Map<Phase, readonly string[]>();
  for (const [phase, uids] of lists) {
    const before = known?.byPhase.get(phase);
    byPhase.set(phase, before && sameList(before, uids) ? before : uids);
  }
  const contours = {
    revision: owner.revision,
    data,
    byPhase,
    phased,
    unphased,
  };
  read.set(owner, contours);
  return contours;
}

/**
 * The phase whose contours a viewport shows, and those contours. A mask or a
 * surface that is made for the viewport holds exactly them.
 *
 * `phase` is undefined for one result that fits every phase: contours of a 3D
 * series, or a segmentation that belongs to one phase as a whole.
 */
export function shownContours(
  owner: Entry,
  viewport: Types.IViewport
): { phase: Phase; contours: readonly string[] | undefined } {
  const { byPhase, phased } = contoursOf(owner);
  const of = (phase: Phase) => byPhase.get(phase) ?? byPhase.get(undefined);
  if (!phased) return { phase: undefined, contours: of(undefined) };
  const own = (owner.data() as Segmentation).source?.dimensionGroupNumber;
  if (own) return { phase: undefined, contours: of(own) };
  const phase =
    shownPhase(viewport, phased.metadata) ??
    // A pane that knows no phase shows the first one, as for a 4D labelmap.
    Math.min(...[...byPhase.keys()].filter((key) => key !== undefined));
  return { phase, contours: of(phase) };
}
