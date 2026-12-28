// The public PET/CT fixture has two grids. Both have 135 frames with a
// nominal spacing of 3.27 mm. All physical distances are in millimetres.
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import BlendModes from '@core/enums/BlendModes';
import InterpolationType from '@core/enums/InterpolationType';
import VoxelManager from '@core/utilities/VoxelManager';
import {
  getValueRange,
  getVolumeSliceArrayType,
  getVolumeSliceSampleCount,
  sampleVolumeSlice,
} from '@core/utilities/sampleVolumeSlice';
import { vectorRange } from '@core/utilities/sampleVolumeSimd';
import binary from '@core/utilities/resliceWasm.generated';
import { getVolumeSlabGeometry } from '@core/utilities/volumeSliceGeometry';

const depth = 3.27;
const x = [1, 0, 0],
  y = [0, 1, 0],
  z = [0, 0, 1];
const angle = (25 * Math.PI) / 180;
const axial = { across: x, down: y };
const side = { height: 135, stepY: depth, down: z };
const coronal = { ...side, across: x };
const sagittal = { ...side, across: y };
function tiltedBy(degrees) {
  const radians = (degrees * Math.PI) / 180;
  return { across: x, down: [0, Math.cos(radians), Math.sin(radians)] };
}
const tilted = tiltedBy(25);
const mip = BlendModes.MAXIMUM_INTENSITY_BLEND;

function workloads(pitch) {
  return {
    range: { range: true },
    axial,
    mix: { ...axial, shift: 0.375 },
    coronal,
    sagittal,
    tilt: tilted,
    'zoom-axial': { ...axial, stepX: pitch * 0.67, stepY: pitch * 0.67 },
    zoom: { ...tilted, stepX: pitch * 0.67, stepY: pitch * 0.67 },
    diagonal: { across: [Math.cos(angle), 0, Math.sin(angle)], down: y },
    'axial-max': { ...axial, thickness: 20 * depth },
    'axial-min': {
      ...axial,
      thickness: 20 * depth,
      blendMode: BlendModes.MINIMUM_INTENSITY_BLEND,
    },
    'coronal-max': { ...coronal, thickness: 24 * pitch },
    'coronal-min': {
      ...coronal,
      thickness: 24 * pitch,
      blendMode: BlendModes.MINIMUM_INTENSITY_BLEND,
    },
    'sagittal-max': { ...sagittal, thickness: 24 * pitch },
    'tilt-max': { ...tilted, thickness: 12 },
    'tilt-mean': {
      ...tilted,
      thickness: 12,
      blendMode: BlendModes.AVERAGE_INTENSITY_BLEND,
    },
    'steep-max': { ...tiltedBy(55), thickness: 12 },
    'opposite-max': { ...tiltedBy(-55), thickness: 12 },
    'thick-max': { ...tilted, thickness: 50 },
    'thick-min': {
      ...tilted,
      thickness: 50,
      blendMode: BlendModes.MINIMUM_INTENSITY_BLEND,
    },
    'thick-mean': {
      ...tilted,
      thickness: 50,
      blendMode: BlendModes.AVERAGE_INTENSITY_BLEND,
    },
    'thick-sum': {
      ...tilted,
      thickness: 50,
      blendMode: BlendModes.ADDITIVE_INTENSITY_BLEND,
    },
    'view-tilt': { ...tilted, fit: true },
    'view-max': { ...tilted, thickness: 10, fit: true },
    'view-steep-max': { ...tiltedBy(55), thickness: 10, fit: true },
    'view-opposite-max': { ...tiltedBy(-55), thickness: 10, fit: true },
  };
}

function phantom(size) {
  const data = new Int16Array(size);
  let seed = 42;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    data[i] = (seed >>> 20) - 1024;
  }
  return data;
}

let cases;
let volume;
let data;

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

export async function init({ raw, type, pet }) {
  const columns = pet ? 128 : 512;
  const dimensions = [columns, columns, 135];
  const pitch = pet ? 4.6875 : 0.976562;
  const spacing = [pitch, pitch, depth];
  cases = workloads(pitch);
  const Input = pet ? Float32Array : Int16Array;
  const size = columns * columns * dimensions[2];
  const input = raw
    ? new Input(await (await fetch('/volume')).arrayBuffer())
    : phantom(size);
  if (input.length !== size)
    throw Error('Expected ' + dimensions.join(' × ') + ' voxels');
  data = input;
  if (type === 'u16') {
    data = new Uint16Array(input.length);
    for (let i = 0; i < input.length; i++) data[i] = input[i] + 32768;
  } else if (type === 'f32' && !pet) {
    data = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) data[i] = input[i] / 8;
  }
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(dimensions);
  imageData.setSpacing(spacing);
  volume = {
    imageData,
    dimensions,
    spacing,
    direction: imageData.getDirection(),
    origin: imageData.getOrigin(),
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData: data,
    }),
  };
  // Only the real SIMD module can return an answer from this probe.
  const probe = new Int16Array(4096);
  probe[4094] = 13;
  const start = performance.now();
  const result = vectorRange(probe);
  const probeMs = performance.now() - start;
  const bytes = Uint8Array.from(atob(binary), (c) => c.charCodeAt(0));
  return {
    simd: result?.max === 13,
    probeMs,
    moduleBytes: bytes.length,
    moduleHash: await digest(bytes),
    dimensions,
    spacing,
    cases: Object.keys(cases),
  };
}

function options(spec, position) {
  const [width] = volume.dimensions;
  const [pitch] = volume.spacing;
  const half = (width - 1) / 2;
  const {
    across,
    down,
    height = width,
    stepX = pitch,
    stepY = pitch,
    shift = 0,
    thickness,
    blendMode = mip,
  } = spec;
  const normal = [
    across[1] * down[2] - across[2] * down[1],
    across[2] * down[0] - across[0] * down[2],
    across[0] * down[1] - across[1] * down[0],
  ];
  const center = [half * pitch, half * pitch, 67 * depth];
  // Centred cardinal side views sit on voxel centres, too.
  if (down === z) center[across === x ? 1 : 0] = (width / 2) * pitch;
  const distance = (position + shift) * (down === y ? depth : pitch);
  const focalPoint = center.map((v, i) => v + normal[i] * distance);
  const origin = focalPoint.map(
    (v, i) =>
      v - across[i] * half * stepX - down[i] * (height - 1) * 0.5 * stepY
  );
  const geometry = spec.fit
    ? getVolumeSlabGeometry(
        volume,
        {
          focalPoint,
          viewPlaneNormal: normal,
          viewUp: down.map((v) => -v),
        },
        {},
        thickness ?? 0
      )
    : {
        origin,
        xDirection: across,
        yDirection: down,
        zDirection: normal,
        spacing: [stepX, stepY],
        width,
        height,
        sliceIndex: position,
      };
  return {
    volume,
    geometry,
    interpolationType: InterpolationType.LINEAR,
    keepFractions: true,
    outsideValue: -1024,
    slab: thickness ? { thickness, blendMode } : undefined,
  };
}

// Preallocate one output just as a scrolling volume viewport does. Rotate
// through several distinct planes even for very short timed samples.
let calls;
export async function prepare(name) {
  const spec = cases[name];
  const positions = [-3, -2, -1, 0, 1, 2, 3];
  let [width] = volume.dimensions;
  let height = spec.height ?? width;
  let layers = 1;
  if (spec.range) {
    const plane = width * height;
    calls = positions.map((index) => {
      const pixels = data.subarray((index + 67) * plane, (index + 68) * plane);
      return () => getValueRange(pixels);
    });
  } else {
    const inputs = positions.map((index) => options(spec, index));
    ({ width, height } = inputs[0].geometry);
    if (
      inputs.some(
        (p) => p.geometry.width !== width || p.geometry.height !== height
      )
    )
      throw Error('Changing plane dimensions in ' + name);
    const Output = getVolumeSliceArrayType(inputs[0]);
    const output = new Output(width * height);
    layers = getVolumeSliceSampleCount(inputs[0]) / (width * height);
    if (
      inputs.some(
        (input) =>
          getVolumeSliceSampleCount(input) !== layers * width * height ||
          getVolumeSliceArrayType(input) !== Output
      )
    )
      throw Error('Changing workload in ' + name);
    calls = inputs.map((input) => {
      input.pixelData = output;
      return () => sampleVolumeSlice(input);
    });
  }
  // Compare every sampled plane before timing. Include full-precision ranges.
  const checks = [];
  for (const call of calls) {
    const { min, max, pixelData } = call();
    if (!(min < max && Number.isFinite(min) && Number.isFinite(max)))
      throw Error('Empty result for ' + name);
    const hash = pixelData ? await digest(pixelData) : null;
    checks.push({ min, max, hash, type: pixelData?.constructor.name });
  }
  return { width, height, layers, checks };
}

export function measure({ count, offset }) {
  let guard = 0;
  const start = performance.now();
  for (let n = 0; n < count; n++) {
    const { min, max } = calls[(n + offset) % calls.length]();
    guard += max - min;
  }
  const elapsed = performance.now() - start;
  if (!(guard > 0)) throw Error('Invalid results');
  return elapsed;
}

// Give each implementation time to compile its hot loops. Page messaging,
// input preparation and output comparisons never enter the timed interval.
export function warmup(duration) {
  const start = performance.now();
  let count = 0;
  do {
    measure({ count: calls.length, offset: 0 });
    count += calls.length;
  } while (performance.now() - start < duration);
  return { count, ms: performance.now() - start };
}
