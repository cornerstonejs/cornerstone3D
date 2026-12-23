// The labels that vtk.js keeps in the bits of an integer while it looks for the
// outline of a projected label.
const MAX_TRACKED_LABEL = 31;

const SLAB_LABEL_MASK =
  'int centerMask = labelSlabMask(fragTexCoord, outlineStepTC, halfSlab, scaling);';
const SLAB_LABEL_HELPERS = 'int labelSlabMask(';

const helpers = `
int cs3dSlabLabelAt(vec3 tc) {
  return int(round(texture(volumeTexture[0], tc).r * labelScale0 + labelOffset0));
}

// The label nearest the viewer along the slab, or 0. With a label to look for,
// whether that one is anywhere along the slab (its value, or 0).
int cs3dSlabLabel(vec3 center, vec3 towardCameraTC, float halfSlab, float stepLen, int wanted) {
  int found = 0;
  for (int side = 1; side >= -1; side -= 2) {
    vec3 stepTC = float(side) * towardCameraTC;
    vec3 tc = side > 0 ? center : center + stepTC;
    for (float dist = side > 0 ? 0.0 : stepLen; dist <= halfSlab; dist += stepLen) {
      if (any(greaterThan(tc, vec3(1.0))) || any(lessThan(tc, vec3(0.0)))) { break; }
      int label = cs3dSlabLabelAt(tc);
      if (wanted == 0 ? label > 0 : label == wanted) {
        found = label;
        // Toward the viewer the last one is the nearest, away from it the first.
        if (wanted != 0 || side < 0) { return found; }
      }
      tc += stepTC;
    }
    if (found != 0) { return found; }
  }
  return 0;
}
`;

const labelsAboveTracked = `
int frontLabel = 0;
if (slabType != 1 || tvalue.r * labelScale0 + labelOffset0 > ${MAX_TRACKED_LABEL}.5) {
  vec3 frontTC = (MCVCMatrix * vec4(slabNormal, 0.0)).z > 0.0 ? outlineStepTC : -outlineStepTC;
  frontLabel = cs3dSlabLabel(fragTexCoord, frontTC, halfSlab, scaling, 0);
}
int centerMask = 0;
if (frontLabel <= ${MAX_TRACKED_LABEL}) {
  centerMask = labelSlabMask(fragTexCoord, outlineStepTC, halfSlab, scaling);
} else {
  vec2 outlineCoordinate = vec2((float(frontLabel) - 1.0) / labelOutlineTextureWidth, 0.5 / numLabelmaps);
  float outlineWidth = max(1.0, round(texture2D(labelOutlineThicknessTexture, outlineCoordinate).r * 255.0));
  vec3 outlineOffset1 = outlineTangent1_0 * texelSize0 * outlineWidth;
  vec3 outlineOffset2 = outlineTangent2_0 * texelSize0 * outlineWidth;
  bool onEdge =
    cs3dSlabLabel(fragTexCoord + outlineOffset1, outlineStepTC, halfSlab, scaling, frontLabel) == 0 ||
    cs3dSlabLabel(fragTexCoord - outlineOffset1, outlineStepTC, halfSlab, scaling, frontLabel) == 0 ||
    cs3dSlabLabel(fragTexCoord + outlineOffset2, outlineStepTC, halfSlab, scaling, frontLabel) == 0 ||
    cs3dSlabLabel(fragTexCoord - outlineOffset2, outlineStepTC, halfSlab, scaling, frontLabel) == 0;
  float labelValue = (float(frontLabel) - labelOffset0) / labelScale0;
  slabOutlineResult = vec4(
    texture2D(colorTexture1, vec2(labelValue * cscale0 + cshift0, 0.5)).rgb,
    onEdge
      ? texture2D(labelOutlineOpacityTexture, outlineCoordinate).r
      : texture2D(pwfTexture1, vec2(labelValue * pwfscale0 + pwfshift0, 0.5)).r
  );
  slabOutlineResult.a *= opacity;
}
`;

/**
 * vtk.js looks for the outline of a labelmap in a slab among the labels 1 to 31
 * only, and draws nothing at all for the others. Where the label nearest the
 * viewer is one of the others, this draws it by the same rule: its outline where
 * it is missing beside the pixel, its fill elsewhere.
 */
export default function slabLabelOutlineShader(fragment: string): string {
  if (!fragment.includes(SLAB_LABEL_MASK)) {
    return fragment;
  }

  return fragment
    .replace(SLAB_LABEL_HELPERS, helpers + SLAB_LABEL_HELPERS)
    .replace(SLAB_LABEL_MASK, labelsAboveTracked);
}
