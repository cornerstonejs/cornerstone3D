import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import PlanarMountedData from '../src/RenderingEngine/Viewports/Planar/PlanarMountedData';
import { isInAcquisitionPlane } from '../src/utilities/isInAcquisitionPlane';
import { readContentMode } from '../src/internal/viewportContentMode';

/**
 * A binding of a planar viewport: a display set with a volume id, drawn in a
 * render mode, with the rendering fields that the queries read.
 */
function createBinding({
  displaySetId,
  role = 'overlay',
  volumeId,
  renderMode = PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
  reference,
  imageVolume,
  image,
  rendering = {},
}) {
  return {
    data: {
      id: displaySetId,
      type: 'image',
      imageIds: [`${displaySetId}-image`],
      volumeId,
      reference,
      imageVolume,
      image,
    },
    role,
    rendering: { renderMode, ...rendering },
    applyViewState: jest.fn(),
    getFrameOfReferenceUID: () => 'for-1',
    removeData: jest.fn(),
    updateAppearance: jest.fn(),
  };
}

/**
 * Mounted data over bindings, with the volume of a display set as the planar
 * viewport gives it (`getMountedVolumeId`): the volume that it is cut from,
 * or, for one drawn as images, the volume of its images when `cachedVolumeIds`
 * holds it.
 */
function createMountedData(entries, cachedVolumeIds = []) {
  const bindings = new Map(
    entries.map((binding) => [binding.data.id, binding])
  );
  const cached = new Set(cachedVolumeIds);

  return new PlanarMountedData({
    getBinding: (displaySetId) => bindings.get(displaySetId),
    getFirstBinding: () => bindings.values().next().value,
    getBindings: () => bindings.entries(),
    getMountedVolumeId: (displaySetId) => {
      const binding = bindings.get(displaySetId);
      const volumeId = binding?.data.volumeId;
      const drawnAsImages =
        binding?.rendering.renderMode === PlanarRenderModeId.VTK_FRAME ||
        binding?.rendering.renderMode === PlanarRenderModeId.CANVAS_FRAME;

      return !drawnAsImages || cached.has(volumeId) ? volumeId : undefined;
    },
    removeDisplaySet: (displaySetId) => bindings.delete(displaySetId),
  });
}

/** A volume whose voxel manager gives `range`, loading or not. */
function createVolume(range, loading = false) {
  return {
    voxelManager: { getRange: () => range },
    loadStatus: { loading, loaded: !loading },
  };
}

const SEGMENTATION = {
  kind: 'segmentation',
  segmentationId: 'segmentation1',
  representationUID: 'segmentation1-Labelmap-1',
};

describe('The volume ids of the display sets of a planar viewport -- ', () => {
  it('gives each volume once, the source first, whatever the mount order', () => {
    const mountedData = createMountedData([
      createBinding({ displaySetId: 'pt', volumeId: 'volume:pt' }),
      createBinding({
        displaySetId: 'ct',
        role: 'source',
        volumeId: 'volume:ct',
      }),
      createBinding({ displaySetId: 'ptAgain', volumeId: 'volume:pt' }),
    ]);

    expect(mountedData.getVolumeIds(false)).toEqual(['volume:ct', 'volume:pt']);
  });

  it('leaves out the labelmap overlay of a segmentation unless asked for it', () => {
    const mountedData = createMountedData([
      createBinding({
        displaySetId: 'ct',
        role: 'source',
        volumeId: 'volume:ct',
      }),
      createBinding({
        displaySetId: SEGMENTATION.representationUID,
        volumeId: 'volume:labelmap',
        reference: SEGMENTATION,
      }),
    ]);

    expect(mountedData.getVolumeIds(false)).toEqual(['volume:ct']);
    expect(mountedData.getVolumeIds(true)).toEqual([
      'volume:ct',
      'volume:labelmap',
    ]);
  });

  it('keeps a segmentation that is the source: it is what the view shows', () => {
    const mountedData = createMountedData([
      createBinding({
        displaySetId: 'labelmapSource',
        role: 'source',
        volumeId: 'volume:labelmap',
        reference: SEGMENTATION,
      }),
    ]);

    expect(mountedData.getVolumeIds(false)).toEqual(['volume:labelmap']);
  });

  it('gives the volume of display sets drawn as images only when the cache holds it', () => {
    const drawnAsImages = () => [
      createBinding({
        displaySetId: 'pt',
        volumeId: 'volume:pt',
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
      }),
      createBinding({
        displaySetId: 'ct',
        role: 'source',
        volumeId: 'volume:ct',
        renderMode: PlanarRenderModeId.VTK_FRAME,
      }),
    ];

    expect(createMountedData(drawnAsImages()).getVolumeIds(true)).toEqual([]);
    expect(
      createMountedData(drawnAsImages(), ['volume:ct']).getVolumeIds(true)
    ).toEqual(['volume:ct']);
    expect(
      createMountedData(drawnAsImages(), [
        'volume:pt',
        'volume:ct',
      ]).getVolumeIds(true)
    ).toEqual(['volume:ct', 'volume:pt']);
  });
});

describe('The display set of a volume id of a planar viewport -- ', () => {
  it('gives the source when two display sets share the volume, though the source was mounted second', () => {
    const mountedData = createMountedData([
      createBinding({ displaySetId: 'overlay', volumeId: 'volume:shared' }),
      createBinding({
        displaySetId: 'source',
        role: 'source',
        volumeId: 'volume:shared',
      }),
    ]);

    expect(mountedData.findDisplaySetIdByVolumeId('volume:shared')).toBe(
      'source'
    );
  });

  it('gives the first in mount order when the source does not have the volume, and nothing for an unknown id', () => {
    const mountedData = createMountedData([
      createBinding({
        displaySetId: 'source',
        role: 'source',
        volumeId: 'volume:ct',
      }),
      createBinding({ displaySetId: 'first', volumeId: 'volume:pt' }),
      createBinding({ displaySetId: 'second', volumeId: 'volume:pt' }),
    ]);

    expect(mountedData.findDisplaySetIdByVolumeId('volume:pt')).toBe('first');
    expect(mountedData.findDisplaySetIdByVolumeId('volume:none')).toBe(
      undefined
    );
  });
});

describe('The scalar range of a display set of a planar viewport -- ', () => {
  it('gives the range of the whole volume of a display set drawn as a volume, the source when none is named', () => {
    const ct = createVolume([-1024, 3071]);
    const pt = createVolume([0, 12]);
    const mountedData = createMountedData([
      createBinding({
        displaySetId: 'ct',
        role: 'source',
        volumeId: 'volume:ct',
        renderMode: PlanarRenderModeId.VTK_CPU_SLICE,
        rendering: { imageVolume: ct },
      }),
      createBinding({
        displaySetId: 'pt',
        volumeId: 'volume:pt',
        renderMode: PlanarRenderModeId.CANVAS_CPU_SLICE,
        imageVolume: pt,
      }),
    ]);

    mountedData.promoteSourceDisplaySetId('ct');

    expect(mountedData.getScalarRange()).toEqual([-1024, 3071]);
    expect(mountedData.getScalarRange('ct')).toEqual([-1024, 3071]);
    expect(mountedData.getScalarRange('pt')).toEqual([0, 12]);
    expect(mountedData.getScalarRange('other')).toBeUndefined();
  });

  it('gives nothing while a volume loads and no image of it has arrived, and [0, 0] for a loaded volume of zeros', () => {
    const mountedData = createMountedData([
      createBinding({
        displaySetId: 'loading',
        volumeId: 'volume:loading',
        rendering: { imageVolume: createVolume([0, 0], true) },
      }),
      createBinding({
        displaySetId: 'partly',
        volumeId: 'volume:partly',
        rendering: { imageVolume: createVolume([-5, 40], true) },
      }),
      createBinding({
        displaySetId: 'zeros',
        volumeId: 'volume:zeros',
        rendering: { imageVolume: createVolume([0, 0]) },
      }),
    ]);

    expect(mountedData.getScalarRange('loading')).toBeUndefined();
    expect(mountedData.getScalarRange('partly')).toEqual([-5, 40]);
    expect(mountedData.getScalarRange('zeros')).toEqual([0, 0]);
  });

  it('gives the range of the image on display of a display set drawn as images, on the GPU and on the CPU', () => {
    const first = { minPixelValue: -10, maxPixelValue: 90 };
    const shown = { minPixelValue: -30, maxPixelValue: 120 };
    const mountedData = createMountedData([
      createBinding({
        displaySetId: 'gpu',
        volumeId: 'volume:gpu',
        renderMode: PlanarRenderModeId.VTK_FRAME,
        image: first,
        rendering: { currentImage: shown },
      }),
      createBinding({
        displaySetId: 'cpu',
        volumeId: 'volume:cpu',
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
        image: first,
        rendering: { enabledElement: { image: shown } },
      }),
      createBinding({
        displaySetId: 'cpuBeforeDraw',
        volumeId: 'volume:cpuBeforeDraw',
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
        image: first,
        rendering: { enabledElement: {} },
      }),
      createBinding({
        displaySetId: 'noImage',
        volumeId: 'volume:noImage',
        renderMode: PlanarRenderModeId.VTK_FRAME,
      }),
    ]);

    expect(mountedData.getScalarRange('gpu')).toEqual([-30, 120]);
    expect(mountedData.getScalarRange('cpu')).toEqual([-30, 120]);
    expect(mountedData.getScalarRange('cpuBeforeDraw')).toEqual([-10, 90]);
    expect(mountedData.getScalarRange('noImage')).toBeUndefined();
  });
});

describe('utilities.isInAcquisitionPlane, by the content of a viewport -- ', () => {
  const standIn = (mode, member) => ({
    getCurrentMode: () => mode,
    ...(member ? { isInAcquisitionPlane: member } : {}),
  });

  it('takes the answer of the viewport when it has isInAcquisitionPlane', () => {
    expect(isInAcquisitionPlane(standIn('volume', () => true))).toBe(true);
    expect(isInAcquisitionPlane(standIn('stack', () => false))).toBe(false);
  });

  it('is true for a video or a whole slide image, and false for 3D content, an ECG and nothing mounted', () => {
    expect(isInAcquisitionPlane(standIn('video'))).toBe(true);
    expect(isInAcquisitionPlane(standIn('wholeSlide'))).toBe(true);
    expect(isInAcquisitionPlane(standIn('volume3d'))).toBe(false);
    expect(isInAcquisitionPlane(standIn('geometry3d'))).toBe(false);
    expect(isInAcquisitionPlane(standIn('ecg'))).toBe(false);
    expect(isInAcquisitionPlane(standIn('empty'))).toBe(false);
  });
});

describe('The content mode geometry3d -- ', () => {
  it('is the content of a 3D viewport whose source is a surface, neither a volume nor images', () => {
    const viewport = { getCurrentMode: () => 'geometry3d' };

    expect(readContentMode(viewport)).toBe('geometry3d');
  });
});
