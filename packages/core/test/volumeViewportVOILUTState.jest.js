import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import VolumeViewport3D from '../src/RenderingEngine/Viewports/Volume3D/VolumeViewport3D';
import {
  applyVolume3DAppearance,
  forgetVolume3DAppearance,
  readVolume3DVOILUTState,
} from '../src/RenderingEngine/Viewports/Volume3D/applyVolume3DAppearance';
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

describe('The appearance that a 3D volume remembers', () => {
  it('has the colours of a preset in place of the sequence of the file', () => {
    const { ct } = makeViewport(VolumeViewport3D);

    applyVolume3DAppearance(ct);
    expect(readVolume3DVOILUTState(ct, {})).toEqual(sequence);
    expect(readVolume3DVOILUTState(ct, { preset: 'CT-Bone' })).toEqual({
      ...sequence,
      voiLUTSequenceApplied: false,
    });
  });

  it('is built anew after it was forgotten, also where nothing differs', () => {
    const { ct } = makeViewport(VolumeViewport3D);
    const property = ct.actor.getProperty();

    applyVolume3DAppearance(ct);
    // The application changes the curve, which no appearance knows about.
    property.setRGBTransferFunction(0, vtkColorTransferFunction.newInstance());

    const replaced = property.getRGBTransferFunction(0);

    applyVolume3DAppearance(ct);
    expect(property.getRGBTransferFunction(0)).toBe(replaced);
    forgetVolume3DAppearance(ct);
    applyVolume3DAppearance(ct);
    expect(property.getRGBTransferFunction(0)).not.toBe(replaced);
    expect(property.getRGBTransferFunction(0).getRedValue(1)).toBeCloseTo(
      64 / 255
    );
  });
});

describe('3D appearance changes preserve the complete colour transform', () => {
  const voiRange = { lower: 0, upper: 1000 };
  const sample = (actor, x) => {
    const tf = actor.getProperty().getRGBTransferFunction(0);
    return [tf.getRedValue(x), tf.getGreenValue(x), tf.getBlueValue(x)];
  };

  it('keeps inversion when replacing the VOI curve in either direction', () => {
    const rendering = makeRendering('ct', { defaultVOIRange: voiRange });
    applyVolume3DAppearance(rendering);
    for (const voiLUTFunction of ['SIGMOID', 'LINEAR']) {
      const props = { voiRange, invert: true, voiLUTFunction };
      applyVolume3DAppearance(rendering, props);
      const fresh = makeRendering('fresh');
      applyVolume3DAppearance(fresh, props);
      expect(sample(rendering.actor, 0)[0]).toBeGreaterThan(0.8);
      expect(sample(rendering.actor, 1000)[0]).toBeLessThan(0.2);
      expect(sample(rendering.actor, 250)).toEqual(sample(fresh.actor, 250));
    }
  });
  it('keeps the selected colormap through a VOI change, including invert', () => {
    const rendering = makeRendering('ct', { defaultVOIRange: voiRange });
    const props = {
      voiRange,
      colormap: { name: 'hsv' },
      voiLUTFunction: 'LINEAR',
    };
    applyVolume3DAppearance(rendering, props);
    const before = sample(rendering.actor, 250);
    expect(Math.max(...before) - Math.min(...before)).toBeGreaterThan(0.9);
    applyVolume3DAppearance(rendering, { ...props, voiLUTFunction: 'SIGMOID' });
    expect(sample(rendering.actor, 250)).toEqual(before);
    applyVolume3DAppearance(rendering, { ...props, invert: true });
    sample(rendering.actor, 250).forEach((v, i) =>
      expect(v).toBeCloseTo(1 - before[i])
    );
  });
  it('maps a threshold to distinct colors without changing the public range', () => {
    const rendering = makeRendering('ct');
    const props = {
      voiRange: { lower: 100, upper: 100 },
      colormap: { name: 'Grayscale' },
    };
    applyVolume3DAppearance(rendering, props);
    expect(sample(rendering.actor, 90)).toEqual([0, 0, 0]);
    expect(sample(rendering.actor, 110)).toEqual([1, 1, 1]);
    expect(rendering.appliedAppearance.voiRange).toEqual({
      lower: 100,
      upper: 100,
    });
  });
});
