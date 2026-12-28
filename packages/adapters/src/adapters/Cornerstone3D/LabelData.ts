import type { Types } from '@cornerstonejs/tools';
import { COMMENT_CODE, TEXT_ANNOTATION_POSITION } from './constants';
import { toArray, toScoord } from '../helpers';
import dcmjs from '@dcmjs-org/dcmjs';
import CodingScheme from './CodingScheme';

const {
  sr: { valueTypes, coding },
} = dcmjs;

/**
 * Wrap a dcmjs TID.1501 content item creator with a label text/position store
 * enhancements.
 * THis removes the incorrect label text encoding inside finding sites, and
 * adds it as a qualitative evaluation comment entry
 * As well, if the position is included, it will be encoded as an SCOORD entry
 * tagged to a private text annotation position value.
 */
export default class LabelData {
  protected tid300Item;
  protected annotation: Types.Annotation;
  public ReferencedSOPSequence;
  /**
   * True when the shape is a SCOORD3D, so the text position is one too.
   * An annotation with no referencedImageId gets a SCOORD3D position anyway.
   */
  protected is3DMeasurement: boolean;

  constructor(
    tid300Item,
    annotation: Types.Annotation,
    is3DMeasurement: boolean = false
  ) {
    this.tid300Item = tid300Item;
    this.annotation = annotation;
    this.ReferencedSOPSequence = tid300Item.ReferencedSOPSequence;
    this.is3DMeasurement = is3DMeasurement;
  }

  /**
   * This adds the additional information from the annotation data for
   * the label data.
   */
  public contentItem() {
    const contentEntries = this.tid300Item.contentItem();
    this.fixScoordRelationships(contentEntries);
    const { label, handles } = this.annotation.data;

    if (label) {
      contentEntries.push(this.createQualitativeLabel(label));
      this.filterCornerstoneFreeText(contentEntries);
    }
    if (handles?.textBox?.hasMoved) {
      contentEntries.push(this.createQualitativeLabelPosition(this.annotation));
    }
    return contentEntries;
  }

  /**
   * Ensure SCOORD/SCOORD3D children of NUM use INFERRED FROM (TID 320).
   * Applied during content generation so output is correct from the start.
   */
  protected fixScoordRelationships(contentEntries: unknown[]) {
    const INFERRED_FROM = valueTypes.RelationshipTypes.INFERRED_FROM;
    for (const entry of contentEntries) {
      const item = entry as Record<string, unknown>;
      const contentSeq = item.ContentSequence;
      const children = this.normalizeContentSequence(contentSeq);
      for (const child of children) {
        if (
          (child.ValueType === 'SCOORD' || child.ValueType === 'SCOORD3D') &&
          (child.RelationshipType === 'CONTAINS' ||
            child.RelationshipType === 'Contains')
        ) {
          child.RelationshipType = INFERRED_FROM;
        }
      }
    }
  }

  protected normalizeContentSequence(
    contentSeq: unknown
  ): Array<Record<string, unknown>> {
    if (!contentSeq) return [];
    if (Array.isArray(contentSeq))
      return contentSeq as Array<Record<string, unknown>>;
    return [contentSeq as Record<string, unknown>];
  }

  /**
   * Remove the incorrect finding sites entry for the text label.
   * Updated to support the new coding scheme with legacy fallback.
   * `ConceptCodeSequence` is read as an array or a single item, because the
   * dcmjs 1.0 TID300 writer gives a one-item sequence as the item object.
   */
  public filterCornerstoneFreeText(contentEntries) {
    const { codeValues } = CodingScheme;

    const freeTextCodes = [
      codeValues.FREE_TEXT_CODE_VALUE,
      codeValues.CORNERSTONEFREETEXT, // legacy support
    ];

    for (let i = 0; i < contentEntries.length; i++) {
      const group = contentEntries[i];
      if (!group.ConceptCodeSequence) {
        continue;
      }

      const codes = toArray(group.ConceptCodeSequence);
      const csLabel = codes.findIndex((item) =>
        freeTextCodes.includes(item.CodeValue)
      );

      if (csLabel !== -1) {
        const remaining = codes.filter((_, index) => index !== csLabel);
        if (remaining.length === 0) {
          contentEntries.splice(i, 1);
        } else {
          group.ConceptCodeSequence = remaining;
        }
        return;
      }
    }
  }

  /**
   * This is the standard TID.1501 method to create a qualitative label
   * comment.  It returns the DCM:121106 comment code with the text value
   * contained within the text.  This allows for comments of up to 2^32-4
   * characters
   */
  public createQualitativeLabel(label: string) {
    const relationshipType = valueTypes.RelationshipTypes.CONTAINS;
    return new valueTypes.TextContentItem({
      name: new coding.CodedConcept(COMMENT_CODE),
      relationshipType,
      value: label,
    });
  }

  /**
   * Creates a qualitative evaluation text label position as an SCOORD (3D)
   * position labelled with the text annotation position indicator.
   */
  public createQualitativeLabelPosition(annotation: Types.Annotation) {
    const { textBox } = annotation.data.handles;
    const { referencedImageId, FrameOfReferenceUID: frameOfReferenceUID } =
      annotation.metadata;
    // A SCOORD3D needs a frame of reference, so without one an annotation
    // that has an image keeps the SCOORD position it had before.
    const is3DMeasurement =
      (this.is3DMeasurement && !!frameOfReferenceUID) || !referencedImageId;
    const { x, y, z } = toScoord(
      { is3DMeasurement, referencedImageId },
      textBox.worldPosition
    );

    const graphicType = valueTypes.GraphicTypes.POINT;
    const relationshipType = valueTypes.RelationshipTypes.CONTAINS;
    const name = new coding.CodedConcept(TEXT_ANNOTATION_POSITION);

    const scoord = is3DMeasurement
      ? new valueTypes.Scoord3DContentItem({
          name,
          relationshipType,
          graphicType,
          graphicData: [x, y, z],
          frameOfReferenceUID,
        })
      : new valueTypes.ScoordContentItem({
          name,
          relationshipType,
          graphicType,
          graphicData: [x, y],
        });

    // A SCOORD3D takes no SELECTED FROM child (PS3.3 Table A.35.13-2)
    if (is3DMeasurement) {
      return scoord;
    }

    // Required by TID 1501
    scoord.ContentSequence = [
      {
        RelationshipType: valueTypes.RelationshipTypes.SELECTED_FROM,
        ValueType: valueTypes.ValueTypes.IMAGE,
        ReferencedSOPSequence: this.ReferencedSOPSequence,
      },
    ];

    return scoord;
  }
}
