import VolumeCroppingTool from '../src/tools/VolumeCroppingTool';

describe.each([0, 0.25, -0.5])(
  'crop corners on a grid with shear %s',
  (tilt) => {
    const world = (i, j, k) => [10 + i, 20 + j + tilt * k, -5 + k];
    const length = Math.hypot(1, tilt);
    const normals = [
      [1, 0, 0],
      [0, 1 / length, -tilt / length],
      [0, 0, 1],
    ];
    it.each(['_calculateCornerFromFaces', '_calculateCornerFromProjection'])(
      '%s intersects the three face planes',
      (method) => {
        const tool = VolumeCroppingTool.prototype;
        for (const x of [0, 50]) {
          for (const y of [1, 39]) {
            for (const z of [2, 18]) {
              const actual = tool[method](
                world(x, 20, 10),
                world(25, y, 10),
                world(25, 20, z),
                ...normals
              );
              world(x, y, z).forEach((value, index) =>
                expect(actual[index]).toBeCloseTo(value, 4)
              );
            }
          }
        }
      }
    );
  }
);
