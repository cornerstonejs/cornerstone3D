import { beforeClipping } from './pixelCenterShader';
import {
  OBLIQUE_SAMPLES_PER_VOXEL,
  INTERACTIVE_MIP_SAMPLES_PER_VOXEL,
  RAY_AXIS_TOLERANCE,
  SLAB_ENDPOINT_TOLERANCE,
} from '../../utilities/slabSampling';
import { SHADER_FACE_TOLERANCE } from '../../internal/slabFootprint';
import { NEAREST_VOXEL_TIE_EPSILON } from '../Viewports/Planar/planarCPUVolumeSamplingUtils';

export function resliceShader(
  fragment: string,
  slabThickness: number,
  isSegmentationOverlay: boolean
): string {
  if (slabThickness > 0) return physicalSlabShader(fragment);
  // Single-slice labelmaps have their own texel boundary rules.
  return isSegmentationOverlay ? fragment : withNearestSampling(fragment);
}

function withNearestSampling(source: string): string {
  // vtk emits one texture read per input, including when several inputs
  // share a mapper. At a face between slices use the lower sample, as the
  // CPU reslicer does. In the plane of a straight cut, match 2D texture
  // filtering (upper texel). A slab has the same rules, so its rows and
  // columns are those of the slice: with the lower texel in the plane, a label
  // showed a pixel away from its slice, over the empty slice beside it.
  const sampler = 'vec4 rawSampleTexture(';
  const read = /texture\(volumeTexture\[(\d+)\], tc\1\)/g;
  if (!source.includes(sampler) || !source.match(read)) {
    throw new Error('Unsupported vtk.js reslice shader: missing texture read');
  }
  const declarations: string[] = [];
  const gradients: string[] = [];
  for (const [, i] of source.matchAll(read)) {
    declarations.push(`vec3 cs3dSpan${i};`);
    gradients.push(
      `cs3dSpan${i} = fwidth((WCTCMatrix${i} * vec4(vertexWCVSOutput.xyz, 1.0)).xyz * vec3(textureSize(volumeTexture[${i}], 0)));`
    );
  }
  return beforeClipping(source, gradients.join('\n'))
    .replace(
      read,
      (_, i) =>
        `sampleImage(volumeTexture[${i}], tc${i}, ${1 << Number(i)}, cs3dSpan${i})`
    )
    .replace(
      sampler,
      `
    uniform int nearestInputMask;
    ${declarations.join('\n')}
    vec4 sampleImage(highp sampler3D image, vec3 tc, int bit, vec3 span) {
      if ((nearestInputMask & bit) == 0) return texture(image, tc);
      ivec3 size = textureSize(image, 0);
      vec3 position = tc * vec3(size);
      vec3 tolerance = max(vec3(${NEAREST_VOXEL_TIE_EPSILON}), abs(position) * 1.1920929e-7);
      vec3 lower = floor(position) - step(fract(position), tolerance);
      bvec3 inPlane = greaterThan(span, tolerance);
      if (!all(inPlane)) {
        vec3 upper = floor(position + max(tolerance, vec3(size) * 1.1920929e-7));
        lower = mix(lower, upper, inPlane);
      }
      return texelFetch(image, clamp(ivec3(lower), ivec3(0), size - 1), 0);
    }
    $&`
    );
}

const PLANE_BOUNDS_CHECK =
  /if \(any\(greaterThan\(fragTexCoord, vec3\(1\.0\)\)\) \|\| any\(lessThan\(fragTexCoord, vec3\(0\.0\)\)\)\)/;

/**
 * GLSL that finds the volume along a ray, in the coordinates of its texture.
 * The outline of a projected label uses it too (`slabLabelOutlineShader`).
 */
const RAY_IN_VOLUME = `
    bool cs3dIsInVolume(vec3 tc) {
      return !(any(lessThan(tc, vec3(0.0))) || any(greaterThan(tc, vec3(1.0))));
    }
    // The part of a ray in the volume, at most \`reach\` steps on each side of
    // its start. Empty, the first value above the second, for a ray that misses.
    vec2 cs3dRayInVolume(vec3 tc, vec3 stepTC, float reach) {
      vec2 part = vec2(-reach, reach);
      for (int axis = 0; axis < 3; axis++) {
        if (abs(stepTC[axis]) * reach < 1e-7) {
          if (tc[axis] < 0.0 || tc[axis] > 1.0) return vec2(1.0, -1.0);
        } else {
          float low = -tc[axis] / stepTC[axis];
          float high = (1.0 - tc[axis]) / stepTC[axis];
          part = vec2(max(part.x, min(low, high)), min(part.y, max(low, high)));
        }
      }
      return part;
    }
`;

/**
 * vtk.js casts a ray only where the plane itself lies in the volume, and uses
 * the count of valid samples as its next ray offset, so a ray with data on
 * both sides steps twice as far as intended. Replace the check and the loop in
 * our reslice mapper: a pixel is empty only when its ray misses the volume
 * within the slab. A ray that starts beside the volume skips the steps to it,
 * so its samples lie at the same distances from the plane as those of its
 * neighbours. Check the hooks on vtk.js upgrades so a changed shader cannot
 * silently restore the old sampling rule.
 */
function physicalSlabShader(fragment: string): string {
  const start = fragment.indexOf('int numSlices = 1;');
  const finish = fragment.indexOf('tvalue = tvalue / float(numSlices);', start);
  const end = fragment.indexOf('}', finish);
  if (start < 0 || finish < 0 || end < 0) {
    throw new Error(
      'Unsupported vtk.js reslice shader: missing slab sampling loop'
    );
  }
  const beforeLoop = withNearestSampling(fragment.slice(0, start)).replace(
    'uniform float slabThickness;',
    'uniform float slabThickness;\nuniform vec4 slabValueOffset;\nuniform bool interactiveMIP;' +
      RAY_IN_VOLUME
  );
  if (!PLANE_BOUNDS_CHECK.test(beforeLoop)) {
    throw new Error(
      'Unsupported vtk.js reslice shader: missing check of the plane'
    );
  }
  return (
    beforeLoop.replace(
      PLANE_BOUNDS_CHECK,
      `
    vec3 slabNormal = normalize(normalWCVSOutput);
    vec3 ray = slabNormal * vboScaling;
    // Convert one millimetre along the world ray to voxel index space.
    vec3 dims = vec3(textureSize(volumeTexture[0], 0));
    vec3 deltaTC = (WCTCMatrix0 * vec4(ray, 0.0)).xyz;
    float halfDepth = slabThickness * 0.5;
    // A thickness up to the smallest spacing is one slice.
    bool hasDepth = slabThickness > min(spacing.x,min(spacing.y,spacing.z));
    vec3 stepIJK = abs(deltaTC * dims);
    float fastest = max(stepIJK.x, max(stepIJK.y, stepIJK.z));
    // A ray along a face of the volume stays on it. Rounding would put some of
    // its samples beside the volume, and the pixel would show only the others.
    vec3 tolerance = vec3(${SHADER_FACE_TOLERANCE.toFixed(4)}) / dims;
    vec3 nearestInVolume = clamp(fragTexCoord, vec3(0.0), vec3(1.0));
    vec3 alongFace = hasDepth
      ? step(abs(deltaTC) * halfDepth, tolerance) *
        step(abs(fragTexCoord - nearestInVolume), tolerance)
      : vec3(0.0);
    fragTexCoord = mix(fragTexCoord, nearestInVolume, alongFace);
    deltaTC *= 1.0 - alongFace;
    bool startsInside = cs3dIsInVolume(fragTexCoord);
    vec2 inVolume = startsInside || !hasDepth
      ? vec2(0.0)
      : cs3dRayInVolume(
          fragTexCoord,
          deltaTC,
          halfDepth + ${SHADER_FACE_TOLERANCE.toFixed(4)} / fastest
        );
    if (!startsInside && (!hasDepth || inVolume.x > inVolume.y))`
    ) +
    `
    float other = stepIJK.x + stepIJK.y + stepIJK.z - fastest;
    float obliqueSamples = interactiveMIP
      ? ${INTERACTIVE_MIP_SAMPLES_PER_VOXEL.toFixed(1)}
      : ${OBLIQUE_SAMPLES_PER_VOXEL.toFixed(1)};
    float samplesPerVoxel = other > fastest * ${RAY_AXIS_TOLERANCE}
      ? obliqueSamples : 1.0;
    float scaling = 1.0 / (fastest * samplesPerVoxel);
    int numSlices = startsInside ? 1 : 0;
    int maxSteps = int(max(dims.x, max(dims.y,dims.z)) * samplesPerVoxel) + 1;
    // A ray that starts beside the volume has it on one side of the plane.
    float nearest = max(0.0, max(inVolume.x, -inVolume.y));
    float farthest = max(-inVolume.x, inVolume.y);
    int firstLayer = max(1, int(nearest / scaling));
    for (int layer = firstLayer; layer <= firstLayer + maxSteps; layer++) {
      if (!hasDepth) break;
      float d = float(layer) * scaling;
      bool last = d >= halfDepth - scaling * ${SLAB_ENDPOINT_TOLERANCE};
      if (last) { d = halfDepth; }
      bool inside = false;
      for (int side = -1; side <= 1; side += 2) {
        float offset = float(side) * d;
        vec3 tc = fragTexCoord + offset * deltaTC;
        if (!cs3dIsInVolume(tc)) continue;
        inside = true;
        vec4 value = rawSampleTexture(fragWorldPos + ray * offset);
        tvalue = numSlices == 0 ? value : compositeValue(tvalue, value, 0);
        numSlices++;
      }
      if (last || (!inside && d > farthest)) break;
    }
    if (numSlices == 0) {
      // The ray clips a corner of the volume between two steps.
      tvalue = rawSampleTexture(fragWorldPos + ray * 0.5 * (inVolume.x + inVolume.y));
      numSlices = 1;
    }
    if (slabType == 2) tvalue /= float(numSlices);
    // Correct for normalized textures before the transfer function. Its
    // shift is applied once, but a sum has one shift per sample.
    if (slabType == 3) tvalue += float(numSlices - 1) * slabValueOffset;
  ` +
    fragment.slice(end + 1)
  );
}
