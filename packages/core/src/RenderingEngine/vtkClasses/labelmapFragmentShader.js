/**
 * vtk.js returns early for segment zero after writing only the color output.
 * That leaves the weight output of the translucent pass undefined. On Android
 * an outlined labelmap can disappear, including its nonzero labels. Discard
 * the transparent fragment before either output, as for zero opacity below.
 * Both vtkImageMapper and vtkImageResliceMapper generate this branch.
 */
export default function labelmapFragmentShader(fragment) {
  // The normalized width byte 1 can be read as 0.0039215088 on mobile.
  // Converting directly to int would turn the requested outline into zero.
  // Decode like the segment index in both the slice and reslice mappers.
  return fragment
    .replace(
      /int\(((?:thicknessValue|textureValue|texture2D\(labelOutlineThicknessTexture, [^;]+?) \* 255\.0)\)/g,
      'int(round($1))'
    )
    .replace(
      /if \(segmentIndex == 0\)\s*\{\s*gl_FragData\[0\] = vec4\(0\.0, 0\.0, 0\.0, 0\.0\);\s*return;\s*\}/,
      'if (segmentIndex == 0) { discard; }'
    );
}
