import fs from 'node:fs';
import path from 'node:path';
import {
  cache,
  Enums,
  geometryLoader,
  metaData,
  volumeLoader,
} from '@cornerstonejs/core';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import {
  annotation,
  PlanarFreehandContourSegmentationTool as Freehand,
  segmentation,
  unload,
} from '../src';
import { enclosesRegion } from '../src/stateManagement/segmentation/contourRegions';
import { regionContours } from '../src/utilities/contourSegmentation/regionContours';
import { triggerSegmentationDataModified } from '../src/stateManagement/segmentation/events/triggerSegmentationDataModified';

// A line has no fill, as its mask has no voxels. The open pieces in which 5.x
// wrote a segment at the border of an image keep the fill that they had. The
// file is a real one of the published 5.29.8, see the README next to it.
const { CLOSED_PLANAR, OPEN_NONPLANAR, OPEN_PLANAR, POINT } = Enums.ContourType;
const fixture = path.join(
  __dirname,
  '../../polymorphic-segmentation/test/fixtures/rtstruct-5.29.8.dcm'
);
const asArray = (value) => (Array.isArray(value) ? value : [value]);
const [rows, columns] = [12, 16];
const spacing = [0.6, 1.1];
const origin = (k) => [-41.3, 12.7, 905.625 + 2 * k];
const ids = ['border:0', 'border:1', 'border:2'];
const provider = (type, id) => {
  const k = ids.indexOf(id);
  if (k >= 0 && type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: '1.2.3',
      imagePositionPatient: origin(k),
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      columnPixelSpacing: spacing[0],
      rowPixelSpacing: spacing[1],
      rows,
      columns,
    };
};
const at = (x, y, k = 0) =>
  [x * spacing[0], y * spacing[1], 0].map((v, i) =>
    Number((origin(k)[i] + v).toFixed(2))
  );

function readFixture() {
  const bytes = fs.readFileSync(fixture);
  const { dict } = DicomMessage.readFile(new Uint8Array(bytes).buffer);
  const report = DicomMetaDictionary.naturalizeDataset(dict);
  return asArray(report.ROIContourSequence).map((roi) => ({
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
  return annotation.state.getAllAnnotations();
}

/** The fill that the tool draws a contour with. */
function fillOf(item, viewport, state = {}) {
  const tool = Object.assign(new Freehand(), state);
  return tool.getAnnotationStyle({
    annotation: item,
    styleSpecifier: { viewport, toolName: tool.getToolName() },
  }).fillOpacity;
}

const line = [at(3, 2), at(3, 9), at(9, 9), at(9, 2)];
const open = (points = line, type = OPEN_PLANAR) => ({
  type,
  points,
  referencedImageId: ids[0],
});

beforeEach(() => metaData.addProvider(provider, 1e6));
afterEach(() => {
  unload({ segmentationId: 'rt' });
  for (let i = 1; i < 10; i++)
    if (cache.getGeometry('roi' + i)) cache.removeGeometryLoadObject('roi' + i);
  if (cache.getVolume('grid')) cache.removeVolumeLoadObject('grid');
  metaData.removeProvider(provider);
});

it('fills a closed contour, and no line or marker', () => {
  const [closed, ...lines] = load([
    {
      segmentIndex: 1,
      contours: [
        open(line, CLOSED_PLANAR),
        open(),
        open([at(5, 5)], POINT),
        open([at(1, 1, 0), at(5, 4, 1), at(9, 9, 2)], OPEN_NONPLANAR),
      ],
    },
  ]);
  expect(fillOf(closed)).toBeGreaterThan(0);
  expect(lines.map((item) => fillOf(item))).toEqual([0, 0, 0]);
  // The border has the same look as before.
  const style = (item) => ({
    ...new Freehand().getAnnotationStyle({
      annotation: item,
      styleSpecifier: {},
    }),
    fillOpacity: 0,
  });
  expect(style(lines[0])).toEqual(style(closed));
});

it('fills a contour while it is drawn, and not once it ends open', () => {
  const [item] = load([{ segmentIndex: 1, contours: [open()] }]);
  const drawing = { isDrawing: true, commonData: { annotation: item } };
  expect(fillOf(item, undefined, drawing)).toBeGreaterThan(0);
  expect(
    fillOf(item, undefined, {
      ...drawing,
      commonData: undefined,
      editData: { annotation: item },
    })
  ).toBeGreaterThan(0);
  // Another contour is drawn, or this open one is edited.
  expect(
    fillOf(item, undefined, { ...drawing, commonData: { annotation: {} } })
  ).toBe(0);
  expect(fillOf(item, undefined, { ...drawing, isDrawing: false })).toBe(0);
});

it('fills every border piece of a 5.29.8 file, and a line in its segment not', () => {
  const rois = readFixture();
  const pieces = rois.flatMap((r) => r.contours);
  expect(pieces.filter((c) => c.type === OPEN_PLANAR).length).toBeGreaterThan(
    5
  );
  rois[0].contours.push(open([at(9, 5), at(9, 8), at(14, 8), at(14, 5)]));
  const items = load(rois);
  const unfilled = items.filter((item) => fillOf(item) === 0);
  expect(items).toHaveLength(pieces.length + 1);
  expect(unfilled.map((item) => item.data.contour.polyline[0])).toEqual([
    at(9, 5),
  ]);
});

it('knows the pieces of a file that names no image by the voxels on display', () => {
  const rois = readFixture();
  for (const contour of rois.flatMap((r) => r.contours))
    delete contour.referencedImageId;
  const items = load(rois, []);
  const pieces = items.filter((item) => !item.data.contour.closed);
  const filled = (viewport) =>
    pieces.filter((item) => fillOf(item, viewport)).length;
  expect(pieces.length).toBeGreaterThan(5);
  // Nothing tells where the voxels are.
  expect(filled()).toBe(0);
  expect(filled({ getCurrentImageId: () => ids[1] })).toBe(pieces.length);
  volumeLoader.createLocalVolume('grid', {
    scalarData: new Uint8Array(columns * rows * 3),
    dimensions: [columns, rows, 3],
    spacing: [...spacing, 2],
    origin: origin(0),
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {},
  });
  expect(filled({ getVolumeId: () => 'grid' })).toBe(pieces.length);
});

it('follows the contours of the segment', () => {
  const rois = readFixture();
  const [{ segmentIndex, contours }] = rois;
  const items = load([{ segmentIndex, contours }]);
  const [piece] = items;
  expect(enclosesRegion(piece)).toBe(true);
  const read = jest.spyOn(metaData, 'get');
  for (const item of items) expect(enclosesRegion(item)).toBe(true);
  // A draw of thousands of contours asks the metadata nothing.
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();

  piece.data.contour.polyline[1] = [0, 0, 0];
  triggerSegmentationDataModified('rt');
  expect(enclosesRegion(piece)).toBe(false);
  piece.data.contour.closed = true;
  expect(enclosesRegion(piece)).toBe(true);
  // One piece alone does not lead from border to border.
  const [other] = items.filter((item) => !item.data.contour.closed);
  expect(enclosesRegion(other)).toBe(false);
});

it('joins no pieces of different phases', () => {
  const steps = Array.from({ length: 7 }, (_, y) => at(3, y));
  const back = Array.from({ length: 7 }, (_, y) => at(9, 6 - y));
  const across = Array.from({ length: 7 }, (_, x) => at(3 + x, 6));
  const pieces = (...phases) =>
    [steps, across, back].map((polyline, i) => ({
      polyline,
      isClosed: false,
      referencedImageId: ids[0],
      dimensionGroupNumber: phases[i],
    }));
  expect(regionContours(pieces())).toHaveLength(3);
  expect(regionContours(pieces(1, 1, 1))).toHaveLength(3);
  expect(regionContours(pieces(1, undefined, 1))).toHaveLength(3);
  expect(regionContours(pieces(1, 2, 1))).toHaveLength(0);
  const both = [...pieces(1, 1, 1), ...pieces(2, 2, 3)];
  expect(regionContours(both)).toEqual(both.slice(0, 3));
});
