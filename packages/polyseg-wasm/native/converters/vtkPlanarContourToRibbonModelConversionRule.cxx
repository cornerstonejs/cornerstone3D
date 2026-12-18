/*==============================================================================

  Copyright (c) Laboratory for Percutaneous Surgery (PerkLab)
  Queen's University, Kingston, ON, Canada. All Rights Reserved.

  See COPYRIGHT.txt
  or http://www.slicer.org/copyright/copyright.txt for details.

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.

  This file was originally developed by Csaba Pinter, PerkLab, Queen's University
  and was supported through the Applied Cancer Research Unit program of Cancer Care
  Ontario with funds provided by the Ontario Ministry of Health and Long-Term Care

  Modified by the Cornerstone3D project; see its repository history for the changes.
==============================================================================*/
// Segmentations includes
#include "vtkPlanarContourToRibbonModelConversionRule.h"

// VTK includes
#include <vtkObjectFactory.h>
#include <vtkVector.h>
#include <vtkPolyData.h>
#include <vtkCellArray.h>
#include <vtkPlane.h>
#include <vtkCleanPolyData.h>
#include <vtkPolyDataNormals.h>
#include <vtkRibbonFilter.h>
#include "PolySegProfile.h"
#include "TriangleStrips.h"
#include <climits>
#include <vtkMath.h>
#include <vtkSegment.h>

// STD includes
#include <algorithm>
#include <cmath>
#include <cstring>
#include <vector>
#include <sstream>

#define EPSILON 0.0001

//----------------------------------------------------------------------------
// Utility functions
namespace
{
  vtkVector3d operator-(const vtkVector3d &a, const vtkVector3d &b)
  {
    vtkVector3d result;
    result.SetX(a.GetX() - b.GetX());
    result.SetY(a.GetY() - b.GetY());
    result.SetZ(a.GetZ() - b.GetZ());
    return result;
  }

  bool AreEqualWithTolerance(double a, double b)
  {
    return fabs(a - b) < EPSILON;
  }

  double MajorityValue(const std::vector<double> &spacingValues, std::string &outputMessage)
  {
    std::map<double, int> spacingValueFrequencies;
    double averageTotal(0.0);
    double averageCount(0.0);
    for (std::vector<double>::const_iterator it = spacingValues.begin(); it != spacingValues.end(); ++it)
    {
      double roundedSpacingValue = vtkMath::Round((*it) / EPSILON) * EPSILON; // Round value to consider spacings within tolerance the same
      averageTotal += *it;
      averageCount++;
      spacingValueFrequencies[roundedSpacingValue]++;
    }
    double majorityValue(0.0);
    int majorityCount(-1);
    std::stringstream outputStringStream;
    for (std::map<double, int>::iterator it = spacingValueFrequencies.begin(); it != spacingValueFrequencies.end(); ++it)
    {
      outputStringStream << "  Planar spacing: " << it->first << ". Frequency: " << it->second << "." << std::endl;
      if (it->second > majorityCount)
      {
        majorityValue = it->first;
        majorityCount = it->second;
      }
    }
    outputMessage = outputStringStream.str();
    return majorityValue;
  }
}

//----------------------------------------------------------------------------
vtkSegmentationConverterRuleNewMacro(vtkPlanarContourToRibbonModelConversionRule);

//----------------------------------------------------------------------------
vtkPlanarContourToRibbonModelConversionRule::vtkPlanarContourToRibbonModelConversionRule()
{
  // this->ConversionParameters[GetXYParameterName()] = std::make_pair("value", "description");
}

//----------------------------------------------------------------------------
vtkPlanarContourToRibbonModelConversionRule::~vtkPlanarContourToRibbonModelConversionRule() = default;

//----------------------------------------------------------------------------
unsigned int vtkPlanarContourToRibbonModelConversionRule::GetConversionCost(vtkDataObject *vtkNotUsed(sourceRepresentation) /*=nullptr*/, vtkDataObject *vtkNotUsed(targetRepresentation) /*=nullptr*/)
{
  // Rough input-independent guess (ms)
  // Increase to quasi infinity, so that this path is never chosen by default, but the user has to manually request it.
  // This is due to the superiority of the triangulated and end-capped closed surface path.
  return 50;
}

//----------------------------------------------------------------------------
vtkDataObject *vtkPlanarContourToRibbonModelConversionRule::ConstructRepresentationObjectByRepresentation(std::string representationName)
{
  if (!representationName.compare(this->GetSourceRepresentationName()) || !representationName.compare(this->GetTargetRepresentationName()))
  {
    return (vtkDataObject *)vtkPolyData::New();
  }
  else
  {
    return nullptr;
  }
}

//----------------------------------------------------------------------------
vtkDataObject *vtkPlanarContourToRibbonModelConversionRule::ConstructRepresentationObjectByClass(std::string className)
{
  if (!className.compare("vtkPolyData"))
  {
    return (vtkDataObject *)vtkPolyData::New();
  }
  else
  {
    return nullptr;
  }
}

namespace
{
// Fixed-width, default-normal case of vtkRibbonFilter, VTK dcc0ce36db.
// Copyright (c) 1993-2015 Ken Martin, Will Schroeder, Bill Lorensen.
// All rights reserved. See THIRD_PARTY_NOTICES.txt for the VTK BSD license.
//
// No attributes are exposed by this converter. Each line produces its own
// vertices, so merging an equal coordinate on another line has no effect.
// Only consecutive duplicates can change the sequence within a line.
bool ribbonPoints(vtkPolyData* input, const double* normal, double width,
                  vtkPoints* points, std::vector<vtkIdType>& ends)
{
  auto* lines = input->GetLines();
  if (input->GetPoints()->GetDataType() != VTK_FLOAT || !lines || !(width > 0))
    return false;
  const auto* xyz = static_cast<const float*>(input->GetPoints()->GetVoidPointer(0));
  const double n[] = { float(normal[0]), float(normal[1]), float(normal[2]) };
  const double angle = vtkMath::RadiansFromDegrees(90.0);
  const double cosine = std::cos(angle), sine = std::sin(angle);
  if (!lines->GetNumberOfCells() || lines->GetNumberOfConnectivityIds() > INT_MAX / 6)
    return false;
  points->SetNumberOfPoints(2 * lines->GetNumberOfConnectivityIds());
  auto* out = static_cast<float*>(points->GetVoidPointer(0));
  // Each strip has consecutive ids. Its end is all the triangulator needs.
  ends.reserve(lines->GetNumberOfCells());
  std::vector<vtkIdType> ids;
  vtkIdType next = 0;
  for (vtkIdType cell = 0; cell < lines->GetNumberOfCells(); ++cell)
  {
    vtkIdType count;
    const vtkIdType* source;
    lines->GetCellAtId(cell, count, source);
    ids.clear();
    for (vtkIdType i = 0; i < count; ++i)
    {
      const float* p = xyz + 3 * source[i];
      for (int k = 0; k < 3; ++k)
        if (p[k] == 0 && std::signbit(p[k])) return false;
      if (ids.empty() || !std::equal(p, p + 3, xyz + 3 * ids.back()))
        ids.push_back(source[i]);
    }
    if (ids.size() < 2) return false;
    double tangent[3] = {};
    for (size_t i = 0; i < ids.size(); ++i)
    {
      const float* p = xyz + 3 * ids[i];
      double previous[3], average[3], across[3], perpendicular[3];
      for (int k = 0; k < 3; ++k)
      {
        previous[k] = tangent[k];
        if (i + 1 < ids.size()) tangent[k] = double(xyz[3 * ids[i + 1] + k]) - p[k];
        if (i == 0) previous[k] = tangent[k];
      }
      // VTK normalizes the next tangent again at the final vertex.
      if (vtkMath::Normalize(tangent) == 0) return false;
      for (int k = 0; k < 3; ++k)
        average[k] = 0.5 * (previous[k] + tangent[k]);
      if (vtkMath::Normalize(average) == 0) return false;
      vtkMath::Cross(average, n, across);
      if (vtkMath::Normalize(across) == 0) return false;
      vtkMath::Cross(across, average, perpendicular);
      vtkMath::Normalize(perpendicular);
      for (int k = 0; k < 3; ++k)
      {
        const double d = width * (across[k] * cosine + perpendicular[k] * sine);
        out[k] = p[k] - d;
        out[k + 3] = p[k] + d;
      }
      out += 6;
    }
    next += 2 * ids.size();
    ends.push_back(next);
  }
  points->SetNumberOfPoints(next);
  return true;
}

// vtkRibbonFilter emits disjoint, consistently wound strips with consecutive
// point ids. On such a strip the only possible neighbour of a triangle on
// its leading edge is the previous triangle. We can apply the 30-degree
// vtkPolyDataNormals split in order, without building general mesh links or
// computing vertex normals that the JS mesh does not return.
bool ribbonTriangles(vtkPoints* points, const std::vector<vtkIdType>& ends, vtkPolyData* output)
{
  const auto* xyz = static_cast<const float*>(points->GetVoidPointer(0));
  const vtkIdType count = points->GetNumberOfPoints();
  const vtkIdType n = count - 2 * ends.size();
  std::vector<vtkIdType> duplicate;
  vtkNew<vtkCellArray> triangles;
  triangles->Use32BitStorage();
  if (!triangles->ResizeExact(n, 3 * n)) return false;
  auto* offsets = triangles->GetOffsetsArray32()->GetPointer(0);
  auto* ids = triangles->GetConnectivityArray32()->GetPointer(0);
  const double cosAngle = std::cos(vtkMath::RadiansFromDegrees(30.0));
  vtkIdType first = 0, written = 0;
  for (vtkIdType end : ends)
  {
    float previous[3] = {};
    vtkIdType a = first, b = first + 1;
    for (vtkIdType i = first; i + 2 < end; ++i)
    {
      const bool odd = (i & 1) != 0; // every strip starts at an even id
      const auto current = labelmap::normal(xyz, i + odd, i + !odd, i + 2);
      if (i > first && !(vtkMath::Dot(previous, current.data()) > cosAngle))
      {
        // The two shared ids are duplicated in ascending source point order.
        a = count + duplicate.size();
        b = a + 1;
        duplicate.push_back(i);
        duplicate.push_back(i + 1);
      }
      *offsets++ = written;
      ids[written++] = odd ? b : a;
      ids[written++] = odd ? a : b;
      ids[written++] = i + 2;
      a = b;
      b = i + 2;
      std::copy(current.begin(), current.end(), previous);
    }
    first = end;
  }
  *offsets = written;
  for (vtkIdType id : duplicate)
  {
    double point[3];
    points->GetPoint(id, point);
    points->InsertNextPoint(point);
  }
  output->SetPoints(points);
  output->SetPolys(triangles);
  return true;
}
} // namespace

//----------------------------------------------------------------------------
bool vtkPlanarContourToRibbonModelConversionRule::Convert(vtkSegment *segment)
{
  this->CreateTargetRepresentation(segment);
  // Check validity of source and target representation objects
  vtkPolyData *planarContourPolyData = vtkPolyData::SafeDownCast(segment->GetRepresentation(this->GetSourceRepresentationName()));
  if (!planarContourPolyData)
  {
    vtkErrorMacro("Convert: Source representation is not a poly data!");
    return false;
  }
  vtkPolyData *ribbonModelPolyData = vtkPolyData::SafeDownCast(segment->GetRepresentation(this->GetTargetRepresentationName()));
  if (!ribbonModelPolyData)
  {
    vtkErrorMacro("Convert: Target representation is not a poly data!");
    return false;
  }
  if (planarContourPolyData->GetNumberOfPoints() < 3 || planarContourPolyData->GetNumberOfCells() < 1)
  {
    vtkErrorMacro("Convert: Cannot create ribbon model from planar contour with number of points: " << planarContourPolyData->GetNumberOfPoints() << " and number of cells: " << planarContourPolyData->GetNumberOfCells());
    return false;
  }

  // Compute plane spacing of contours
  vtkSmartPointer<vtkPlane> contoursPlane = vtkSmartPointer<vtkPlane>::New();
  double sliceThickness = this->ComputeContourPlaneSpacing(planarContourPolyData, contoursPlane);

  POLYSEG_STAGE("ribbon points");
  vtkNew<vtkPoints> points;
  std::vector<vtkIdType> ends;
  if (ribbonPoints(planarContourPolyData, contoursPlane->GetNormal(), sliceThickness / 2.0,
                   points, ends))
  {
    POLYSEG_STAGE("ribbon triangles");
    if (ribbonTriangles(points, ends, ribbonModelPolyData)) return true;
  }

  // Remove coincident points (if there are multiple contour points at the same position then the ribbon filter fails)
  vtkSmartPointer<vtkCleanPolyData> cleaner = vtkSmartPointer<vtkCleanPolyData>::New();
  cleaner->SetInputData(planarContourPolyData);

  POLYSEG_STAGE("clean contours");
  cleaner->Update();
  POLYSEG_STAGE("ribbon points");
  // Convert to ribbon using vtkRibbonFilter
  vtkSmartPointer<vtkRibbonFilter> ribbonFilter = vtkSmartPointer<vtkRibbonFilter>::New();
  ribbonFilter->SetInputConnection(cleaner->GetOutputPort());
  ribbonFilter->SetDefaultNormal(contoursPlane->GetNormal());
  ribbonFilter->UseDefaultNormalOn();
  ribbonFilter->SetWidth(sliceThickness / 2.0);
  ribbonFilter->SetAngle(90.0);
  ribbonFilter->Update();

  POLYSEG_STAGE("ribbon triangles");

  vtkSmartPointer<vtkPolyDataNormals> normalFilter = vtkSmartPointer<vtkPolyDataNormals>::New();
  normalFilter->SetInputConnection(ribbonFilter->GetOutputPort());
  normalFilter->ConsistencyOn();
  normalFilter->Update();

  ribbonModelPolyData->DeepCopy(normalFilter->GetOutput());

  return true;
}

//----------------------------------------------------------------------------
bool vtkPlanarContourToRibbonModelConversionRule::ComputePlaneForContour(vtkPoints *contourPoints, vtkIdType numberOfPoints,
    const vtkIdType *ids, vtkPlane *contourPlane)
{
  if (!contourPoints || !ids || !contourPlane)
  {
    vtkErrorMacro("ComputePlaneForContour: Invalid arguments!");
    return false;
  }

  if (numberOfPoints < 3)
  {
    vtkWarningMacro("ComputePlaneForContour: Contour does not contain enough points to extract a planar equation.");
    return false;
  }

  // Compute equation of the current plane from the first point, and two other points about equal number of points away from the first one.
  // This heuristic method attempts to get an as accurate plane normal vector as possible by maximizing expected distance between plane points.
  int firstPointIndex = ids[0];
  int secondPointIndex = ids[numberOfPoints / 3];
  int thirdPointIndex = ids[2 * numberOfPoints / 3];
  // Sanity check of indices
  if (secondPointIndex == firstPointIndex || secondPointIndex == thirdPointIndex)
  {
    vtkErrorMacro("ComputePlaneForContour: Invalid contour point indices for computing plane equation. This is probably a bug, please report!");
    return false;
  }

  // Get plane points
  double firstPointArray[3] = {0.0, 0.0, 0.0};
  contourPoints->GetPoint(firstPointIndex, firstPointArray);
  double secondPointArray[3] = {0.0, 0.0, 0.0};
  contourPoints->GetPoint(secondPointIndex, secondPointArray);
  double thirdPointArray[3] = {0.0, 0.0, 0.0};
  contourPoints->GetPoint(thirdPointIndex, thirdPointArray);
  vtkVector3d firstPlanePoint(firstPointArray[0], firstPointArray[1], firstPointArray[2]);
  vtkVector3d secondPlanePoint(secondPointArray[0], secondPointArray[1], secondPointArray[2]);
  vtkVector3d thirdPlanePoint(thirdPointArray[0], thirdPointArray[1], thirdPointArray[2]);
  // Compute plane vectors: two vectors on the plane, and the normal
  vtkVector3d currentPlaneIVector(secondPlanePoint - firstPlanePoint);
  vtkVector3d currentPlaneJVector(thirdPlanePoint - firstPlanePoint);
  vtkVector3d currentPlaneKVector(currentPlaneIVector.Cross(currentPlaneJVector));

  // Attempt to compute plane equation with brute force
  // if the heuristic choice of plane points produces collinear vectors
  if (currentPlaneKVector.GetX() == 0 && currentPlaneKVector.GetY() == 0 && currentPlaneKVector.GetZ() == 0)
  {
    for (int pointIndex = 0; pointIndex < numberOfPoints - 2; ++pointIndex)
    {
      contourPoints->GetPoint(pointIndex, firstPointArray);
      contourPoints->GetPoint(pointIndex + 1, secondPointArray);
      contourPoints->GetPoint(pointIndex + 2, thirdPointArray);
      firstPlanePoint = vtkVector3d(firstPointArray[0], firstPointArray[1], firstPointArray[2]);
      secondPlanePoint = vtkVector3d(secondPointArray[0], secondPointArray[1], secondPointArray[2]);
      thirdPlanePoint = vtkVector3d(thirdPointArray[0], thirdPointArray[1], thirdPointArray[2]);
      currentPlaneIVector = secondPlanePoint - firstPlanePoint;
      currentPlaneJVector = thirdPlanePoint - firstPlanePoint;
      currentPlaneKVector = currentPlaneIVector.Cross(currentPlaneJVector);

      if (!(currentPlaneKVector.GetX() == 0 && currentPlaneKVector.GetY() == 0 && currentPlaneKVector.GetZ() == 0))
      {
        break;
      }
    }

    // Check for valid plane vector and report failure if all attempts failed to produce a valid one
    if (currentPlaneKVector.GetX() == 0 && currentPlaneKVector.GetY() == 0 && currentPlaneKVector.GetZ() == 0)
    {
      vtkErrorMacro("ComputePlaneForContour: All points in contour plane produce co-linear vectors. Unable to determine equation of the plane.");
      return false;
    }
  }

  // Normalize normal vector
  currentPlaneKVector.Normalize();

  // Setup output computed plane
  contourPlane->SetNormal(currentPlaneKVector.GetX(), currentPlaneKVector.GetY(), currentPlaneKVector.GetZ());
  contourPlane->SetOrigin(firstPlanePoint.GetX(), firstPlanePoint.GetY(), firstPlanePoint.GetZ());

  return true;
}

//----------------------------------------------------------------------------
double vtkPlanarContourToRibbonModelConversionRule::ComputeContourPlaneSpacing(vtkPolyData *planarContourPolyData, vtkPlane *contoursPlane)
{
  // Check input planar contour for suitable number of planes
  int numberOfPlanes = planarContourPolyData->GetNumberOfCells();
  if (!numberOfPlanes)
  {
    vtkErrorMacro("ComputeContourPlaneSpacing: Empty planar contour. Returning default spacing 1.0.");
    return 1.0;
  }
  if (numberOfPlanes < 2)
  {
    vtkErrorMacro("ComputeContourPlaneSpacing: Less than two planes detected, thus it is not possible to calculate plane spacing. Returning default spacing 1.0");
    return 1.0;
  }

  // Get all contour points
  vtkPoints *points = planarContourPolyData->GetPoints();

  // Computed output variables
  std::vector<double> planeSpacingValues;
  bool consistentPlaneSpacing = true;
  double distanceBetweenContourPlanes = -1.0; // The found distance between planes if consistent

  // All contour planes, with their distances from the first plane
  std::vector<double> distances;
  distances.reserve(numberOfPlanes);
  vtkNew<vtkPlane> currentContourPlane;
  vtkCellArray* lines = planarContourPolyData->GetLines();
  double firstNormal[3] = {0.0, 0.0, 0.0};
  double firstOrigin[3] = {0.0, 0.0, 0.0};

  // Iterate over each contour in the set, computing planar spacing values for every contour
  for (int contourIndex = 0; contourIndex < planarContourPolyData->GetNumberOfCells(); ++contourIndex)
  {
    // Get contour cell
    vtkIdType count;
    const vtkIdType* ids;
    lines->GetCellAtId(contourIndex, count, ids);
    bool validPlane = this->ComputePlaneForContour(points, count, ids, currentContourPlane);
    if (!validPlane)
    {
      vtkWarningMacro("ComputeContourPlaneSpacing: Unable to calculate plane for contour " << contourIndex << ". Skipping contour.");
      continue;
    }

    // Store first plane parameters to compute distances
    if (distances.empty())
    {
      currentContourPlane->GetNormal(firstNormal);
      currentContourPlane->GetOrigin(firstOrigin);
      distances.push_back(0.0);

      // Set first valid plane as output contours plane
      if (contoursPlane)
      {
        contoursPlane->SetOrigin(currentContourPlane->GetOrigin());
        contoursPlane->SetNormal(currentContourPlane->GetNormal());
      }
    }
    // Compute distance from first plane (also check if they are parallel)
    else
    {
      double normal[3] = {0.0, 0.0, 0.0};
      currentContourPlane->GetNormal(normal);
      // We accept normal vectors with the exact opposite direction, so we accept if their dot product is 1 or -1 (normal vectors have magnitude of 1)
      double dotProduct = (normal[0] * firstNormal[0]) + (normal[1] * firstNormal[1]) + (normal[2] * firstNormal[2]);
      if (!AreEqualWithTolerance(fabs(dotProduct), 1.0))
      {
        vtkErrorMacro("ComputeContourPlaneSpacing: Contour planes in structures set are not parallel!");
      }

      // Store distance of current plane from first plane
      double distanceFromFirstPlane = vtkPlane::DistanceToPlane(firstOrigin, normal, currentContourPlane->GetOrigin());
      distances.push_back(distanceFromFirstPlane);
    }
  } // For all contour planes

  // Only the distinct distances affect spacing. Sorting the values keeps
  // the original order of subtractions and avoids retaining a plane per line.
  std::sort(distances.begin(), distances.end());
  distances.erase(std::unique(distances.begin(), distances.end()), distances.end());
  for (size_t i = 1; i < distances.size(); ++i)
  {
    double currentDistance = fabs(distances[i] - distances[i - 1]);
    if (!AreEqualWithTolerance(currentDistance, 0.0))
    {
      // Only add spacing value if it's not 0 - multiple contours may be drawn on the same plane and it's not considered for slice thickness computation
      planeSpacingValues.push_back(currentDistance);

      // Store current spacing as found spacing if has not been set
      if (distanceBetweenContourPlanes == -1.0)
      {
        distanceBetweenContourPlanes = currentDistance;
      }

      // Check for inconsistency
      if (!AreEqualWithTolerance(currentDistance, distanceBetweenContourPlanes) && consistentPlaneSpacing) // Only prompt the warning once
      {
        vtkWarningMacro("ComputeContourPlaneSpacing: Contour does not have consistent plane spacing (" << currentDistance << " != " << distanceBetweenContourPlanes << "). Using majority spacing value.");
        consistentPlaneSpacing = false;
      }
    } // If non-zero
  }

  // Calculate the majority value for the plane spacing from plane spacing values if inconsistent spacing was found
  if (!consistentPlaneSpacing)
  {
    std::string message("");
    distanceBetweenContourPlanes = MajorityValue(planeSpacingValues, message);
    vtkWarningMacro("ComputeContourPlaneSpacing: Inconsistent plane spacing. Details:\n"
                    << message << "Used contour spacing: " << distanceBetweenContourPlanes);
  }

  return distanceBetweenContourPlanes;
}
