import type Point2 from './Point2';
import type Point3 from './Point3';
import type IImageCalibration from './IImageCalibration';
export interface ImagePlaneModule {
  columnCosines?: Point3;
  columnPixelSpacing?: number;
  imageOrientationPatient?: number[] | Float32Array;
  imagePositionPatient?: Point3;
  pixelSpacing?: Point2;
  rowCosines?: Point3;
  rowPixelSpacing?: number;
  sliceLocation?: number;
  sliceThickness?: number;
  spacingBetweenSlices?: number;
  pixelPaddingValue?: number;
  frameOfReferenceUID: string;
  columns: number;
  rows: number;
  /** Whether a missing position, orientation or pixel spacing was filled in. */
  usingDefaultValues?: boolean;
  /**
   * Whether the file states the pixel spacing. False when `rowPixelSpacing`
   * and `columnPixelSpacing` were filled in, so lengths are in pixels.
   */
  hasPixelSpacing?: boolean;
  calibration?: IImageCalibration;
}
