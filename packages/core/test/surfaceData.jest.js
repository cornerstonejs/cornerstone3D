import { createSurface } from '../src/loaders/utils/surface/createSurface';

it('keeps transferred geometry, including oblique doubles, in its original storage', () => {
  const points = new Float64Array([1 + 1e-10, 0, 0, 1, 1, 0, 0, 1, 1]);
  const polys = new Uint32Array([3, 0, 1, 2]);
  const geometry = createSurface('mesh', {
    id: 'mesh',
    points,
    polys,
    frameOfReferenceUID: 'frame',
  });
  expect(geometry.data.points).toBe(points);
  expect(geometry.data.polys).toBe(polys);
  expect(geometry.data.flatPointsArray[0]).toBe(1 + 1e-10);
  expect(geometry.sizeInBytes).toBe(points.byteLength + polys.byteLength);
  geometry.data.points = Float32Array.from(points);
  expect(geometry.sizeInBytes).toBe(4 * (points.length + polys.length));
  geometry.data.points = Array.from(points);
  geometry.data.polys = Array.from(polys);
  expect(geometry.sizeInBytes).toBe(4 * (points.length + polys.length));
});

it.each(['points', 'polys'])(
  'rejects a missing %s array before creating a surface',
  (field) => {
    expect(() =>
      createSurface('mesh', {
        id: 'mesh',
        frameOfReferenceUID: 'frame',
        points: [1, 2, 3],
        polys: [3, 0, 1, 2],
        [field]: undefined,
      })
    ).toThrow(field);
  }
);
