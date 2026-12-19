import { utilities } from '@cornerstonejs/core';
import type { Annotation, Annotations } from '../../types';
import { holeFromAnnotation } from '../../utilities/contours/region';
import { contourPlane } from '../../utilities/contourSegmentation/contourPlanes';
import { assertId } from '../records';
import type { AnnotationOptions } from '../annotationStore';
import { addAnnotations, getAnnotation } from './annotationState';
import type { SegmentTarget } from '../../display/types';

/** Resolve either direction of a legacy link within this import only.
 * Parent lists define boundary order. Append child-only links in input order. */
export function importLegacyAnnotations(
  input: Annotations,
  options?: AnnotationOptions
) {
  const records = utilities.deepClone(input);
  const byId = new Map<string, Annotation>();
  for (const record of records) {
    const id = assertId(record.annotationUID);
    if (byId.has(id) || getAnnotation(id))
      throw new Error('Duplicate annotation UID ' + id);
    byId.set(id, record);
  }
  const links = new Map<Annotation, Annotation>();
  function link(parentId: string, childId: string) {
    const parent = byId.get(parentId),
      child = byId.get(childId);
    if (!parent || !child)
      throw new Error('Missing annotation in legacy import');
    if (links.has(child) && links.get(child) !== parent)
      throw new Error('Conflicting parents for ' + childId);
    if (parent === child) throw new Error('Cyclic annotation family');
    links.set(child, parent);
  }
  for (const parent of records) {
    const children = parent.childAnnotationUIDs ?? [];
    if (!Array.isArray(children) || new Set(children).size !== children.length)
      throw new Error('Invalid child list for ' + parent.annotationUID);
    for (const id of children) link(parent.annotationUID, id);
  }
  for (const child of records)
    if (child.parentAnnotationUID != null)
      link(child.parentAnnotationUID, child.annotationUID);

  const converted = new Map<
    Annotation,
    { parent: Annotation; index: number }
  >();
  for (const [child, parent] of links) {
    if (!parent.data.contour && !child.data.contour) {
      child.parentAnnotationUID = parent.annotationUID;
      const ids = (parent.childAnnotationUIDs ??= []);
      if (!ids.includes(child.annotationUID)) ids.push(child.annotationUID);
      continue;
    }
    if (
      links.has(parent) ||
      child.childAnnotationUIDs?.length ||
      child.data.contour?.holes?.length
    )
      throw new Error(
        'Cyclic or nested legacy contour. Import islands as independent regions'
      );
    assertSameRegion(parent, child);
    const hole = holeFromAnnotation(child);
    (parent.data.contour.holes ??= []).push(hole);
    converted.set(child, {
      parent,
      index: parent.data.contour.holes.length - 1,
    });
    delete parent.childAnnotationUIDs;
    parent.invalidated = true;
  }
  const owners = records.filter((record) => !converted.has(record));
  // addAnnotations preflights every ring, owner, permission and collection
  // before installing any records or publishing the import.
  const annotationUIDs = addAnnotations(owners, options);
  const holes = new Map<string, { annotationUID: string; holeId: string }>();
  if (annotationUIDs.length)
    for (const [child, { parent, index }] of converted)
      holes.set(child.annotationUID, {
        annotationUID: parent.annotationUID,
        holeId: parent.data.contour.holes[index].holeId,
      });
  return { annotationUIDs, holes };
}

function assertSameRegion(parent: Annotation, child: Annotation) {
  const a = parent.data.segmentation as SegmentTarget,
    b = child.data.segmentation as SegmentTarget;
  const plane = parent.data.contour && contourPlane(parent);
  if (
    !plane ||
    !child.data.contour?.closed ||
    !parent.data.contour.closed ||
    plane.key !== contourPlane(child)?.key ||
    parent.collectionId !== child.collectionId ||
    a?.segmentationId !== b?.segmentationId ||
    a?.segmentIndex !== b?.segmentIndex ||
    [
      'FrameOfReferenceUID',
      'displaySetId',
      'volumeId',
      'referencedImageId',
      'dimensionGroupNumber',
      'segmentationId',
      'segmentIndex',
    ].some((key) => parent.metadata[key] !== child.metadata[key])
  )
    throw new Error(
      'Legacy contour and hole must share a collection, source, plane, phase and segment'
    );
  if (
    child.isLocked ||
    child['readOnly'] ||
    child['isReadOnly'] ||
    (child.isVisible ?? true) !== (parent.isVisible ?? true) ||
    (child.data.label && child.data.label !== parent.data.label) ||
    (child.data.text && child.data.text !== parent.data.text)
  )
    throw new Error(
      'Migrate independently protected, visible or labelled boundaries manually'
    );
}
