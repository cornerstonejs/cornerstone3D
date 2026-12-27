/** The datatype code, the bits and the DataView setter of each voxel type. */
const VOXEL_TYPES = {
  UINT8: [2, 8, 'setUint8'],
  INT16: [4, 16, 'setInt16'],
  INT32: [8, 32, 'setInt32'],
  FLOAT32: [16, 32, 'setFloat32'],
  FLOAT64: [64, 64, 'setFloat64'],
  INT8: [256, 8, 'setInt8'],
  UINT16: [512, 16, 'setUint16'],
  UINT32: [768, 32, 'setUint32'],
};

/** Where the two versions of the header keep their fields, and as what. */
const LAYOUTS = {
  1: {
    size: 348,
    magic: [344, [0x6e, 0x2b, 0x31, 0]],
    datatype: 70,
    bits: 72,
    dim: [40, 2, 'setInt16'],
    pixdim: [76, 4],
    voxOffset: [108, 'setFloat32'],
    slope: 112,
    inter: 116,
    qform: [252, 'setInt16'],
    sform: [254, 'setInt16'],
    quatern: 256,
    srow: 280,
    units: [123, 'setUint8'],
    real: ['setFloat32', 4],
  },
  2: {
    size: 540,
    magic: [4, [0x6e, 0x2b, 0x32, 0, 0x0d, 0x0a, 0x1a, 0x0a]],
    datatype: 12,
    bits: 14,
    dim: [16, 8, 'setBigInt64'],
    pixdim: [104, 8],
    voxOffset: [168, 'setBigInt64'],
    slope: 176,
    inter: 184,
    qform: [344, 'setInt32'],
    sform: [348, 'setInt32'],
    quatern: 352,
    srow: 400,
    units: [500, 'setInt32'],
    real: ['setFloat64', 8],
  },
};

/**
 * The bytes of a NIfTI file.
 *
 * @param options.version - 1 or 2
 * @param options.dims - the voxels along x, y, z and, for a 4D file, t, up to
 * seven dimensions. One of 0 has the voxels of one
 * @param options.rank - `dim[0]`, when it differs from the length of `dims`
 * @param options.raw - the stored value of a voxel, from its index in the file
 * @param options.affine - the three rows of the sform, in RAS
 * @param options.quaternion - [b, c, d]: the file has a qform and no sform
 * @param options.units - `xyzt_units`: the unit of the lengths in bits 0 to 2 (1
 * meter, 2 millimeter, 3 micrometer), that of the time in bits 3 to 5
 * @param options.extensions - the sizes of the header extensions
 */
export function niftiFile({
  version = 1,
  type,
  raw,
  slope = 1,
  inter = 0,
  dims = [16, 16, 3],
  rank = dims.length,
  spacing = [1, 1, 1],
  affine,
  quaternion,
  units = 0,
  extensions = [],
  littleEndian = true,
}) {
  const layout = LAYOUTS[version];
  const [code, bits, setter] = VOXEL_TYPES[type];
  const voxels = dims.reduce((product, n) => product * Math.max(n, 1), 1);
  const start = extensions.reduce((sum, n) => sum + n, layout.size + 4);
  const buffer = new ArrayBuffer(start + (voxels * bits) / 8);
  const view = new DataView(buffer);
  const set = (name, offset, value) =>
    view[name](
      offset,
      name === 'setBigInt64' ? BigInt(value) : value,
      littleEndian
    );
  const [setReal, realSize] = layout.real;
  const setReals = (offset, values) =>
    values.forEach((value, i) => set(setReal, offset + i * realSize, value));

  set('setInt32', 0, layout.size);
  layout.magic[1].forEach((byte, i) =>
    view.setUint8(layout.magic[0] + i, byte)
  );
  set('setInt16', layout.datatype, code);
  set('setInt16', layout.bits, bits);
  const [dim, dimSize, setDim] = layout.dim;
  [rank, ...Array.from({ length: 7 }, (_, axis) => dims[axis] ?? 1)].forEach(
    (value, i) => set(setDim, dim + i * dimSize, value)
  );
  setReals(layout.pixdim[0], [1, ...spacing, 1, 1, 1, 1]);
  set(layout.voxOffset[1], layout.voxOffset[0], start);
  set(layout.units[1], layout.units[0], units);
  setReals(layout.slope, [slope]);
  setReals(layout.inter, [inter]);

  if (quaternion) {
    set(layout.qform[1], layout.qform[0], 1);
    setReals(layout.quatern, quaternion);
  } else {
    set(layout.sform[1], layout.sform[0], 1);
    setReals(
      layout.srow,
      (
        affine ?? [
          [spacing[0], 0, 0, 0],
          [0, spacing[1], 0, 0],
          [0, 0, spacing[2], 0],
        ]
      ).flat()
    );
  }

  if (extensions.length) {
    view.setUint8(layout.size, 1);
    let offset = layout.size + 4;
    for (const size of extensions) {
      set('setInt32', offset, size);
      set('setInt32', offset + 4, 6);
      offset += size;
    }
  }

  for (let i = 0; i < voxels; i++) {
    set(setter, start + (i * bits) / 8, raw(i));
  }

  return buffer;
}
