import { physicalSlabShader } from '../src/RenderingEngine/vtkClasses/physicalSlabShader';

// The browser test renders the one-texture path. A multi-input vtk mapper
// instead generates a separate read for each component of the same pixel.
const fragment = `
  uniform float slabThickness;
  vec4 rawSampleTexture(vec3 worldPos) {
    rawSample[0] = texture(volumeTexture[0], tc0)[0];
    rawSample[1] = texture(volumeTexture[1], tc1)[0];
    rawSample[2] = texture(volumeTexture[2], tc2)[0];
    return rawSample;
  }
  void main() {
    int numSlices = 1;
    if (slabType == 2) { tvalue = tvalue / float(numSlices); }
  }
`;

it('preserves the interpolation choice for each texture of a slab', () => {
  const shader = physicalSlabShader(fragment);
  for (let i = 0; i < 3; i++) {
    expect(shader).toContain(
      `rawSample[${i}] = slabSample(volumeTexture[${i}], tc${i}, ${1 << i})[0];`
    );
  }
});

it('detects a change to the vtk texture read hook', () => {
  expect(() =>
    physicalSlabShader(fragment.replaceAll('texture(', 'other('))
  ).toThrow('missing texture read');
});
