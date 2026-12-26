import { utilities } from '@dcmjs-org/dcmjs';
import MeasurementReport from './MeasurementReport';
import BaseAdapter3D from './BaseAdapter3D';
import { toArray, toScoords, toNumericValue } from '../helpers';
import { getValidatedNumericValue } from '../helpers/getValidatedNumericValue';
import { mapUnitFromUCUM, mapUnitToUCUM } from './unitMapper';

const { Point: TID300Point, unit2CodingValue } = utilities.TID300;

/** The UCUM code of a NUM item without a unit. */
const NO_UNIT = '1';

interface ProbePointInstance {
  props: { value?: number | number[]; modalityUnit?: string | string[] };
}

/**
 * The dcmjs writer of a point gives its NUM item, which holds the point, the
 * value 0 without a unit. This one writes the value of the probe there. A
 * Doppler or ECG region gives a probe one value per axis, each with its own
 * unit, and a NUM item has one unit, so each value gets an item.
 */
class ProbePoint extends TID300Point {
  contentItem() {
    const items = super.contentItem();
    // dcmjs keeps the arguments in props, which its types do not declare
    const { value, modalityUnit } = (this as unknown as ProbePointInstance)
      .props;
    if (value === undefined) {
      return items;
    }

    const perUnit = Array.isArray(modalityUnit);
    const values = perUnit ? toArray(value) : [value];
    const units = toArray(modalityUnit);

    return items.flatMap((item) => {
      if (item.ValueType !== 'NUM') {
        return [item];
      }
      const { ContentSequence, MeasuredValueSequence, ...num } = item;
      return values.map((NumericValue, i) => ({
        ...num,
        MeasuredValueSequence: {
          NumericValue,
          MeasurementUnitsCodeSequence: units[i]
            ? unit2CodingValue(mapUnitToUCUM(units[i]))
            : MeasuredValueSequence.MeasurementUnitsCodeSequence,
        },
        ...(i === 0 && { ContentSequence }),
      }));
    });
  }
}

const firstItem = (sequence) => toArray(sequence)[0];

/** The value and the unit that `ProbePoint` wrote, or undefined for no value. */
function readStats(measurementGroup) {
  const conceptOf = (num) =>
    firstItem(num.ConceptNameCodeSequence)?.CodeValue as string;
  const nums = toArray(measurementGroup.ContentSequence).filter(
    (item) => item.ValueType === 'NUM'
  );
  const results = nums
    .filter((num) => conceptOf(num) === conceptOf(nums[0]))
    .map((num) => {
      const measured = firstItem(num.MeasuredValueSequence);
      const code = firstItem(measured?.MeasurementUnitsCodeSequence)?.CodeValue;
      return {
        value: getValidatedNumericValue(toNumericValue(measured?.NumericValue)),
        modalityUnit: code === NO_UNIT ? undefined : mapUnitFromUCUM(code),
      };
    });

  if (!results.length || results.some(({ value }) => value === undefined)) {
    return;
  }
  if (results.length > 1) {
    return {
      value: results.map(({ value }) => value),
      modalityUnit: results.map(({ modalityUnit }) => modalityUnit ?? ''),
    };
  }

  const [{ value, modalityUnit }] = results;
  if (modalityUnit) {
    return { value, modalityUnit };
  }
  // 0 without a unit is what dcmjs writes for a point that has no value
  return value === 0 ? undefined : { value };
}

class Probe extends BaseAdapter3D {
  static {
    this.init('Probe', ProbePoint);
    this.registerLegacy();
    this.registerType('DCM:111030', 'POINT', 1);
    this.registerType('DCM:111030', 'POINT', 2);
  }

  public static isValidMeasurement(measurement) {
    const graphicItem = this.getGraphicItem(measurement);
    return (
      this.getGraphicType(graphicItem) === 'POINT' &&
      this.getPointsCount(graphicItem) <= 2
    );
  }

  static getMeasurementData(
    MeasurementGroup,
    sopInstanceUIDToImageIdMap,
    metadata,
    _trackingIdentifier
  ) {
    const { state, worldCoords, statsTargetId, ReferencedFrameNumber } =
      MeasurementReport.getSetupMeasurementData(
        MeasurementGroup,
        sopInstanceUIDToImageIdMap,
        metadata,
        this.toolType
      );

    // A probe with no NUM value (often SCOORD3D) gets no stats, so viewers show no value
    const stats = readStats(MeasurementGroup);
    const cachedStats =
      statsTargetId && stats ? { [statsTargetId]: stats } : {};
    state.annotation.data = {
      ...state.annotation.data,
      handles: {
        ...state.annotation.data.handles,
        points: worldCoords,
      },
      cachedStats,
      frameNumber: ReferencedFrameNumber,
      invalidated: true,
    };

    return state;
  }

  public static getTID300RepresentationArguments(
    tool,
    is3DMeasurement = false
  ) {
    const { data, metadata } = tool;
    const { finding, findingSites } = tool;
    const { referencedImageId } = metadata;
    const scoordProps = {
      is3DMeasurement,
      referencedImageId,
    };

    const {
      handles: { points = [] },
      cachedStats,
    } = data;
    const { value, modalityUnit } = this.getCachedStats(
      cachedStats ?? {},
      metadata
    );

    // Using image coordinates for 2D points
    const pointsImage = toScoords(scoordProps, points);

    return {
      points: pointsImage,
      value,
      modalityUnit,
      trackingIdentifierTextValue: this.trackingIdentifierTextValue,
      findingSites: findingSites || [],
      finding,
      ReferencedFrameOfReferenceUID: is3DMeasurement
        ? metadata.FrameOfReferenceUID
        : null,
      use3DSpatialCoordinates: is3DMeasurement,
    };
  }
}

export default Probe;
