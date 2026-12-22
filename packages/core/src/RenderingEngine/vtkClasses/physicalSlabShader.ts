import { beforeClipping } from './pixelCenterShader';
import {
  OBLIQUE_SAMPLES_PER_VOXEL,
  INTERACTIVE_MIP_SAMPLES_PER_VOXEL,
  RAY_AXIS_TOLERANCE,
  SLAB_ENDPOINT_TOLERANCE,
} from '../../utilities/slabSampling';
import { NEAREST_VOXEL_TIE_EPSILON } from '../Viewports/Planar/planarCPUVolumeSamplingUtils';

export function resliceShader(
  fragment: string,
  slabThickness: number,
  isSegmentationOverlay: boolean
): string {
  if (slabThickness > 0) return physicalSlabShader(fragment);
  // Single-slice labelmaps have their own texel boundary rules.
  return isSegmentationOverlay ? fragment : withNearestSampling(fragment, true);
}

function withNearestSampling(source: string, singleSlice = false): string {
  // vtk emits one texture read per input, including when several inputs
  // share a mapper. At a face between slices use the lower sample, as the
  // CPU reslicer does. In the plane of a straight cut, match 2D texture
  // filtering (upper texel). A slab keeps the ray sampler's tie rule.
  const sampler = 'vec4 rawSampleTexture(';
  const read = /texture\(volumeTexture\[(\d+)\], tc\1\)/g;
  if (!source.includes(sampler) || !source.match(read)) {
    throw new Error('Unsupported vtk.js reslice shader: missing texture read');
  }
  const declarations: string[] = [];
  if (singleSlice) {
    const gradients: string[] = [];
    for (const [, i] of source.matchAll(read)) {
      declarations.push(`vec3 cs3dSpan${i};`);
      gradients.push(
        `cs3dSpan${i} = fwidth((WCTCMatrix${i} * vec4(vertexWCVSOutput.xyz, 1.0)).xyz * vec3(textureSize(volumeTexture[${i}], 0)));`
      );
    }
    source = beforeClipping(source, gradients.join('\n'));
  }
  return source
    .replace(
      read,
      (_, i) =>
        `sampleImage(volumeTexture[${i}], tc${i}, ${1 << Number(i)}${singleSlice ? ', cs3dSpan' + i : ''})`
    )
    .replace(
      sampler,
      `
    uniform int nearestInputMask;
    ${declarations.join('\n')}
    vec4 sampleImage(highp sampler3D image, vec3 tc, int bit${singleSlice ? ', vec3 span' : ''}) {
      if ((nearestInputMask & bit) == 0) return texture(image, tc);
      ivec3 size = textureSize(image, 0);
      vec3 position = tc * vec3(size);
      vec3 tolerance = max(vec3(${NEAREST_VOXEL_TIE_EPSILON}), abs(position) * 1.1920929e-7);
      vec3 lower = floor(position) - step(fract(position), tolerance);
      ${
        singleSlice
          ? `
      bvec3 inPlane = greaterThan(span, tolerance);
      if (!all(inPlane)) {
        vec3 upper = floor(position + max(tolerance, vec3(size) * 1.1920929e-7));
        lower = mix(lower, upper, inPlane);
      }
      `
          : ''
      }
      return texelFetch(image, clamp(ivec3(lower), ivec3(0), size - 1), 0);
    }
    $&`
    );
}

/**
 * vtk.js 38 uses the count of valid samples as its next ray offset. A ray
 * with data on both sides then steps twice as far as intended. Replace just
 * that loop in our reslice mapper. Check the hook on vtk.js upgrades so a
 * changed shader cannot silently restore the old sampling rule.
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
  const declarations = withNearestSampling(fragment.slice(0, start)).replace(
    'uniform float slabThickness;',
    'uniform float slabThickness;\nuniform vec4 slabValueOffset;\nuniform bool interactiveMIP;'
  );
  return (
    declarations +
    `
    vec3 slabNormal = normalize(normalWCVSOutput);
    vec3 ray = slabNormal * vboScaling;
    // Convert one millimetre along the world ray to voxel index space.
    vec3 dims = vec3(textureSize(volumeTexture[0], 0));
    vec3 deltaTC = (WCTCMatrix0 * vec4(ray, 0.0)).xyz;
    vec3 stepIJK = abs(deltaTC * dims);
    float fastest = max(stepIJK.x, max(stepIJK.y, stepIJK.z));
    float other = stepIJK.x + stepIJK.y + stepIJK.z - fastest;
    float obliqueSamples = interactiveMIP
      ? ${INTERACTIVE_MIP_SAMPLES_PER_VOXEL.toFixed(1)}
      : ${OBLIQUE_SAMPLES_PER_VOXEL.toFixed(1)};
    float samplesPerVoxel = other > fastest * ${RAY_AXIS_TOLERANCE}
      ? obliqueSamples : 1.0;
    float scaling = 1.0 / (fastest * samplesPerVoxel);
    float halfDepth = slabThickness * 0.5;
    int numSlices = 1;
    int maxSteps = int(max(dims.x, max(dims.y,dims.z)) * samplesPerVoxel) + 1;
    for (int layer = 1; layer <= maxSteps; layer++) {
      if (slabThickness <= min(spacing.x,min(spacing.y,spacing.z))) break;
      float d = float(layer) * scaling;
      bool last = d >= halfDepth - scaling * ${SLAB_ENDPOINT_TOLERANCE};
      if (last) { d = halfDepth; }
      bool inside = false;
      for (int side = -1; side <= 1; side += 2) {
        float offset = float(side) * d;
        vec3 tc = fragTexCoord + offset * deltaTC;
        if (any(lessThan(tc,vec3(0.0))) || any(greaterThan(tc,vec3(1.0)))) continue;
        inside = true;
        vec4 value = rawSampleTexture(fragWorldPos + ray * offset);
        tvalue = compositeValue(tvalue, value, 0);
        numSlices++;
      }
      if (last || !inside) break;
    }
    if (slabType == 2) tvalue /= float(numSlices);
    // Correct for normalized textures before the transfer function. Its
    // shift is applied once, but a sum has one shift per sample.
    if (slabType == 3) tvalue += float(numSlices - 1) * slabValueOffset;
  ` +
    fragment.slice(end + 1)
  );
}
