import {
  cache,
  Enums,
  imageLoader,
  init,
  metaData,
  setRenderBackend,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import { readSliceBand } from '@cornerstonejs/core/utilities/sliceBand';
import { getSliceStepAlongNormal } from '@cornerstonejs/core/utilities/volumeSliceGrid';
import {
  describe,
  it,
  expect,
  afterAll,
  afterEach,
  beforeAll,
} from '@jest/globals';
import { createPlanarViewportOnStandInEngine } from '../../../core/test/utils/planarViewportOnStandInEngine';
import {
  fakeImageLoader,
  fakeMetaDataProvider,
} from '../../../../utils/test/testUtilsImageLoader';
import filterAnnotationsForDisplay from '../../src/utilities/planar/filterAnnotationsForDisplay';
import { addTool, removeTool } from '../../src/store/addTool';
import { state } from '../../src/store/state';
import * as ToolGroupManager from '../../src/store/ToolGroupManager';
import ProbeTool from '../../src/tools/annotation/ProbeTool';
import DragProbeTool from '../../src/tools/annotation/DragProbeTool';
import KeyImageTool from '../../src/tools/annotation/KeyImageTool';
import LabelTool from '../../src/tools/annotation/LabelTool';
import ETDRSGridTool from '../../src/tools/annotation/ETDRSGridTool';

/**
 * When an annotation shows on the slice on display of a planar viewport, by
 * one geometric test, as in 3D Slicer, whether the viewport draws the images
 * or cuts the slice from their volume. The slice reaches half the distance to
 * the next slice on each side, without its upper edge along the view plane
 * normal. A Probe, a drag probe or another tool built on the Probe shows in
 * any orientation when its point lies there; a shape with a plane, also of
 * one point, shows on each slice that the depths of its points reach, when
 * its plane is parallel to the slice; points without a plane all lie there.
 */
const FRAME = 'on-slice-frame';

/** A tool that an application builds on the Probe. */
class CustomProbeTool extends ProbeTool {
  static toolName = 'CustomProbe';
}

/**
 * A prompt built on the Probe that one viewport keeps for itself, as the
 * include and exclude markers of `@cornerstonejs/ai`.
 */
class PromptMarkerTool extends ProbeTool {
  static toolName = 'PromptMarker';
  static annotationKind = 'toolState';
  static viewportLocal = true;
}

const TOOLS = [
  ProbeTool,
  DragProbeTool,
  CustomProbeTool,
  PromptMarkerTool,
  KeyImageTool,
  LabelTool,
  ETDRSGridTool,
];
const AXIAL = [1, 0, 0, 0, 1, 0];
const { OrientationAxis } = Enums;

/** Eight axial images of 16 by 16 pixels of 1 mm, one per millimetre. */
const REGULAR = Array.from({ length: 8 }, (_, index) => ({
  ipp: [0, 0, index],
  iop: AXIAL,
}));

/** A normal tilted by 1.5 degrees from the axial normal, about the y axis. */
const TILT = (1.5 * Math.PI) / 180;
const TILTED_NORMAL = [-Math.sin(TILT), 0, Math.cos(TILT)];

function setSize(element, width, height) {
  Object.defineProperty(element, 'offsetWidth', { value: width });
  Object.defineProperty(element, 'offsetHeight', { value: height });
  Object.defineProperty(element, 'clientWidth', { value: width });
  Object.defineProperty(element, 'clientHeight', { value: height });
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({ width, height }),
  });
}

function fakeImageId(name, sliceIndex, plane) {
  return `fakeImageLoader:${encodeURIComponent(
    JSON.stringify({
      loader: 'fakeImageLoader',
      name,
      rows: 16,
      columns: 16,
      barStart: 2,
      barWidth: 4,
      xSpacing: 1,
      ySpacing: 1,
      sliceIndex,
      ...plane,
    })
  )}`;
}

function decodeFakeImageId(imageId) {
  return imageId.startsWith('fakeImageLoader:')
    ? JSON.parse(decodeURIComponent(imageId.split(':')[1]))
    : undefined;
}

/**
 * The image plane of each image with its orientation, its position and the
 * frame of reference. An image of `noPosition` has the default values that a
 * loader fills in for an image without a position.
 */
function planeProvider(type, imageId) {
  const info = typeof imageId === 'string' && decodeFakeImageId(imageId);

  if (!info?.iop) {
    return;
  }

  if (type !== 'imagePlaneModule') {
    return fakeMetaDataProvider(type, imageId);
  }

  return {
    ...fakeMetaDataProvider(type, imageId),
    imageOrientationPatient: info.iop,
    rowCosines: info.iop.slice(0, 3),
    columnCosines: info.iop.slice(3, 6),
    imagePositionPatient: info.noPosition ? [0, 0, 0] : info.ipp,
    usingDefaultValues: Boolean(info.noPosition),
    frameOfReferenceUID: FRAME,
  };
}

function loader(imageId) {
  return {
    promise: fakeImageLoader(imageId).promise.then((image) => ({
      ...image,
      imageId,
      FrameOfReferenceUID: FRAME,
    })),
  };
}

function annotation(name, metadata, points, data = {}) {
  return {
    annotationUID: name,
    isVisible: true,
    isLocked: false,
    invalidated: false,
    highlighted: false,
    metadata: { toolName: 'Length', FrameOfReferenceUID: FRAME, ...metadata },
    data: { handles: { points }, ...data },
  };
}

function probe(name, point, metadata = {}) {
  return annotation(
    name,
    { toolName: 'Probe', viewPlaneNormal: [0, 0, 1], ...metadata },
    [point]
  );
}

/** A closed contour without handles, its polyline in `data.contour`. */
function contour(name, metadata, polyline) {
  return annotation(name, { toolName: 'PlanarFreehandROI', ...metadata }, [], {
    contour: { closed: true, polyline },
  });
}

/** The names of the annotations that the filter keeps, sorted. */
function kept(viewport, annotations) {
  return filterAnnotationsForDisplay(viewport, annotations)
    .map(({ annotationUID }) => annotationUID)
    .sort();
}

/** The focal point of the slice on display. */
function focalPointOf(viewport) {
  return viewport.getResolvedView().toICamera().focalPoint;
}

/**
 * The names that each slice of a view keeps, by the position of the slice
 * along an axis of the world, rounded to a thousandth of a millimetre.
 */
async function keptOnEachSlice(viewport, annotations, axis = 2) {
  const shown = {};

  for (let index = 0; index < viewport.getNumberOfSlices(); index++) {
    await viewport.setImageIdIndex(index);

    const position = Math.round(focalPointOf(viewport)[axis] * 1000) / 1000;

    shown[position] = kept(viewport, annotations);
  }

  return shown;
}

/** The slices of `keptOnEachSlice` on which an annotation shows. */
function slicesOf(shown, name) {
  return Object.keys(shown)
    .filter((position) => shown[position].includes(name))
    .map(Number)
    .sort((a, b) => a - b);
}

describe('an annotation shows on the slices of its place, whatever draws them', () => {
  let renderingEngines = [];

  beforeAll(() => {
    window.devicePixelRatio = 1;
    init({});
    TOOLS.forEach(addTool);
    // A tool instance registers a class built on its parent under its name.
    ToolGroupManager.createToolGroup('on-slice-tools').addToolInstance(
      'ProbeInstance',
      ProbeTool.toolName
    );
  });

  afterAll(() => {
    ToolGroupManager.destroyToolGroup('on-slice-tools');
    removeTool(state.tools.ProbeInstance.toolClass);
    TOOLS.forEach(removeTool);
  });

  afterEach(() => {
    renderingEngines.forEach((renderingEngine) => renderingEngine.destroy());
    renderingEngines = [];
    setRenderBackend('auto');
    cache.purgeCache();
    displaySetRegistry.clear();
    metaData.removeAllProviders();
    imageLoader.unregisterAllImageLoaders();
    document.body.innerHTML = '';
  });

  function createViewport(id) {
    setRenderBackend('cpu');
    imageLoader.registerImageLoader('fakeImageLoader', loader);
    metaData.addProvider(planeProvider, 20000);

    const element = document.createElement('div');

    document.body.appendChild(element);
    setSize(element, 64, 64);

    const { renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      id
    );

    renderingEngines.push(renderingEngine);

    return viewport;
  }

  function imageIdsOf(name, planes) {
    return planes.map((plane, index) => fakeImageId(name, index, plane));
  }

  /** A viewport that draws the images of `planes` as they are. */
  async function showImages(name, planes, imageIdIndex = 0) {
    const viewport = createViewport(`${name}-images`);
    const imageIds = imageIdsOf(name, planes);

    displaySetRegistry.add(`${name}-images`, { imageIds });
    await viewport.setDisplaySets({
      displaySetId: `${name}-images`,
      options: { initialImageIdIndex: imageIdIndex },
    });

    return { viewport, imageIds };
  }

  /** A viewport that cuts its slices from the volume of the same images. */
  async function showVolume(name, planes, orientation = OrientationAxis.AXIAL) {
    const displaySetId = `${name}-volume-${orientation}`;
    const viewport = createViewport(displaySetId);
    const imageIds = imageIdsOf(name, planes);
    const volumeId = `cornerstoneStreamingImageVolume:${name}`;

    if (!cache.getVolume(volumeId)) {
      await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    }

    displaySetRegistry.add(displaySetId, { imageIds, volumeId });
    await viewport.setDisplaySets({ displaySetId, options: { orientation } });
    await viewport.ensureVolume();

    return { viewport, imageIds };
  }

  it('keeps the same annotations on each slice whether the viewport draws the images or cuts the slices from their volume', async () => {
    const images = await showImages('table', REGULAR);
    const volume = await showVolume('table', REGULAR);
    const { imageIds } = images;
    // A contour 100 mm wide whose plane tilts by 1.5 degrees: its depth goes
    // from 1.69 mm to 4.31 mm, across the slices of z = 2, 3 and 4.
    const tilted = [-50, 50, 50, -50].map((x, index) => [
      x,
      index < 2 ? 0 : 10,
      3 + x * Math.tan(TILT),
    ]);
    const annotations = [
      annotation('length-3', { referencedImageId: imageIds[3] }, [
        [4, 4, 3],
        [12, 4, 3],
      ]),
      contour('tilted-contour', { viewPlaneNormal: TILTED_NORMAL }, tilted),
      probe('probe-halfway', [8, 8, 3.5]),
      probe('probe-5.2', [8, 8, 5.2]),
      annotation(
        'other-frame',
        { FrameOfReferenceUID: 'other', viewPlaneNormal: [0, 0, 1] },
        [
          [4, 4, 3],
          [12, 4, 3],
        ]
      ),
      probe('nan-probe', [Number.NaN, 8, 3]),
      annotation('nan-length', { viewPlaneNormal: [0, 0, 1] }, [
        [4, 4, 3],
        [Number.NaN, 4, 3],
      ]),
      annotation('points-near', {}, [
        [4, 4, 6.2],
        [12, 4, 6.4],
      ]),
      annotation('points-apart', {}, [
        [4, 4, 6],
        [12, 4, 7],
      ]),
      annotation('key-image-3', { referencedImageId: imageIds[3] }, []),
    ];

    const onImages = await keptOnEachSlice(images.viewport, annotations);
    const onVolume = await keptOnEachSlice(volume.viewport, annotations);

    expect(onVolume).toEqual(onImages);
    expect(Object.keys(onImages).length).toBe(8);
    expect(slicesOf(onImages, 'length-3')).toEqual([3]);
    expect(slicesOf(onImages, 'tilted-contour')).toEqual([2, 3, 4]);
    // The view looks along -z: the point halfway between the images at
    // z = 3 and z = 4 is half a slice from z = 3 against the normal, on its
    // lower edge, and half a slice from z = 4 along the normal, on its upper
    // edge, which the slice does not hold.
    expect(slicesOf(onImages, 'probe-halfway')).toEqual([3]);
    expect(slicesOf(onImages, 'probe-5.2')).toEqual([5]);
    expect(slicesOf(onImages, 'other-frame')).toEqual([]);
    expect(slicesOf(onImages, 'nan-probe')).toEqual([]);
    expect(slicesOf(onImages, 'nan-length')).toEqual([]);
    expect(slicesOf(onImages, 'points-near')).toEqual([6]);
    expect(slicesOf(onImages, 'points-apart')).toEqual([]);
    expect(slicesOf(onImages, 'key-image-3')).toEqual([3]);
  });

  it('puts a point on the upper edge of a slice on the next slice along the normal, on both paths', async () => {
    for (const { viewport } of [
      await showImages('edge', REGULAR, 3),
      await showVolume('edge', REGULAR),
    ]) {
      await viewport.setImageIdIndex(
        viewport.getCurrentMode() === 'volume' ? 4 : 3
      );

      const band = readSliceBand(viewport);
      const along = (distance) =>
        band.point.map((value, axis) => value + distance * band.normal[axis]);
      const annotations = [
        probe('upper-edge', along(band.above)),
        probe('lower-edge', along(-band.below)),
        probe('just-below-upper-edge', along(band.above - 0.01)),
      ];

      expect(band.point[2]).toBeCloseTo(3);
      expect(band.below).toBeCloseTo(0.5);
      expect(band.above).toBeCloseTo(0.5);
      expect(kept(viewport, annotations)).toEqual([
        'just-below-upper-edge',
        'lower-edge',
      ]);

      const shown = await keptOnEachSlice(viewport, annotations);

      // The normal points to -z, so the next slice along it is z = 2.
      expect(slicesOf(shown, 'upper-edge')).toEqual([2]);
      expect(slicesOf(shown, 'lower-edge')).toEqual([3]);
    }
  });

  it('shows the Probe, the drag probe and a tool built on the Probe in the axial, sagittal and coronal views on the slice through their point, and any other annotation of one point only in its own plane', async () => {
    const point = [5.3, 7.2, 3.4];
    const onePoint = (name, toolName, data) =>
      annotation(name, { toolName, viewPlaneNormal: [0, 0, 1] }, [point], data);
    const anyOrientation = [
      'probe',
      'drag-probe',
      'custom-probe',
      'probe-instance',
    ];
    const ownPlane = [
      'prompt-marker',
      'key-image',
      'label',
      'etdrs-grid',
      'unregistered',
      'axial-length',
    ];
    const annotations = [
      probe('probe', point),
      onePoint('drag-probe', 'DragProbe'),
      onePoint('custom-probe', 'CustomProbe'),
      onePoint('probe-instance', 'ProbeInstance'),
      onePoint('prompt-marker', 'PromptMarker'),
      onePoint('key-image', 'KeyImage', { isPoint: true }),
      onePoint('label', 'Label', { label: 'Lesion' }),
      onePoint('etdrs-grid', 'ETDRSGrid'),
      onePoint('unregistered', 'NotRegistered'),
      annotation('axial-length', { viewPlaneNormal: [0, 0, 1] }, [
        [4, 4, 3],
        [12, 4, 3],
      ]),
    ];
    const views = [
      ['axial images', await showImages('orientations', REGULAR), 2, 3],
      ['axial', await showVolume('orientations', REGULAR), 2, 3],
      [
        'sagittal',
        await showVolume('orientations', REGULAR, OrientationAxis.SAGITTAL),
        0,
        5,
      ],
      [
        'coronal',
        await showVolume('orientations', REGULAR, OrientationAxis.CORONAL),
        1,
        7,
      ],
    ];

    for (const [label, { viewport }, axis, slice] of views) {
      const shown = await keptOnEachSlice(viewport, annotations, axis);
      const slicesOfEach = (names) =>
        Object.fromEntries(names.map((name) => [name, slicesOf(shown, name)]));

      expect([label, slicesOfEach(anyOrientation)]).toEqual([
        label,
        Object.fromEntries(anyOrientation.map((name) => [name, [slice]])),
      ]);
      expect([label, slicesOfEach(ownPlane)]).toEqual([
        label,
        Object.fromEntries(
          ownPlane.map((name) => [name, axis === 2 ? [3] : []])
        ),
      ]);
    }
  });

  it('gives a regular series the same half slice on both paths: half the scroll step of its volume', async () => {
    const images = await showImages('halves', REGULAR, 3);
    const volume = await showVolume('halves', REGULAR);
    const sagittal = await showVolume(
      'halves',
      REGULAR,
      OrientationAxis.SAGITTAL
    );

    await volume.viewport.setImageIdIndex(4);

    const imageVolume = cache.getVolume(
      'cornerstoneStreamingImageVolume:halves'
    );

    for (const viewport of [
      images.viewport,
      volume.viewport,
      sagittal.viewport,
    ]) {
      const band = readSliceBand(viewport);
      const halfStep = getSliceStepAlongNormal(imageVolume, band.normal) / 2;

      expect(band.below).toBeCloseTo(halfStep);
      expect(band.above).toBeCloseTo(halfStep);
      expect(halfStep).toBeCloseTo(0.5);
    }
  });

  it('tells the frames of a cine at one position, and images without a position, apart by their image', async () => {
    for (const [name, frames] of [
      [
        'cine',
        Array.from({ length: 4 }, () => ({ ipp: [0, 0, 0], iop: AXIAL })),
      ],
      [
        'unplaced',
        Array.from({ length: 4 }, (_, index) => ({
          ipp: [0, 0, index],
          iop: AXIAL,
          noPosition: true,
        })),
      ],
    ]) {
      const { viewport, imageIds } = await showImages(name, frames, 0);
      const annotations = [
        annotation('length-of-frame-2', { referencedImageId: imageIds[2] }, [
          [4, 4, 0],
          [12, 4, 0],
        ]),
        probe('probe-without-image', [8, 8, 0]),
      ];
      const shown = [];

      for (let index = 0; index < imageIds.length; index++) {
        await viewport.setImageIdIndex(index);
        expect(readSliceBand(viewport).byImage).toBe(true);
        shown.push(kept(viewport, annotations));
      }

      expect([name, shown]).toEqual([
        name,
        [
          ['probe-without-image'],
          ['probe-without-image'],
          ['length-of-frame-2', 'probe-without-image'],
          ['probe-without-image'],
        ],
      ]);
    }
  });
});
