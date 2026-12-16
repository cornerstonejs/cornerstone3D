#include "Converters.h"
#include "PolySegProfile.h" // Cornerstone benchmark instrumentation

// VTK
#include <vtkThreadedImageAlgorithm.h>
#include <vtkCellArray.h>
#include <vtkPoints.h>
#include <vtkPolyData.h>
#include <cstring>
#include <climits>

// Polydata converters
#include "vtkSegmentation.h"
#include "vtkSegment.h"
#include "vtkSegmentationConverter.h"
#include "vtkOrientedImageData.h"
#include "vtkPlanarContourToRibbonModelConversionRule.h"
#include "vtkRibbonModelToBinaryLabelmapConversionRule.h"
#include "icrPlanarContourToClosedSurfaceConversion.h"
#include "vtkClosedSurfaceToBinaryLabelmapConversionRule.h"
#include "vtkBinaryLabelmapToClosedSurfaceConversionRule.h"
#include "vtkSegmentationConverterFactory.h"
#include "vtkClosedSurfaceToFractionalLabelmapConversionRule.h"
#include "vtkFractionalLabelmapToClosedSurfaceConversionRule.h"

vtkSmartPointer<vtkPolyData> createPlanarContoursPolyDataFromPoints(std::vector<float> const &flatPoints, std::vector<int> const &numPoints)
{
    // Construct the contour vtkPolyData
    vtkSmartPointer<vtkPoints> roiContourPoints = vtkSmartPointer<vtkPoints>::New();
    vtkSmartPointer<vtkCellArray> roiContourCells = vtkSmartPointer<vtkCellArray>::New();
    if (numPoints.empty())
        return nullptr;
    vtkIdType pointId = 0;
    for (int count : numPoints)
    {
        if (count <= 0 || static_cast<size_t>(count) > flatPoints.size() / 3 - pointId)
            return nullptr;
        pointId += count;
    }
    if (static_cast<size_t>(pointId) * 3 != flatPoints.size() || numPoints.size() > INT_MAX - pointId)
        return nullptr;
    roiContourPoints->SetNumberOfPoints(pointId);
    auto* coordinates = roiContourPoints->GetVoidPointer(0);
    if (!coordinates)
        return nullptr;
    std::memcpy(coordinates, flatPoints.data(), flatPoints.size() * sizeof(float));
    roiContourCells->Use32BitStorage();
    if (!roiContourCells->ResizeExact(numPoints.size(), pointId + numPoints.size()))
        return nullptr;
    auto* offsets = roiContourCells->GetOffsetsArray32()->GetPointer(0);
    auto* ids = roiContourCells->GetConnectivityArray32()->GetPointer(0);

    // The input buffer stores consecutive triples. Close the line with
    // its first id, exactly as the VTK cell-by-cell importer did.
    pointId = 0;
    vtkIdType written = 0;
    for (int count : numPoints)
    {
        *offsets++ = written;
        const vtkIdType first = pointId;
        for (int p = 0; p < count; ++p)
            ids[written++] = pointId++;
        ids[written++] = first;
    }
    *offsets = written;

    // Create the initial ROI mesh
    vtkSmartPointer<vtkPolyData> planarContoursPolyData = vtkSmartPointer<vtkPolyData>::New();
    planarContoursPolyData->SetPoints(roiContourPoints);
    if (roiContourPoints->GetNumberOfPoints() == 1)
    {
        // Point ROI
        planarContoursPolyData->SetVerts(roiContourCells);
    }
    else if (roiContourPoints->GetNumberOfPoints() > 1)
    {
        // Contour ROI
        planarContoursPolyData->SetLines(roiContourCells);
    }
    return planarContoursPolyData;
}

vtkSmartPointer<vtkPolyData> createSurfaceFromPointsAndPolys(std::vector<float> const &points, std::vector<int> const &polys)
{
    // Construct the surface vtkPolyData
    vtkSmartPointer<vtkPoints> surfacePoints = vtkSmartPointer<vtkPoints>::New();
    vtkSmartPointer<vtkCellArray> triangles = vtkSmartPointer<vtkCellArray>::New();

    if (points.empty() || polys.empty() || points.size() % 3 || polys.size() % 4)
        return nullptr;
    surfacePoints->SetNumberOfPoints(points.size() / 3);
    auto* coordinates = surfacePoints->GetVoidPointer(0);
    if (!coordinates)
        return nullptr;
    std::memcpy(coordinates, points.data(), points.size() * sizeof(float));

    const vtkIdType size = polys.size() / 4;
    triangles->Use32BitStorage();
    if (!triangles->ResizeExact(size, 3 * size))
        return nullptr;
    auto* offsets = triangles->GetOffsetsArray32()->GetPointer(0);
    auto* ids = triangles->GetConnectivityArray32()->GetPointer(0);
    const vtkIdType pointCount = surfacePoints->GetNumberOfPoints();
    for (vtkIdType t = 0; t < size; ++t)
    {
        if (polys[4 * t] != 3)
            return nullptr;
        offsets[t] = 3 * t;
        for (int k = 0; k < 3; ++k)
        {
            const int id = polys[4 * t + 1 + k];
            if (id < 0 || id >= pointCount)
                return nullptr;
            ids[3 * t + k] = id;
        }
    }
    offsets[size] = 3 * size;

    // Create the initial ROI mesh
    vtkSmartPointer<vtkPolyData> closedSurface = vtkSmartPointer<vtkPolyData>::New();
    closedSurface->SetPoints(surfacePoints);
    closedSurface->SetPolys(triangles);
    return closedSurface;
}

// The public converters have exactly one source, one target and one
// segment. Run that rule directly. Registering it on every call appended
// another rule to the global factory and cloned every previous one.
// The binary rule's post-pass only merges multiple labelmap layers.
template <typename Rule, typename Target>
static vtkSmartPointer<Target> convertSegment(vtkPolyData* source)
{
    if (!source)
        return nullptr;
    vtkNew<Rule> rule;
    vtkNew<vtkSegment> segment;
    segment->AddRepresentation(rule->GetSourceRepresentationName(), source);
    if (!rule->Convert(segment))
        return nullptr;
    return Target::SafeDownCast(segment->GetRepresentation(rule->GetTargetRepresentationName()));
}

vtkSmartPointer<vtkPolyData> Converters::convertContourRoiToRibbon(std::vector<float> const &flatPoints, std::vector<int> const &numPoints, ProgressFunc progressCB)
{
    POLYSEG_STAGE("build contours");
    vtkSmartPointer<vtkPolyData> planarContoursPolyData = createPlanarContoursPolyDataFromPoints(flatPoints, numPoints);
    POLYSEG_STAGE("");
    if (!planarContoursPolyData)
        return nullptr;
    progressCB("Create vtkPolyData object from points", 5);

    POLYSEG_STAGE("build ribbon");
    auto ribbon = convertSegment<vtkPlanarContourToRibbonModelConversionRule, vtkPolyData>(planarContoursPolyData);
    POLYSEG_STAGE("");
    if (!ribbon)
        progressCB("Create vtkPolyData object from points", 300);
    return ribbon;
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertRibbonToLabelmap(vtkSmartPointer<vtkPolyData> ribbonPolyData, ProgressFunc)
{
    POLYSEG_STAGE("rasterize");
    auto result = convertSegment<vtkRibbonModelToBinaryLabelmapConversionRule, vtkOrientedImageData>(ribbonPolyData);
    POLYSEG_STAGE("");
    return result;
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertRibbonInfoToLabelmap(std::vector<float> const &points, std::vector<int> const &polys, ProgressFunc progressCB)
{
    POLYSEG_STAGE("build mesh");
    vtkSmartPointer<vtkPolyData> ribbonPolyData = createSurfaceFromPointsAndPolys(points, polys);
    POLYSEG_STAGE("");
    return this->convertRibbonToLabelmap(ribbonPolyData, progressCB);
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertSurfaceInfoToLabelmap(std::vector<float> const &points, std::vector<int> const &polys, ProgressFunc progressCB)
{
    POLYSEG_STAGE("build mesh");
    vtkSmartPointer<vtkPolyData> closedSurfacePolyData = createSurfaceFromPointsAndPolys(points, polys);
    POLYSEG_STAGE("");
    return this->convertSurfaceToLabelmap(closedSurfacePolyData, progressCB);
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertSurfaceToLabelmap(vtkSmartPointer<vtkPolyData> closedSurfacePolyData, ProgressFunc)
{
    POLYSEG_STAGE("rasterize");
    auto result = convertSegment<vtkClosedSurfaceToBinaryLabelmapConversionRule, vtkOrientedImageData>(closedSurfacePolyData);
    POLYSEG_STAGE("");
    return result;
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertSurfaceToFractionalLabelmap(vtkSmartPointer<vtkPolyData> closedSurfacePolyData, ProgressFunc progressCB)
{
    // Run the surface to labelmap conversion
    // Register converter rules
    vtkSegmentationConverterFactory::GetInstance()->RegisterConverterRule(
        vtkSmartPointer<vtkClosedSurfaceToFractionalLabelmapConversionRule>::New());

    // create a segment
    vtkNew<vtkSegment> segment;
    segment->SetName("segment");
    segment->AddRepresentation(
        vtkSegmentationConverter::GetSegmentationClosedSurfaceRepresentationName(), closedSurfacePolyData.GetPointer());
    if (!segment->GetRepresentation(vtkSegmentationConverter::GetSegmentationClosedSurfaceRepresentationName()))
    {
        // std::cerr << __LINE__ << ": Failed to add closed surface representation to segment!" << std::endl;
        return NULL;
    }

    // Create segmentation and add the segment
    vtkNew<vtkSegmentation> segmentation;
    segmentation->SetMasterRepresentationName(
        vtkSegmentationConverter::GetSegmentationClosedSurfaceRepresentationName());
    segmentation->AddSegment(segment.GetPointer());
    if (segmentation->GetNumberOfSegments() != 1)
    {
        // std::cerr << __LINE__ << ": Failed to add segment to segmentation!" << std::endl;
        return NULL;
    }

    // Convert to binary labelmap with reference geometry
    segmentation->CreateRepresentation(vtkSegmentationConverter::GetSegmentationFractionalLabelmapRepresentationName());
    vtkSmartPointer<vtkOrientedImageData> labelMap = vtkOrientedImageData::SafeDownCast(
        segment->GetRepresentation(vtkSegmentationConverter::GetSegmentationFractionalLabelmapRepresentationName()));
    if (!labelMap)
    {
        // std::cerr << __LINE__ << ": Failed to convert closed surface representation to binary labelmap with custom reference geometry!" << std::endl;
        return NULL;
    }
    return labelMap;
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertSurfaceInfoToFractionalLabelmap(std::vector<float> const &points, std::vector<int> const &polys, ProgressFunc progressCB)
{
    vtkSmartPointer<vtkPolyData> closedSurfacePolyData = createSurfaceFromPointsAndPolys(points, polys);
    return this->convertSurfaceToFractionalLabelmap(closedSurfacePolyData, progressCB);
}

vtkSmartPointer<vtkPolyData> Converters::convertFractionalLabelmapToSurface(vtkSmartPointer<vtkOrientedImageData> closedSurfacePolyData, ProgressFunc progressCB)
{
    // Run the surface to labelmap conversion
    // Register converter rules
    vtkSegmentationConverterFactory::GetInstance()->RegisterConverterRule(
        vtkSmartPointer<vtkFractionalLabelmapToClosedSurfaceConversionRule>::New());

    // create a segment
    vtkNew<vtkSegment> segment;
    segment->SetName("segment");
    segment->AddRepresentation(
        vtkSegmentationConverter::GetSegmentationFractionalLabelmapRepresentationName(), closedSurfacePolyData.GetPointer());
    if (!segment->GetRepresentation(vtkSegmentationConverter::GetSegmentationFractionalLabelmapRepresentationName()))
    {
        // std::cerr << __LINE__ << ": Failed to add closed surface representation to segment!" << std::endl;
        return NULL;
    }

    // Create segmentation and add the segment
    vtkNew<vtkSegmentation> segmentation;
    segmentation->SetMasterRepresentationName(
        vtkSegmentationConverter::GetSegmentationFractionalLabelmapRepresentationName());
    segmentation->AddSegment(segment.GetPointer());
    if (segmentation->GetNumberOfSegments() != 1)
    {
        // std::cerr << __LINE__ << ": Failed to add segment to segmentation!" << std::endl;
        return NULL;
    }

    // Convert to binary labelmap with reference geometry
    segmentation->CreateRepresentation(vtkSegmentationConverter::GetSegmentationClosedSurfaceRepresentationName());
    vtkSmartPointer<vtkPolyData> closedSurface = vtkPolyData::SafeDownCast(
        segment->GetRepresentation(vtkSegmentationConverter::GetSegmentationFractionalLabelmapRepresentationName()));
    if (!closedSurface)
    {
        // std::cerr << __LINE__ << ": Failed to convert closed surface representation to binary labelmap with custom reference geometry!" << std::endl;
        return NULL;
    }
    return closedSurface;
}

vtkSmartPointer<vtkPolyData> Converters::convertContourRoiToSurface(std::vector<float> const &flatPoints, std::vector<int> const &numPoints,
                                                                    ProgressFunc progressCB)
{
    vtkThreadedImageAlgorithm::SetGlobalDefaultEnableSMP(true);

    POLYSEG_STAGE("build contours");
    vtkSmartPointer<vtkPolyData> planarContoursPolyData = createPlanarContoursPolyDataFromPoints(flatPoints, numPoints);
    POLYSEG_STAGE("");
    if (!planarContoursPolyData)
        return nullptr;
    progressCB("Create vtkPolyData object from points", 5);

    // Run the conversion
    vtkSmartPointer<icrPlanarContourToClosedSurfaceConversion> converter =
        vtkSmartPointer<icrPlanarContourToClosedSurfaceConversion>::New();

    converter->setCallbackFunctions(progressCB);

    POLYSEG_STAGE("prepare contours");
    vtkSmartPointer<vtkPolyData> closedSurfacePolyData = converter->Convert(planarContoursPolyData);
    POLYSEG_STAGE("");

    return closedSurfacePolyData;
}

vtkSmartPointer<vtkOrientedImageData> Converters::convertContourRoiToLabelmap(std::vector<float> const &flatPoints, std::vector<int> const &numPoints,
                                                                              ProgressFunc progressCB)
{
    vtkThreadedImageAlgorithm::SetGlobalDefaultEnableSMP(true);

    POLYSEG_STAGE("build contours");
    vtkSmartPointer<vtkPolyData> planarContoursPolyData = createPlanarContoursPolyDataFromPoints(flatPoints, numPoints);
    POLYSEG_STAGE("");
    if (!planarContoursPolyData)
        return nullptr;

    // Run the contour to surface conversion
    vtkSmartPointer<icrPlanarContourToClosedSurfaceConversion> converter =
        vtkSmartPointer<icrPlanarContourToClosedSurfaceConversion>::New();

    converter->setCallbackFunctions(progressCB);

    POLYSEG_STAGE("prepare contours");
    vtkSmartPointer<vtkPolyData> closedSurfacePolyData = converter->Convert(planarContoursPolyData);
    POLYSEG_STAGE("");
    progressCB("Create vtkPolyData object from points", 5);
    return this->convertSurfaceToLabelmap(closedSurfacePolyData, progressCB);
}
