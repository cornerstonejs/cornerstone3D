import { describe, it, expect } from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkImageResliceMapper from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import vtkOpenGLHelper from '@kitware/vtk.js/Rendering/OpenGL/Helper';
import vtkOpenGLImageResliceMapper from '@kitware/vtk.js/Rendering/OpenGL/ImageResliceMapper';
import { extend } from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLImageResliceMapper';

/** An OpenGL node of a reslice mapper, with what its shader and uniforms read. */
function createNode(extendNode) {
  const publicAPI = {};
  const model = {};
  const image = vtkImageData.newInstance({ spacing: [1, 2, 3] });
  const mapper = vtkImageResliceMapper.newInstance();
  const actor = vtkImageSlice.newInstance();
  const cellBO = vtkOpenGLHelper.newInstance();
  const uniforms = {};
  const set = (name, value) => {
    uniforms[name] = value;
  };

  image.setDimensions(4, 5, 6);
  actor.setMapper(mapper);
  extendNode(publicAPI, model);
  Object.assign(model, {
    renderable: mapper,
    context: {},
    currentValidInputs: [{ imageData: image, inputIndex: 0 }],
    labelOutlineProperties: [],
    numberOfComponents: 1,
    scalarTextures: [{ getTextureUnit: () => 3 }],
  });
  cellBO.getCABO().setElementCount(6);
  cellBO.setProgram({
    getHandle: () => 1,
    isAttributeUsed: () => false,
    // Its shader has none for coincident surfaces.
    isUniformUsed: (name) => name !== 'coffset',
    setUniform3fv: set,
    setUniformf: set,
    setUniformi: set,
    setUniformMatrix: set,
  });

  return {
    publicAPI,
    model,
    /** The shader of a slab, after a build of its geometry. */
    shaderOf(thickness, geometry = 'Plane1Image2') {
      const shaders = { Vertex: null, Fragment: null, Geometry: null };

      mapper.setSlabThickness(thickness);
      model.resliceGeomUpdateString = geometry;
      publicAPI.buildShaders(shaders, undefined, actor);

      return shaders;
    },
    needsAnotherShader(thickness) {
      mapper.setSlabThickness(thickness);

      return publicAPI.getNeedToRebuildShaders(cellBO, undefined, actor);
    },
    /** The uniforms that a draw sets, with nothing built since the last one. */
    uniformsOfDraw({ isNewShader = false } = {}) {
      publicAPI.setMapperShaderParameters(cellBO, undefined, actor);
      Object.keys(uniforms).forEach((name) => delete uniforms[name]);

      if (isNewShader) {
        cellBO.getShaderSourceTime().modified();
      }
      publicAPI.setMapperShaderParameters(cellBO, undefined, actor);

      return Object.keys(uniforms).sort();
    },
  };
}

const MAPPER_UNIFORMS = [
  'WCTCMatrix0',
  'slabThickness',
  'slabTrapezoid',
  'slabType',
  'spacing',
  'vboScaling',
  'volumeTexture[0]',
];

/**
 * What `shareShaderPrograms` of vtkStreamingOpenGLImageResliceMapper.js works
 * around and builds on. It overrides members of vtk.js, so an update can break
 * it without an error. When one of the first two tests fails, look whether
 * vtk.js shares the programs of its reslice mappers now, and remove the
 * workaround then. The tests below it, and slabThicknessDrag.browser.test.ts,
 * tell whether the shaders are still shared and the pictures right.
 */
describe('the reslice mapper of vtk.js', () => {
  const create = () => createNode(vtkOpenGLImageResliceMapper.extend);

  it('names itself and its geometry in a comment of the vertex shader, the only difference between two mappers', () => {
    const [one, two] = [create(), create()].map((node, index) => {
      const geometry = `Plane${index}Image${index}`;
      const { Vertex, Fragment } = node.shaderOf(20, geometry);
      const comment = `\n//${node.publicAPI.getMTime()}${geometry}\n`;

      expect(Vertex.split(comment)).toHaveLength(2);

      return { Vertex: Vertex.replace(comment, '\n'), Fragment };
    });

    expect(one).toEqual(two);
  });

  it('sets the uniforms of a mapper after a build only, all of them', () => {
    const node = create();

    expect(node.uniformsOfDraw()).toEqual([]);
    expect(node.uniformsOfDraw({ isNewShader: true })).toEqual(MAPPER_UNIFORMS);
  });

  it('has the thickness of a slab as a uniform', () => {
    const node = create();
    const slab = node.shaderOf(20);

    expect(slab.Fragment).toContain('uniform float slabThickness;');
    expect(node.shaderOf(30)).toEqual(slab);
    expect(node.shaderOf(0)).not.toEqual(slab);
  });
});

describe('the reslice mapper of Cornerstone', () => {
  const create = () => createNode(extend);

  it('has one shader for all mappers, geometries and thicknesses of a slab, and another for a plane', () => {
    const node = create();
    const slab = node.shaderOf(20, 'Plane1Image2Slab20');
    const plane = node.shaderOf(0, 'Plane1Image2');

    expect(node.shaderOf(30, 'Plane3Image2Slab30')).toEqual(slab);
    expect(create().shaderOf(12.5, 'Plane4Image5Slab12.5')).toEqual(slab);
    expect(create().shaderOf(0, 'Plane6Image5')).toEqual(plane);
    expect(plane).not.toEqual(slab);
  });

  it('writes its shader again between a plane and a slab, and not for another thickness', () => {
    const node = create();

    expect(
      [0, 0, 20, 30, 12.5, 0, 0, 8].map((thickness) =>
        node.needsAnotherShader(thickness)
      )
    ).toEqual([true, false, true, false, false, true, false, true]);
  });

  it('sets the uniforms of the mapper at each draw, since another mapper can use the program in between', () => {
    expect(create().uniformsOfDraw()).toEqual(MAPPER_UNIFORMS);
  });
});
