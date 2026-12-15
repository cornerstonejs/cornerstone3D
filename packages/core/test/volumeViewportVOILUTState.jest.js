import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import VolumeViewport3D from '../src/RenderingEngine/Viewports/Volume3D/viewport3D';
import { applyVolume3DAppearance } from '../src/RenderingEngine/Viewports/Volume3D/applyVolume3DAppearance';
import PlanarViewport from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';

const lut = { firstValueMapped: 0, numBitsPerEntry: 8, lut: [0, 64, 255] };
const defaultVOIRange = { lower: 0, upper: 2 };
const sequence = { VOILUTFunction: 'LINEAR', voiLUTSequenceApplied: true };
const sigmoid = { VOILUTFunction: 'SIGMOID', voiLUTSequenceApplied: false };

function makeRendering(volumeId, defaults) {
  const actor = vtkVolume.newInstance();
  const mapper = vtkVolumeMapper.newInstance();
  const data = vtkImageData.newInstance();
  data.set({ voxelManager: { getRange: () => [0, 2] } }, true);
  mapper.setInputData(data);
  actor.setMapper(mapper);
  return {
    renderMode: 'vtkVolume3d',
    imageVolume: { volumeId },
    actor,
    mapper,
    defaultVOIRange,
    ...defaults,
  };
}

function makeViewport(Viewport) {
  const view = Object.create(Viewport.prototype);
  const bindings = new Map();
  function mount(id, volumeId, defaults) {
    const rendering = makeRendering(volumeId, defaults);
    bindings.set(id, { data: { id }, rendering });
    return rendering;
  }
  const ct = mount('ct', 'ct-volume', { defaultVOILUT: lut });
  const pt = mount('pt', 'pt-volume', { defaultVOILUTFunction: 'SIGMOID' });
  Object.assign(view, {
    bindings,
    getCurrentBinding: () => bindings.get('ct'),
    getSourceDisplaySetId: () => 'ct',
    getDisplaySetIdForVolumeId: (id) =>
      [...bindings.values()].find(
        (b) => b.rendering.imageVolume.volumeId === id
      )?.data.id,
    getDisplaySetAppearance: (id) =>
      bindings.get(id)?.rendering.appliedAppearance,
  });
  return { view, mount, ct, pt };
}

describe.each([PlanarViewport, VolumeViewport3D])(
  '%p volume VOI state',
  (Viewport) => {
    it('reports a separate state for each display set before any edits', () => {
      const { view } = makeViewport(Viewport);
      expect(view.getVOILUTState()).toEqual(sequence);
      expect(view.getVOILUTState('ct')).toEqual(sequence);
      expect(view.getVOILUTState('pt-volume')).toEqual(sigmoid);
      expect(view.getVOILUTState('unknown')).toBeUndefined();
    });

    it('reads overrides of the requested volume, leaving the other volume alone', () => {
      const { view, ct } = makeViewport(Viewport);
      ct.appliedAppearance = { useVOILUTSequence: false };
      expect(view.getVOILUTState('ct-volume').voiLUTSequenceApplied).toBe(
        false
      );
      expect(view.getVOILUTState('pt')).toEqual(sigmoid);
      ct.appliedAppearance = { voiLUTFunction: 'SIGMOID' };
      expect(view.getVOILUTState()).toEqual(sigmoid);
      ct.appliedAppearance.useVOILUTSequence = true;
      expect(view.getVOILUTState().voiLUTSequenceApplied).toBe(true);
      ct.appliedAppearance.colormap = { name: 'hsv' };
      expect(view.getVOILUTState().voiLUTSequenceApplied).toBe(false);
      ct.appliedAppearance = undefined;
      expect(view.getVOILUTState()).toEqual(sequence);
    });

    it('reports a sequence replaced by the application on one actor and restores it on reset', () => {
      const { view, ct } = makeViewport(Viewport);
      applyVolume3DAppearance(ct);
      expect(view.getVOILUTState()).toEqual(sequence);
      const property = ct.actor.getProperty();
      const replacement = vtkColorTransferFunction.newInstance();
      replacement.addRGBPoint(0, 1, 0, 0);
      replacement.addRGBPoint(2, 0, 1, 0);
      property.setRGBTransferFunction(0, replacement);
      expect(view.getVOILUTState('ct-volume')).toEqual({
        ...sequence,
        voiLUTSequenceApplied: false,
      });
      expect(view.getVOILUTState('pt-volume')).toEqual(sigmoid);
      ct.appliedAppearance = undefined;
      applyVolume3DAppearance(ct);
      expect(view.getVOILUTState()).toEqual(sequence);
      expect(property.getRGBTransferFunction(0).getRedValue(1)).toBeCloseTo(
        64 / 255
      );
    });

    it('uses the new data after replacement even with another overlay mounted', () => {
      const { view, ct, mount } = makeViewport(Viewport);
      ct.appliedAppearance = { useVOILUTSequence: false };
      mount('seg', 'seg-volume', {});
      mount('ct', 'ct-next', { defaultVOILUTFunction: 'SIGMOID' });
      expect(view.getVOILUTState('ct-volume')).toBeUndefined();
      expect(view.getVOILUTState()).toEqual(sigmoid);
      mount('ct', 'ct-other', { defaultVOILUT: lut });
      expect(view.getVOILUTState()).toEqual(sequence);
    });
  }
);

it('evaluates a proposed planar appearance without changing the actor or mounted state', () => {
  const { view, ct } = makeViewport(PlanarViewport);
  applyVolume3DAppearance(ct);
  const property = ct.actor.getProperty();
  const original = property.getRGBTransferFunction(0);
  expect(view.getVOILUTState('ct', { voiLUTFunction: 'SIGMOID' })).toEqual(
    sigmoid
  );
  expect(
    view.getVOILUTState('ct-volume', { useVOILUTSequence: false })
  ).toEqual({ ...sequence, voiLUTSequenceApplied: false });
  expect(view.getVOILUTState()).toEqual(sequence);
  expect(property.getRGBTransferFunction(0)).toBe(original);
  const custom = vtkColorTransferFunction.newInstance();
  property.setRGBTransferFunction(0, custom);
  expect(view.getVOILUTState('ct').voiLUTSequenceApplied).toBe(false);
  expect(view.getVOILUTState('ct', {})).toEqual(sequence);
  expect(property.getRGBTransferFunction(0)).toBe(custom);
  expect(view.getVOILUTState('missing', {})).toBeUndefined();
});

describe('3D renderer and the reported VOI state', () => {
  it('rescales a sequence, allows choosing a window and puts the original nodes back on reset', () => {
    const { view, ct } = makeViewport(VolumeViewport3D);
    const curve = () => ct.actor.getProperty().getRGBTransferFunction(0);
    applyVolume3DAppearance(ct);
    expect(curve().getRedValue(1)).toBeCloseTo(64 / 255);
    applyVolume3DAppearance(ct, { voiRange: { lower: 0, upper: 100 } });
    expect(curve().getRedValue(50)).toBeCloseTo(64 / 255);
    applyVolume3DAppearance(ct, { useVOILUTSequence: false });
    expect(curve().getRedValue(1)).toBeCloseTo(0.5);
    expect(view.getVOILUTState().voiLUTSequenceApplied).toBe(false);
    applyVolume3DAppearance(ct, {});
    expect(curve().getRedValue(1)).toBeCloseTo(64 / 255);
    expect(view.getVOILUTState()).toEqual(sequence);
  });

  it('keeps the curve of the file until the user chooses a different function', () => {
    const { view, pt } = makeViewport(VolumeViewport3D);
    const curve = () => pt.actor.getProperty().getRGBTransferFunction(0);
    applyVolume3DAppearance(pt);
    expect(curve().getSize()).toBeGreaterThan(2);
    applyVolume3DAppearance(pt, { voiLUTFunction: 'LINEAR' });
    expect(curve().getSize()).toBe(2);
    expect(view.getVOILUTState('pt-volume').VOILUTFunction).toBe('LINEAR');
    applyVolume3DAppearance(pt, {});
    expect(view.getVOILUTState('pt-volume')).toEqual(sigmoid);
    expect(curve().getSize()).toBeGreaterThan(2);
  });
});
