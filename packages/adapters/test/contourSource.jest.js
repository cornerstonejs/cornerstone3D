import { unload } from '@cornerstonejs/tools';
import { asArray } from '@cornerstonejs/utils';
import {
  cache,
  Enums,
  eventTarget,
  geometryLoader,
  utilities,
  metaData,
} from '@cornerstonejs/core';
import {
  annotation,
  display,
  Enums as ToolsEnums,
  segmentation,
} from '@cornerstonejs/tools';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import { datasetToPart10Buffer } from './helpers/segRoundTrip';
import {
  generateRTSSFromAnnotations,
  generateRTSSFromRepresentation,
} from '../src/adapters/Cornerstone3D/RTStruct/RTSS';

const ids = ['testRT:0', 'testRT:1', 'testRT:2'];
const frame = '1.2.3';
const lines = (z) => [
  [1, 2, z],
  [5, 2, z],
  [7, 7, z],
  [6, 8, z],
];
const color = [36, 110, 225];

function provider(type, id) {
  const z = ids.indexOf(id);
  if (z < 0) return;
  if (type === Enums.MetadataModules.GENERAL_SERIES)
    return { seriesInstanceUID: '2' };
  if (type === Enums.MetadataModules.SOP_COMMON)
    return { sopClassUID: '1.2.3.5', sopInstanceUID: '2.3.' + z };
  if (type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: frame,
      imagePositionPatient: [0, 0, z],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
    };
  if (type === Enums.MetadataModules.STUDY_DATA)
    return { StudyInstanceUID: '1', PatientID: 'P1' };
  if (type === 'ImageSopInstanceReference')
    return [
      {
        ReferencedSOPClassUID: '1.2.3.5',
        ReferencedSOPInstanceUID: '2.3.' + z,
      },
    ];
}

function create(id, data, frameOfReferenceUID = frame) {
  geometryLoader.createAndCacheGeometry(id, {
    type: Enums.GeometryType.CONTOUR,
    geometryData: {
      id,
      frameOfReferenceUID,
      segmentIndex: 1,
      color,
      data: data.map((item) => ({
        type: Enums.ContourType.CLOSED_PLANAR,
        segmentIndex: 1,
        color,
        ...item,
      })),
    },
  });
  return {
    segmentationId: id,
    collectionId: 'plan',
    readOnly: true,
    segments: { 1: { color } },
    representation: {
      type: ToolsEnums.SegmentationRepresentations.Contour,
      data: { geometryIds: [id], referencedImageIds: ids },
    },
  };
}

beforeEach(() => metaData.addProvider(provider, 100000));
afterEach(() => {
  metaData.removeProvider(provider);
  unload({ collectionId: 'plan' });
  for (const id of ['rt', 'invalid', 'second']) {
    if (cache.getGeometry(id)) cache.removeGeometryLoadObject(id);
  }
});

it('imports into a signed-off plan with no viewport and exports explicit and inferred image references', () => {
  const original = lines(1);
  const input = create('rt', [
    { points: original, referencedImageId: ids[1] },
    { points: lines(2) },
  ]);
  const onAdd = jest.fn(() => annotation.state.getAllAnnotations().length);
  eventTarget.addEventListener(ToolsEnums.Events.SEGMENTATION_ADDED, onAdd);
  try {
    expect(segmentation.addSegmentations([input])).toBe(true);
    expect(onAdd.mock.results[0].value).toBe(2);
  } finally {
    eventTarget.removeEventListener(
      ToolsEnums.Events.SEGMENTATION_ADDED,
      onAdd
    );
  }
  const mask = segmentation.state.getSegmentation('rt');
  const items = annotation.state.getAnnotations({ collectionId: 'plan' });
  expect(items.map((a) => a.metadata.referencedImageId)).toEqual([
    ids[1],
    ids[2],
  ]);
  expect(items[0].data.contour.polyline).not.toBe(original);
  expect(items[0].data.contour.polyline[0]).not.toBe(original[0]);
  expect(items[0].isLocked).toBe(false);
  annotation.state.removeAnnotation(items[0].annotationUID);
  expect(annotation.state.getAnnotation(items[0].annotationUID)).toBe(items[0]);
  const dataset = generateRTSSFromRepresentation(mask);
  expect(dataset.FrameOfReferenceUID).toBe(frame);
  expect(dataset.ROIContourSequence[0].ROIDisplayColor).toEqual(color);
  expect(
    dataset.ROIContourSequence[0].ContourSequence.map(
      (item) => item.ContourImageSequence[0].ReferencedSOPInstanceUID
    )
  ).toEqual(['2.3.1', '2.3.2']);
});

it('uses the export provider for the header and contour references without saving the provider', () => {
  const input = create('rt', [{ points: lines(1), referencedImageId: ids[1] }]);
  segmentation.addSegmentations([input]);
  const metadataProvider = {
    get(type, imageId) {
      if (type === Enums.MetadataModules.RTSS_CONTOUR)
        return { source: 'site' };
      if (type === 'ImageSopInstanceReference')
        return [{ ReferencedSOPInstanceUID: '1.2.34' }];
      return metaData.get(type, imageId);
    },
  };
  const dataset = generateRTSSFromRepresentation(
    segmentation.state.getSegmentation('rt'),
    { metadataProvider, Manufacturer: 'Site viewer' }
  );
  const [contour] = dataset.ROIContourSequence[0].ContourSequence;
  expect(contour.ContourImageSequence[0].ReferencedSOPInstanceUID).toBe(
    '1.2.34'
  );
  expect(dataset.Manufacturer).toBe('Site viewer');
  expect(dataset._meta.source).toBe('site');
  expect(dataset).not.toHaveProperty('metadataProvider');
});

it('uses the series for the study without inventing an image for an off-plane contour', () => {
  const input = create('rt', [
    {
      points: [
        [1, 2, 0],
        [1, 3, 0],
        [1, 3, 4],
      ],
    },
  ]);
  segmentation.addSegmentations([input]);
  const dataset = generateRTSSFromRepresentation(
    segmentation.state.getSegmentation('rt')
  );
  expect(dataset.StudyInstanceUID).toBe('1');
  expect(dataset.ROIContourSequence[0].ContourSequence[0]).not.toHaveProperty(
    'ContourImageSequence'
  );
});

function threshold(toolName, label, shapes, references) {
  return {
    metadata: {
      toolName,
      viewPlaneNormal: [0, 0, 1],
      FrameOfReferenceUID: frame,
      referencedImageId: references[0],
    },
    data: {
      label,
      handles: { points: shapes[0] },
      ...(toolName.includes('StartEnd') && {
        cachedStats: {
          projectionPoints: shapes,
          projectionPointsImageIds: references,
        },
      }),
    },
  };
}

it('writes and reads back all three threshold shapes without adding a segmentation', () => {
  const rectangle = (z) => [
    [1, 2, z],
    [5, 2, z],
    [1, 6, z],
    [5, 6, z],
  ];
  const shapes = [
    threshold('RectangleROIThreshold', 'One plane', [rectangle(0)], [ids[0]]),
    threshold(
      'RectangleROIStartEndThreshold',
      'Two planes',
      [rectangle(0), rectangle(1)],
      ids.slice(0, 2)
    ),
    threshold(
      'CircleROIStartEndThreshold',
      'Disk',
      [
        [
          [2, 3, 2],
          [2, 5, 2],
        ],
      ],
      [ids[2]]
    ),
  ];
  const before = JSON.stringify(shapes);
  const dataset = generateRTSSFromAnnotations(shapes, {
    StructureSetLabel: 'Thresholds',
  });
  const decoded = DicomMessage.readFile(datasetToPart10Buffer(dataset));
  const report = DicomMetaDictionary.naturalizeDataset(decoded.dict);
  expect(report.StructureSetLabel).toBe('Thresholds');
  expect(report.StructureSetROISequence.map((s) => s.ROIName)).toEqual([
    'One plane',
    'Two planes',
    'Disk',
  ]);
  expect(
    report.ROIContourSequence.map((s) => Number(s.ReferencedROINumber))
  ).toEqual([1, 2, 3]);
  expect(
    report.RTROIObservationsSequence.map((s) => Number(s.ReferencedROINumber))
  ).toEqual([1, 2, 3]);
  const contours = report.ROIContourSequence.map((row) =>
    asArray(row.ContourSequence)
  );
  expect(
    contours.map((row) =>
      row.map(
        (shape) =>
          asArray(shape.ContourImageSequence)[0].ReferencedSOPInstanceUID
      )
    )
  ).toEqual([['2.3.0'], ['2.3.0', '2.3.1'], ['2.3.2']]);
  expect(
    asArray(report.ReferencedSeriesSequence)[0].ReferencedInstanceSequence.map(
      (s) => s.ReferencedSOPInstanceUID
    )
  ).toEqual(['2.3.0', '2.3.1', '2.3.2']);
  expect(contours[0][0].ContourData.map(Number)).toEqual([
    1, 2, 0, 5, 2, 0, 5, 6, 0, 1, 6, 0,
  ]);
  const circle = contours[2][0].ContourData.map(Number);
  expect(circle.length).toBeGreaterThan(30);
  expect(circle.length).toBe(3 * Number(contours[2][0].NumberOfContourPoints));
  for (let i = 0; i < circle.length; i += 3) {
    expect(circle[i + 2]).toBe(2);
    expect(Math.hypot(circle[i] - 2, circle[i + 1] - 3)).toBeCloseTo(2, 1);
  }
  expect(JSON.stringify(shapes)).toBe(before);
  expect(display.list('segmentation')).toHaveLength(0);
});

it('refuses to mix frames or accept a contour from a different segmentation', () => {
  const a = threshold('RectangleROIThreshold', 'Region', [lines(0)], [ids[0]]);
  const b = { ...a, metadata: { ...a.metadata, FrameOfReferenceUID: 'other' } };
  expect(() => generateRTSSFromAnnotations([a, b])).toThrow(
    /frame of reference/i
  );
  const contour = {
    ...a,
    data: {
      ...a.data,
      segmentation: { segmentationId: 'foreign', segmentIndex: 1 },
    },
  };
  expect(() =>
    generateRTSSFromAnnotations([contour], {
      segmentation: { segmentationId: 'local', segments: { 1: {} } },
    })
  ).toThrow(/different segmentation/i);
});

it('validates the entire batch before attaching the first contour', () => {
  const good = create('second', [{ points: lines(0) }]);
  const bad = create(
    'invalid',
    [{ points: lines(0), referencedImageId: ids[0] }],
    '4.5.6'
  );
  expect(() => segmentation.addSegmentations([good, bad])).toThrow(
    /frame of reference/
  );
  expect(annotation.state.getAllAnnotations()).toHaveLength(0);
  expect(segmentation.state.getSegmentation('second')).toBeUndefined();
});

const box = (a, b, z = 0) => [
  [a, a, z],
  [a, b, z],
  [b, b, z],
  [b, a, z],
];
function roundTripRoi(shapes, edit) {
  const mask = create('rt', shapes);
  if (edit) mask.readOnly = false;
  expect(segmentation.addSegmentations([mask])).toBe(true);
  edit?.(annotation.state.getAllAnnotations());
  const dataset = generateRTSSFromRepresentation(
    segmentation.state.getSegmentation('rt')
  );
  const decoded = DicomMessage.readFile(datasetToPart10Buffer(dataset));
  const report = DicomMetaDictionary.naturalizeDataset(decoded.dict);
  const rings = asArray(
    asArray(report.ROIContourSequence)[0].ContourSequence
  ).map((shape) => {
    const coords = Array.from(shape.ContourData, Number);
    return {
      points: Array.from(
        { length: Number(shape.NumberOfContourPoints) },
        (_, i) => coords.slice(3 * i, 3 * i + 3)
      ),
      type: shape.ContourGeometricType,
      referencedImageId:
        ids[
          Number(
            asArray(shape.ContourImageSequence)[0]
              ?.ReferencedSOPInstanceUID.split('.')
              .at(-1)
          )
        ],
    };
  });
  expect(segmentation.addSegmentations([create('second', rings)])).toBe(true);
  return {
    rings,
    records: annotation.state
      .getAllAnnotations()
      .filter((a) => a.data.segmentation.segmentationId === 'second'),
  };
}
it('round trips markers and open lines through DICOM Part 10', () => {
  const { POINT, OPEN_PLANAR, OPEN_NONPLANAR, CLOSED_PLANAR } =
    Enums.ContourType;
  const path = [
    [1.25, 1, 0],
    [5, 4.5, 1],
    [9, 9, 2],
    [12, 9, 1.75],
  ];
  const shapes = [
    { type: POINT, points: [[3.25, 4.5, 1]], referencedImageId: ids[1] },
    { type: OPEN_PLANAR, points: lines(0), referencedImageId: ids[0] },
    // The first point is on the last one. The line stays open all the same.
    {
      type: OPEN_PLANAR,
      points: [...lines(2), lines(2)[0]],
      referencedImageId: ids[2],
    },
    { type: OPEN_NONPLANAR, points: path, referencedImageId: undefined },
    // The image that a file names stays, although the line leaves it.
    { type: OPEN_NONPLANAR, points: path, referencedImageId: ids[1] },
    { type: CLOSED_PLANAR, points: lines(1), referencedImageId: ids[1] },
  ];
  const { rings, records } = roundTripRoi(shapes);
  expect(rings).toEqual(shapes);
  expect(records.map((r) => r.data.contour)).toEqual(
    shapes.map(({ type, points }) =>
      type === CLOSED_PLANAR
        ? { closed: true, polyline: points }
        : { closed: false, geometricType: type, polyline: points }
    )
  );
});
it('writes a marker that came as a closed contour as a point', () => {
  const { rings } = roundTripRoi([
    { points: [[3, 4, 1]], referencedImageId: ids[1] },
  ]);
  expect(rings).toEqual([
    {
      type: Enums.ContourType.POINT,
      points: [[3, 4, 1]],
      referencedImageId: ids[1],
    },
  ]);
});
it.each([Enums.ContourType.POINT, Enums.ContourType.OPEN_NONPLANAR])(
  'refuses to write a %s and a hole in one ROI',
  (type) => {
    const points = type === 'POINT' ? [[3, 4, 1]] : lines(1);
    const shapes = [
      { type, points, referencedImageId: ids[1] },
      { points: box(0, 10), referencedImageId: ids[0] },
    ];
    const cut = (records) => {
      const { contour } = records.find((r) => r.data.contour.closed).data;
      contour.holes = [{ holeId: 'h', polyline: box(2, 8) }];
    };
    expect(() => roundTripRoi(shapes, cut)).toThrow(
      'Cannot export markers or open lines and XOR contours in the same ROI'
    );
  }
);
// PS3.3 C.8.8.6.1: one XOR contour makes every contour of its ROI XOR. The rule
// ends at the ROI, and a keyhole (C.8.8.6.3) needs no XOR.
it('writes a marker next to a hole that is a keyhole', () => {
  const { CLOSED_PLANAR, POINT } = Enums.ContourType;
  const keyhole = [...box(0, 10), [0, 0, 0], ...box(2, 8), [2, 2, 0]];
  const shapes = [
    { type: CLOSED_PLANAR, points: keyhole, referencedImageId: ids[0] },
    { type: POINT, points: [[5, 5, 0]], referencedImageId: ids[0] },
  ];
  expect(roundTripRoi(shapes).rings).toEqual(shapes);
});
it('writes a marker and a hole in two ROIs of one file', () => {
  const contour = (segmentIndex, contourData) => ({
    annotationUID: 'c' + segmentIndex,
    metadata: { referencedImageId: ids[0], FrameOfReferenceUID: frame },
    data: {
      segmentation: { segmentationId: 'rt', segmentIndex },
      contour: contourData,
    },
  });
  const { ROIContourSequence } = generateRTSSFromAnnotations(
    [
      contour(1, {
        closed: true,
        polyline: box(0, 10),
        holes: [{ holeId: 'h', polyline: box(2, 8) }],
      }),
      contour(2, {
        closed: false,
        geometricType: Enums.ContourType.POINT,
        polyline: [[5, 5, 0]],
      }),
    ],
    {
      segmentation: {
        segmentationId: 'rt',
        label: 'rt',
        segments: {
          1: { segmentIndex: 1, label: 'organ', color },
          2: { segmentIndex: 2, label: 'marker', color },
        },
        representationData: {},
      },
    }
  );
  const types = ROIContourSequence.map((roi) => [
    roi.ReferencedROINumber,
    roi.ContourSequence.map((c) => c.ContourGeometricType),
  ]);
  expect(Object.fromEntries(types)).toEqual({
    1: ['CLOSEDPLANAR_XOR', 'CLOSEDPLANAR_XOR'],
    2: ['POINT'],
  });
});
it('round trips nested XOR rings, a filled island and a plain slice through DICOM Part 10', () => {
  const type = Enums.ContourType.CLOSEDPLANAR_XOR;
  const { rings, records } = roundTripRoi(
    [box(2, 8), box(4, 6), box(0, 10), box(1, 5, 1)].map((points) => ({
      type,
      points,
      referencedImageId: ids[points[0][2]],
    }))
  );
  expect(rings.map((r) => r.type)).toEqual([type, type, type, type]);
  expect(records).toHaveLength(3);
  const cut = records.find((r) => r.data.contour.holes?.length);
  expect(cut.metadata.referencedImageId).toBe(ids[0]);
  expect(cut.data.contour.holes[0].holeId).toBeTruthy();
  expect(cut.data.contour.holes[0].polyline).toEqual(
    expect.arrayContaining(box(2, 8))
  );
  expect(records.some((a) => a.metadata.referencedImageId === ids[1])).toBe(
    true
  );
});
it('does not close a 0.001 mm keyhole on a Part 10 round trip', () => {
  const points = [
    [0, 0, 0],
    [5, 0, 0],
    [5, 3, 0],
    [3, 3, 0],
    [3, 7, 0],
    [7, 7, 0],
    [7, 3, 0],
    [5.001, 3, 0],
    [5.001, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
  ];
  const { rings, records } = roundTripRoi([
    { points, referencedImageId: ids[0] },
  ]);
  expect(rings[0].type).toBe('CLOSED_PLANAR');
  expect(records).toHaveLength(1);
  expect(records[0].data.contour.polyline).toEqual(points);
});
it('rejects ambiguous mixed XOR input before registering a segment', () => {
  const input = create('rt', [
    { points: box(0, 10) },
    { type: Enums.ContourType.CLOSEDPLANAR_XOR, points: box(2, 8) },
  ]);
  expect(() => segmentation.addSegmentations([input])).toThrow(
    'CLOSEDPLANAR_XOR'
  );
  expect(segmentation.state.getSegmentation('rt')).toBeUndefined();
  expect(annotation.state.getAllAnnotations()).toHaveLength(0);
});

it.each([ids, [], ['missing:0'], [ids[1]]].map((references) => [references]))(
  'keeps a hole without an image reference on its one explicitly referenced plane (%j)',
  (references) => {
    const type = Enums.ContourType.CLOSEDPLANAR_XOR;
    const input = create('rt', [
      { type, points: box(2, 8) },
      { type, points: box(0, 10), referencedImageId: ids[0] },
      { type, points: box(3, 7, 1), referencedImageId: ids[1] },
    ]);
    input.representation.data.referencedImageIds = references;
    expect(segmentation.addSegmentations([input])).toBe(true);
    const regions = annotation.state.getAllAnnotations();
    expect(regions).toHaveLength(2);
    const owner = regions.find((a) => a.metadata.referencedImageId === ids[0]);
    expect(owner.data.contour.holes).toHaveLength(1);
  }
);
it('keeps conflicting references separate when neither can be verified', () => {
  const type = Enums.ContourType.CLOSEDPLANAR_XOR;
  const input = create('rt', [
    { type, points: box(0, 10), referencedImageId: ids[0] },
    { type, points: box(1, 9), referencedImageId: ids[1] },
    { type, points: box(2, 8) },
  ]);
  input.representation.data.referencedImageIds = [];
  expect(segmentation.addSegmentations([input])).toBe(true);
  const regions = annotation.state.getAllAnnotations();
  expect(regions.map((a) => a.metadata.referencedImageId)).toEqual(
    expect.arrayContaining([ids[0], ids[1], undefined])
  );
  for (const item of regions)
    expect(item.data.contour.holes ?? []).toHaveLength(0);
});
it('keeps XOR rings in different phases of the same slice separate', () => {
  const type = Enums.ContourType.CLOSEDPLANAR_XOR;
  const images = ['dyn:1:0', 'dyn:1:1', 'dyn:2:0', 'dyn:2:1'];
  const phases = (key, id) => {
    if (!images.includes(id)) return;
    if (key === 'imagePlaneModule')
      return provider(key, ids[Number(id.at(-1))]);
    if (key === 'TemporalPositionIdentifier') return Number(id.split(':')[1]);
  };
  metaData.addProvider(phases, 200000);
  try {
    const input = create('rt', [
      { type, points: box(0, 10), referencedImageId: images[2] },
      { type, points: box(2, 8), referencedImageId: images[0] },
    ]);
    input.representation.data.referencedImageIds = images;
    expect(segmentation.addSegmentations([input])).toBe(true);
    const regions = annotation.state.getAllAnnotations();
    expect(regions.map((a) => a.metadata.dimensionGroupNumber).sort()).toEqual([
      1, 2,
    ]);
  } finally {
    metaData.removeProvider(phases);
  }
});

it('preserves a tilted XOR plane and rejects a ring that is not planar', () => {
  const tilt = ([x, y]) => [x, y, Math.tan((0.1 * Math.PI) / 180) * x];
  const type = Enums.ContourType.CLOSEDPLANAR_XOR;
  const rings = [box(0, 100), box(15, 85)].map((r) => ({
    type,
    points: r.map(tilt),
    referencedImageId: ids[0],
  }));
  expect(segmentation.addSegmentations([create('tilt', rings)])).toBe(true);
  const [owner] = annotation.state.getAllAnnotations();
  expect(Math.abs(owner.metadata.viewPlaneNormal[0])).toBeCloseTo(
    Math.sin((0.1 * Math.PI) / 180),
    6
  );
  expect(owner.data.contour.holes).toHaveLength(1);
  rings[0].points[2][2] += 1;
  expect(() => segmentation.addSegmentations([create('bent', rings)])).toThrow(
    /coplanar/
  );
  expect(segmentation.get('bent')).toBeUndefined();
});

it.each([true, false])(
  'keeps the hole when tilted XOR coordinates are rounded to 0.01 mm (image references %s)',
  (referenced) => {
    const type = Enums.ContourType.CLOSEDPLANAR_XOR;
    const tilt = Math.tan((0.1 * Math.PI) / 180);
    const ring = (size, offset, image) => ({
      type,
      points: box(-size, size).map(([x, y]) => [
        x,
        y,
        Math.round((x * tilt + offset) * 100) / 100,
      ]),
      referencedImageId: referenced ? image : undefined,
    });
    // The smaller ring's rounded normal is less accurate. It arrives first.
    const input = create('rt', [
      ring(10, 0, ids[0]),
      ring(50, 0, ids[0]),
      ring(15, referenced ? 0 : 0.1, ids[1]),
    ]);
    if (!referenced) input.representation.data.referencedImageIds = [];
    expect(segmentation.addSegmentations([input])).toBe(true);
    const all = annotation.state.getAllAnnotations();
    expect(all).toHaveLength(2);
    const region = all.find((a) => a.data.contour.holes?.length);
    expect(region?.data.contour.holes).toHaveLength(1);
    expect(Math.abs(region.metadata.viewPlaneNormal[0])).toBeCloseTo(tilt, 3);
    if (referenced) expect(region.metadata.referencedImageId).toBe(ids[0]);
    expect(region.data.contour.holes[0].polyline).toHaveLength(4);
  }
);

it.each(Array.from({ length: 20 }, (_, i) => i))(
  'retains the hole of an oblique XOR pair rounded to 0.01 mm (offset %i)',
  (trial) => {
    const a = (20 * Math.PI) / 180;
    const b = (15 * Math.PI) / 180;
    const u = [Math.cos(a), 0, Math.sin(a)];
    const v = [
      -Math.sin(a) * Math.sin(b),
      Math.cos(b),
      Math.cos(a) * Math.sin(b),
    ];
    const origin = [0.137, 0.291, 0.413].map((step) => step * trial);
    const ring = (radius, count) => ({
      type: Enums.ContourType.CLOSEDPLANAR_XOR,
      points: Array.from({ length: count }, (_, i) => {
        const angle = (2 * Math.PI * i) / count + trial * 0.17;
        const x = radius * Math.cos(angle);
        const y = radius * Math.sin(angle);
        return origin.map(
          (offset, k) => Math.round(100 * (offset + x * u[k] + y * v[k])) / 100
        );
      }),
    });
    const input = create('rt', [ring(50, 32), ring(10, 20)]);
    input.representation.data.referencedImageIds = [];
    expect(segmentation.addSegmentations([input])).toBe(true);
    const records = annotation.state.getAllAnnotations();
    expect(records).toHaveLength(1);
    expect(records[0].data.contour.holes).toHaveLength(1);
    expect(records[0].data.contour.holes[0].polyline).toHaveLength(20);
  }
);

it('keeps two distinct XOR planes separate even at a 0.015 mm spacing', () => {
  const type = Enums.ContourType.CLOSEDPLANAR_XOR;
  const input = create('rt', [
    { type, points: box(0, 100) },
    { type, points: box(15, 85).map(([x, y]) => [x, y, 0.015]) },
  ]);
  input.representation.data.referencedImageIds = [];
  expect(segmentation.addSegmentations([input])).toBe(true);
  expect(annotation.state.getAllAnnotations()).toHaveLength(2);
});

function covers(records, x, y, z) {
  const inside = (points) =>
    points.reduce((v, [a, b], i) => {
      const [c, d] = points[(i + 1) % points.length];
      return b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a ? !v : v;
    }, false);
  return records.some(
    ({ data: { contour } }) =>
      Math.abs(contour.polyline[0][2] - z) < 0.001 &&
      inside(contour.polyline) &&
      !contour.holes?.some((h) => inside(h.polyline))
  );
}
it('round trips a union of solid outlines when a different plane requires XOR', () => {
  const shapes = [
    box(0, 6),
    box(4, 10).reverse(),
    box(3, 7),
    box(0, 10, 1),
  ].map((points) => ({ points, referencedImageId: ids[points[0][2]] }));
  const { rings, records } = roundTripRoi(shapes, (items) => {
    const owner = items.find(
      (item) => item.metadata.referencedImageId === ids[1]
    );
    expect(
      annotation.get(owner.annotationUID).contour.addHole(box(2, 8, 1))
    ).toBeTruthy();
  });
  expect(
    rings.every((r) => r.type === Enums.ContourType.CLOSEDPLANAR_XOR)
  ).toBe(true);
  for (const x of [1, 3.5, 5, 6.5, 9])
    expect(covers(records, x, x, 0)).toBe(true);
  expect(covers(records, 5, 5, 1)).toBe(false);
  expect(covers(records, 1, 1, 1)).toBe(true);
  expect(
    annotation.state
      .getAllAnnotations()
      .filter((item) => item.data.segmentation.segmentationId === 'rt')
  ).toHaveLength(4);
});
it('uses the union of independently edited regions including partially covered holes', () => {
  const shapes = [box(0, 10), box(4, 9)].map((points) => ({
    points,
    referencedImageId: ids[0],
  }));
  const { records } = roundTripRoi(shapes, (items) => {
    expect(
      annotation.get(items[0].annotationUID).contour.addHole(box(2, 8))
    ).toBeTruthy();
  });
  expect(covers(records, 1, 1, 0)).toBe(true);
  expect(covers(records, 3, 3, 0)).toBe(false);
  expect(covers(records, 5, 5, 0)).toBe(true);
  expect(covers(records, 8.5, 8.5, 0)).toBe(true);
});

it('corrects a conflicting reference only when one image contains the whole ring', () => {
  const type = Enums.ContourType.CLOSEDPLANAR_XOR;
  const { rings, records } = roundTripRoi([
    { type, points: box(0, 10), referencedImageId: ids[0] },
    { type, points: box(3, 7), referencedImageId: ids[1] },
  ]);
  expect(rings.map((r) => r.referencedImageId)).toEqual([ids[0], ids[0]]);
  expect(records).toHaveLength(1);
  const { polyline, holes } = records[0].data.contour;
  const area = (ring) =>
    Math.abs(
      ring.reduce((sum, [x, y], i) => {
        const [u, v] = ring[(i + 1) % ring.length];
        return sum + x * v - y * u;
      }, 0) / 2
    );
  expect(holes).toHaveLength(1);
  expect(area(polyline) - area(holes[0].polyline)).toBe(84);
});

it.each([false, true])(
  'resolves only unambiguous phases and preserves holes (reversed %s)',
  (reverse) => {
    const type = Enums.ContourType.CLOSEDPLANAR_XOR;
    const phases = Array.from({ length: 20 }, (_, i) => i + 1).flatMap((g) => [
      'dyn:' + g + ':0',
      'dyn:' + g + ':1',
    ]);
    if (reverse) phases.reverse();
    const provider4d = (key, id) => {
      if (!phases.includes(id)) return;
      if (key === 'imagePlaneModule')
        return provider(key, ids[Number(id.at(-1))]);
      if (key === 'instance')
        return { TemporalPositionIdentifier: Number(id.split(':')[1]) };
    };
    metaData.addProvider(provider4d, 200000);
    try {
      for (const [supplied, ref, expected] of [
        [undefined, undefined, undefined],
        [10, undefined, 10],
        [undefined, 'dyn:20:0', 20],
        [undefined, 'dyn:10:1', 10],
      ]) {
        const input = create('rt', [
          { type, points: box(0, 10), referencedImageId: ref },
          { type, points: box(2, 8) },
        ]);
        input.representation.data.referencedImageIds = phases;
        if (supplied) input.source = { dimensionGroupNumber: supplied };
        expect(segmentation.addSegmentations([input])).toBe(true);
        const regions = annotation.state.getAllAnnotations();
        expect(regions).toHaveLength(1);
        expect(regions[0].data.contour.holes).toHaveLength(1);
        expect(regions[0].metadata.dimensionGroupNumber).toBe(expected);
        expect(regions[0].metadata.referencedImageId).toBe(
          expected ? 'dyn:' + expected + ':0' : undefined
        );
        unload({ segmentationId: 'rt' });
        cache.removeGeometryLoadObject('rt');
      }
    } finally {
      metaData.removeProvider(provider4d);
    }
  }
);

it('keeps a conflicting reference when two same-phase planes could replace it', () => {
  const duplicate = 'testRT:another-at-zero';
  const alsoAtZero = (type, id) => {
    if (id === duplicate && type === 'imagePlaneModule')
      return provider(type, ids[0]);
  };
  metaData.addProvider(alsoAtZero, 200000);
  try {
    const input = create('unresolved', [
      {
        type: Enums.ContourType.CLOSEDPLANAR_XOR,
        points: lines(0),
        referencedImageId: ids[1],
      },
    ]);
    input.representation.data.referencedImageIds = [ids[0], duplicate, ids[1]];
    expect(segmentation.addSegmentations([input])).toBe(true);
    const [record] = annotation.state.getAllAnnotations();
    expect(record.metadata.referencedImageId).toBe(ids[1]);
    expect(record.metadata.dimensionGroupNumber).toBeUndefined();
    expect(record.data.contour.polyline).toEqual(lines(0));
  } finally {
    metaData.removeProvider(alsoAtZero);
  }
});

it('reports corrected and unresolved image references once per import without changing ring geometry', () => {
  const log = utilities.logger.toolsLog.getLogger('importContourSets');
  const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
  const near = (z) => ({ points: lines(z), referencedImageId: ids[0] });
  try {
    // A tenth-of-a-millimetre rounding step can be outside the 0.01 mm
    // plane tolerance. Preserve that explicit reference if no plane fits.
    const items = [
      near(0.004),
      near(1),
      near(2),
      ...Array.from({ length: 27 }, () => near(0.1)),
      near(0),
      near(0.15),
      near(2),
    ];
    expect(segmentation.addSegmentations([create('rt', items)])).toBe(true);
    const imported = annotation.state.getAllAnnotations();
    expect(imported.map((item) => item.metadata.referencedImageId)).toEqual([
      ids[0],
      ids[1],
      ids[2],
      ...Array(27).fill(ids[0]),
      ids[0],
      ids[0],
      ids[2],
    ]);
    expect(imported[3].data.contour.polyline).toEqual(lines(0.1));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(
      /Corrected 3 .*contour 2 through 3, contour 33.*Kept 28 unresolved .*contour 4 through 30, contour 32/
    );
    expect(warn.mock.calls[0][0]).not.toContain(ids[0]);
  } finally {
    warn.mockRestore();
  }
});
