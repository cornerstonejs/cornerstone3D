import { resliceShader } from '../src/RenderingEngine/vtkClasses/physicalSlabShader';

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
    if (outside) return;
    int numSlices = 1;
    if (slabType == 2) { tvalue = tvalue / float(numSlices); }
  }
`;

it.each([0, 2])(
  'preserves interpolation per input at thickness %d',
  (thickness) => {
    const shader = resliceShader(fragment, thickness, false);
    if (thickness) expect(shader).not.toContain('fwidth(');
    else {
      expect(shader.match(/fwidth\(/g)).toHaveLength(3);
      expect(shader.lastIndexOf('fwidth(')).toBeLessThan(
        shader.indexOf('if (outside) return;')
      );
    }
    for (let i = 0; i < 3; i++) {
      expect(shader).toContain(
        `rawSample[${i}] = sampleImage(volumeTexture[${i}], tc${i}, ${1 << i}${thickness ? '' : ', cs3dSpan' + i})[0];`
      );
    }
  }
);

it('leaves the single-slice labelmap sampler intact', () => {
  expect(resliceShader(fragment, 0, true)).toBe(fragment);
});

it('detects a change to the vtk texture read hook', () => {
  expect(() =>
    resliceShader(fragment.replaceAll('texture(', 'other('), 1, false)
  ).toThrow('missing texture read');
});
