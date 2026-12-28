import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import { GeometryType, InterpolationType } from '../src/enums';
import { applyPlanarVolumeAppearance } from '../src/RenderingEngine/Viewports/Planar/planarVolumeAppearance';
import { applyVolume3DAppearance } from '../src/RenderingEngine/Viewports/Volume3D/applyVolume3DAppearance';
import { VtkGeometry3DRenderPath } from '../src/RenderingEngine/Viewports/Volume3D/VtkGeometry3DRenderPath';
import { sampleDistanceOf } from '../src/RenderingEngine/helpers/createVolumeMapper';

// An override that goes, by a reset or a key given as undefined, gives back
// the look of the data. The pictures are in appearanceAndFit.browser.test.ts.

const { LINEAR, NEAREST, FAST_LINEAR } = InterpolationType;

describe('The interpolation of a slice of a volume', () => {
  function makeSlice() {
    const actor = vtkImageSlice.newInstance();
    const mapper = vtkImageMapper.newInstance();

    return {
      apply: (props, defaultInterpolationType) =>
        applyPlanarVolumeAppearance({
          actor,
          mapper,
          props,
          defaultInterpolationType,
        }),
      interpolation: () => actor.getProperty().getInterpolationType(),
    };
  }

  it('is the default one again without an override', () => {
    const { apply, interpolation } = makeSlice();

    apply({ interpolationType: NEAREST }, LINEAR);
    expect(interpolation()).toBe(NEAREST);
    apply({}, LINEAR);
    expect(interpolation()).toBe(LINEAR);
    apply({ interpolationType: NEAREST }, LINEAR);
    apply(undefined, LINEAR);
    expect(interpolation()).toBe(LINEAR);
  });

  it('is that of the style for a mask, which has no default', () => {
    const { apply, interpolation } = makeSlice();

    apply({ interpolationType: NEAREST });
    apply({ visible: false });
    apply({});
    expect(interpolation()).toBe(NEAREST);
  });
});

describe('The look of a 3D volume', () => {
  function makeRendering() {
    const actor = vtkVolume.newInstance();
    const mapper = vtkVolumeMapper.newInstance();
    const imageData = vtkImageData.newInstance({ spacing: [1, 1, 1] });

    imageData.setDimensions([8, 8, 8]);
    imageData.set({ voxelManager: { getRange: () => [0, 100] } }, true);
    mapper.setInputData(imageData);
    mapper.setSampleDistance(sampleDistanceOf(imageData));
    actor.setMapper(mapper);

    const rendering = {
      renderMode: 'vtkVolume3d',
      actor,
      mapper,
      defaultVOIRange: { lower: 0, upper: 100 },
    };

    return {
      mapper,
      property: actor.getProperty(),
      apply: (props) => applyVolume3DAppearance(rendering, props),
      // As the viewport does when an override goes.
      reset: (props) => {
        rendering.appliedAppearance = undefined;
        applyVolume3DAppearance(rendering, props);
      },
    };
  }

  it('is that of the mount after a reset of the interpolation and the sampling', () => {
    const { apply, mapper, property, reset } = makeRendering();
    const distance = mapper.getSampleDistance();

    apply({ interpolationType: NEAREST, sampleDistanceMultiplier: 4 });
    expect(property.getInterpolationType()).toBe(NEAREST);
    expect(mapper.getSampleDistance()).toBeCloseTo(4 * distance, 6);
    reset({ sampleDistanceMultiplier: 4 });
    expect(property.getInterpolationType()).toBe(FAST_LINEAR);
    expect(mapper.getSampleDistance()).toBeCloseTo(4 * distance, 6);
    reset({});
    expect(mapper.getSampleDistance()).toBeCloseTo(distance, 6);
  });

  it('is that of the preset while one is set', () => {
    const { apply, property, reset } = makeRendering();

    property.setInterpolationType(LINEAR);
    apply({ preset: 'CT-Bone', interpolationType: NEAREST });
    expect(property.getInterpolationType()).toBe(NEAREST);
    reset({ preset: 'CT-Bone' });
    expect(property.getInterpolationType()).toBe(FAST_LINEAR);
    reset({});
    expect(property.getInterpolationType()).toBe(LINEAR);
  });

  it('keeps a sample distance that no appearance set', () => {
    const { apply, mapper, reset } = makeRendering();

    apply({});
    mapper.setSampleDistance(3);
    apply({ opacity: 0.5 });
    reset({});
    expect(mapper.getSampleDistance()).toBe(3);
  });
});

describe('The look of a geometry', () => {
  /** Mounts a mesh of one actor in a viewport of its own. */
  async function mountMesh(actor) {
    const attachment = await new VtkGeometry3DRenderPath().addData(
      {
        viewport: { options: {}, element: document.createElement('div') },
        display: { requestRender() {} },
        vtk: {
          canvas: document.createElement('canvas'),
          renderer: vtkRenderer.newInstance(),
        },
      },
      {
        type: 'geometry',
        geometry: {
          id: 'mesh',
          type: GeometryType.MESH,
          data: { actors: [actor] },
        },
      },
      { renderMode: 'vtkGeometry3d' }
    );

    return attachment.updateAppearance;
  }

  function makeActor() {
    const actor = vtkActor.newInstance();

    actor.getProperty().setColor(1, 0, 0);
    actor.getProperty().setOpacity(0.9);

    return {
      actor,
      look: () => {
        const property = actor.getProperty();

        return [...property.getColor(), property.getOpacity()];
      },
    };
  }

  it('gets back its colour and its opacity, each on its own', async () => {
    const { actor, look } = makeActor();
    const apply = await mountMesh(actor);

    apply({ color: [0, 0, 255], opacity: 0.5 });
    apply({ color: [0, 255, 0], opacity: 0.2 });
    expect(look()).toEqual([0, 1, 0, 0.2]);
    apply({ opacity: 0.2 });
    expect(look()).toEqual([1, 0, 0, 0.2]);
    apply({});
    expect(look()).toEqual([1, 0, 0, 0.9]);
    apply(undefined);
    expect(look()).toEqual([1, 0, 0, 0.9]);
  });

  it('gets back what the application gave the actor before the override', async () => {
    const { actor, look } = makeActor();
    const apply = await mountMesh(actor);

    apply({ color: [0, 0, 255] });
    apply({});
    actor.getProperty().setColor(0, 1, 1);
    apply({ visible: false });
    expect(look()).toEqual([0, 1, 1, 0.9]);
    apply({ color: [0, 0, 255] });
    apply({});
    expect(look()).toEqual([0, 1, 1, 0.9]);
  });

  it('gets back its own look when two viewports override a shared actor', async () => {
    const { actor, look } = makeActor();
    const [left, right] = [await mountMesh(actor), await mountMesh(actor)];

    left({ color: [0, 0, 255] });
    right({ opacity: 0.5 });
    right({});
    expect(look()).toEqual([0, 0, 1, 0.9]);
    right({ color: [0, 255, 0] });
    left({});
    right({});
    expect(look()).toEqual([1, 0, 0, 0.9]);
  });
});
