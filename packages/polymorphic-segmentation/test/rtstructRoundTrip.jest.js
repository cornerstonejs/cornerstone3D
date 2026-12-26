import * as comlink from 'comlink';
import * as core from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import '@cornerstonejs/tools/workers/computeWorker';
import '../src/workers/polySegConverters';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import { generateRTSSFromRepresentation } from '../../adapters/src/adapters/Cornerstone3D/RTStruct/RTSS';
import { datasetToPart10Buffer } from '../../adapters/test/helpers/segRoundTrip';
import { traceWholeSlices } from '../../tools/test/wholeSliceTracer';
import { convertContourToLabelmap } from '../src/Labelmap/convertContourToLabelmap';

jest.mock('comlink', () => ({
  expose: jest.fn(),
  transfer: (value) => value,
}));

// A mask goes through the real tracer, exporter, Part 10 writer and reader,
// importer and slice filler. Only the thread boundary is replaced.
const worker = Object.assign({}, ...comlink.expose.mock.calls.map(([o]) => o));
const { cache, Enums, geometryLoader, imageLoader, metaData } = core;
const { segmentation } = tools;
const M = Enums.MetadataModules;
const asArray = (value) => (Array.isArray(value) ? value : [value]);

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const orient = (row, column) => [...row, ...column, ...cross(row, column)];
const tilt = (degrees) => {
  const angle = (degrees * Math.PI) / 180;
  return orient([Math.cos(angle), 0, Math.sin(angle)], [0, 1, 0]);
};
const orientations = {
  axial: orient([1, 0, 0], [0, 1, 0]),
  'feet first': orient([1, 0, 0], [0, -1, 0]),
  sagittal: orient([0, 1, 0], [0, 0, -1]),
  coronal: orient([1, 0, 0], [0, 0, -1]),
  'tilted by 3 degrees': tilt(3),
  'tilted by 25 degrees': tilt(25),
};

let provider;
const geometryIds = [];
function createMask(slices, { direction, positions, spacing = [0.6, 1.1] }) {
  const [rows, columns] = [slices[0].length, slices[0][0].length];
  const refs = slices.map((_, k) => 'rtTrip:' + k);
  const masks = slices.map((_, k) => 'rtTripMask:' + k);
  const origins = positions.map((depth) =>
    [-41.3, 12.7, 905.625].map((v, i) => v + depth * direction[6 + i])
  );
  provider = (type, id) => {
    const k = Math.max(refs.indexOf(id), masks.indexOf(id));
    if (k < 0) return;
    const sop = {
      ReferencedSOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
      ReferencedSOPInstanceUID: '2.3.' + k,
    };
    return {
      imagePlaneModule: {
        frameOfReferenceUID: '1.2.3',
        imagePositionPatient: origins[k],
        rowCosines: direction.slice(0, 3),
        columnCosines: direction.slice(3, 6),
        imageOrientationPatient: direction.slice(0, 6),
        columnPixelSpacing: spacing[0],
        rowPixelSpacing: spacing[1],
        pixelSpacing: [spacing[1], spacing[0]],
        sliceThickness: 2,
        rows,
        columns,
      },
      imagePixelModule: {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        photometricInterpretation: 'MONOCHROME2',
        pixelRepresentation: 0,
        rows,
        columns,
      },
      [M.GENERAL_SERIES]: { modality: 'CT', seriesInstanceUID: '2' },
      [M.SOP_COMMON]: {
        sopClassUID: sop.ReferencedSOPClassUID,
        sopInstanceUID: sop.ReferencedSOPInstanceUID,
      },
      [M.STUDY_DATA]: { StudyInstanceUID: '1' },
      ImageSopInstanceReference: [sop],
    }[type];
  };
  metaData.addProvider(provider, 1e6);
  const create = (ids, type) =>
    ids.map((id, k) =>
      imageLoader.createAndCacheLocalImage(id, {
        dimensions: [columns, rows],
        spacing,
        origin: origins[k],
        direction,
        frameOfReferenceUID: '1.2.3',
        targetBuffer: { type },
      })
    );
  create(refs, 'Uint16Array');
  const pixels = create(masks, 'Uint8Array').map((image, k) => {
    image.referencedImageId = refs[k];
    const data = image.voxelManager.getScalarData();
    data.set(
      slices[k].flatMap((row) => [...row].map((c) => parseInt(c, 36) || 0))
    );
    return data;
  });
  const used = [...new Set(pixels.flatMap((data) => [...data]))]
    .filter(Boolean)
    .sort((a, b) => a - b);
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: Object.fromEntries(used.map((i) => [i, { label: 'S' + i }])),
      representation: {
        type: 'Labelmap',
        data: { imageIds: masks, referencedImageIds: refs },
      },
    },
  ]);
  const grids = new Map(
    refs.map((id, k) => [
      id,
      {
        dimensions: [columns, rows, 1],
        origin: origins[k],
        direction,
        spacing: [...spacing, 1],
      },
    ])
  );
  return { refs, pixels, used, grids };
}

// Archives often store a file with explicit VRs, whatever the writer chose.
// Only there a long value cannot be DS.
const EXPLICIT = { vr: 'UI', Value: ['1.2.840.10008.1.2.1'] };

async function exportMask(segmentationId = 'mask') {
  const dataset = await generateRTSSFromRepresentation(
    segmentation.state.getSegmentation(segmentationId)
  );
  dataset._meta = { ...dataset._meta, TransferSyntaxUID: EXPLICIT };
  const buffer = datasetToPart10Buffer(dataset);
  const { dict } = DicomMessage.readFile(buffer);
  const report = DicomMetaDictionary.naturalizeDataset(dict);
  const rois = asArray(report.ROIContourSequence).map((roi) => ({
    segmentIndex: Number(roi.ReferencedROINumber),
    contours: asArray(roi.ContourSequence ?? []).map((contour) => {
      const data = Array.from(contour.ContourData, Number);
      const [image] = asArray(contour.ContourImageSequence);
      return {
        type: contour.ContourGeometricType,
        slice: Number(image.ReferencedSOPInstanceUID.split('.').at(-1)),
        points: Array.from({ length: data.length / 3 }, (_, i) =>
          data.slice(3 * i, 3 * i + 3)
        ),
      };
    }),
  }));
  return { rois, vrs: contourDataVRs(buffer) };
}

/** The VRs of (3006,0050) as another reader finds them in the file. */
function contourDataVRs(buffer) {
  const bytes = Buffer.from(buffer);
  const tag = Buffer.from([0x06, 0x30, 0x50, 0x00]);
  const vrs = new Set();
  for (let i = bytes.indexOf(tag); i >= 0; i = bytes.indexOf(tag, i + 6))
    vrs.add(bytes.toString('latin1', i + 4, i + 6));
  return [...vrs];
}

const inRing = (ring, x, y) =>
  ring.reduce((odd, [a, b], i) => {
    const [c, d] = ring[(i + 1) % ring.length];
    return b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a
      ? !odd
      : odd;
  }, false);

/** The voxels whose centre lies in an imported region, on any plane. */
function covered({ refs, grids }) {
  const slices = refs.map((id) => {
    const { dimensions } = grids.get(id);
    return Array(dimensions[0] * dimensions[1]).fill(0);
  });
  for (const { data, metadata } of tools.annotation.state.getAllAnnotations()) {
    const { segmentIndex } = data.segmentation;
    const { origin, direction, spacing, dimensions } = grids.get(
      metadata.referencedImageId
    );
    const toIndex = (point) => {
      const [i, j, k] = [0, 1, 2].map((axis) =>
        point.reduce(
          (sum, v, c) => sum + (v - origin[c]) * direction[3 * axis + c],
          0
        )
      );
      // The import puts rounded points back on the slice they belong to.
      expect(Math.abs(k)).toBeLessThan(1e-4);
      return [i / spacing[0], j / spacing[1]];
    };
    const outer = data.contour.polyline.map(toIndex);
    const holes = (data.contour.holes ?? []).map((h) =>
      h.polyline.map(toIndex)
    );
    const slice = slices[refs.indexOf(metadata.referencedImageId)];
    slice.forEach((_, index) => {
      const x = index % dimensions[0];
      const y = Math.floor(index / dimensions[0]);
      if (inRing(outer, x, y) && !holes.some((h) => inRing(h, x, y)))
        slice[index] = segmentIndex;
    });
  }
  return slices;
}

/** Import the file as an application does. */
function importContours(rois, { refs, used }) {
  const color = [255, 0, 0];
  for (const { segmentIndex, contours } of rois) {
    const id = 'roi' + segmentIndex;
    geometryLoader.createAndCacheGeometry(id, {
      type: Enums.GeometryType.CONTOUR,
      geometryData: {
        id,
        frameOfReferenceUID: '1.2.3',
        segmentIndex,
        color,
        data: contours.map(({ type, points, slice }) => ({
          type,
          points,
          segmentIndex,
          color,
          referencedImageId: refs[slice],
        })),
      },
    });
    geometryIds.push(id);
  }
  segmentation.addSegmentations([
    {
      segmentationId: 'imported',
      segments: Object.fromEntries(used.map((i) => [i, {}])),
      representation: {
        type: 'Contour',
        data: { geometryIds: [...geometryIds], referencedImageIds: refs },
      },
    },
  ]);
}

function removeImport() {
  tools.unload({ segmentationId: 'imported' });
  for (const id of geometryIds.splice(0)) cache.removeGeometryLoadObject(id);
}

/** Fill the imported contours on the grid of the source mask. */
async function fill({ refs, used, grids }) {
  const { Contour } =
    segmentation.state.getSegmentation('imported').representationData;
  const filled = await convertContourToLabelmap(Contour, used, {
    segmentationsInfo: grids,
  });
  // A slice without contours has no voxels here.
  return refs.map((id) => [...(filled.get(id).scalarData ?? [])]);
}

beforeEach(() => {
  jest
    .spyOn(core.getWebWorkerManager(), 'executeTask')
    .mockImplementation(async (_, method, args) => worker[method](args));
});
afterEach(() => {
  jest.restoreAllMocks();
  metaData.removeProvider(provider);
  removeImport();
  tools.unload({ segmentationId: 'mask' });
  cache.purgeCache();
});

// 1 to 4: a block at each border. 5: rings around an empty centre, nested.
// 6: one voxel. 7: two voxels. 8: diagonal. 9: a ring open to the border.
const shapes = [
  '..111........222',
  '..111........222',
  '................',
  '5555555...6....3',
  '5.....5........3',
  '5.555.5..77....3',
  '5.5.5.5.........',
  '5.555.5...8....9',
  '5.....5....8..9.',
  '5555555...8...99',
  '................',
  '444.........bbbb',
];
const next = [
  '................',
  '...5555.........',
  '...5555...aaaa..',
  '...5555...a..a..',
  '..........aaaa..',
  ...Array(7).fill('................'),
];
const full = Array(12).fill('1'.repeat(16));

describe.each([
  ['even', [0, 2, 4]],
  ['uneven', [0, 2, 7]],
])('a mask with %s slice positions', (_, positions) => {
  it.each(Object.entries(orientations))(
    'brings back every voxel, %s',
    async (_name, direction) => {
      const mask = createMask([shapes, next, full], { direction, positions });
      const before = mask.pixels.map((data) => [...data]);
      const { rois } = await exportMask();
      const types = rois.map((roi) => [
        roi.segmentIndex,
        ...new Set(roi.contours.map((c) => c.type)),
      ]);
      const hollow = [5, 10];
      expect(types).toEqual(
        mask.used.map((i) => [
          i,
          hollow.includes(i) ? 'CLOSEDPLANAR_XOR' : 'CLOSED_PLANAR',
        ])
      );
      importContours(rois, mask);
      expect(covered(mask)).toEqual(before);
      expect(await fill(mask)).toEqual(before);
      // The export reads the mask. It must never clear the border of it.
      expect(mask.pixels.map((data) => [...data])).toEqual(before);
    }
  );

  it.each(Object.entries(orientations))(
    'writes the points of a walk over every whole slice, %s',
    async (_name, direction) => {
      createMask([shapes, next, full], { direction, positions });
      const written = await exportMask();
      core
        .getWebWorkerManager()
        .executeTask.mockImplementationOnce(async (_worker, method, args) => {
          expect(method).toBe('generateContourSetsFromLabelmapImages');
          return traceWholeSlices(args);
        });
      expect(written).toEqual(await exportMask());
      // Segment 6 is one voxel, with a point on each of its sides.
      const [voxel] = written.rois.find(
        (roi) => roi.segmentIndex === 6
      ).contours;
      const at = (i, j) =>
        [-41.3, 12.7, 905.625].map((corner, axis) =>
          Number(
            (
              corner +
              0.6 * i * direction[axis] +
              1.1 * j * direction[3 + axis] +
              positions[0] * direction[6 + axis]
            ).toFixed(4)
          )
        );
      expect(voxel.points).toEqual([
        at(9.5, 3),
        at(10, 2.5),
        at(10.5, 3),
        at(10, 3.5),
      ]);
    }
  );
});

it('brings back the mask of a single image', async () => {
  const mask = createMask([shapes], {
    direction: orientations.axial,
    positions: [0],
  });
  const before = mask.pixels.map((data) => [...data]);
  const { rois } = await exportMask();
  importContours(rois, mask);
  expect(covered(mask)).toEqual(before);
  expect(await fill(mask)).toEqual(before);
});

it('brings back noise with touching and nested outlines', async () => {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const row = () =>
    Array.from({ length: 34 }, () => '0011123'[Math.floor(random() * 7)]);
  const slice = () => Array.from({ length: 30 }, () => row().join(''));
  const mask = createMask([slice(), slice(), slice()], {
    direction: orientations.sagittal,
    positions: [0, 1, 2],
  });
  const before = mask.pixels.map((data) => [...data]);
  const { rois } = await exportMask();
  importContours(rois, mask);
  expect(covered(mask)).toEqual(before);
  expect(await fill(mask)).toEqual(before);
});

it('writes the outer edge of the voxels, not the line through their centres', async () => {
  const block = Array.from({ length: 13 }, (_, y) =>
    y > 1 && y < 11 ? '..111111111..' : '.............'
  );
  createMask([block, block, block], {
    direction: orientations.axial,
    positions: [0, 1, 2],
    spacing: [1, 1],
  });
  const { rois } = await exportMask();
  const [{ points }] = rois[0].contours;
  const area = points.reduce((sum, [x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    return sum + (x * v - y * u) / 2;
  }, 0);
  // 81 mm2, less an eighth of a voxel at each corner.
  expect(Math.abs(area)).toBeCloseTo(80.5, 2);
});

describe.each([
  [3, 'with image references', true],
  [3, 'without image references', false],
  [25, 'with image references', true],
  [25, 'without image references', false],
])('a file with one decimal, tilted by %d degrees, %s', (degrees, _, named) => {
  it.each([
    ['even', [0, 2, 4]],
    ['uneven', [0, 2, 7]],
  ])('brings back every voxel, twice, %s slices', async (_name, positions) => {
    const mask = createMask([shapes, next, full], {
      direction: tilt(degrees),
      positions,
    });
    const before = mask.pixels.map((data) => [...data]);
    const { rois } = await exportMask();
    for (const contour of rois.flatMap((roi) => roi.contours)) {
      contour.points = contour.points.map((p) =>
        p.map((v) => Number(v.toFixed(1)))
      );
      if (!named) delete contour.slice;
    }
    importContours(rois, mask);
    expect(covered(mask)).toEqual(before);
    expect(await fill(mask)).toEqual(before);
    // Rings with a cavity must still combine when the import is saved again.
    const again = await exportMask('imported');
    const types = (list) => list.map((roi) => roi.contours.map((c) => c.type));
    expect(types(again.rois).flat().sort()).toEqual(types(rois).flat().sort());
    removeImport();
    importContours(again.rois, mask);
    expect(covered(mask)).toEqual(before);
  });
});

/** A body on the middle slice, with a cavity and an island in it. */
function bodyOf(size) {
  const ripple = (x, y, rx, ry) => {
    const [u, v] = [(x - size / 2) / rx, (y - size / 2) / ry];
    return Math.hypot(u, v) < 1 + 0.02 * Math.sin(17 * Math.atan2(v, u));
  };
  const range = Array.from({ length: size }, (_, i) => i);
  const body = range.map((y) =>
    range
      .map((x) => {
        const [skin, cavity, island] = [0.47, 0.2, 0.05].map((part) =>
          ripple(x, y, part * size, 0.85 * part * size)
        );
        return Number(skin && (!cavity || island));
      })
      .join('')
  );
  const empty = range.map(() => '0'.repeat(size));
  return [empty, body, empty];
}
const bytesOf = ({ points }) => points.flat().join('\\').length;

it('keeps every point of a long outline that fits in DS with four decimals', async () => {
  createMask(bodyOf(512), {
    direction: tilt(3),
    positions: [0, 3, 6],
    spacing: [0.78125, 0.78125],
  });
  const { rois, vrs } = await exportMask();
  const [skin] = rois[0].contours.sort((a, b) => bytesOf(b) - bytesOf(a));
  // One point for each side of a voxel that the outline passes.
  expect(skin.points.length).toBeGreaterThan(1800);
  expect(vrs).toEqual(['DS']);
  const numbers = skin.points.flat();
  expect(numbers.every((n) => n === Number(n.toFixed(4)))).toBe(true);
  expect(bytesOf(skin)).toBeLessThan(65534);
  // PS3.3 C.8.8.6.1: the first point is not repeated.
  for (const { points } of rois[0].contours)
    expect(points.at(-1)).not.toEqual(points[0]);
});

it.each([3, 25])(
  'writes an outline of 4,000 points as DS and brings back every voxel, tilted by %d degrees',
  async (degrees) => {
    const mask = createMask(bodyOf(1024), {
      direction: tilt(degrees),
      positions: [0, 3, 6],
      spacing: [0.390625, 0.390625],
    });
    const { rois, vrs } = await exportMask();
    expect(rois[0].contours.map((c) => c.type)).toEqual(
      Array(3).fill('CLOSEDPLANAR_XOR')
    );
    expect(vrs).toEqual(['DS']);
    const sizes = rois[0].contours.map(bytesOf);
    expect(Math.max(...sizes)).toBeLessThan(65534);
    importContours(rois, mask);
    const filled = await fill(mask);
    const wrong = mask.pixels.map(
      (data, k) =>
        data.filter((value, i) => value !== (filled[k][i] ?? 0)).length
    );
    expect(wrong).toEqual([0, 0, 0]);
  }
);
