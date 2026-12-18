const gl = document.createElement('canvas').getContext('webgl2');
const info = gl?.getExtension('WEBGL_debug_renderer_info');
const renderer =
  gl && gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
console.log(
  'Mobile smoke',
  navigator.userAgent,
  'DPR',
  devicePixelRatio,
  'WebGL2',
  renderer
);
if (!gl) throw new Error('WebGL2 unavailable on the runner');
gl.getExtension('WEBGL_lose_context')?.loseContext();
if (devicePixelRatio < 2 || navigator.maxTouchPoints < 1)
  throw new Error('Expected a high-density touch device');
export { renderer };
