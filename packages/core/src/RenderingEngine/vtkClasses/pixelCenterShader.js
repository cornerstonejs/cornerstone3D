/**
 * Interpolate the scalar image at the fragment centre on both 2D and 3D
 * texture paths. A rasterizer with four subpixel bits can round a projected
 * corner by 1/32 pixel. On a small or rotated image that can move the
 * interpolated value across a sharp edge. Carry the original clip position
 * along and use the local gradients to undo the screen displacement.
 */
export function addPixelCenterShader(shaders, vectorType) {
  const position = /gl_Position\s*=\s*[^;]+;/;
  if (!position.test(shaders.Vertex)) {
    throw new Error('Missing projected position in the slice shader');
  }
  const clip = 'varying highp vec3 cs3dClip;\n';
  shaders.Vertex = shaders.Vertex.replace(
    'void main(',
    clip + 'void main('
  ).replace(position, '$&\ncs3dClip = gl_Position.xyw;');
  shaders.Fragment = shaders.Fragment.replace(
    'void main(',
    clip +
      `
    uniform highp vec4 cs3dViewport;
    highp ${vectorType} cs3dPixelCenter(highp ${vectorType} value) {
      highp vec2 projected = (cs3dClip.xy / cs3dClip.z * 0.5 + 0.5) * cs3dViewport.zw;
      highp vec2 delta = gl_FragCoord.xy - cs3dViewport.xy - projected;
      return value + (dFdx(value) * delta.x + dFdy(value) * delta.y);
    }
    void main(`
  );
}

/** The active tile may occupy just part of the shared drawing buffer. */
export function setPixelCenterViewport(program, renderer) {
  if (!program.isUniformUsed('cs3dViewport')) return;
  const { lowerLeftU, lowerLeftV, usize, vsize } =
    renderer.getTiledSizeAndOrigin();
  program.setUniform4f('cs3dViewport', lowerLeftU, lowerLeftV, usize, vsize);
}
