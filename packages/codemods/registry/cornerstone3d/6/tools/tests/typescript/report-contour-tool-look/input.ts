import {
  PlanarFreehandContourSegmentationTool,
  PlanarFreehandROITool,
  SplineContourSegmentationTool as Spline,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';

const toolGroup = ToolGroupManager.createToolGroup('contours');
const fillOpacity = 0.5;

toolGroup.setToolConfiguration(PlanarFreehandContourSegmentationTool.toolName, {
  fillOpacity: 0,
  allowOpenContours: true,
});
toolGroup.addTool(Spline.toolName, {
  calculateStats: true,
  spline: {
    configuration: { BSPLINE: { showControlPointsConnectors: false } },
  },
});
toolGroup.addToolInstance(
  'MyLivewire',
  cornerstoneTools.LivewireContourSegmentationTool.toolName,
  { interpolation: { enabled: true, showInterpolationPolyline: true } }
);
toolGroup.setToolConfiguration('PlanarFreehandContourSegmentationTool', {
  displayOnePointAsCrosshairs: true,
  getTextLines() {
    return [];
  },
});
toolGroup.setToolConfiguration(PlanarFreehandContourSegmentationTool.toolName, {
  fillOpacity,
});

// A measurement keeps its look settings, and other keys shape the outline.
toolGroup.setToolConfiguration(PlanarFreehandROITool.toolName, {
  fillOpacity: 0.3,
});
toolGroup.setToolConfiguration('PlanarFreehandROI', { fillOpacity });
toolGroup.setToolConfiguration(Spline.toolName, {
  spline: { type: 'BSPLINE' },
});
