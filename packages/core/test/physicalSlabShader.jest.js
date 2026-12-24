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
    if (any(greaterThan(fragTexCoord, vec3(1.0))) || any(lessThan(fragTexCoord, vec3(0.0)))) return;
    int numSlices = 1;
    if (slabType == 2) { tvalue = tvalue / float(numSlices); }
  }
`;

it.each([0, 2])(
  'preserves interpolation per input at thickness %d',
  (thickness) => {
    const shader = resliceShader(fragment, thickness, false);
    // A slab has the in-plane rule of the slice, so it reads the same rows.
    expect(shader.match(/fwidth\(/g)).toHaveLength(3);
    expect(shader.lastIndexOf('fwidth(')).toBeLessThan(
      shader.indexOf('return;', shader.indexOf('void main'))
    );
    for (let i = 0; i < 3; i++) {
      expect(shader).toContain(
        `rawSample[${i}] = sampleImage(volumeTexture[${i}], tc${i}, ${1 << i}, cs3dSpan${i})[0];`
      );
    }
  }
);

it('casts a ray also where the plane itself lies beside the volume', () => {
  const shader = resliceShader(fragment, 2, false);

  expect(shader).not.toContain('any(greaterThan(fragTexCoord, vec3(1.0)))');
  expect(() =>
    resliceShader(fragment.replace('any(lessThan(', 'some('), 2, false)
  ).toThrow('missing check of the plane');
});

it('leaves the single-slice labelmap sampler intact', () => {
  expect(resliceShader(fragment, 0, true)).toBe(fragment);
});

it('detects a change to the vtk texture read hook', () => {
  expect(() =>
    resliceShader(fragment.replaceAll('texture(', 'other('), 1, false)
  ).toThrow('missing texture read');
});
