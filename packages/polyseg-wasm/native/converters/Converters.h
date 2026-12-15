#ifndef __Converters_h
#define __Converters_h

#include <vector>
#include <string>
#include <functional>

#include <vtkSmartPointer.h>
#include <vtkPolyData.h>
#include "vtkOrientedImageData.h"

#include "callbacks.h"

class Converters
{
public:
    vtkSmartPointer<vtkPolyData> convertContourRoiToSurface(std::vector<float> const &flatPoints, std::vector<int> const &numPoints, ProgressFunc progressCB);
    vtkSmartPointer<vtkPolyData> convertContourRoiToRibbon(std::vector<float> const &flatPoints, std::vector<int> const &numPoints, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertContourRoiToLabelmap(std::vector<float> const &flatPoints, std::vector<int> const &numPoints, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertSurfaceToLabelmap(vtkSmartPointer<vtkPolyData> closedSurfacePolyData, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertSurfaceInfoToLabelmap(std::vector<float> const &points, std::vector<int> const &polys, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertRibbonToLabelmap(vtkSmartPointer<vtkPolyData> closedSurfacePolyData, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertRibbonInfoToLabelmap(std::vector<float> const &points, std::vector<int> const &polys, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertSurfaceToFractionalLabelmap(vtkSmartPointer<vtkPolyData> closedSurfacePolyData, ProgressFunc progressCB);
    vtkSmartPointer<vtkPolyData> convertFractionalLabelmapToSurface(vtkSmartPointer<vtkOrientedImageData> closedSurfacePolyData, ProgressFunc progressCB);
    vtkSmartPointer<vtkOrientedImageData> convertSurfaceInfoToFractionalLabelmap(std::vector<float> const &points, std::vector<int> const &polys, ProgressFunc progressCB);
};

#endif //__Converters_h
