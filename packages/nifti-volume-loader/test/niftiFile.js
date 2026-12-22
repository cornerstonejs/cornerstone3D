import { cache, imageLoader, metaData, utilities } from '@cornerstonejs/core';
import {
  cornerstoneNiftiImageLoader,
  createNiftiImageIdsAndCacheMetadata,
  init,
} from '../src';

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
    real: ['setFloat64', 8],
  },
};

/**
 * The bytes of a NIfTI file.
 *
 * @param options.version - 1 or 2
 * @param options.dims - the voxels along x, y, z and, for a 4D file, t
 * @param options.rank - `dim[0]`, when it differs from the length of `dims`
 * @param options.raw - the stored value of a voxel, from its index in the file
 * @param options.affine - the three rows of the sform, in RAS
 * @param options.quaternion - [b, c, d]: the file has a qform and no sform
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

const files = new Map();
let fileCount = 0;

/** Makes `fetch` and `XMLHttpRequest` answer with the files of `serve`. */
function installRequests() {
  global.fetch = async (url) => {
    const file = files.get(url);
    if (file instanceof Error) {
      throw file;
    }
    let sent = false;
    return {
      ok: !!file,
      status: file ? 200 : 404,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => {
            if (sent) {
              return { done: true };
            }
            sent = true;
            return { done: false, value: new Uint8Array(file.slice(0)) };
          },
        }),
      },
    };
  };
  global.XMLHttpRequest = class {
    listeners = {};
    open(_method, url) {
      this.url = url;
    }
    setRequestHeader() {}
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    }
    removeEventListener(name) {
      delete this.listeners[name];
    }
    abort() {}
    send() {
      setTimeout(() => {
        const file = files.get(this.url);
        if (file instanceof Error) {
          this.status = 0;
          this.listeners.error?.({});
          return;
        }
        this.status = file ? 200 : 404;
        this.response = file ? file.slice(0) : new ArrayBuffer(8);
        this.listeners.load?.({});
      }, 0);
    }
  };
}

/** Puts a file, or the error of its request, on a URL of its own. */
export function serve(file) {
  const url = `https://nifti.test/file-${fileCount++}.nii`;
  if (file) {
    files.set(url, file);
  }
  return url;
}

/** Changes what the next request of a URL gets. */
export function replaceFile(url, file) {
  files.set(url, file);
}

const provider = (type, imageId) =>
  utilities.genericMetadataProvider.get(type, imageId);

/** Sets up the real loader. Returns the function that undoes it. */
export function setupNiftiLoader() {
  installRequests();
  init({ beforeSend: () => ({}) });
  metaData.addProvider(provider, 10000);
  imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);

  return () => {
    metaData.removeProvider(provider);
    cache.purgeCache();
    files.clear();
  };
}

/** The image ids of a file, as an application gets them. */
export function imageIdsOf(file) {
  return createNiftiImageIdsAndCacheMetadata({ url: serve(file) });
}

export function loadImages(imageIds) {
  return Promise.all(
    imageIds.map((imageId) => imageLoader.loadAndCacheImage(imageId))
  );
}
