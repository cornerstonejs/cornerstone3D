import * as NiftiReader from 'nifti-reader-js';

type NiftiHeader = ReturnType<typeof NiftiReader.readHeader>;

export const NIFTI1_HEADER_SIZE = 348;
export const NIFTI2_HEADER_SIZE = 540;

/** The bits of `xyzt_units` that hold the unit of the lengths. */
const SPATIAL_UNITS_MASK = 0x07;

/**
 * The millimeters in one unit of the lengths of a file, by its code. The codes
 * that are not here are 0, for a file that states no unit, and 2, millimeters.
 */
const MM_PER_UNIT: Record<number, number> = {
  1: 1000, // NIFTI_UNITS_METER
  3: 0.001, // NIFTI_UNITS_MICRON
};

/**
 * Reads the header of a NIfTI-1 or NIfTI-2 file, and repairs what the reader
 * leaves unusable: the dimensions that the file does not have, and an affine
 * that places no voxel. `dims[4]` is the number of volumes of the file, 1 for a
 * file of three dimensions. The affine is in millimeters, whatever unit the file
 * states. The other fields, such as `pixDims`, keep the unit of the file.
 *
 * @param data - the file, or as much of it as holds the header
 * @throws when the data is not a NIfTI file, or when the file has a fifth, sixth
 * or seventh dimension, such as the components of a vector for each voxel
 */
export function readNiftiHeader(data: ArrayBuffer): NiftiHeader {
  if (!NiftiReader.isNIFTI(data)) {
    throw new Error('The data is not a NIfTI file');
  }

  // The reader also reads the extensions that follow the header, and throws
  // when they are not complete. Nothing here uses them.
  const size = NiftiReader.isNIFTI2(data)
    ? NIFTI2_HEADER_SIZE
    : NIFTI1_HEADER_SIZE;
  const header = NiftiReader.readHeader(data.slice(0, size));
  const { dims } = header;

  // dim[0] is the number of dimensions. The file may hold anything, such as 0,
  // in the dimensions after them. A dimension of 0 counts as 1, as in nifti1_io.
  for (let axis = 1; axis < dims.length; axis++) {
    dims[axis] = axis > dims[0] ? 1 : Math.max(dims[axis], 1);
  }

  if (dims[5] * dims[6] * dims[7] > 1) {
    throw new Error(
      `A NIfTI file with the dimensions ${dims.slice(1, dims[0] + 1).join(' x ')} is not supported. Only the first four can be larger than 1.`
    );
  }

  if (!hasThreeAxes(header.affine)) {
    header.affine = getAffineWithoutSform(header);
  }

  const mmPerUnit = MM_PER_UNIT[header.xyzt_units & SPATIAL_UNITS_MASK] ?? 1;

  // The last row of an affine is [0, 0, 0, 1] and has no unit.
  header.affine = header.affine.map((row, i) =>
    i < 3 ? row.map((value) => value * mmPerUnit) : row
  );

  return header;
}

function hasThreeAxes(affine: number[][]): boolean {
  return [0, 1, 2].every(
    (axis) => Math.hypot(affine[0][axis], affine[1][axis], affine[2][axis]) > 0
  );
}

/**
 * The affine of the qform, or of the voxel size alone when there is no qform,
 * as nifti1.h defines them. The reader gives none for the qform of a NIfTI-2
 * file. It also gives NaN for a rotation by 180 degrees, as most axial scans
 * have, when the rounding of b, c and d in the file makes b² + c² + d² larger
 * than 1.
 */
function getAffineWithoutSform(header: NiftiHeader): number[][] {
  const { pixDims, qform_code } = header;
  const spacing = pixDims.slice(1, 4);

  if (qform_code <= 0) {
    return [
      [spacing[0], 0, 0, 0],
      [0, spacing[1], 0, 0],
      [0, 0, spacing[2], 0],
      [0, 0, 0, 1],
    ];
  }

  const { quatern_b, quatern_c, quatern_d } = header;
  const squares = quatern_b ** 2 + quatern_c ** 2 + quatern_d ** 2;
  const isHalfTurn = 1 - squares < 1e-7;
  const scale = isHalfTurn ? 1 / Math.sqrt(squares) : 1;
  const a = isHalfTurn ? 0 : Math.sqrt(1 - squares);
  const [b, c, d] = [quatern_b, quatern_c, quatern_d].map((q) => q * scale);

  if (pixDims[0] < 0) {
    spacing[2] *= -1;
  }

  const rotation = [
    [a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c)],
    [2 * (b * c + a * d), a * a + c * c - b * b - d * d, 2 * (c * d - a * b)],
    [2 * (b * d - a * c), 2 * (c * d + a * b), a * a + d * d - b * b - c * c],
  ];
  const offset = [header.qoffset_x, header.qoffset_y, header.qoffset_z];

  return [
    ...rotation.map((row, i) => [
      ...row.map((value, axis) => value * spacing[axis]),
      offset[i],
    ]),
    [0, 0, 0, 1],
  ];
}
