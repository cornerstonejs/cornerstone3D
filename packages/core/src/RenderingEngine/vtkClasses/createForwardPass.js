import macro from '@kitware/vtk.js/macros';
import vtkForwardPass from '@kitware/vtk.js/Rendering/OpenGL/ForwardPass';
import vtkTranslucentPass from '@kitware/vtk.js/Rendering/OpenGL/OrderIndependentTranslucentPass';

// Both accumulation buffers have exactly the size and origin of the output.
// A screen-space copy has no need for interpolated UVs. On the Galaxy S24
// the top-left triangle reproduced the texels on the diagonal, including
// the parts of an overlay that were supposed to be transparent. Fetch the
// same pixel from both attachments, including in a tiled render window.
// Keep vtk.js's weighted blend and alpha convention unchanged.
const vertex = `//VTK::System::Dec
attribute vec4 vertexDC;
void main() { gl_Position = vertexDC; }
`;
const fragment = `//VTK::System::Dec
uniform highp sampler2D translucentRGBATexture;
uniform highp sampler2D translucentRTexture;
//VTK::Output::Dec
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 color = texelFetch(translucentRGBATexture, pixel, 0);
  float weight = texelFetch(translucentRTexture, pixel, 0).r;
  gl_FragData[0] = vec4(color.rgb / max(weight, 0.01), 1.0 - color.a);
}
`;

function extend(publicAPI, model, initialValues) {
  vtkTranslucentPass.extend(publicAPI, model, initialValues);
  publicAPI.createCopyShader = (view) => {
    model.copyShader = view
      .getShaderCache()
      .readyShaderProgramArray(vertex, fragment, '');
  };
  publicAPI.createVBO = (view) => {
    model.tris.setOpenGLRenderWindow(view);
    publicAPI.createVertexBuffer();
    const buffer = model.tris.getCABO();
    buffer.bind();
    if (
      !model.copyVAO.addAttributeArray(
        model.copyShader,
        buffer,
        'vertexDC',
        buffer.getVertexOffset(),
        buffer.getStride(),
        view.getContext().FLOAT,
        3,
        false
      )
    ) {
      throw new Error('Could not bind the translucent pass quad');
    }
  };
}

const newTranslucentPass = macro.newInstance(
  extend,
  'vtkPixelAlignedTranslucentPass'
);

export function createForwardPass() {
  return vtkForwardPass.newInstance({ translucentPass: newTranslucentPass() });
}
