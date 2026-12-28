import { afterEach, expect, test } from 'vitest';
import { mat4, vec3 } from 'gl-matrix';
import {
  Enums,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  context,
  Enums as ToolEnums,
  segmentation,
  synchronizers,
  SynchronizerManager,
  unload,
} from '@cornerstonejs/tools';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { createPlanarViewport, renderAndWait } from './harness';

const { AXIAL, CORONAL, SAGITTAL } = Enums.OrientationAxis;
const cleanup: Array<() => void> = [];

afterEach(() => {
  SynchronizerManager.destroy();
  while (cleanup.length) cleanup.pop()();
});

const ref = (vp: PlanarViewport) => ({
  renderingEngineId: vp.renderingEngineId,
  viewportId: vp.id,
});

const basis = (vp: PlanarViewport, sliceIndex?: number) =>
  vp.getResolvedView({ sliceIndex }).getSliceBasis();

function framing(vp: PlanarViewport) {
  return {
    pan: vp.getPan().map((v) => +v.toFixed(4)),
    zoom: +vp.getZoom().toFixed(5),
    normal: basis(vp).viewPlaneNormal,
    up: basis(vp).viewUp,
    group: vp.getViewState().dimensionGroupNumber,
    edit: context.forViewport(vp).activeSegmentationId,
  };
}

async function frame() {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  );
}

async function move(vp: PlanarViewport, index: number) {
  await vp.setImageIdIndex(index);
  await frame();
}

async function phases(orientation: Enums.OrientationAxis) {
  const study = createStudy();
  cleanup.push(study.dispose);
  const views: PlanarViewport[] = [];
  for (const [index, plane] of [
    orientation,
    orientation,
    orientation === AXIAL ? CORONAL : AXIAL,
  ].entries()) {
    const ctx = await createPlanarViewport({
      skipDisplaySets: true,
      orientation: plane,
      width: 240,
      height: 240,
    });
    cleanup.push(ctx.cleanup);
    const { viewport } = ctx;
    await viewport.setDisplaySets({
      displaySetId: study.displaySetId,
      options: { orientation: plane, renderBackend: Enums.RenderBackends.CPU },
    });
    await viewport.ensureVolume();
    viewport.setViewState({ dimensionGroupNumber: index === 1 ? 20 : 10 });
    await renderAndWait(ctx.element, viewport);
    views.push(viewport);
  }
  for (const [i, vp] of views.slice(0, 2).entries()) {
    const segmentationId = 'mask-' + i;
    segmentation.addSegmentations([
      {
        segmentationId,
        source: {
          displaySetId: study.displaySetId,
          FrameOfReferenceUID: vp.getFrameOfReferenceUID(),
        },
        representation: {
          type: ToolEnums.SegmentationRepresentations.Contour,
          data: { annotationUIDsMap: new Map() },
        },
      },
    ]);
    cleanup.push(() => unload({ segmentationId }));
    context.forViewport(vp).configure({ activeSegmentationId: segmentationId });
  }
  return views;
}

function link(...views: PlanarViewport[]) {
  const sync = synchronizers.createImageSliceSynchronizer(utilities.uuidv4());
  for (const viewport of views) sync.add(ref(viewport));
  return sync;
}

test.each([AXIAL, CORONAL, SAGITTAL])(
  'links %s planes both ways across phases, independently of framing',
  async (plane) => {
    const [a, b, orthogonal] = await phases(plane);
    const last = a.getNumberOfSlices() - 1;
    if (plane !== AXIAL) {
      expect(a.getCurrentImageId()).toBeUndefined();
      expect(b.getCurrentImageId()).toBeUndefined();
    }
    const other = orthogonal.getSliceIndex();
    const initial = b.getSliceIndex();
    expect(framing(a)).toMatchObject({ group: 10, edit: 'mask-0' });
    expect(framing(b)).toMatchObject({ group: 20, edit: 'mask-1' });
    link(a, b, orthogonal);
    for (const change of [
      () => a.setPan([48, -12]),
      () => b.setZoom(1.5),
      () => a.setZoom(2, [32, 165]),
    ]) {
      change();
      await frame();
      expect(b.getSliceIndex()).toBe(initial);
      const frames = [framing(a), framing(b)];
      await move(a, last - 1);
      expect(b.getSliceIndex()).toBe(last - 1);
      expect(basis(b).sliceCenterWorld).toEqual(basis(a).sliceCenterWorld);
      await move(b, 1);
      expect(a.getSliceIndex()).toBe(1);
      expect(basis(a).sliceCenterWorld).toEqual(basis(b).sliceCenterWorld);
      expect([framing(a), framing(b)]).toEqual(frames);
      expect(orthogonal.getSliceIndex()).toBe(other);
      await move(b, initial);
    }
  }
);

test('keeps a pre-aligned offset between reconstructed slices', async () => {
  const [a, b] = await phases(CORONAL);
  await move(a, 17);
  await move(b, 23);
  a.setPan([25, 12]);
  b.setZoom(2, [28, 110]);
  utilities.calculateViewportsSpatialRegistration(a, b);
  link(a, b);
  await move(a, 21);
  expect(b.getSliceIndex()).toBe(27);
  await move(b, 30);
  expect(a.getSliceIndex()).toBe(24);
});

test('compares plane normals in the registered frame', async () => {
  const [a, b] = await phases(CORONAL);
  b.setOrientation(SAGITTAL);
  await renderAndWait(b.element, b);
  // The coronal plane at 22 maps to the sagittal plane at 13. Before
  // applying the registration their normals are perpendicular.
  expect(
    vec3.dot(basis(a).viewPlaneNormal, basis(b).viewPlaneNormal)
  ).toBeCloseTo(0);
  const matrix = mat4.fromTranslation(
    mat4.create(),
    basis(b, 13).sliceCenterWorld
  );
  mat4.rotateZ(matrix, matrix, Math.PI / 2);
  mat4.translate(
    matrix,
    matrix,
    vec3.negate(vec3.create(), basis(a, 22).sliceCenterWorld)
  );
  utilities.spatialRegistrationMetadataProvider.add(
    [b.id, a.id, b.renderingEngineId, a.renderingEngineId],
    matrix
  );
  const before = framing(b);
  link(a, b);
  await move(a, 22);
  expect(b.getSliceIndex()).toBe(13);
  expect(framing(b)).toEqual(before);
});

test('maps the center to the nearest tilted plane across unequal grids and a registration', async () => {
  const panes: PlanarViewport[] = [];
  for (const [i, spacing] of [1, 1.25].entries()) {
    const ctx = await createPlanarViewport({
      renderMode: 'canvasCpuSlice',
      orientation: CORONAL,
      stack: {
        name: 'spacing-' + i,
        rows: 64,
        columns: 64,
        sliceCount: 9,
        ySpacing: spacing,
      },
    });
    cleanup.push(ctx.cleanup);
    panes.push(ctx.viewport);
  }
  const [a, b] = panes;
  const angle = Math.PI / 18;
  b.setOrientation({
    viewPlaneNormal: [Math.sin(angle), Math.cos(angle), 0],
    viewUp: [0, 0, 1],
  });
  await renderAndWait(b.element, b);
  const translation: Types.Point3 = [0, 5, 0];
  utilities.spatialRegistrationMetadataProvider.add(
    [b.id, a.id, b.renderingEngineId, a.renderingEngineId],
    mat4.fromTranslation(mat4.create(), translation)
  );
  const sync = synchronizers.createImageSliceSynchronizer(utilities.uuidv4());
  sync.addSource(ref(a));
  sync.addTarget(ref(b));
  const normal = basis(b).viewPlaneNormal;
  const centers = Array.from(
    { length: b.getNumberOfSlices() },
    (_, i) => basis(b, i).sliceCenterWorld
  );
  const distance = (center: Types.Point3, point: Types.Point3) =>
    Math.abs(vec3.dot(normal, vec3.subtract(vec3.create(), point, center)));
  const point = vec3.add(
    vec3.create(),
    basis(a, 33).sliceCenterWorld,
    translation
  ) as Types.Point3;
  const nearest = centers.map((center) => distance(center, point));
  const expected = nearest.indexOf(Math.min(...nearest));
  expect(expected).toBeGreaterThan(0);
  expect(expected).toBeLessThan(centers.length - 1);
  b.setZoom(1.6);
  b.setPan([-27, 5]);
  const target = framing(b);
  for (const change of [
    () => {},
    () => a.setPan([110, 18]),
    () => a.setZoom(2),
    () => a.setZoom(3, [12, 80]),
  ]) {
    await move(a, 18);
    const before = b.getSliceIndex();
    change();
    await frame();
    expect(b.getSliceIndex()).toBe(before);
    await move(a, 33);
    expect(b.getSliceIndex()).toBe(expected);
    expect(distance(basis(b).sliceCenterWorld, point)).toBeCloseTo(
      Math.min(...nearest),
      4
    );
    expect(framing(b)).toEqual(target);
  }
});
