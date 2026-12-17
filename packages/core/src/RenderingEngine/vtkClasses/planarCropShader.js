import { beforeClipping } from './pixelCenterShader';
import { getPlanarCrop } from '../Viewports/Planar/planarCrop';

/** Add a crop to the two slice mappers only while it is requested.
 * Moving the box changes uniforms, without rebuilding the program.
 */
export function installPlanarCropShader(api, model) {
  const {
    getNeedToRebuildShaders,
    replaceShaderValues,
    setMapperShaderParameters,
  } = api;
  let usingCrop = false;
  api.getNeedToRebuildShaders = (...args) =>
    getNeedToRebuildShaders(...args) ||
    usingCrop !== !!getPlanarCrop(model.renderable);
  api.replaceShaderValues = (shaders, ...args) => {
    replaceShaderValues(shaders, ...args);
    usingCrop = !!getPlanarCrop(model.renderable);
    if (!usingCrop) return;
    const main = /void\s+main\s*\([^)]*\)\s*\{/;
    const position = /gl_Position\s*=\s*[^;]+;/;
    if (
      !main.test(shaders.Vertex) ||
      !position.test(shaders.Vertex) ||
      !main.test(shaders.Fragment)
    ) {
      throw new Error('Missing planar crop shader anchor');
    }
    const uv = 'varying vec2 csCropPosition;\n';
    shaders.Vertex = shaders.Vertex.replace(main, uv + '$&').replace(
      position,
      '$&\ncsCropPosition = vec2(0.5) + vec2(0.5,-0.5) * gl_Position.xy / gl_Position.w;'
    );
    shaders.Fragment = shaders.Fragment.replace(
      main,
      uv +
        `
      uniform vec3 csCropPlanes[6];
      uniform int csCropOutside;
      $&`
    );
    shaders.Fragment = beforeClipping(
      shaders.Fragment,
      `
      bool insideBox = true;
      for (int i=0; i<6; ++i) {
        if (dot(csCropPlanes[i], vec3(csCropPosition,1.0)) < 0.0) insideBox=false;
      }
      if (insideBox == (csCropOutside != 0)) discard;
    `
    );
  };
  api.setMapperShaderParameters = (cellBO, ...args) => {
    setMapperShaderParameters(cellBO, ...args);
    if (!usingCrop) return;
    const crop = getPlanarCrop(model.renderable);
    const program = cellBO.getProgram();
    program.setUniform3fv('csCropPlanes', crop.equations);
    program.setUniformi('csCropOutside', crop.outside ? 1 : 0);
  };
}
