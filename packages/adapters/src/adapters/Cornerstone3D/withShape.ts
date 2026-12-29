import { utilities } from '@dcmjs-org/dcmjs';
import { toArray } from '../helpers';

const { Polyline, Circle, Ellipse } = utilities.TID300;

/** TID 1410: the region of a planar ROI measurement group. */
export const IMAGE_REGION = {
  CodeValue: '111030',
  CodingSchemeDesignator: 'DCM',
  CodeMeaning: 'Image Region',
};

export const isScoord = (item) =>
  item?.ValueType === 'SCOORD' || item?.ValueType === 'SCOORD3D';

/** The shape as dcmjs writes it: INFERRED FROM, under a NUM or at the top. */
const isShape = (item) =>
  isScoord(item) && item.RelationshipType === 'INFERRED FROM';

const findShape = (items) =>
  items.find(isShape) ??
  items
    .filter((item) => item.ValueType === 'NUM')
    .flatMap((item) => toArray(item.ContentSequence))
    .find(isShape);

/**
 * Wraps the dcmjs Polyline, Circle and Ellipse writers so that the SR always
 * holds the shape, https://github.com/cornerstonejs/cornerstone3D/issues/3255
 *
 * dcmjs places the shape inside the first measurement value it writes. An
 * annotation without values, such as a rectangle drawn with
 * `calculateStats: false`, therefore lost its shape and could not be
 * restored. `withValidValues` leaves out the values a NUM item cannot hold, so
 * an annotation with only such values has none here either.
 *
 * Without a value, the wrapper writes the shape directly in the measurement
 * group, as the Image Region of TID 1410, where the SR loader reads it when
 * the group has no NUM item. Other writers are returned unchanged.
 */
export function withShape(Representation) {
  const isAffected = [Polyline, Circle, Ellipse].some(
    (Writer) =>
      Representation === Writer || Representation?.prototype instanceof Writer
  );
  if (!isAffected || Representation.withShape) {
    return Representation;
  }
  return class extends Representation {
    static withShape = true;

    contentItem(...rest) {
      const items = super.contentItem(...rest);
      if (!Array.isArray(items) || findShape(items)) {
        return items;
      }

      // No value carried the shape. dcmjs builds it only inside a value, so
      // build the content once more with a placeholder area, and take the
      // shape from it.
      const { props } = this;
      this.props = { ...props, area: 0 };
      let shape;
      try {
        shape = findShape(toArray(super.contentItem(...rest)));
      } finally {
        this.props = props;
      }
      if (!shape) {
        return items;
      }

      items.push({
        ...shape,
        RelationshipType: 'CONTAINS',
        ConceptNameCodeSequence: IMAGE_REGION,
      });
      return items;
    }
  };
}
