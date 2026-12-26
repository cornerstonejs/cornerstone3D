/**
 * The color of a sample in the volume shader of vtk.js, from its start to the end
 * of a sample of nearly no opacity.
 */
const COLOR_OF_SAMPLE = `vec4 getColorForDependentComponents(vec4 tValue, vec3 posVC, vec3 posIS) {
  #if defined(EnabledGradientOpacity) || vtkNumberOfLights > 0
    // use component 3 of the opacity texture as getTextureValue() sets alpha to
    // the opacity value
    vec3 scalarInterp[2];
    vec4 normal0 = computeNormalForDensity(posIS, scalarInterp, 3);
    float gradientOpacity = computeGradientOpacityFactor(normal0.a, 0);
  #endif

  // get color and opacity
  #if vtkNumberOfComponents == 1
    vec3 tColor = getColorFromTexture(tValue.r, 0, 0.5);
    float alpha = getOpacityFromTexture(tValue.r, 0, 0.5);
  #endif
  #if vtkNumberOfComponents == 2
    vec3 tColor = vec3(tValue.r * volume.colorTextureScale[0] +
                  volume.colorTextureShift[0]);
    float alpha = getOpacityFromTexture(tValue.a, 1, 0.5);
  #endif
  #if vtkNumberOfComponents == 3
      vec3 tColor = tValue.rgb * volume.colorTextureScale.rgb +
              volume.colorTextureShift.rgb;
      float alpha = getOpacityFromTexture(tValue.a, 0, 0.5);
  #endif
  #if vtkNumberOfComponents == 4
      vec3 tColor = tValue.rgb * volume.colorTextureScale.rgb +
              volume.colorTextureShift.rgb;
      float alpha = getOpacityFromTexture(tValue.a, 3, 0.5);
  #endif

  // Apply gradient opacity
  #if defined(EnabledGradientOpacity)
    alpha *= gradientOpacity;
  #endif

  #if vtkNumberOfComponents == 1
    if (alpha < EPSILON) {
      return vec4(0.0);
    }`;

const OPACITY_OF_SAMPLE = 'getOpacityFromTexture(tValue.r, 0, 0.5);';

/** The same, but a sample without opacity ends before its gradient is read. */
const COLOR_OF_SAMPLE_BY_OPACITY = COLOR_OF_SAMPLE.replace(
  `float alpha = ${OPACITY_OF_SAMPLE}`,
  'float alpha = opacityOfSample;'
).replace(
  '{\n',
  `{
  float opacityOfSample = ${OPACITY_OF_SAMPLE}
  if (opacityOfSample == 0.0) {
    return vec4(0.0);
  }

`
);

/**
 * Asks for the opacity of a sample before its gradient, in the shader of a
 * volume with light and one value for each voxel.
 *
 * For the light, vtk.js reads the six voxels around each sample, and leaves out
 * the sample after that when it has no opacity. In most presets that is most
 * samples: the air, and for bone all the soft tissue too. The gradient only
 * scales the opacity by a number, so a sample of opacity 0 adds nothing, whatever
 * its gradient is. The mapper asks for this only when that number is finite.
 *
 * This holds for the text above. When a new vtk.js, an application or a render
 * pass has another text there, the shader stays as it is.
 */
export function skipGradientOfClearSamples(shader) {
  const parts = shader.split(COLOR_OF_SAMPLE);

  return parts.length === 2 ? parts.join(COLOR_OF_SAMPLE_BY_OPACITY) : shader;
}

/** The uniform with the largest number of samples of a ray. */
export const SAMPLE_LIMIT_UNIFORM = 'cornerstoneMaximumNumberOfSamples';

const SAMPLE_LIMIT = 'vtkMaximumNumberOfSamples';
/**
 * vtk.js keeps a program for each text, with the last values of its uniforms. With
 * this line, no shader of an application gets ours. It is the same on every page,
 * so that the browser finds the program of the last visit.
 */
const OWN_PROGRAM =
  '// Cornerstone sets the number of samples: volumeFragmentShader.js';
/** A uniform can be the limit of a loop, but not all that a constant can be. */
const COMMENT_OR_LOOP = new RegExp(
  `^\\s*(//.*|for \\(int (\\w) = 0; \\2 < ${SAMPLE_LIMIT}( / 2)?; \\+\\+\\2\\) {)$`
);
const LARGEST_INT = 2147483647;

/**
 * Takes the largest number of samples of a ray out of the finished shader of a
 * volume, where vtk.js has it as a constant, and puts a uniform there. So the
 * volumes of all sizes and all sample distances have the same shader.
 *
 * @returns The shader and the number for the uniform. A shader that uses the
 *   constant for something else than its loops stays as it is, without a number.
 */
export function takeSampleLimit(shader) {
  const uses = shader.split('\n').filter((line) => line.includes(SAMPLE_LIMIT));
  const others = uses.filter((line) => !COMMENT_OR_LOOP.test(line));
  const [, limit] =
    new RegExp(`^#define ${SAMPLE_LIMIT} (0|[1-9]\\d*)$`).exec(others[0]) ?? [];

  if (others.length !== 1 || !(limit <= LARGEST_INT)) {
    return { shader };
  }

  return {
    shader: shader.replace(
      others[0],
      `${OWN_PROGRAM}\nuniform int ${SAMPLE_LIMIT_UNIFORM};\n#define ${SAMPLE_LIMIT} ${SAMPLE_LIMIT_UNIFORM}`
    ),
    sampleLimit: Number(limit),
  };
}
