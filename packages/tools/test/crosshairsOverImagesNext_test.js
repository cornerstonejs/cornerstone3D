import { mat4 } from 'gl-matrix';
import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  createNextViewport,
  createSeries,
  renderAndWait,
  waitFor,
  worldOfVoxel,
} from '../../core/test/utils/planarSeriesBothModes';

const { utilities, Enums, displaySetRegistry } = cornerstone3D;
const { OrientationAxis } = Enums;
const { CrosshairsTool, ToolGroupManager } = csTools3d;
const { MouseBindings } = csTools3d.Enums;

const renderingEngineId = utilities.uuidv4();
const toolGroupId = 'crosshairsOverImagesTools';

/** The camera of a planar viewport, from its resolved view. */
function cameraOf(viewport) {
  return viewport.getResolvedView().toICamera();
}

/** Renders every viewport once and waits for their frames. */
function renderAll(viewports) {
  return Promise.all(viewports.map((viewport) => renderAndWait(viewport)));
}

/** A rotation of `angle` radians about the patient x axis through a point. */
function rotationAboutX(point, angle) {
  const matrix = mat4.create();

  mat4.translate(matrix, matrix, point);
  mat4.rotateX(matrix, matrix, angle);
  mat4.translate(
    matrix,
    matrix,
    point.map((value) => -value)
  );

  return matrix;
}

describe('The crosshairs over a pane that draws images and two reformat panes -- ', () => {
  let renderingEngine;
  let toolGroup;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
      tools: [CrosshairsTool],
    }).renderingEngine;
    toolGroup = ToolGroupManager.getToolGroup(toolGroupId);
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
    displaySetRegistry.clear?.();
  });

  /**
   * Mounts one pane on the images of `imageIds` (no orientation) and a
   * sagittal and a coronal pane on the whole series, and adds the three to
   * the tool group of the crosshairs.
   */
  async function mountPanes(name, series, imageIds) {
    const images = createNextViewport(renderingEngine, `${name}Images`);
    const sagittal = createNextViewport(renderingEngine, `${name}Sagittal`);
    const coronal = createNextViewport(renderingEngine, `${name}Coronal`);
    const panes = [images, sagittal, coronal];

    displaySetRegistry.add(`${name}:images`, { imageIds });
    displaySetRegistry.add(`${name}:series`, { imageIds: series.imageIds });
    await images.setDisplaySets({
      displaySetId: `${name}:images`,
      options: { initialImageIdIndex: 0 },
    });
    await sagittal.setDisplaySets({
      displaySetId: `${name}:series`,
      options: { orientation: OrientationAxis.SAGITTAL },
    });
    await coronal.setDisplaySets({
      displaySetId: `${name}:series`,
      options: { orientation: OrientationAxis.CORONAL },
    });
    await renderAll(panes);
    panes.forEach(({ id }) => toolGroup.addViewport(id, renderingEngineId));

    return { images, sagittal, coronal, panes };
  }

  /** Sets the crosshairs active on the tool group and gives the tool. */
  function activateCrosshairs() {
    toolGroup.setToolActive(CrosshairsTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });

    return toolGroup.getToolInstance(CrosshairsTool.toolName);
  }

  it('moves the pane to the volume when the tool is set active, then the centre moves its slice and a rotation turns it', async function () {
    const series = await createSeries({ id: 'crossImages' });
    const { images, panes } = await mountPanes(
      'crossImages',
      series,
      series.imageIds
    );

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.getRenderPlan()[0].reslice).toBe('none');
    expect(images.getCurrentImageId()).toBe(series.imageIds[0]);

    const tool = activateCrosshairs();

    await waitFor(() => images.getCurrentMode() === 'volume');
    await renderAll(panes);

    expect(images.getRenderPlan()[0].reslice).toBe('none');
    expect(images.getRenderPlan()[0].draw).toBe(
      cornerstone3D.getEffectiveRenderBackend() === 'cpu' ? 'canvas' : 'webgl'
    );
    expect(images.getCurrentImageId()).toBe(series.imageIds[0]);

    const centre = worldOfVoxel(series, [16, 12, 5]);

    tool.setToolCenter(centre);
    await renderAll(panes);

    expect(images.getCurrentImageId()).toBe(series.imageIds[5]);
    expect(cameraOf(images).focalPoint[2]).toBeCloseTo(centre[2], 3);

    const normalBefore = cameraOf(images).viewPlaneNormal;
    const turned = tool._rotateViewportAboutCenter(
      images,
      rotationAboutX(centre, 0.3)
    );

    await renderAndWait(images);

    const normalAfter = cameraOf(images).viewPlaneNormal;

    expect(turned).toBe(true);
    expect(Math.abs(normalBefore[2])).toBeCloseTo(1, 6);
    expect(Math.abs(normalAfter[2])).toBeCloseTo(Math.cos(0.3), 4);
    expect(Math.abs(normalAfter[1])).toBeCloseTo(Math.sin(0.3), 4);
  });

  it('leaves a pane whose images form no regular grid on its images: it follows the centre to its nearest image and stays straight', async function () {
    const series = await createSeries({ id: 'crossUneven' });
    const uneven = [0, 1, 2, 3, 7].map((index) => series.imageIds[index]);
    const { images, panes } = await mountPanes('crossUneven', series, uneven);
    const tool = activateCrosshairs();

    await renderAll(panes);
    await renderAll(panes);

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.getCurrentImageId()).toBe(uneven[0]);

    const centre = worldOfVoxel(series, [16, 12, 3]);

    tool.setToolCenter(centre);
    await waitFor(() => images.getCurrentImageId() === uneven[3]);
    await renderAll(panes);

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.getCurrentImageId()).toBe(series.imageIds[3]);
    expect(
      tool._rotateViewportAboutCenter(images, rotationAboutX(centre, 0.3))
    ).toBe(false);
    expect(Math.abs(cameraOf(images).viewPlaneNormal[2])).toBeCloseTo(1, 6);
  });
});
