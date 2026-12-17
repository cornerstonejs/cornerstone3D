import { expect, test } from 'vitest';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict, DicomMessage } from '@dcmjs-org/legacy';
import {
  displaySetRegistry,
  Enums,
  imageLoader,
  metaData,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  context,
  LengthTool,
  PlanarFreehandROITool,
  RectangleROITool,
  EllipticalROITool,
  utilities,
} from '@cornerstonejs/tools';
import MeasurementReport from '../../packages/adapters/src/adapters/Cornerstone3D/MeasurementReport';
import '../../packages/adapters/src/adapters/Cornerstone3D/PlanarFreehandROI';
import '../../packages/adapters/src/adapters/Cornerstone3D/RectangleROI';
import '../../packages/adapters/src/adapters/Cornerstone3D/EllipticalROI';
import '../../packages/adapters/src/adapters/Cornerstone3D/Length';
import { setupTools, registerFakeImageStack, renderAndWait } from './harness';

const sop = '1.2.3.4';
const sopClass = '1.2.840.10008.5.1.4.1.1.2';
const frame = '1.2.3.4.5';
const stack = { frameOfReferenceUID: frame, sliceCount: 5, barWidth: 0 };

function importSR(imageId: string, toolName: string, points: Types.Point3[]) {
  const freehand = toolName === PlanarFreehandROITool.toolName;
  const source = {
    metadata: {
      toolName,
      referencedImageId: imageId,
      FrameOfReferenceUID: frame,
      viewPlaneNormal: [0, 0, 1],
    },
    data: {
      handles: { points: freehand ? [] : points },
      ...(freehand ? { contour: { polyline: points, closed: true } } : {}),
      // Stale numbers from the file must give way to the current pixels.
      cachedStats: {
        ['imageId:' + imageId]: {
          area: 100,
          areaUnit: 'mm²',
          unit: 'mm',
          length: 10,
          mean: 999,
          max: 999,
          stdDev: 0,
        },
      },
    },
  };
  const { dataset } = MeasurementReport.generateReport(
    { [imageId]: { [toolName]: { data: [source] } } },
    metaData,
    {}
  );
  const dict = new DicomDict(
    DicomMetaDictionary.denaturalizeDataset({
      FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
      MediaStorageSOPClassUID: dataset.SOPClassUID,
      MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
      TransferSyntaxUID: '1.2.840.10008.1.2.1',
      ImplementationClassUID: DicomMetaDictionary.uid(),
    })
  );
  const { _meta, _vrMap, ...body } = dataset;
  dict.dict = DicomMetaDictionary.denaturalizeDataset(body);
  const file = DicomMetaDictionary.naturalizeDataset(
    DicomMessage.readFile(dict.write()).dict
  );
  const imported = MeasurementReport.generateToolState(
    file,
    { [sop + ':1']: imageId },
    metaData,
    {}
  );
  const item = imported[toolName][0].annotation;
  expect(item.metadata.viewPlaneNormal).toEqual([0, 0, 1]);
  expect(item.invalidated).toBe(true);
  return item;
}

async function prepare() {
  const tools = [
    LengthTool,
    PlanarFreehandROITool,
    RectangleROITool,
    EllipticalROITool,
  ];
  const ctx = await setupTools({
    tools,
    viewport: { stack, skipDisplaySets: true },
  });
  const imageId = ctx.imageIds[2];
  const provider = (type: string, id: string) => {
    if (id !== imageId) return;
    if (type === 'sopCommonModule')
      return { sopInstanceUID: sop, sopClassUID: sopClass };
    if (type === 'instance')
      return {
        SOPClassUID: sopClass,
        SOPInstanceUID: sop,
        SeriesInstanceUID: '1.2.3',
        StudyInstanceUID: '1.2',
        FrameOfReferenceUID: frame,
        Modality: 'CT',
        Rows: 64,
        Columns: 64,
        PatientID: 'test',
        StudyDate: '20260101',
        StudyTime: '000000',
        AccessionNumber: '1',
        StudyID: '1',
        SeriesNumber: 2,
        InstanceNumber: 3,
      };
  };
  metaData.addProvider(provider, 20000);
  for (const tool of tools) ctx.toolGroup.setToolEnabled(tool.toolName);
  const cleanup = () => {
    metaData.removeProvider(provider);
    ctx.cleanup();
  };
  return { ...ctx, imageId, cleanup };
}

test('2D SR restores a CT length on the matching PET plane only when scope allows it', async () => {
  const ctx = await prepare();
  const { imageId, viewport: v, element } = ctx;
  const pet = registerFakeImageStack({ ...stack, name: 'pt' });
  try {
    displaySetRegistry.add('ct', { imageIds: ctx.imageIds });
    displaySetRegistry.add('pt', { imageIds: pet.imageIds });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: { initialImageIdIndex: 2 },
    });
    const item = importSR(imageId, LengthTool.toolName, [
      [10, 10, 2],
      [20, 10, 2],
    ]);
    const uid = annotation.state.addAnnotation(item, element);
    const pane = context.forViewport(v);
    const target = { annotationUID: uid };
    expect(pane.inspect(target)?.wouldDraw).toBe(true);
    for (const orientation of [
      Enums.OrientationAxis.ACQUISITION,
      Enums.OrientationAxis.AXIAL,
    ]) {
      await v.setDisplaySets({
        displaySetId: 'pt',
        options: { orientation, initialImageIdIndex: 2 },
      });
      pane.configure({
        scope: { annotation: { displaySet: 'same', dimensionGroup: 'same' } },
      });
      expect(pane.inspect(target)?.reason).toBe('scope');
      pane.configure({ scope: { annotation: { dimensionGroup: 'same' } } });
      await renderAndWait(element, v);
      expect(pane.inspect(target)?.wouldDraw).toBe(true);
      expect(
        utilities.planar.filterAnnotationsForDisplay(v, [item])
      ).toHaveLength(1);
      await v.setImageIdIndex(4);
      await renderAndWait(element, v);
      expect(pane.inspect(target)?.wouldDraw).toBe(false);
      expect(
        utilities.planar.filterAnnotationsForDisplay(v, [item])
      ).toHaveLength(0);
    }
  } finally {
    pet.unregister();
    ctx.cleanup();
  }
}, 16000);

test('2D SR triggers area tool statistics from pixels without manually invalidating the annotation', async () => {
  const ctx = await prepare();
  const { imageId, viewport: v, element } = ctx;
  try {
    const image = await imageLoader.loadAndCacheImage(imageId);
    image.getPixelData().fill(50);
    displaySetRegistry.add('ct', { imageIds: ctx.imageIds });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: { initialImageIdIndex: 2 },
    });
    const tl: Types.Point3 = [10, 10, 2],
      tr: Types.Point3 = [20, 10, 2],
      bl: Types.Point3 = [10, 20, 2],
      br: Types.Point3 = [20, 20, 2];
    const shapes: [string, Types.Point3[]][] = [
      [RectangleROITool.toolName, [tl, tr, bl, br]],
      [
        EllipticalROITool.toolName,
        [
          [15, 10, 2],
          [15, 20, 2],
          [10, 15, 2],
          [20, 15, 2],
        ],
      ],
      [PlanarFreehandROITool.toolName, [tl, tr, br, bl]],
    ];
    for (const [name, points] of shapes) {
      const item = importSR(imageId, name, points);
      const uid = annotation.state.addAnnotation(item, element);
      utilities.triggerAnnotationRenderForToolGroupIds([ctx.toolGroupId]);
      await expect
        .poll(
          () =>
            annotation.state.getAnnotation(uid)?.data.cachedStats[
              'imageId:' + imageId
            ],
          { message: name }
        )
        .toMatchObject({ mean: 50, min: 50, max: 50, stdDev: 0 });
      annotation.state.removeAnnotation(uid);
    }
  } finally {
    ctx.cleanup();
  }
}, 16000);
