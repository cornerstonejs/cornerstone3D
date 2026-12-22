import type { PixelDataTypedArray, PixelDataTypedArrayString } from '../types';
import { coreLog } from './logger';

const log = coreLog.getLogger('utilities', 'getBufferConfiguration');

/**
 * Gets the appropriate TypedArray constructor based on the provided buffer type.
 *
 * @param bufferType - The type of the buffer.
 * @param isVolumeBuffer - Whether the buffer is for volume rendering.
 * @returns The TypedArray constructor.
 * @throws Error if an unsupported buffer type is provided.
 */
function getConstructorFromType(
  bufferType: PixelDataTypedArrayString,
  isVolumeBuffer: boolean
): new (length: number) => PixelDataTypedArray {
  switch (bufferType) {
    case 'Float32Array':
      return Float32Array;
    case 'Float64Array':
      // A texture holds 32 bit floats at most.
      return isVolumeBuffer ? Float32Array : Float64Array;
    case 'Uint8Array':
      return Uint8Array;
    case 'Uint32Array':
      return Uint32Array;
    case 'Uint16Array':
    case 'Int16Array':
      if (!isVolumeBuffer) {
        return bufferType === 'Uint16Array' ? Uint16Array : Int16Array;
      } else {
        log.debug(
          `${bufferType} is not supported for volume rendering, switching back to Float32Array`
        );
        return Float32Array;
      }
    default:
      if (bufferType) {
        throw new Error(
          'TargetBuffer should be Float32Array, Float64Array, Uint8Array, Uint16Array, Int16Array, or Uint32Array'
        );
      } else {
        return Float32Array;
      }
  }
}

/**
 * Creates a target buffer configuration based on the provided options.
 *
 * @param targetBufferType - The type of the target buffer.
 * @param length - The length of the target buffer.
 * @param options - Options for the target buffer.
 * @returns An object containing the number of bytes and the TypedArray constructor for the target buffer.
 */
function getBufferConfiguration(
  targetBufferType: PixelDataTypedArrayString,
  length: number,
  options: { isVolumeBuffer?: boolean } = {}
): {
  numBytes: number;
  TypedArrayConstructor: new (length: number) => PixelDataTypedArray;
} {
  const { isVolumeBuffer = false } = options;
  const TypedArrayConstructor = getConstructorFromType(
    targetBufferType,
    isVolumeBuffer
  );

  // @ts-expect-error
  const bytesPerElement = TypedArrayConstructor.BYTES_PER_ELEMENT;
  const numBytes = length * bytesPerElement;

  return { numBytes, TypedArrayConstructor };
}

/**
 * The bytes of a volume texture of this many voxels: the type of the volume
 * buffer times the components of one voxel. Without a type, the count of
 * values.
 *
 * @deprecated The GPU settings count the bytes that vtk.js uploads, which can
 * differ from the volume buffer (for example 2 bytes for 16-bit data with
 * norm16). Use `gpuTextureBytesPerVoxel` of `gpuSettingsPresets`, which
 * returns the bytes of one voxel, so multiply it by `voxelCount` for the
 * bytes of the texture. This function stays for imports of
 * `utilities/getBufferConfiguration`.
 */
function volumeTextureBytes(
  voxelCount: number,
  dataType?: PixelDataTypedArrayString,
  numberOfComponents = 1
): number {
  const values = voxelCount * Math.max(numberOfComponents || 1, 1);

  if (!dataType) {
    return values;
  }

  return getBufferConfiguration(dataType, values, { isVolumeBuffer: true })
    .numBytes;
}

export { getBufferConfiguration, getConstructorFromType, volumeTextureBytes };
