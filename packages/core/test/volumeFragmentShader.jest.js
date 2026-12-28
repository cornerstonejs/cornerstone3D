import { createHash } from 'node:crypto';
import vtkVolumeFS from '@kitware/vtk.js/Rendering/OpenGL/glsl/vtkVolumeFS.glsl';
import {
  SAMPLE_LIMIT_UNIFORM,
  skipGradientOfClearSamples,
  takeSampleLimit,
} from '../src/RenderingEngine/vtkClasses/volumeFragmentShader';

/**
 * The parts of the volume shader of vtk.js that Cornerstone changes. The changes
 * apply to the text of the installed vtk.js, and only when it is as expected.
 */

/** The lines of a text that another one does not have in the same number, sorted. */
function linesOnlyIn(text, other) {
  const lines = other.split('\n').map((line) => line.trim());

  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      const at = lines.indexOf(line);

      if (at >= 0) {
        lines.splice(at, 1);
      }

      return at < 0;
    })
    .sort();
}

/** The body of a function of a shader, without comments. */
function bodyOf(shader, name) {
  const start = shader.indexOf(`vec4 ${name}(`);

  return shader
    .slice(start, shader.indexOf('\n}\n', start))
    .replace(/\/\/.*$/gm, '');
}

const count = (text, part) => text.split(part).length - 1;

it('knows the volume shader of the installed vtk.js', () => {
  // vtk.js has another volume shader now. The pictures are right, because a part
  // that changed is left alone, but the gain can be lost. Read the changes of the
  // shader. A sample without opacity still has to end with vec4(0.0) whatever its
  // gradient is, and nothing but a loop may use the largest number of samples.
  // Then write the hash of the new text here.
  expect(createHash('sha256').update(vtkVolumeFS).digest('hex')).toBe(
    'f5424262a6b7d837ccc1d3d9e041ccdb5ffdecd1ab542049ef59bd4fc2d0cb9e'
  );
});

describe('the opacity of a sample, before its gradient', () => {
  const shader = skipGradientOfClearSamples(vtkVolumeFS);
  const color = bodyOf(shader, 'getColorForDependentComponents');

  it('is looked up once, and ends a clear sample before the first read of a neighbour', () => {
    const lookUp = color.indexOf('= getOpacityFromTexture(tValue.r, 0, 0.5);');
    const end = color.indexOf('if (opacityOfSample == 0.0) {');
    const gradient = color.indexOf('computeNormalForDensity(');

    expect(lookUp).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(lookUp);
    expect(gradient).toBeGreaterThan(end);
    expect(count(color, 'getOpacityFromTexture(tValue.r, 0, 0.5)')).toBe(1);
  });

  it('is all that changes', () => {
    expect(linesOnlyIn(shader, vtkVolumeFS)).toEqual(
      [
        '',
        'float opacityOfSample = getOpacityFromTexture(tValue.r, 0, 0.5);',
        'if (opacityOfSample == 0.0) {',
        'return vec4(0.0);',
        '}',
        'float alpha = opacityOfSample;',
      ].sort()
    );
    expect(linesOnlyIn(vtkVolumeFS, shader)).toEqual([
      'float alpha = getOpacityFromTexture(tValue.r, 0, 0.5);',
    ]);
  });

  it('stays where it is when anything differs up to the end of a clear sample', () => {
    const start = vtkVolumeFS.indexOf('vec4 getColorForDependentComponents(');
    const test = vtkVolumeFS.indexOf('if (alpha < EPSILON) {', start);
    const end = vtkVolumeFS.indexOf('  #endif', test);
    const lines = vtkVolumeFS.slice(start, end).trimEnd().split('\n');

    expect(lines).toHaveLength(39);
    // Each line changed, and a line of code after each line.
    lines.forEach((line, n) => {
      const isLast = n === lines.length - 1;

      for (const text of [
        `${line} // changed`,
        `${line}\n    alpha += 0.25;`,
      ]) {
        const other =
          vtkVolumeFS.slice(0, start) +
          lines.map((same, m) => (m === n ? text : same)).join('\n') +
          `\n${vtkVolumeFS.slice(end)}`;

        // Only what comes after the last line is not part of it.
        expect(skipGradientOfClearSamples(other) === other).toBe(!isLast);
      }
    });
    for (const other of [shader, vtkVolumeFS + vtkVolumeFS, 'void main() {}']) {
      expect(skipGradientOfClearSamples(other)).toBe(other);
    }
  });
});

describe('the largest number of samples of a ray', () => {
  const DEFINE = '#define vtkMaximumNumberOfSamples';
  /** The shader as vtk.js finishes it. */
  const finished = (limit) =>
    vtkVolumeFS.replace('//VTK::MaximumNumberOfSamples', String(limit));

  it.each([0, 1, 108, 2147483647])(
    'is a uniform that vtk.js reads under its own name, with the limit %i',
    (limit) => {
      const { shader, sampleLimit } = takeSampleLimit(finished(limit));

      expect(sampleLimit).toBe(limit);
      expect(linesOnlyIn(shader, finished(limit))).toEqual([
        `${DEFINE} ${SAMPLE_LIMIT_UNIFORM}`,
        // No shader of an application has this line, so none gets our program.
        expect.stringMatching(/^\/\/ Cornerstone/),
        `uniform int ${SAMPLE_LIMIT_UNIFORM};`,
      ]);
      expect(linesOnlyIn(finished(limit), shader)).toEqual([
        `${DEFINE} ${limit}`,
      ]);
    }
  );

  it.each([
    ['without a number', vtkVolumeFS],
    ['with no number', finished('NaN')],
    ['with an endless ray', finished('Infinity')],
    ['with a number that is no int', finished(2147483648)],
    ['with a calculation', finished('108 * 2')],
    ['with two numbers', `${finished(108)}\n${DEFINE} 54`],
    [
      'that needs a constant',
      `${finished(108)}\nint n[vtkMaximumNumberOfSamples];`,
    ],
    ['that is another one', 'void main() {}'],
  ])('stays a constant in a shader %s', (_name, shader) => {
    expect(takeSampleLimit(shader)).toEqual({ shader });
  });
});
