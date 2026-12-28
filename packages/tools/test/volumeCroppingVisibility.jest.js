jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return { ...actual, getRenderingEngine: jest.fn() };
});

import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import { getRenderingEngine } from '@cornerstonejs/core';
import { ToolModes } from '../src/enums';
import { addTool, removeTool } from '../src/store/addTool';
import * as ToolGroupManager from '../src/store/ToolGroupManager';
import VolumeCroppingTool from '../src/tools/VolumeCroppingTool';

/**
 * The crop box of a 3D viewport and its handles are two things that a
 * clinician switches: the handles go and the crop stays, and the crop goes and
 * comes back where it was (VOL3D-U-16 of the 3D viewport requirements).
 */

const NORMALS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const BOX = NORMALS.map((normal, index) => ({
  origin: [10 + index, 20 + index, 30 + index],
  normal,
}));

let tool;
let mapper;
let handle;

/** The planes that cut the volume, as the mapper draws them. */
const cuttingPlanes = () =>
  mapper.getClippingPlanes().map((plane) => ({
    origin: plane.getOrigin(),
    normal: plane.getNormal(),
  }));

beforeEach(() => {
  addTool(VolumeCroppingTool);

  const group = ToolGroupManager.createToolGroup('crop');

  group.addTool(VolumeCroppingTool.toolName);
  tool = group.getToolInstance(VolumeCroppingTool.toolName);
  mapper = vtkVolumeMapper.newInstance();

  const actor = vtkVolume.newInstance();

  actor.setMapper(mapper);

  const viewport = {
    id: '3d',
    getActors: () => [{ actor }],
    render: jest.fn(),
  };

  getRenderingEngine.mockReturnValue({ getViewport: () => viewport });
  tool._getViewport = () => viewport;
  tool._getViewportsInfo = () => [
    { viewportId: '3d', renderingEngineId: 'engine' },
  ];
  // Only what places the handles is replaced: the box is given.
  tool._updateFaceSpheresFromClippingPlanes = jest.fn();
  tool._updateCornerSpheres = jest.fn();
  tool._notifyClippingPlanesChanged = jest.fn();
  tool._setHandlesInScene = jest.fn();
  handle = { visible: undefined };
  tool.sphereStates = [
    {
      sphereActor: {
        setVisibility: (visible) => {
          handle.visible = visible;
        },
      },
    },
  ];
  tool.originalClippingPlanes = BOX.map((plane) => ({ ...plane }));
  tool.mode = ToolModes.Active;
});

afterEach(() => {
  // The stand-in viewport is in no rendering engine to unsubscribe from.
  tool._getViewportsInfo = () => [];
  ToolGroupManager.destroy();
  removeTool(VolumeCroppingTool);
});

it('keeps the crop when the handles are hidden, and shows them again', () => {
  tool.setClippingPlanesVisible(true);
  expect(cuttingPlanes()).toEqual(BOX);
  expect(handle.visible).toBe(true);

  tool.setHandlesVisible(false);
  expect(handle.visible).toBe(false);
  expect(tool.getClippingPlanesVisible()).toBe(true);
  expect(cuttingPlanes()).toEqual(BOX);

  tool.setHandlesVisible(true);
  expect(handle.visible).toBe(true);
  expect(cuttingPlanes()).toEqual(BOX);
});

it('shows the whole volume with the crop off, and the same box with the crop on again', () => {
  tool.setClippingPlanesVisible(true);
  tool.setClippingPlanesVisible(false);
  expect(cuttingPlanes()).toEqual([]);
  expect(handle.visible).toBe(false);

  tool.setClippingPlanesVisible(true);
  expect(cuttingPlanes()).toEqual(BOX);
});
