import fs from 'node:fs';
import path from 'node:path';
import * as comlink from 'comlink';
import * as core from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import '../src/workers/polySegConverters';
import { convertContourToLabelmap } from '../src/Labelmap/convertContourToLabelmap';
import { convertContourToSurface } from '../src/Surface/convertContourToSurface';

jest.mock('comlink', () => ({
  expose: jest.fn(),
  transfer: (value) => value,
}));

// An open contour encloses nothing. Cornerstone 5.x also wrote a mask that
// touches the first or last row of the image as open pieces. Those keep the
// voxels that they had. The fixture is a file of the published 5.29.8, see
// fixtures/README.md.
const worker = Object.assign({}, ...comlink.expose.mock.calls.map(([o]) => o));
const { cache, Enums, geometryLoader, metaData } = core;
const { segmentation } = tools;
const { CLOSED_PLANAR, OPEN_PLANAR } = Enums.ContourType;
const asArray = (value) => (Array.isArray(value) ? value : [value]);

const fixtureSpacing = [0.6, 1.1];
const axial = {
  rows: 12,
  columns: 16,
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  first: [-41.3, 12.7, 905.625],
};
let series = axial;
let spacing;
/** The world position of the first voxel of a slice. */
const origin = (k) =>
  series.first.map((v, i) => v + 2 * k * series.direction[6 + i]);
const ids = ['border:0', 'border:1', 'border:2'];
const provider = (type, id) => {
  const k = ids.indexOf(id);
  if (k >= 0 && type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: '1.2.3',
      imagePositionPatient: origin(k),
      rowCosines: series.direction.slice(0, 3),
      columnCosines: series.direction.slice(3, 6),
      columnPixelSpacing: spacing[0],
      rowPixelSpacing: spacing[1],
      rows: series.rows,
      columns: series.columns,
    };
};
/** The world position of a voxel, as 5.x wrote it, or of any other point. */
const at = (x, y, k = 0, digits = 2) =>
  origin(k).map((v, i) =>
    Number(
      (
        v +
        x * spacing[0] * series.direction[i] +
        y * spacing[1] * series.direction[3 + i]
      ).toFixed(digits)
    )
  );

function readFixture(name = 'rtstruct-5.29.8.dcm') {
  const bytes = fs.readFileSync(path.join(__dirname, 'fixtures', name));
  const { dict } = DicomMessage.readFile(new Uint8Array(bytes).buffer);
  const report = DicomMetaDictionary.naturalizeDataset(dict);
  const rois = asArray(report.ROIContourSequence).map((roi) => ({
    segmentIndex: Number(roi.ReferencedROINumber),
    contours: asArray(roi.ContourSequence).map((contour) => {
      const data = Array.from(contour.ContourData, Number);
      const [image] = asArray(contour.ContourImageSequence);
      return {
        type: contour.ContourGeometricType,
        referencedImageId:
          ids[Number(image.ReferencedSOPInstanceUID.split('.').at(-1))],
        points: Array.from({ length: data.length / 3 }, (_, i) =>
          data.slice(3 * i, 3 * i + 3)
        ),
      };
    }),
  }));
  return { report, rois };
}

function load(rois, referencedImageIds = ids) {
  for (const { segmentIndex, contours } of rois)
    geometryLoader.createAndCacheGeometry('roi' + segmentIndex, {
      type: Enums.GeometryType.CONTOUR,
      geometryData: {
        id: 'roi' + segmentIndex,
        frameOfReferenceUID: '1.2.3',
        segmentIndex,
        color: [255, 0, 0],
        data: contours,
      },
    });
  segmentation.addSegmentations([
    {
      segmentationId: 'rt',
      segments: Object.fromEntries(rois.map((r) => [r.segmentIndex, {}])),
      representation: {
        type: 'Contour',
        data: {
          geometryIds: rois.map((r) => 'roi' + r.segmentIndex),
          referencedImageIds,
        },
      },
    },
  ]);
  return segmentation.state.getSegmentation('rt').representationData.Contour;
}

function unload() {
  tools.unload({ segmentationId: 'rt' });
  for (let i = 1; i < 10; i++)
    if (cache.getGeometry('roi' + i)) cache.removeGeometryLoadObject('roi' + i);
}

const draw = (pixels) =>
  Array.from({ length: series.rows }, (_, y) =>
    Array.from(pixels.slice(y * series.columns, (y + 1) * series.columns))
      .map((v) => v || '.')
      .join('')
  );

const count = (slices) => slices.flat().join('').replaceAll('.', '').length;

/** Fill the images of the series, or one volume of all slices. */
async function fill(data, target = 'images') {
  const indices = [...data.annotationUIDsMap.keys()];
  const { rows, columns, direction } = series;
  if (target === 'volume') {
    const pixels = await convertContourToLabelmap(data, indices, {
      dimensions: [columns, rows, ids.length],
      origin: origin(0),
      direction,
      spacing: [...spacing, 2],
    });
    const size = rows * columns;
    return ids.map((_, k) => draw(pixels.slice(k * size, (k + 1) * size)));
  }
  const images = await convertContourToLabelmap(data, indices, {
    segmentationsInfo: new Map(
      ids.map((id, k) => [
        id,
        {
          dimensions: [columns, rows, 1],
          origin: origin(k),
          direction,
          spacing: [...spacing, 1],
        },
      ])
    ),
  });
  return ids.map((id) =>
    draw(images.get(id).scalarData ?? new Uint8Array(rows * columns))
  );
}

let sent;
beforeEach(() => {
  series = axial;
  spacing = fixtureSpacing;
  metaData.addProvider(provider, 1e6);
  sent = [];
  jest
    .spyOn(core.getWebWorkerManager(), 'executeTask')
    .mockImplementation(async (_, method, args) => {
      sent.push(args);
      return method === 'convertContourToSurface'
        ? { points: new Float32Array(9), polys: new Uint32Array(4) }
        : worker[method](args);
    });
});
afterEach(() => {
  jest.restoreAllMocks();
  unload();
  metaData.removeProvider(provider);
});

describe('the border segments of a 5.29.8 file', () => {
  // The voxels that the file has always shown. 5.x loses part of a segment
  // when it writes it, so they are fewer than the mask had.
  const { shown } = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures/rtstruct-5.29.8.json'))
  );

  it('come from the released writer, in open pieces', () => {
    const { report, rois } = readFixture();
    expect(asArray(report.SoftwareVersions)).toEqual(['5.29.8']);
    expect(
      rois.map(({ contours }) => new Set(contours.map((c) => c.type)))
    ).toEqual(
      [
        OPEN_PLANAR,
        OPEN_PLANAR,
        OPEN_PLANAR,
        CLOSED_PLANAR,
        CLOSED_PLANAR,
        OPEN_PLANAR,
      ].map((type) => new Set([type]))
    );
  });

  it.each([
    ['images', 'the file'],
    ['volume', 'the file'],
    ['volume', 'nobody'],
  ])('keep every voxel on %s, with the images named by %s', async (...args) => {
    const [target, source] = args;
    const { rois } = readFixture();
    if (source === 'nobody')
      for (const contour of rois.flatMap((r) => r.contours))
        delete contour.referencedImageId;
    const contours = load(rois, source === 'nobody' ? [] : ids);
    expect(await fill(contours, target)).toEqual(shown);
    // 5.x imported every contour as closed.
    unload();
    for (const contour of rois.flatMap((r) => r.contours))
      contour.type = CLOSED_PLANAR;
    const closed = load(rois, source === 'nobody' ? [] : ids);
    expect(await fill(closed, target)).toEqual(shown);
  });

  it('keep their type, and give the surface the same rings', async () => {
    const { rois } = readFixture();
    const contours = load(rois);
    const [{ contours: pieces }] = rois;
    const uids = [...contours.annotationUIDsMap.get(1)];
    expect(
      uids.map((uid) => {
        const { contour } = tools.annotation.state.getAnnotation(uid).data;
        return [contour.closed, contour.geometricType, contour.polyline];
      })
    ).toEqual(pieces.map((p) => [false, OPEN_PLANAR, p.points]));
    await convertContourToSurface(contours, 1);
    expect([...sent[0].numPointsArray]).toEqual(
      pieces.map((p) => p.points.length).filter((n) => n > 2)
    );
  });

  it('do not make a line in the same segment a region', async () => {
    const { rois } = readFixture();
    const line = [at(9, 5), at(9, 8), at(14, 8), at(14, 5)];
    rois[0].contours.push({
      type: OPEN_PLANAR,
      points: line,
      referencedImageId: ids[0],
    });
    const contours = load(rois);
    expect(await fill(contours)).toEqual(shown);
    await convertContourToSurface(contours, 1);
    expect([...sent.at(-1).numPointsArray]).not.toContain(line.length);
  });
});

describe('the border segments of 5.29.8 on a tilted or turned series', () => {
  /** An axial series, turned about the patient axes one after the other. */
  const turned = (...degrees) => {
    const direction = [...axial.direction];
    degrees.forEach((angle, axis) => {
      const [c, s] = [Math.cos, Math.sin].map((f) =>
        f((angle * Math.PI) / 180)
      );
      for (const n of [0, 3, 6]) {
        const [u, v] = [n + ((axis + 1) % 3), n + ((axis + 2) % 3)];
        const [a, b] = [direction[u], direction[v]];
        [direction[u], direction[v]] = [c * a - s * b, s * a + c * b];
      }
    });
    return direction;
  };
  const targets = ['images', 'volume'];

  it('fill the slices of the file from a tilted series', async () => {
    const { report, rois } = readFixture('rtstruct-5.29.8-tilted.dcm');
    expect(asArray(report.SoftwareVersions)).toEqual(['5.29.8']);
    series = {
      ...axial,
      rows: 14,
      columns: 14,
      direction: turned(0, -3),
    };
    // 5.x broke the outline of a disc at the last row. So a diagonal cuts it, as
    // for the same mask on a straight series.
    const blank = '.'.repeat(14);
    const disc = [
      ...Array(8).fill(blank),
      '.....1111.....',
      '......1111....',
      '.......1111...',
      '........111...',
      '.........11...',
      blank,
    ];
    const contours = load(rois);
    for (const target of targets)
      expect(await fill(contours, target)).toEqual([
        Array(14).fill(blank),
        disc,
        disc,
      ]);
  });

  it.each([
    ['tilted by 3 degrees', turned(0, -3)],
    ['tilted by 25 degrees', turned(25)],
    ['turned within the slice', turned(0, 0, 18)],
    ['turned about every axis', turned(17, -23, 31)],
  ])('are the same as on a straight one: %s', async (_, direction) => {
    // As voxel indices, which the rounded coordinates of the file stand for.
    const { rois } = readFixture();
    const outlines = rois.map(({ segmentIndex, contours }) => ({
      segmentIndex,
      contours: contours.map(({ type, points }) => ({
        type,
        points: points.map((p) =>
          [...spacing, 2].map((size, i) =>
            Math.round((p[i] - axial.first[i]) / size)
          )
        ),
      })),
    }));
    const place = () =>
      load(
        outlines.map(({ segmentIndex, contours }) => ({
          segmentIndex,
          contours: contours.map(({ type, points }) => ({
            type,
            points: points.map((p) => at(...p)),
            referencedImageId: ids[points[0][2]],
          })),
        }))
      );
    // Whole numbers have no rounding that could decide about a voxel.
    [series, spacing] = [{ ...axial, first: [0, 0, 0] }, [1, 1]];
    const expected = await fill(place());
    expect(count(expected)).toBe(39);
    unload();
    [series, spacing] = [{ ...axial, direction }, fixtureSpacing];
    const contours = place();
    for (const target of targets)
      expect(await fill(contours, target)).toEqual(expected);
  });
});

describe('an open contour', () => {
  /** Voxel centres, one step at a time, through the given corners. */
  const steps = (...corners) => {
    const path = [corners[0]];
    for (const [x, y] of corners.slice(1))
      while (path.at(-1)[0] !== x || path.at(-1)[1] !== y) {
        const [u, v] = path.at(-1);
        path.push([u + Math.sign(x - u), v + Math.sign(y - v)]);
      }
    return path;
  };
  const traced = steps([3, 0], [3, 6], [9, 6], [9, 0]);
  const shapes = {
    'a U around voxels': [
      [
        [1.5, 1.5],
        [1.5, 9.5],
        [9.5, 9.5],
        [9.5, 1.5],
      ],
    ],
    'a curve from border to border': [
      Array.from({ length: 13 }, (_, i) => [
        2 + i,
        9 * Math.sin((Math.PI * i) / 12),
      ]),
    ],
    'voxel centres inside the image': [steps([3, 1], [3, 6], [9, 6], [9, 1])],
    'voxel centres that leave the border': [
      steps([3, 0], [3, 6], [9, 6], [9, 1]),
    ],
    'voxel centres that end at the side': [steps([3, 0], [3, 6], [15, 6])],
    'a line close to the voxel centres': [traced.map(([x, y]) => [x + 0.1, y])],
    'the corners alone': [
      [
        [3, 0],
        [3, 6],
        [9, 6],
        [9, 0],
      ],
    ],
    'pieces with a gap': [traced.slice(0, 8), traced.slice(8)],
    'pieces that both begin at the joint': [
      traced.slice(0, 8).reverse(),
      traced.slice(7),
    ],
  };

  it.each(Object.entries(shapes))('has no inside: %s', async (_, lines) => {
    const contours = lines.map((points) => ({
      points: points.map(([x, y]) => at(x, y)),
      referencedImageId: ids[0],
    }));
    const as = (type) => [
      { segmentIndex: 1, contours: contours.map((c) => ({ ...c, type })) },
    ];
    for (const target of ['images', 'volume']) {
      expect(count(await fill(load(as(CLOSED_PLANAR)), target))).not.toBe(0);
      unload();
      expect(count(await fill(load(as(OPEN_PLANAR)), target))).toBe(0);
      unload();
    }
    expect(await convertContourToSurface(load(as(OPEN_PLANAR)), 1)).toBe(
      undefined
    );
  });

  // Nothing tells such a line from a border segment of 5.x.
  it.each([
    ['one piece', fixtureSpacing, [traced]],
    ['rounded coordinates', [0.4883, 0.7813], [traced]],
    [
      'joined pieces in any order',
      fixtureSpacing,
      [traced.slice(7), traced.slice(0, 8)],
    ],
  ])('counts as a region if 5.x can have written it: %s', async (...args) => {
    const lines = args[2];
    spacing = args[1];
    const contours = lines.map((points) => ({
      type: OPEN_PLANAR,
      points: points.map(([x, y]) => at(x, y)),
      referencedImageId: ids[0],
    }));
    const filled = await fill(load([{ segmentIndex: 1, contours }]));
    expect(count(filled)).not.toBe(0);
  });

  it('can leave its plane without stopping the conversion', async () => {
    const contours = load([
      {
        segmentIndex: 1,
        contours: [
          {
            type: Enums.ContourType.OPEN_NONPLANAR,
            points: [at(1, 1, 0), at(5, 4, 1), at(9, 9, 2), at(12, 9, 2)],
          },
          { type: Enums.ContourType.POINT, points: [at(5, 5, 1)] },
          {
            type: CLOSED_PLANAR,
            points: [
              [1.5, 1.5],
              [1.5, 3.5],
              [3.5, 3.5],
              [3.5, 1.5],
            ].map(([x, y]) => at(x, y, 1)),
            referencedImageId: ids[1],
          },
        ],
      },
    ]);
    const filled = await fill(contours, 'volume');
    expect(count(filled)).toBe(4);
  });
});
