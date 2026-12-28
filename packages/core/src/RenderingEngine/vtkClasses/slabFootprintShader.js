import { beforeClipping } from './pixelCenterShader';
import { FOOTPRINT_EDGES } from '../../internal/slabFootprint';

/**
 * Clips the image of a slab to its footprint: the pixels whose ray crosses the
 * volume. The six clip planes of vtk.js give the cut of the volume with the
 * plane, and a slab shows more than that. The edges come with the slice, as
 * the field `slabFootprint` of the vtkImageMapper
 * (`mapper.set({ slabFootprint }, true)`), in pixels of the image. A move of
 * the plane changes uniforms, without rebuilding the program.
 */
export function installSlabFootprintShader(api, model) {
  const {
    getNeedToRebuildShaders,
    replaceShaderValues,
    setMapperShaderParameters,
  } = api;
  const getFootprint = () =>
    model.renderable?.getReferenceByName?.('slabFootprint');
  let usesFootprint = false;

  api.getNeedToRebuildShaders = (...args) =>
    getNeedToRebuildShaders(...args) || usesFootprint !== !!getFootprint();

  api.replaceShaderValues = (shaders, ...args) => {
    replaceShaderValues(shaders, ...args);
    usesFootprint = !!getFootprint();

    if (!usesFootprint) {
      return;
    }

    if (!shaders.Fragment.includes('varying vec2 tcoordVCVSOutput;')) {
      throw new Error('Missing slab footprint shader anchor');
    }

    shaders.Fragment = beforeClipping(
      shaders.Fragment.replace(
        'varying vec2 tcoordVCVSOutput;',
        `$&\nuniform highp vec3 csSlabFootprint[${FOOTPRINT_EDGES}];`
      ),
      `for (int edge = 0; edge < ${FOOTPRINT_EDGES}; edge++) {
        if (dot(csSlabFootprint[edge], vec3(tcoordVCVSOutput, 1.0)) < 0.0) discard;
      }`
    );
  };

  api.setMapperShaderParameters = (cellBO, ...args) => {
    setMapperShaderParameters(cellBO, ...args);

    if (!usesFootprint) {
      return;
    }

    const footprint = getFootprint();
    const [width, height] = model.currentInput.getDimensions();
    const edges = new Float32Array(footprint.length);

    // From the pixel (column, row), with its centre on a whole number, to the
    // coordinates of the texture.
    for (let at = 0; at < edges.length; at += 3) {
      const [a, b, c] = footprint.subarray(at, at + 3);

      edges.set([a * width, b * height, c - (a + b) / 2], at);
    }

    cellBO.getProgram().setUniform3fv('csSlabFootprint', edges);
  };
}
