import UltrasoundPleuraBLineTool from '../src/tools/annotation/UltrasoundPleuraBLineTool/UltrasoundPleuraBLineTool';

// Image (index) space: a fan with its apex at the top of the image, opening
// downwards, between 45 and 135 degrees (the angles calculateFanGeometry and
// the depth guide use).
const fanGeometry = {
  center: [256, 10, 0],
  innerRadius: 50,
  outerRadius: 400,
  startAngle: 45,
  endAngle: 135,
};

// Real patient coordinates: non-zero origin, non-unit spacing.
const origin = [-120.5, 35.25, 12];
const spacing = [0.4, 0.4, 1];

function makeImageData(pixelSpacing = spacing) {
  return {
    indexToWorld: ([i, j, k]) => [
      origin[0] + i * pixelSpacing[0],
      origin[1] + j * pixelSpacing[1],
      origin[2] + k * pixelSpacing[2],
    ],
    worldToIndex: ([x, y, z]) => [
      (x - origin[0]) / pixelSpacing[0],
      (y - origin[1]) / pixelSpacing[1],
      (z - origin[2]) / pixelSpacing[2],
    ],
  };
}

// Canvas transforms of the world (x, y) plane, as a stack viewport produces
// them for the given display state. scale is canvas pixels per mm.
const scale = 1.5;
const canvasHeight = 800;
const canvasWidth = 800;
const displays = {
  default: ([x, y]) => [(x - origin[0]) * scale, (y - origin[1]) * scale],
  flipHorizontal: ([x, y]) => [
    canvasWidth - (x - origin[0]) * scale,
    (y - origin[1]) * scale,
  ],
  flipVertical: ([x, y]) => [
    (x - origin[0]) * scale,
    canvasHeight - (y - origin[1]) * scale,
  ],
  rotate90: ([x, y]) => [
    canvasWidth - (y - origin[1]) * scale,
    (x - origin[0]) * scale,
  ],
  rotate180: ([x, y]) => [
    canvasWidth - (x - origin[0]) * scale,
    canvasHeight - (y - origin[1]) * scale,
  ],
  rotate270: ([x, y]) => [
    (y - origin[1]) * scale,
    canvasHeight - (x - origin[0]) * scale,
  ],
};

function makeTool() {
  const tool = new UltrasoundPleuraBLineTool();
  tool.updateFanGeometryConfiguration({ ...fanGeometry });
  return tool;
}

function makeViewport(worldToCanvas, imageData = makeImageData()) {
  return {
    getImageData: () => ({ imageData }),
    worldToCanvas,
    getCurrentImageId: () => 'imageId:us',
  };
}

// A point given in index space, at the given angle (degrees) and radius
// from the fan center.
function indexPointAt(angleDeg, radius) {
  const rad = (angleDeg * Math.PI) / 180;
  return [
    fanGeometry.center[0] + radius * Math.cos(rad),
    fanGeometry.center[1] + radius * Math.sin(rad),
    0,
  ];
}

describe('UltrasoundPleuraBLineTool.isInsideFanShape', () => {
  const imageData = makeImageData();
  const insideIndex = [
    indexPointAt(90, 200),
    indexPointAt(50, 150),
    indexPointAt(130, 300),
  ];
  const outsideIndex = [
    indexPointAt(30, 200),
    indexPointAt(150, 200),
    indexPointAt(270, 100),
  ];

  for (const [name, worldToCanvas] of Object.entries(displays)) {
    describe(`with a ${name} viewport`, () => {
      it('accepts points inside the fan', () => {
        const tool = makeTool();
        const viewport = makeViewport(worldToCanvas, imageData);
        for (const p of insideIndex) {
          expect(
            tool.isInsideFanShape(viewport, imageData.indexToWorld(p))
          ).toBe(true);
        }
      });

      it('rejects points outside the fan', () => {
        const tool = makeTool();
        const viewport = makeViewport(worldToCanvas, imageData);
        for (const p of outsideIndex) {
          expect(
            tool.isInsideFanShape(viewport, imageData.indexToWorld(p))
          ).toBe(false);
        }
      });
    });
  }

  it('uses image angles when the pixel spacing is not square', () => {
    const anisotropic = makeImageData([0.6, 0.3, 1]);
    const tool = makeTool();
    const viewport = makeViewport(displays.default, anisotropic);
    // 47 and 133 degrees in the image, inside the fan; in world/canvas space
    // the y axis is squeezed, so these are near 28 and 152 degrees.
    expect(
      tool.isInsideFanShape(
        viewport,
        anisotropic.indexToWorld(indexPointAt(47, 200))
      )
    ).toBe(true);
    expect(
      tool.isInsideFanShape(
        viewport,
        anisotropic.indexToWorld(indexPointAt(133, 200))
      )
    ).toBe(true);
    expect(
      tool.isInsideFanShape(
        viewport,
        anisotropic.indexToWorld(indexPointAt(40, 200))
      )
    ).toBe(false);
  });

  it('accepts points on the fan edges', () => {
    const tool = makeTool();
    const viewport = makeViewport(displays.flipVertical, imageData);
    expect(
      tool.isInsideFanShape(
        viewport,
        imageData.indexToWorld(indexPointAt(45, 200))
      )
    ).toBe(true);
    expect(
      tool.isInsideFanShape(
        viewport,
        imageData.indexToWorld(indexPointAt(135, 200))
      )
    ).toBe(true);
  });

  it('returns false without fan geometry', () => {
    const tool = new UltrasoundPleuraBLineTool();
    tool.deriveFanGeometryFromViewport = () => undefined;
    const viewport = makeViewport(displays.default, imageData);
    expect(
      tool.isInsideFanShape(
        viewport,
        imageData.indexToWorld(indexPointAt(90, 200))
      )
    ).toBe(false);
  });
});
