import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage, DicomDict } from '@dcmjs-org/legacy';
import { cache, metaData, utilities } from '@cornerstonejs/core';
import { adaptersSR, version } from '../src';

const { MeasurementReport } = adaptersSR.Cornerstone3D;
const imageId = 'sr:observation';
const frameOfReferenceUID = '1.2.3.4.5';
const sopInstanceUID = '1.2.3.4';
const sopClassUID = '1.2.840.10008.5.1.4.1.1.2';
const target = 'imageId:' + imageId;
const origin = [-12.5, 30.25, -94.25];
function metadata(type, id) {
  if (id !== imageId) return;
  if (type === 'imagePlaneModule')
    return {
      frameOfReferenceUID,
      rows: 10,
      columns: 13,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: origin,
      pixelSpacing: [0.7, 0.9],
      rowPixelSpacing: 0.7,
      columnPixelSpacing: 0.9,
    };
  if (type === 'sopCommonModule') return { sopInstanceUID, sopClassUID };
  if (type === 'instance')
    return {
      SOPClassUID: sopClassUID,
      SOPInstanceUID: sopInstanceUID,
      SeriesInstanceUID: '1.2.3',
      StudyInstanceUID: '1.2',
      FrameOfReferenceUID: frameOfReferenceUID,
      Modality: 'CT',
      Rows: 10,
      Columns: 13,
      PatientID: 'region-test',
      StudyDate: '20260101',
      StudyTime: '000000',
      AccessionNumber: '1',
      StudyID: '1',
      SeriesNumber: 7,
      InstanceNumber: 1,
    };
}
beforeAll(() => metaData.addProvider(metadata, 10000));
afterAll(() => metaData.removeProvider(metadata));

function writeAndRead(dataset) {
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: DicomMetaDictionary.uid(),
  };
  const dict = new DicomDict(DicomMetaDictionary.denaturalizeDataset(meta));
  const { _meta, _vrMap, ...content } = dataset;
  dict.dict = DicomMetaDictionary.denaturalizeDataset(content);
  return DicomMetaDictionary.naturalizeDataset(
    DicomMessage.readFile(dict.write()).dict
  );
}
const rect = (left, top, right, bottom) =>
  [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ].map(([i, j]) => [origin[0] + i * 0.9, origin[1] + j * 0.7, origin[2]]);
const outer = rect(0.5, 0.5, 11.5, 8.5);
const cutouts = [rect(1.5, 1.5, 3.5, 3.5), rect(6.5, 4.5, 9.5, 7.5).reverse()];
const shoelace = (points) =>
  points.reduce((sum, [x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    return sum + (x * v - u * y) / 2;
  }, 0);
function calculate({ polyline, holes = [] }) {
  const rings = [polyline, ...holes.map((h) => h.polyline)];
  let perimeter = 0;
  let count = 0,
    sum = 0;
  for (const ring of rings) {
    ring.forEach(([x, y], i) => {
      const [u, v] = ring[(i + 1) % ring.length];
      perimeter += Math.hypot(x - u, y - v);
    });
  }
  // Independent even-odd test. Pixel centers in the cutouts are bright.
  const inside = (ring, x, y) =>
    ring.reduce((odd, [u, v], i) => {
      const [a, b] = ring[(i + 1) % ring.length];
      return v > y !== b > y && x < ((a - u) * (y - v)) / (b - v) + u
        ? !odd
        : odd;
    }, false);
  for (let j = 0; j < 10; j++)
    for (let i = 0; i < 13; i++) {
      const x = origin[0] + i * 0.9,
        y = origin[1] + j * 0.7;
      if (rings.filter((ring) => inside(ring, x, y)).length % 2 === 0) continue;
      count++;
      sum += cutouts.some((ring) => inside(ring, x, y)) ? 100 : 10;
    }
  return {
    area:
      Math.abs(shoelace(polyline)) -
      holes.reduce((total, h) => total + Math.abs(shoelace(h.polyline)), 0),
    perimeter,
    count,
    mean: sum / count,
  };
}
function region(toolName, polyline, holes = []) {
  const contour = {
    polyline,
    closed: true,
    holes: holes.map((ring, index) => ({
      holeId: 'cutout-' + index,
      polyline: ring,
    })),
  };
  return {
    metadata: {
      toolName,
      referencedImageId: imageId,
      FrameOfReferenceUID: frameOfReferenceUID,
      viewPlaneNormal: [0, 0, 1],
    },
    data: {
      contour,
      handles: {
        points: toolName === 'PlanarFreehandROI' ? [] : polyline,
        textBox: {},
      },
      ...(toolName === 'SplineROI' ? { spline: { type: 'LINEAR' } } : {}),
      cachedStats: {
        [target]: {
          ...calculate(contour),
          areaUnit: 'mm²',
          unit: 'mm',
          modalityUnit: 'HU',
        },
      },
    },
  };
}
function* contents(item) {
  yield item;
  for (const child of [item.ContentSequence ?? []].flat())
    yield* contents(child);
}
function reload(name, data, source = imageId) {
  const { dataset } = MeasurementReport.generateReport(
    { [source]: { [name]: { data } } },
    metaData,
    {}
  );
  const file = writeAndRead(dataset);
  expect(file.SoftwareVersions).toEqual([version]);
  // A reader which only understands the primary polygon must still see
  // a cutout. Compute its signed area without using the ring-count extension.
  const graphics = Array.from(contents(file)).filter(
    (item) => item.GraphicType && item.GraphicType !== 'MULTIPOINT'
  );
  expect(graphics).toHaveLength(data.length);
  const step = source === imageId ? 2 : 3;
  const path = graphics[0].GraphicData;
  const vertices = Array.from({ length: path.length / step }, (_, i) => [
    path[i * step],
    path[i * step + 1],
  ]);
  expect(vertices[0]).toEqual(vertices.at(-1));
  const area = Math.abs(shoelace(vertices)) * (step === 2 ? 0.63 : 1);
  expect(area).toBeCloseTo(calculate(data[0].data.contour).area, 3);
  if (source === 'none') expect(graphics[0].GraphicType).toBe('POLYGON');
  const state = MeasurementReport.generateToolState(
    file,
    { [sopInstanceUID + ':1']: imageId },
    metaData
  );
  return state[name].map((item) => item.annotation.data);
}
const closeToRing = (points, reference) => {
  expect(points).toHaveLength(reference.length);
  points.forEach((p, i) =>
    p.forEach((v, j) => expect(v).toBeCloseTo(reference[i][j], 4))
  );
};
describe.each(['PlanarFreehandROI', 'LivewireContour', 'SplineROI'])(
  '%s SR',
  (name) => {
    it.each([false, true])(
      'ignores incomplete rings without losing valid holes (valid hole present = %s)',
      (withHole) => {
        const holes = withHole ? [cutouts[0]] : [];
        const roi = region(name, outer, holes);
        for (const n of [0, 1, 2]) {
          roi.data.contour.holes.unshift({
            holeId: 'incomplete-' + n,
            polyline: cutouts[1].slice(0, n),
          });
        }
        const [{ contour }] = reload(name, [roi]);
        closeToRing(contour.polyline, outer);
        expect(contour.holes ?? []).toHaveLength(holes.length);
        if (withHole) closeToRing(contour.holes[0].polyline, cutouts[0]);
      }
    );

    it.each([0, 1, 2])(
      'preserves one region with %i cutouts and an unrelated solid ROI',
      (count) => {
        const holes = cutouts.slice(0, count);
        const original = region(name, outer, holes);
        const solid = region(name, rect(0.5, 0.5, 3.5, 3.5));
        const restored = reload(name, [original, solid]);
        expect(restored).toHaveLength(2);
        const [first, second] = restored;
        expect(second.contour.holes ?? []).toHaveLength(0);
        closeToRing(second.contour.polyline, solid.data.contour.polyline);
        expect(first.contour.closed).toBe(true);
        closeToRing(first.contour.polyline, outer);
        expect(first.contour.holes ?? []).toHaveLength(count);
        holes.forEach((ring, i) =>
          closeToRing(first.contour.holes[i].polyline, ring)
        );
        if (name !== 'PlanarFreehandROI')
          closeToRing(first.handles.points, outer);
        if (name === 'SplineROI') expect(first.spline.type).toBe('LINEAR');
        const stats = calculate(first.contour);
        const area = [55.44, 52.92, 47.25][count];
        expect(first.cachedStats[target].area).toBeCloseTo(area, 4);
        expect(stats.area).toBeCloseTo(area, 4);
        expect(stats.count).toBe([88, 84, 75][count]);
        expect(stats.mean).toBeCloseTo(original.data.cachedStats[target].mean);
        expect(stats.perimeter).toBeCloseTo([31, 37.4, 47][count], 4);
      }
    );
  }
);
it.each(['PlanarFreehandROI', 'SplineROI', 'LivewireContour'])(
  'keeps the two holes of a world-coordinate SCOORD3D %s region',
  (name) => {
    const item = region(name, outer, cutouts);
    const hole = item.data.contour.holes[1];
    if (name !== 'PlanarFreehandROI') {
      hole.handles = { points: cutouts[1].slice(0, 3) };
    }
    if (name === 'SplineROI') hole.spline = { type: 'CATMULLROM' };
    item.metadata.volumeId = 'volume';
    delete item.metadata.referencedImageId;
    item.data.cachedStats = {
      ['frameOfReference:' + frameOfReferenceUID]:
        item.data.cachedStats[target],
    };
    const getVolume = jest
      .spyOn(cache, 'getVolume')
      .mockReturnValue({ imageIds: [imageId] });
    try {
      const [restored] = reload(name, [item], 'none');
      expect(restored.contour.holes).toHaveLength(2);
      expect(restored.contour.holes[0].handles).toBeUndefined();
      if (hole.handles)
        closeToRing(
          restored.contour.holes[1].handles.points,
          hole.handles.points
        );
      expect(restored.contour.holes[1].spline).toEqual(hole.spline);
      expect(calculate(restored.contour).area).toBeCloseTo(47.25, 4);
    } finally {
      getVolume.mockRestore();
    }
  }
);
it('keeps independent legacy boundaries separate even when one encloses another', () => {
  const name = 'PlanarFreehandROI';
  const regions = reload(
    name,
    [outer, ...cutouts].map((polyline) => region(name, polyline))
  );
  expect(regions).toHaveLength(3);
  for (const item of regions) expect(item.contour.holes ?? []).toHaveLength(0);
});

it.each(['SplineROI', 'LivewireContour'])(
  'keeps the editing data of each %s hole in a Part 10 file',
  (name) => {
    const original = region(name, outer, cutouts);
    const holes = original.data.contour.holes;
    holes[0].handles = { points: cutouts[0] };
    holes[1].handles = { points: cutouts[1].slice(0, 3) };
    if (name === 'SplineROI') {
      holes[0].spline = { type: 'CATMULLROM' };
      holes[1].spline = { type: 'LINEAR' };
    }
    const valid = holes.slice();
    holes.splice(1, 0, { polyline: [], handles: { points: outer } });
    const [restored] = reload(name, [original]);
    expect(restored.contour.holes).toHaveLength(2);
    restored.contour.holes.forEach((hole, index) => {
      closeToRing(hole.polyline, valid[index].polyline);
      closeToRing(hole.handles.points, valid[index].handles.points);
      expect(hole.spline).toEqual(valid[index].spline);
    });
    expect(calculate(restored.contour).area).toBeCloseTo(47.25, 4);
  }
);

it('imports the referenced frame normal and invalidates 2D statistics for resampling', () => {
  const name = 'PlanarFreehandROI';
  const { dataset } = MeasurementReport.generateReport(
    { [imageId]: { [name]: { data: [region(name, outer, cutouts)] } } },
    metaData,
    {}
  );
  const file = writeAndRead(dataset);
  const graphic = Array.from(contents(file)).find(
    (item) => item.GraphicType === 'POLYLINE'
  );
  expect(Array.from(graphic.GraphicData).slice(0, 4)).toEqual([1, 1, 12, 1]);
  const state = MeasurementReport.generateToolState(
    file,
    { [sopInstanceUID + ':1']: imageId },
    metaData
  );
  const restored = state[name][0].annotation;
  expect(restored.metadata.viewPlaneNormal).toEqual([0, 0, 1]);
  expect(restored.invalidated).toBe(true);
  closeToRing(restored.data.contour.polyline, outer);
});

it('uses the actual tilted frame of a multiframe SOP and never guesses a missing plane', () => {
  const referenced = 'frames:second';
  const setup = (plane) =>
    MeasurementReport.processSCOORDGroup({
      SCOORDGroup: {
        ContentSequence: {
          ReferencedSOPSequence: {
            ReferencedSOPInstanceUID: sopInstanceUID,
            ReferencedFrameNumber: [2],
          },
        },
      },
      toolType: 'Length',
      sopInstanceUIDToImageIdMap: {
        [sopInstanceUID + ':1']: imageId,
        [sopInstanceUID + ':2']: referenced,
      },
      metadata: {
        get: (kind, id) => (id === referenced ? plane : metadata(kind, id)),
      },
    }).state.annotation.metadata;
  const normal = setup({
    frameOfReferenceUID,
    imageOrientationPatient: [1, 0, 0, 0, 0.8, -0.6],
  });
  expect(normal.referencedImageId).toBe(referenced);
  closeToRing([normal.viewPlaneNormal], [[0, 0.6, 0.8]]);
  for (const plane of [
    { frameOfReferenceUID },
    { rowCosines: [1, 0, 0], columnCosines: [1, 0, 0] },
  ]) {
    expect(setup(plane).referencedImageId).toBe(referenced);
    expect(setup(plane).viewPlaneNormal).toBeUndefined();
  }
});

// Same point from the 5.29.5 export and a standards-based 2D report.
// The caller has verified the exporter's provenance outside the SR.
it('migrates a known swapped-spacing SCOORD once and leaves ordinary coordinates alone', () => {
  const point = [167.5, 135.25, -94.25];
  const swapped = [257.6428658621652, 117.16666327582465];
  const correct = ([x, y], [row, column]) => [
    ((x - 0.5) * row) / column + 0.5,
    ((y - 0.5) * column) / row + 0.5,
  ];
  const [x, y] = correct(swapped, [0.7, 0.9]);
  expect(x).toBeCloseTo(200.5, 4);
  expect(y).toBeCloseTo(150.5, 4);
  closeToRing([utilities.imageToWorldCoords(imageId, [x, y])], [point]);
  const native = utilities.worldToImageCoords(imageId, point);
  expect(native[0]).toBeCloseTo(200.5, 4);
  expect(native[1]).toBeCloseTo(150.5, 4);
  closeToRing([utilities.imageToWorldCoords(imageId, [200.5, 150.5])], [point]);
  expect(utilities.imageToWorldCoords(imageId, swapped)[0]).not.toBeCloseTo(
    point[0]
  );
  expect(correct([200.5, 150.5], [0.8, 0.8])).toEqual([200.5, 150.5]);
});

it.each([0.7, 0.9])(
  'retains reported stats but requests resampling with row spacing %f',
  (row) => {
    const name = 'PlanarFreehandROI';
    const source = region(name, outer);
    source.data.cachedStats[target].area = 88.25;
    const plane = (type, id) =>
      type === 'imagePlaneModule' && id === imageId
        ? {
            ...metadata(type, id),
            pixelSpacing: [row, 0.9],
            rowPixelSpacing: row,
          }
        : undefined;
    metaData.addProvider(plane, 20000);
    try {
      const { dataset } = MeasurementReport.generateReport(
        { [imageId]: { [name]: { data: [source] } } },
        metaData,
        {}
      );
      const result = MeasurementReport.generateToolState(
        writeAndRead(dataset),
        { [sopInstanceUID + ':1']: imageId },
        metaData
      );
      const restored = result[name][0].annotation;
      expect(restored.data.cachedStats[target].area).toBeCloseTo(88.25, 4);
      expect(restored.invalidated).toBe(true);
      expect(restored.metadata.referencedImageId).toBe(imageId);
    } finally {
      metaData.removeProvider(plane);
    }
  }
);
