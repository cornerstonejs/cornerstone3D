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

  This file was originally developed by Kyle Sunderland, PerkLab, Queen's University
  and was supported through the Applied Cancer Research Unit program of Cancer Care
  Ontario with funds provided by the Ontario Ministry of Health and Long-Term Care

  Modified by the Cornerstone3D project; see its repository history for the changes.
==============================================================================*/
#include "icrPlanarContourToClosedSurfaceConversion.h"
#include "PolySegProfile.h" // Cornerstone benchmark instrumentation
// VTK includes
#include <vtkCleanPolyData.h>
#include "ContourPath.h"
#include "ErodeCap.h"
#include <vtkImageData.h>
#include <vtkLine.h>
#include <vtkMarchingSquares.h>
#include <vtkPlane.h>
#include <vtkPolyDataToImageStencil.h>
#include <vtkPolygon.h>
#include <vtkPriorityQueue.h>
#include <vtkStripper.h>
#include <vtkTextureMapToPlane.h>
#include <vtkTransform.h>
#include <vtkTransformPolyDataFilter.h>
#include <vtkUnstructuredGrid.h>

// vtkAddon includes
#include <vtkAddonMathUtilities.h>

// STD includes
#include <algorithm>
#include <cstdint>

namespace
{
using Lines = std::vector<vtkSmartPointer<vtkIdList>>;

contour::Line loadLine(vtkPolyData* mesh, vtkIdList* ids)
{
  contour::Line line(ids->GetNumberOfIds());
  auto* points = mesh->GetPoints();
  if (points->GetDataType() == VTK_FLOAT)
  {
    const auto* xyz = static_cast<const float*>(points->GetVoidPointer(0));
    for (vtkIdType i = 0; i < ids->GetNumberOfIds(); ++i)
    {
      const float* p = xyz + 3 * ids->GetId(i);
      line[i] = { p[0], p[1], p[2] };
    }
  }
  else
    for (vtkIdType i = 0; i < ids->GetNumberOfIds(); ++i)
      mesh->GetPoint(ids->GetId(i), line[i].data());
  return line;
}

// The closest branch is the one containing the closest vertex. Concatenate
// in overlap order so that Match's first-index tie chooses the first branch,
// just like the strict distance comparison between VTK locators. A transition
// vertex belongs to both branches, closing the gap.
Lines splitBranches(vtkPolyData* mesh, vtkIdList* trunk, const Lines& lines)
{
  if (lines.size() == 1) return { trunk };
  Lines parts(lines.size());
  const vtkIdType count = trunk->GetNumberOfIds();
  size_t total = 0;
  for (const auto& line : lines) total += line->GetNumberOfIds();
  contour::Line candidates;
  candidates.reserve(total);
  std::vector<vtkIdList*> owner;
  owner.reserve(total);
  for (size_t j = 0; j < lines.size(); ++j)
  {
    parts[j] = vtkSmartPointer<vtkIdList>::New();
    const auto points = loadLine(mesh, lines[j]);
    candidates.insert(candidates.end(), points.begin(), points.end());
    owner.insert(owner.end(), points.size(), parts[j]);
  }
  if (candidates.empty() || !count) return parts;
  auto nearest = contour::Match::run(loadLine(mesh, trunk), candidates).first;
  vtkIdList* previous = nullptr;
  for (vtkIdType i = 0; i < count; ++i)
  {
    const vtkIdType id = trunk->GetId(i);
    vtkIdList* current = owner[nearest[i]];
    if (previous && previous != current) previous->InsertNextId(id);
    current->InsertNextId(id);
    previous = current;
  }
  if (trunk->GetId(0) == trunk->GetId(count - 1))
  {
    for (const auto& part : parts)
    {
      const vtkIdType n = part->GetNumberOfIds();
      if (n > 1 && part->GetId(0) != part->GetId(n - 1))
        part->InsertNextId(part->GetId(0));
    }
  }
  return parts;
}
} // namespace

enum CappingDirection
{
  CAPPING_BELOW,
  CAPPING_ABOVE,
};
static const CappingDirection CappingDirections[] = { CAPPING_BELOW, CAPPING_ABOVE };

//----------------------------------------------------------------------------
vtkStandardNewMacro(icrPlanarContourToClosedSurfaceConversion);

//----------------------------------------------------------------------------
icrPlanarContourToClosedSurfaceConversion::icrPlanarContourToClosedSurfaceConversion()
{
  this->DefaultSpacing[0] = 1.0;
  this->DefaultSpacing[1] = 1.0;

  this->AlternativeDimensions[0] = 28;
  this->AlternativeDimensions[1] = 28;
  this->AlternativeDimensions[2] = 1;

  this->ImagePadding[0] = 4;
  this->ImagePadding[1] = 4;
  this->ImagePadding[2] = 0;

  this->ConversionParameters->SetParameter(this->GetDefaultSliceThicknessParameterName(), "0.0",
    "Default thickness for contours if slice spacing cannot be calculated.");
  this->ConversionParameters->SetParameter(this->GetEndCappingParameterName(), "1",
    "Create end cap to close surface inside contours on the top and bottom of the structure.\n"
    "0 = leave contours open on surface exterior.\n"
    "1 (default) = close surface by generating smooth end caps.\n"
    "2 = close surface by generating straight end caps."
  );
}

//----------------------------------------------------------------------------
icrPlanarContourToClosedSurfaceConversion::~icrPlanarContourToClosedSurfaceConversion() = default;

//----------------------------------------------------------------------------
vtkSmartPointer<vtkPolyData> icrPlanarContourToClosedSurfaceConversion::Convert(vtkSmartPointer<vtkPolyData> planarContoursPolyData)
{
  if (!planarContoursPolyData)
  {
    vtkErrorMacro("Convert: Source representation is not a poly data!");
    return NULL;
  }
  vtkSmartPointer<vtkPolyData> ClosedSurfacePolyData = vtkSmartPointer<vtkPolyData>::New();

  // Copy the contours so that we can make modifications without affecting the original
  vtkSmartPointer<vtkPolyData> inputContoursCopy = vtkSmartPointer<vtkPolyData>::New();

  vtkSmartPointer<vtkMatrix4x4> contourToRASMatrix = vtkSmartPointer<vtkMatrix4x4>::New();
  this->CalculateContourTransform(planarContoursPolyData, contourToRASMatrix);

  vtkSmartPointer<vtkTransform> transformRASToContours = vtkSmartPointer<vtkTransform>::New();
  transformRASToContours->SetMatrix(contourToRASMatrix);
  vtkNew<vtkTransformPolyDataFilter> transformRASToContoursFilter;
  transformRASToContoursFilter->SetInputData(planarContoursPolyData);
  transformRASToContoursFilter->SetTransform(transformRASToContours);
  transformRASToContoursFilter->Update();
  inputContoursCopy->ShallowCopy(transformRASToContoursFilter->GetOutput());

  POLYSEG_STAGE("sort contours");
  //## Sort the input contours
  // Make sure the contours are in the right order.
  this->SortContours(inputContoursCopy);
  this->updateProgress("Sorted the input contours", 10);

  //## Fix key holes
  // remove keyholes from the lines
  POLYSEG_STAGE("keyholes");
  this->FixKeyholes(inputContoursCopy, 0.001, 3);
  this->updateProgress("Fixed key holes", 15);

  //## Set lines to counter-clockwise
  // set all lines to be counter-clockwise
  POLYSEG_STAGE("winding and spacing");
  this->SetLinesCounterClockwise(inputContoursCopy);
  this->updateProgress("Set lines to counter-clockwise", 20);

  vtkSmartPointer<vtkPoints> outputPoints = inputContoursCopy->GetPoints();
  vtkSmartPointer<vtkCellArray> outputLines = inputContoursCopy->GetLines();
  vtkSmartPointer<vtkCellArray> outputPolygons = vtkSmartPointer<vtkCellArray>::New(); // Triangles should be added to this

  outputPolygons->Use32BitStorage();
  outputPolygons->AllocateEstimate(2 * outputPoints->GetNumberOfPoints(), 3);

  // Total number of lines in the contours
  int numberOfLines = inputContoursCopy->GetNumberOfLines();
  if (!numberOfLines) return ClosedSurfacePolyData;

  //## Get spacing between lines
  double spacing = this->GetSpacingBetweenLines(inputContoursCopy);
  this->updateProgress("Calculated spacing between lines", 25);
  POLYSEG_STAGE("contour bounds");
  // Most contours connect to exactly one contour on the next plane. Cache
  // their ids and bounds. Only branches need split lines.
  Lines lineIds(numberOfLines);
  std::vector<std::array<double, 6>> bounds(numberOfLines);
  for (int i = 0; i < numberOfLines; ++i)
  {
    lineIds[i] = vtkSmartPointer<vtkIdList>::New();
    outputLines->GetCellAtId(i, lineIds[i]);
    inputContoursCopy->GetCellBounds(i, bounds[i].data());
  }
  auto linesOnPlane = [&](int first) {
    const double z = (bounds[first][4] + bounds[first][5]) / 2;
    int end = first + 1;
    while (end < numberOfLines &&
           std::abs((bounds[end][4] + bounds[end][5]) / 2 - z) < 0.1 * spacing)
      ++end;
    return end - first;
  };
  auto split = [&](vtkIdType line, const std::vector<vtkIdType>& overlaps) {
    Lines ids;
    for (vtkIdType j : overlaps) ids.push_back(lineIds[j]);
    return splitBranches(inputContoursCopy, lineIds[line], ids);
  };

  POLYSEG_STAGE("triangulate");
  std::vector<bool> lineTriganulatedToAbove(numberOfLines);
  std::vector<bool> lineTriganulatedToBelow(numberOfLines);

  // Get two consecutive planes.
  vtkIdType firstLineOnPlane1Index = 0; // pointer to first line on plane 1.
  int numberOfLinesInPlane1 = linesOnPlane(0);

  //## Tringulate between contours
  int progressCounterMax = 70;
  int updateProgressFrequency = 1;
  if (numberOfLines > progressCounterMax)
  {
    updateProgressFrequency = std::lrint(numberOfLines / progressCounterMax);
  }
  int progressCounter1 = 0;
  int progressCounter2 = 25;
  // Loop through all of the contours in the polydata
  while (firstLineOnPlane1Index + numberOfLinesInPlane1 < numberOfLines)
  {
    vtkIdType firstLineOnPlane2Index = firstLineOnPlane1Index + numberOfLinesInPlane1; // pointer to first line on plane 2
    int numberOfLinesInPlane2 = linesOnPlane(firstLineOnPlane2Index); // number of lines on plane 2

    std::vector<std::vector<vtkIdType>> above(numberOfLinesInPlane1);
    std::vector<std::vector<vtkIdType>> below(numberOfLinesInPlane2);
    for (int i = 0; i < numberOfLinesInPlane1; ++i)
    {
      const auto& a = bounds[firstLineOnPlane1Index + i];
      for (int j = 0; j < numberOfLinesInPlane2; ++j)
      {
        const auto& b = bounds[firstLineOnPlane2Index + j];
        if (a[0] < b[1] && a[1] > b[0] && a[2] < b[3] && a[3] > b[2])
        {
          above[i].push_back(firstLineOnPlane2Index + j);
          below[j].push_back(firstLineOnPlane1Index + i);
        }
      }
    }

    // The overlap lists above are sorted by construction. Split each
    // trunk at most once per side, retaining the original triangle order.
    std::vector<Lines> dividedBelow(numberOfLinesInPlane2);
    for (int i = 0; i < numberOfLinesInPlane1; ++i)
    {
      const vtkIdType line = firstLineOnPlane1Index + i;
      Lines dividedAbove;
      if (above[i].size() > 1) dividedAbove = split(line, above[i]);
      for (size_t k = 0; k < above[i].size(); ++k)
      {
        const vtkIdType other = above[i][k];
        const int j = other - firstLineOnPlane2Index;
        vtkIdList* a = dividedAbove.empty() ? lineIds[line] : dividedAbove[k];
        vtkIdList* b = lineIds[other];
        if (below[j].size() > 1)
        {
          auto& parts = dividedBelow[j];
          if (parts.empty()) parts = split(other, below[j]);
          const auto it = std::lower_bound(below[j].begin(), below[j].end(), line);
          b = parts[it - below[j].begin()];
        }
        if (a->GetNumberOfIds() > 1 && b->GetNumberOfIds() > 1)
        {
          lineTriganulatedToAbove[line] = true;
          lineTriganulatedToBelow[other] = true;
          this->TriangulateBetweenContours(inputContoursCopy, a, b, outputPolygons);
        }
      }
    }

    // Advance the points
    firstLineOnPlane1Index = firstLineOnPlane2Index;
    numberOfLinesInPlane1 = numberOfLinesInPlane2;

    progressCounter1++;
    if (progressCounter1 % updateProgressFrequency == 0)
    {
      progressCounter2++;
      this->updateProgress("Tringulate between contours", progressCounter2);
    }
  }
  this->updateProgress("Finished tringulation between contours", 95);
  POLYSEG_STAGE("cap ends");
  //## Add end caps
  // Triangulate all contours which are exposed.
  if (vtkVariant(this->GetConversionParameter(this->GetEndCappingParameterName())).ToInt() != EndCappingModes::None)
  {
    this->EndCapping(inputContoursCopy, outputPolygons, lineTriganulatedToAbove, lineTriganulatedToBelow, spacing);
  }
  this->updateProgress("Added end caps", 98);
  POLYSEG_STAGE("finish mesh");
  // Initialize the output data.
  ClosedSurfacePolyData->SetPoints(outputPoints);
  //this->ClosedSurfacePolyData->SetLines(outputLines); // Do not include lines in poly data for nicer visualization
  ClosedSurfacePolyData->SetPolys(outputPolygons);

  vtkSmartPointer<vtkTransform> transformContoursToRAS = vtkSmartPointer<vtkTransform>::New();
  transformContoursToRAS->SetMatrix(contourToRASMatrix);
  transformContoursToRAS->Inverse();

  vtkNew<vtkTransformPolyDataFilter> transformPolyDataToRASFilter;
  transformPolyDataToRASFilter->SetInputData(ClosedSurfacePolyData);
  transformPolyDataToRASFilter->SetTransform(transformContoursToRAS);
  transformPolyDataToRASFilter->Update();
  ClosedSurfacePolyData->ShallowCopy(transformPolyDataToRASFilter->GetOutput());

  this->updateProgress("Finished the closed surface generation", 100);

  return ClosedSurfacePolyData;
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::TriangulateBetweenContours(vtkPolyData* inputROIPoints, vtkIdList* pointsInLine1, vtkIdList* pointsInLine2, vtkCellArray* outputPolygons)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("TriangulateBetweenContours: Invalid vtkPolyData!");
    return;
  }

  if (!pointsInLine1)
  {
    vtkErrorMacro("TriangulateBetweenContours: Invalid vtkIdList!");
    return;
  }

  if (!pointsInLine2)
  {
    vtkErrorMacro("TriangulateBetweenContours: Invalid vtkIdList!");
    return;
  }

  if (pointsInLine1->GetNumberOfIds() == 0 || pointsInLine2->GetNumberOfIds() == 0)
  {
    return;
  }

  int numberOfPointsInLine1 = pointsInLine1->GetNumberOfIds();
  int numberOfPointsInLine2 = pointsInLine2->GetNumberOfIds();

  const auto* a = pointsInLine1->GetPointer(0);
  const auto* b = pointsInLine2->GetPointer(0);
  const bool closed = b[0] == b[numberOfPointsInLine2 - 1];
  const contour::Path path(loadLine(inputROIPoints, pointsInLine1),
                           loadLine(inputROIPoints, pointsInLine2), closed);

  // Every step consumes one edge and emits one triangle. Reserve the whole
  // strip in VTK's arrays once, including the final offsets entry. Only
  // the second contour is rotated at the seam.
  int i = numberOfPointsInLine1 - 1;
  int j = numberOfPointsInLine2 - 1;
  int column = this->GetEndLoop(path.start, numberOfPointsInLine2, closed);
  const vtkIdType base = outputPolygons->GetNumberOfCells();
  auto* offsets = outputPolygons->GetOffsetsArray32()->WritePointer(base + 1, i + j);
  auto* triangles = outputPolygons->GetConnectivityArray32()->WritePointer(3 * base, 3 * (i + j));
  vtkIdType next = 3 * base;
  while (i || j)
  {
    triangles[0] = a[i];
    triangles[1] = b[column];
    if (path.stepLeft(i, j))
    {
      --j;
      column = this->GetPreviousLocation(column, numberOfPointsInLine2, closed);
      triangles[2] = b[column];
    }
    else
    {
      triangles[2] = a[--i];
    }
    triangles += 3;
    next += 3;
    *offsets++ = next;
  }
  outputPolygons->Modified();
}

//----------------------------------------------------------------------------
vtkIdType icrPlanarContourToClosedSurfaceConversion::GetEndLoop(vtkIdType startLoopIndex, int numberOfPoints, bool loopClosed)
{
  if (startLoopIndex != 0)
  {
    if (loopClosed)
    {
      return startLoopIndex;
    }

    return startLoopIndex - 1;
  }

  // If startLoop was 0, then it doesn't matter whether or not the loop was closed.
  return numberOfPoints - 1;
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::SortContours(vtkPolyData* inputROIPoints)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("inputROIPoints: Invalid vtkPolyData!");
    return;
  }
  int numberOfLines = inputROIPoints->GetNumberOfLines();

  vtkSmartPointer<vtkLine> originalLine;
  std::vector<std::pair<double, vtkIdType> > lineZIdPairs;

  // Loop through all of the lines
  for (vtkIdType currentLineID = 0; currentLineID < numberOfLines; ++currentLineID)
  {
    double bounds[6];
    inputROIPoints->GetCellBounds(currentLineID, bounds);

    // Calculate the average Z value of the line based on the bounds
    double averageZ = (bounds[4] + bounds[5]) / 2.0;

    // Add the pair as: (average Z :: line id)
    lineZIdPairs.push_back(std::make_pair(averageZ, currentLineID));
  }
  if (std::is_sorted(lineZIdPairs.begin(), lineZIdPairs.end()))
    return;
  std::sort(lineZIdPairs.begin(), lineZIdPairs.end());

  vtkSmartPointer<vtkCellArray> outputLines = vtkSmartPointer<vtkCellArray>::New();
  outputLines->Initialize();
  inputROIPoints->DeleteCells();

  // Loop through all of the lines
  for (vtkIdType currentLineID = 0; currentLineID < numberOfLines; ++currentLineID)
  {
    outputLines->InsertNextCell(inputROIPoints->GetCell(lineZIdPairs[currentLineID].second));
  }
  inputROIPoints->SetLines(outputLines);
  inputROIPoints->BuildCells();
}

//----------------------------------------------------------------------------
namespace
{
// Reject lines without a possible keyhole using a coarse XY grid. Keep the
// VTK radius search (including its tie order) for any possible match, crowded
// buckets or unsupported coordinates. A hash collision can only add work.
class KeyholeCheck
{
  std::vector<int> head;
  std::vector<int> next;

public:
  bool possible(vtkPolyData* mesh, vtkIdType line, double epsilon, int separation)
  {
    vtkIdType count;
    const vtkIdType* ids;
    mesh->GetLines()->GetCellAtId(line, count, ids);
    if (count < 2 || mesh->GetPoints()->GetDataType() != VTK_FLOAT || epsilon > 0.01)
      return true;
    const float* points = static_cast<const float*>(mesh->GetPoints()->GetVoidPointer(0));
    size_t capacity = 16;
    while (capacity < 2 * count) capacity *= 2;
    head.assign(capacity, -1);
    next.resize(count);
    auto bucket = [capacity](int x, int y) {
      return (uint32_t(x) * 73856093u ^ uint32_t(y) * 19349663u) & (capacity - 1);
    };

    // A coarser grid needs fewer neighbour probes on ordinary contours.
    // Use smaller cells for dense lines to avoid crowding the buckets.
    const double scale = count <= 4096 ? 8.0 : 32.0;
    const double radius = epsilon * scale; // always below half a cell
    int budget = 8 * count;
    for (int i = 0; i < count; ++i)
    {
      const double x = points[3 * ids[i]], y = points[3 * ids[i] + 1];
      if (!(std::abs(x) < 1e7 && std::abs(y) < 1e7)) return true;
      const double u = x * scale, v = y * scale;
      const int a = std::floor(u), b = std::floor(v);
      auto possibleIn = [&](int col, int row) {
        for (int j = head[bucket(col, row)]; j >= 0; j = next[j])
        {
          if (--budget <= 0) return true;
          const int delta = i - j;
          if (std::min(delta, int(count) - 1 - delta) > separation &&
              std::abs(x - points[3 * ids[j]]) <= epsilon &&
              std::abs(y - points[3 * ids[j] + 1]) <= epsilon)
            return true;
        }
        return false;
      };
      // At most one neighbour in each direction can be in range.
      const int dx = u - radius < a ? -1 : u + radius >= a + 1 ? 1 : 0;
      const int dy = v - radius < b ? -1 : v + radius >= b + 1 ? 1 : 0;
      if (possibleIn(a, b) ||
          (dx && possibleIn(a + dx, b)) ||
          (dy && possibleIn(a, b + dy)) ||
          (dx && dy && possibleIn(a + dx, b + dy)))
        return true;
      int& start = head[bucket(a, b)];
      next[i] = start;
      start = i;
    }
    return false;
  }
};
} // namespace

void icrPlanarContourToClosedSurfaceConversion::FixKeyholes(vtkPolyData* inputROIPoints, double epsilon, int minimumSeperation)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("inputROIPoints: Invalid vtkPolyData!");
    return;
  }

  vtkSmartPointer<vtkLine> originalLine;
  std::vector<vtkSmartPointer<vtkLine> > newLines;
  int pointsOfSeperation;

  int numberOfLines = inputROIPoints->GetNumberOfLines();

  KeyholeCheck check;
  std::vector<bool> possible(numberOfLines);
  bool any = false;
  for (int i = 0; i < numberOfLines; ++i)
  {
    possible[i] = check.possible(inputROIPoints, i, epsilon, minimumSeperation);
    any |= possible[i];
  }
  if (!any) return;

  for (vtkIdType currentLineId = 0; currentLineId < numberOfLines; ++currentLineId)
  {
    originalLine = vtkSmartPointer<vtkLine>::New();
    originalLine->DeepCopy(inputROIPoints->GetCell(currentLineId));

    vtkSmartPointer<vtkPoints> originalLinePoints = originalLine->GetPoints();
    int numberOfPointsInLine = originalLine->GetNumberOfPoints();

    if (!possible[currentLineId])
    {
      newLines.push_back(originalLine);
      continue;
    }

    vtkSmartPointer<vtkPolyData> linePolyData = vtkSmartPointer<vtkPolyData>::New();
    linePolyData->SetPoints(originalLinePoints);

    vtkSmartPointer<vtkPointLocator> pointLocator = vtkSmartPointer<vtkPointLocator>::New();
    pointLocator->SetDataSet(linePolyData);
    pointLocator->BuildLocator();

    bool keyHoleExists = false;

    // If the value of flags[i] is -1, the point is not part of a keyhole
    // If the value of flags[i] is >= 0, it represents a point that is
    // close enough that it could be considered part of a keyhole.
    std::vector< int > flags(numberOfPointsInLine);

    // Loop through and initialize the list of flags to -1.
    for (int i = 0; i < numberOfPointsInLine; ++i)
    {
      flags[i] = -1;
    }

    vtkNew<vtkIdList> pointsWithinRadius;
    for (int point1Id = 0; point1Id < numberOfPointsInLine; ++point1Id)
    {
      double point1[3] = { 0,0,0 };
      originalLinePoints->GetPoint(point1Id, point1);

      pointsWithinRadius->Reset();
      pointLocator->FindPointsWithinRadius(epsilon, point1, pointsWithinRadius);

      for (vtkIdType currentPointIndex = 0; currentPointIndex < pointsWithinRadius->GetNumberOfIds(); ++currentPointIndex)
      {
        int point2Id = pointsWithinRadius->GetId(currentPointIndex);

        // Make sure the points are not too close together on the line index-wise
        pointsOfSeperation = std::min(point2Id - point1Id, numberOfPointsInLine - 1 - point2Id + point1Id);
        if (pointsOfSeperation > minimumSeperation)
        {
          keyHoleExists = true;
          flags[point1Id] = point2Id;
          flags[point2Id] = point1Id;
        }

      }
    }

    if (!keyHoleExists)
    {
      newLines.push_back(originalLine);
    }
    else
    {
      size_t currentLayer = 0;
      bool pointInChannel = false;

      std::vector<vtkSmartPointer<vtkIdList> > rawLinePointIds;
      std::vector<vtkSmartPointer<vtkIdList> > finishedLinePointIds;

      // Loop through all of the points in the line
      for (int currentPointIndex = 0; currentPointIndex < numberOfPointsInLine; ++currentPointIndex)
      {

        // Add a new line if necessary
        if (currentLayer == rawLinePointIds.size())
        {
          vtkSmartPointer<vtkLine> newLine = vtkSmartPointer<vtkLine>::New();
          newLine->GetPoints()->SetData(originalLinePoints->GetData());

          vtkSmartPointer<vtkIdList> newLineIds = newLine->GetPointIds();
          newLineIds->Initialize();

          newLines.push_back(newLine);
          rawLinePointIds.push_back(newLineIds);
        }

        int currentPointId = originalLine->GetPointId(currentPointIndex);

        // If the current point is not part of a keyhole, add it to the current line
        if (flags[currentPointIndex] == -1)
        {
          rawLinePointIds[currentLayer]->InsertNextId(currentPointId);
          pointInChannel = false;
        }
        else
        {
          // If the current point is the start of a keyhole add the point to the line,
          // increment the layer, and start the channel.
          if (flags[currentPointIndex] > currentPointIndex && !pointInChannel)
          {
            rawLinePointIds[currentLayer]->InsertNextId(currentPointId);
            ++currentLayer;
            pointInChannel = true;
          }
          // If the current point is the end of a volume in the keyhole, add the point
          // to the line, remove the current line from the working list, deincrement
          // the layer, add the current line to the finished lines and start the,
          // channel.
          else if (flags[currentPointIndex] < currentPointIndex && !pointInChannel)
          {
            rawLinePointIds[currentLayer]->InsertNextId(currentPointId);
            finishedLinePointIds.push_back(rawLinePointIds[currentLayer]);
            rawLinePointIds.pop_back();
            if (currentLayer > 0)
            {
              --currentLayer;
            }
            pointInChannel = true;
          }
        }
      }

      // Add the remaining line to the finished list.
      for (size_t remainingLineId = 0; remainingLineId < rawLinePointIds.size(); ++remainingLineId)
      {
        finishedLinePointIds.push_back(rawLinePointIds[remainingLineId]);
      }

      // Loop through the completed lines and make sure that they are closed
      for (size_t finishedLineId = 0; finishedLineId < finishedLinePointIds.size(); ++finishedLineId)
      {
        if (finishedLinePointIds[finishedLineId]->GetNumberOfIds() > 0
          && finishedLinePointIds[finishedLineId]->GetId(0) != finishedLinePointIds[finishedLineId]->GetId(finishedLinePointIds[finishedLineId]->GetNumberOfIds() - 1))
        {
          finishedLinePointIds[finishedLineId]->InsertNextId(finishedLinePointIds[finishedLineId]->GetId(0));
        }
      }

    }
  }

  vtkSmartPointer<vtkCellArray> outputLines = vtkSmartPointer<vtkCellArray>::New();
  outputLines->Initialize();
  inputROIPoints->DeleteCells();
  for (size_t currentLineIndex = 0; currentLineIndex < newLines.size(); ++currentLineIndex)
  {
    // Only add the lines if they have more than 2 points
    if (newLines[currentLineIndex]->GetNumberOfPoints() > 1)
    {
      outputLines->InsertNextCell(newLines[currentLineIndex]);
    }
  }
  inputROIPoints->SetLines(outputLines);
  inputROIPoints->BuildCells();
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::SetLinesCounterClockwise(vtkPolyData* inputROIPoints)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("inputROIPoints: Invalid vtkPolyData!");
    return;
  }

  const auto* xyz = inputROIPoints->GetPoints()->GetDataType() == VTK_FLOAT
    ? static_cast<const float*>(inputROIPoints->GetPoints()->GetVoidPointer(0)) : nullptr;
  // Reverse connectivity only. vtkCellArray::DeepCopy is needed only if
  // at least one line is wound clockwise and the input cells are shared.
  auto* lines = inputROIPoints->GetLines();
  vtkSmartPointer<vtkCellArray> output;
  for (vtkIdType line = 0; line < lines->GetNumberOfCells(); ++line)
  {
    vtkIdType n;
    const vtkIdType* ids;
    lines->GetCellAtId(line, n, ids);
    if (n < 2) continue;
    double previous[3], current[3], area = 0;
    inputROIPoints->GetPoint(ids[0], previous);
    for (vtkIdType i = 1; i < n; ++i)
    {
      if (xyz)
      {
        current[0] = xyz[3 * ids[i]];
        current[1] = xyz[3 * ids[i] + 1];
      }
      else inputROIPoints->GetPoint(ids[i], current);
      area += (current[0] - previous[0]) * (current[1] + previous[1]);
      previous[0] = current[0];
      previous[1] = current[1];
    }
    if (area <= 0) continue;
    if (!output)
    {
      output = vtkSmartPointer<vtkCellArray>::New();
      output->DeepCopy(lines);
    }
    output->ReverseCellAtId(line);
  }
  if (output)
  {
    inputROIPoints->DeleteCells();
    inputROIPoints->SetLines(output);
    inputROIPoints->BuildCells();
  }
}

//----------------------------------------------------------------------------
bool icrPlanarContourToClosedSurfaceConversion::IsLineClockwise(vtkPolyData* inputROIPoints, vtkLine* line)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("IsLineClockwise: Invalid vtkPolyData!");
    return false;
  }

  if (!line)
  {
    vtkErrorMacro("IsLineClockwise: Invalid vtkLine!");
    return false;
  }

  int numberOfPoints = line->GetNumberOfPoints();

  // Calculate twice the area of the line.
  double areaSum = 0;

  for (int currentPointId = 0; currentPointId < numberOfPoints - 1; ++currentPointId)
  {
    double point1[3];
    inputROIPoints->GetPoint(line->GetPointId(currentPointId), point1);

    double point2[3];
    inputROIPoints->GetPoint(line->GetPointId(currentPointId + 1), point2);

    areaSum += (point2[0] - point1[0]) * (point2[1] + point1[1]);
  }

  // If the area is positive, the contour is clockwise,
  // If it is negative, the contour is counter-clockwise.
  return areaSum > 0;
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::ReverseLine(vtkLine* originalLine, vtkLine* newLine)
{
  if (!originalLine)
  {
    vtkErrorMacro("ReverseLine: Invalid vtkLine!");
    return;
  }

  if (!newLine)
  {
    vtkErrorMacro("ReverseLine: Invalid vtkLine!");
    return;
  }

  int numberOfPoints = originalLine->GetNumberOfPoints();

  vtkSmartPointer<vtkIdList> newPoints = newLine->GetPointIds();

  // Loop through the points in the original line in reverse
  for (int currentPointIndex = numberOfPoints - 1; currentPointIndex >= 0; currentPointIndex--)
  {
    vtkIdType currentPointId = originalLine->GetPointId(currentPointIndex);
    newPoints->InsertNextId(currentPointId);
  }
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::EndCapping(vtkPolyData* inputROIPoints, vtkCellArray* outputPolygons, const std::vector<bool>& lineTriganulatedToAbove, const std::vector<bool>& lineTriganulatedToBelow, double lineSpacing)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("EndCapping: Invalid input ROI points!");
    return;
  }

  if (!outputPolygons)
  {
    vtkErrorMacro("EndCapping: Invalid output poly data!");
    return;
  }

  int numberOfLines = inputROIPoints->GetNumberOfLines();

  // Loop through all of the lines in the polydata
  for (int currentLineIndex = 0; currentLineIndex < numberOfLines; ++currentLineIndex)
  {
    // Interior rings already have neighbours on both sides. Avoid copying
    // all their coordinates just to discard them.
    if (lineTriganulatedToAbove[currentLineIndex] && lineTriganulatedToBelow[currentLineIndex])
      continue;
    vtkNew<vtkLine> currentLine;
    currentLine->DeepCopy(inputROIPoints->GetCell(currentLineIndex));

    // If the current was not connected by a polygon to a contour above or below, then it needs to be capped
    for (CappingDirection direction : CappingDirections)
    {
      bool lineTriangulated = false;
      if (direction == CAPPING_ABOVE)
      {
        lineTriangulated = lineTriganulatedToAbove[currentLineIndex];
      }
      else // CAPPING_BELOW
      {
        lineTriangulated = lineTriganulatedToBelow[currentLineIndex];
      }

      if (!lineTriangulated)
      {
        double lineOffset = lineSpacing;
        if (direction == CAPPING_BELOW)
        {
          lineOffset = -lineSpacing;
        }

        // Create a new contour that is a half-slice thickness above the line
        vtkSmartPointer<vtkCellArray> externalLines = vtkSmartPointer<vtkCellArray>::New();
        this->CreateEndCapContour(inputROIPoints, currentLine, externalLines, lineOffset);

        int numberOfCells = externalLines->GetNumberOfCells();
        Lines idLists(numberOfCells);

        // Loop through all of the external lines that were created
        for (int currentLineId = 0; currentLineId < numberOfCells; ++currentLineId)
        {
          vtkSmartPointer<vtkIdList> lineIdList = vtkSmartPointer<vtkIdList>::New();
          externalLines->GetNextCell(lineIdList);
          idLists[currentLineId] = lineIdList;

          vtkIdType newLineId = inputROIPoints->InsertNextCell(VTK_LINE, lineIdList);
          inputROIPoints->BuildCells();

          vtkSmartPointer<vtkLine> newLine = vtkSmartPointer<vtkLine>::New();
          newLine->DeepCopy(inputROIPoints->GetCell(newLineId));

          this->TriangulateContourInterior(newLine, outputPolygons, direction == CAPPING_ABOVE);
        }

        const Lines parts = splitBranches(inputROIPoints, currentLine->GetPointIds(), idLists);
        for (int currentLineId = 0; currentLineId < numberOfCells; ++currentLineId)
        {
          if (direction == CAPPING_ABOVE)
          {
            this->TriangulateBetweenContours(inputROIPoints, parts[currentLineId], idLists[currentLineId], outputPolygons);
          }
          else
          {
            this->TriangulateBetweenContours(inputROIPoints, idLists[currentLineId], parts[currentLineId], outputPolygons);
          }
        }
      } // end if (!lineTriangulated)
    } // end for (CappingDirection direction : CappingDirections)
  } // end for (int currentLineIndex = 0; currentLineIndex < numberOfLines; ++currentLineIndex)
}

//----------------------------------------------------------------------------
double icrPlanarContourToClosedSurfaceConversion::GetSpacingBetweenLines(vtkPolyData* inputROIPoints)
{
  double defaultSliceThickness = this->ConversionParameters->GetValueAsDouble(this->GetDefaultSliceThicknessParameterName());

  if (!inputROIPoints)
  {
    vtkErrorMacro("GetSpacingBetweenLines: Invalid vtkPolyData!");
    return defaultSliceThickness;
  }
  if (inputROIPoints->GetNumberOfCells() < 2)
  {
    vtkErrorMacro("GetSpacingBetweenLines: Input polydata has less than two cells! Unable to calculate spacing.");
    return defaultSliceThickness;
  }

  // Vector containing the distance between lines on adjacent contour slices.
  std::vector<double> distances;
  double distanceSum = 0.0;

  double line1Bounds[6], line2Bounds[6];
  inputROIPoints->GetCellBounds(0, line1Bounds);
  vtkIdType lineId = 0;
  while (lineId < inputROIPoints->GetNumberOfLines() - 1)
  {
    inputROIPoints->GetCellBounds(lineId + 1, line2Bounds);

    // Calculate the distance as the difference between the z value in the middle of the bounding boxes of the two lines.
    double distance = std::abs((line1Bounds[4] + line1Bounds[5]) / 2 - (line2Bounds[4] + line2Bounds[5]) / 2);

    // If the distance between the lines is not zero, add it to the list
    if (distance > 0.01)
    {
      distances.push_back(distance);
      distanceSum += distance;
    }
    line1Bounds[4] = line2Bounds[4];
    line1Bounds[5] = line2Bounds[5];
    ++lineId;
  }

  if (distances.size() == 0)
  {
    return defaultSliceThickness;
  }

  // Calculate the mean distance between the lines.
  double distanceMean = distanceSum / distances.size();

  distanceSum = 0;
  int numberOfLines = 0;
  for (std::vector<double>::iterator distIt = distances.begin(); distIt != distances.end(); ++distIt)
  {
    // If the distance is greater than 10% of the mean, discard it.
    double distance = (*distIt);
    if (std::abs(distance - distanceMean) >= distanceMean / 10)
    {
      continue;
    }

    distanceSum += distance;
    ++numberOfLines;
  }

  // If the number of lines is zero, return the uncorrected mean.
  if (numberOfLines == 0)
  {
    vtkWarningMacro("GetSpacingBetweenLines: Contour spacing is not consistent.");
    return distanceMean;
  }

  // Recalculate the mean distance between the lines.
  distanceMean = distanceSum / numberOfLines;

  return distanceMean;
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::CreateEndCapContour(vtkPolyData* inputROIPoints, vtkLine* inputLine, vtkCellArray* outputLines, double lineSpacing)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkPolyData");
    return;
  }

  if (!inputLine)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkLine");
    return;
  }

  if (!outputLines)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkCellArray");
  }

  if (vtkVariant(this->GetConversionParameter(this->GetEndCappingParameterName())).ToInt() == EndCappingModes::Smooth)
  {
    this->CreateSmoothEndCapContour(inputROIPoints, inputLine, outputLines, lineSpacing);
  }
  else if (vtkVariant(this->GetConversionParameter(this->GetEndCappingParameterName())).ToInt() == EndCappingModes::Straight)
  {
    this->CreateStraightEndCapContour(inputROIPoints, inputLine, outputLines, lineSpacing);
  }
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::CreateStraightEndCapContour(vtkPolyData* inputROIPoints, vtkLine* inputLine, vtkCellArray* outputLines, double lineSpacing)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkPolyData");
    return;
  }

  if (!inputLine)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkLine");
    return;
  }

  if (!outputLines)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkCellArray");
  }

  vtkSmartPointer<vtkPoints> inputPoints = inputROIPoints->GetPoints();
  vtkNew<vtkIdList> endCapLine;
  for (int i = 0; i < inputLine->GetNumberOfPoints(); ++i)
  {
    double endCapPoint[3] = { 0.0, 0.0, 0.0 };
    inputPoints->GetPoint(inputLine->GetPointId(i), endCapPoint);
    endCapPoint[2] += lineSpacing / 2.0;
    endCapLine->InsertNextId(inputPoints->InsertNextPoint(endCapPoint));
  }
  outputLines->InsertNextCell(endCapLine);
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::CreateSmoothEndCapContour(vtkPolyData* inputROIPoints, vtkLine* inputLine, vtkCellArray* outputLines, double lineSpacing)
{
  if (!inputROIPoints)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkPolyData");
    return;
  }

  if (!inputLine)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkLine");
    return;
  }

  if (!outputLines)
  {
    vtkErrorMacro("CreateEndCapContour: invalid vtkCellArray");
  }

  vtkSmartPointer<vtkCellArray> lines = vtkSmartPointer<vtkCellArray>::New();
  lines->Initialize();
  lines->InsertNextCell(inputLine);

  vtkSmartPointer<vtkPolyData> linePolyData = vtkSmartPointer<vtkPolyData>::New();
  linePolyData->Initialize();
  linePolyData->SetPoints(inputROIPoints->GetPoints());
  linePolyData->SetLines(lines);

  // Remove unused points
  vtkNew<vtkCleanPolyData> cleanFilter;
  cleanFilter->SetInputData(linePolyData);
  cleanFilter->Update();
  linePolyData->ShallowCopy(cleanFilter->GetOutput());

  double bounds[6] = { 0, 0, 0, 0, 0, 0 };
  linePolyData->GetBounds(bounds);

  // Calculate the spacing using alternative dimensions
  double alternativeSpacing[2] = { 0, 0 };
  alternativeSpacing[0] = (bounds[1] - bounds[0]) / this->AlternativeDimensions[0];
  alternativeSpacing[1] = (bounds[3] - bounds[2]) / this->AlternativeDimensions[1];

  // The image spacing is set to either the default or alternative, whichever is smaller
  double spacing[3] = { 1.0, 1.0, 1.0 };

  if (alternativeSpacing[0] > 0 && alternativeSpacing[1] > 0)
  {
    spacing[0] = std::min(this->DefaultSpacing[0], alternativeSpacing[0]);
    spacing[1] = std::min(this->DefaultSpacing[1], alternativeSpacing[1]);
  }

  // Add a border of pixels to the outside of the image
  // Recalculate the image bounds based on the added padding and spacing
  bounds[0] -= (this->ImagePadding[0] / 2) * spacing[0];
  bounds[1] += (this->ImagePadding[0] / 2) * spacing[0];
  bounds[2] -= (this->ImagePadding[0] / 2) * spacing[1];
  bounds[3] += (this->ImagePadding[0] / 2) * spacing[1];

  int dimensions[3] = { static_cast<int>(std::ceil((bounds[1] - bounds[0]) / spacing[0])),
                        static_cast<int>(std::ceil((bounds[3] - bounds[2]) / spacing[1])),
                        1 };
  double origin[3] = { bounds[0], bounds[2], bounds[4] };
  int extent[6] = { 0, dimensions[0] - 1, 0, dimensions[1] - 1, 0, dimensions[2] - 1 };

  vtkSmartPointer<vtkImageData> blankImage = vtkSmartPointer<vtkImageData>::New();
  blankImage->SetSpacing(spacing);
  blankImage->SetExtent(extent);
  blankImage->SetOrigin(origin);
  blankImage->AllocateScalars(VTK_UNSIGNED_CHAR, 1);

  void* blankImagePtr = blankImage->GetScalarPointerForExtent(blankImage->GetExtent());
  if (!blankImagePtr)
  {
    vtkErrorMacro("CreateExternalLine: Failed to allocate memory for output labelmap image!");
    return;
  }
  else
  {
    blankImage->GetExtent(extent);
    memset(blankImagePtr, 0, ((extent[1] - extent[0] + 1)*(extent[3] - extent[2] + 1)*(extent[5] - extent[4] + 1) * blankImage->GetScalarSize() * blankImage->GetNumberOfScalarComponents()));
  }

  // Convert the polydata to an image stencil
  vtkSmartPointer<vtkPolyDataToImageStencil> polyDataToImageStencil = vtkSmartPointer<vtkPolyDataToImageStencil>::New();
  polyDataToImageStencil->SetInputData(linePolyData);
  polyDataToImageStencil->SetOutputSpacing(spacing);
  polyDataToImageStencil->SetOutputOrigin(origin);
  polyDataToImageStencil->SetOutputWholeExtent(extent);

  polyDataToImageStencil->Update();
  contour::erodeCap(polyDataToImageStencil->GetOutput(), dimensions[0], dimensions[1],
                    static_cast<unsigned char*>(blankImagePtr));
  blankImage->Modified();

  // Create contours from the image
  vtkSmartPointer<vtkMarchingSquares> marchingSquares = vtkSmartPointer<vtkMarchingSquares>::New();
  marchingSquares->SetInputData(blankImage);
  marchingSquares->SetNumberOfContours(1);
  marchingSquares->SetValue(0, 1.0);

  // Connect the contours in a continuous line
  vtkSmartPointer<vtkStripper> stripper = vtkSmartPointer<vtkStripper>::New();
  stripper->SetInputConnection(marchingSquares->GetOutputPort());
  stripper->SetMaximumLength(VTK_INT_MAX);
  stripper->Update();

  // Fix the lines to prevent later issues
  // TODO: This will need to be changed when the true cause is found
  vtkSmartPointer<vtkPolyData> newLines = vtkSmartPointer<vtkPolyData>::New();
  this->FixLines(stripper->GetOutput(), newLines);

  // Calculate the decimation factor with the following formula: ( # of lines in input * number of points in original line ) / number of points in input
  double decimationFactor = (1.0 * newLines->GetNumberOfLines() * inputLine->GetNumberOfPoints() + 1) / newLines->GetNumberOfPoints();

  // Reduce the number of points in the line until the ratio between the input and output lines meets the specified decimation factor
  this->DecimateLines(newLines, decimationFactor);

  vtkSmartPointer<vtkPoints> inputPoints = inputROIPoints->GetPoints();

  // If a line is successfully created, the use it for end capping.
  // Otherwise, create an external line by extending the original contour by a 1/2 slice thickness in the Z direction.
  if (newLines && newLines->GetNumberOfLines() > 0 && newLines->GetNumberOfPoints() > 0)
  {
    vtkSmartPointer<vtkPoints> points = newLines->GetPoints();

    // Loop through all of the lines generated
    for (int currentLineId = 0; currentLineId < newLines->GetNumberOfLines(); ++currentLineId)
    {
      vtkSmartPointer<vtkIdList> outputLinePointIds = vtkSmartPointer<vtkIdList>::New();
      outputLinePointIds->Initialize();

      vtkSmartPointer<vtkLine> currentLine = vtkSmartPointer<vtkLine>::New();
      currentLine->DeepCopy(newLines->GetCell(currentLineId));

      vtkSmartPointer<vtkLine> newLine = vtkSmartPointer<vtkLine>::New();
      if (this->IsLineClockwise(newLines, currentLine))
      {
        this->ReverseLine(currentLine, newLine);
      }
      else
      {
        newLine = currentLine;
      }

      // Loop through the points in the current line
      for (int currentPointIndex = 0; currentPointIndex < newLine->GetNumberOfPoints(); ++currentPointIndex)
      {
        vtkIdType currentPointId = newLine->GetPointId(currentPointIndex);

        double currentPoint[3] = { 0,0,0 };
        points->GetPoint(currentPointId, currentPoint);
        currentPoint[2] += lineSpacing / 2;

        vtkIdType inputPointId = inputPoints->InsertNextPoint(currentPoint);
        outputLinePointIds->InsertNextId(inputPointId);
      }

      // Make sure the line is closed and add it to the output
      if (outputLinePointIds->GetId(0) != outputLinePointIds->GetId(outputLinePointIds->GetNumberOfIds() - 1))
      {
        outputLinePointIds->InsertNextId(outputLinePointIds->GetId(0));
      }
      outputLines->InsertNextCell(outputLinePointIds);
    }
  }
  // If there is something wrong with the lines generated, create an external line by extending the
  // original contour by a 1/2 slice thickness in the Z direction.
  else
  {
    vtkSmartPointer<vtkPoints> inputLinePoints = inputLine->GetPoints();

    vtkSmartPointer<vtkLine> outputLine = vtkSmartPointer<vtkLine>::New();
    vtkSmartPointer<vtkPoints> outputLinePoints = outputLine->GetPoints();
    outputLinePoints->Initialize();
    vtkSmartPointer<vtkIdList> outputLinePointIds = outputLine->GetPointIds();
    outputLinePointIds->Initialize();

    int numberOfPoints = inputLine->GetNumberOfPoints();

    // Loop through all of the points in the current line
    for (int currentPointId = 0; currentPointId < numberOfPoints - 1; ++currentPointId)
    {
      double currentPoint[3] = { 0,0,0 };
      inputLinePoints->GetPoint(currentPointId, currentPoint);
      currentPoint[2] += lineSpacing / 2;

      vtkIdType inputPointId = inputPoints->InsertNextPoint(currentPoint);
      outputLinePointIds->InsertNextId(inputPointId);
    }

    outputLinePointIds->InsertNextId(outputLinePointIds->GetId(0));
    outputLines->InsertNextCell(outputLine);

  }
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::TriangulateContourInterior(vtkLine* inputLine, vtkCellArray* outputPolys, bool normalsUp)
{
  if (!inputLine)
  {
    vtkErrorMacro("TriangulateContourInterior: Invalid vtkLine!");
    return;
  }

  if (!outputPolys)
  {
    vtkErrorMacro("TriangulateContourInterior: Invalid vtkCellArray!");
    return;
  }

  vtkSmartPointer<vtkLine> line = vtkSmartPointer<vtkLine>::New();
  line->DeepCopy(inputLine);

  // Make sure that the input line is not closed
  // This is required by the vtkPolygon triangulation algorithm
  if (line->GetPointId(0) == line->GetPointId(line->GetNumberOfPoints() - 1))
  {
    line->GetPointIds()->SetNumberOfIds(line->GetPointIds()->GetNumberOfIds() - 1);
  }

  // Convert the line to a vtkPolygon so that it can be used in the triangulation process
  vtkSmartPointer<vtkPolygon> polygon = vtkSmartPointer<vtkPolygon>::New();
  polygon->DeepCopy(line);

  // Triangulate the inside of the line
  vtkSmartPointer<vtkIdList> polygonIds = vtkSmartPointer<vtkIdList>::New();
  polygon->Triangulate(polygonIds);

  // Loop through the polygons created by the polygon triangulation
  for (int currentPolygonIndex = 0; currentPolygonIndex < polygonIds->GetNumberOfIds(); currentPolygonIndex += 3)
  {
    outputPolys->InsertNextCell(3);

    // Add the triangles to the mesh, making sure that the normals for the triangles are facing the correct direction
    if (normalsUp)
    {
      outputPolys->InsertCellPoint(inputLine->GetPointId(polygonIds->GetId(currentPolygonIndex)));
      outputPolys->InsertCellPoint(inputLine->GetPointId(polygonIds->GetId(currentPolygonIndex + 1)));
      outputPolys->InsertCellPoint(inputLine->GetPointId(polygonIds->GetId(currentPolygonIndex + 2)));
    }
    else
    {
      outputPolys->InsertCellPoint(inputLine->GetPointId(polygonIds->GetId(currentPolygonIndex + 2)));
      outputPolys->InsertCellPoint(inputLine->GetPointId(polygonIds->GetId(currentPolygonIndex + 1)));
      outputPolys->InsertCellPoint(inputLine->GetPointId(polygonIds->GetId(currentPolygonIndex)));
    }
  }

}

//----------------------------------------------------------------------------
vtkIdType icrPlanarContourToClosedSurfaceConversion::GetNextLocation(vtkIdType currentLocation, int numberOfPoints, bool loopClosed)
{
  if (currentLocation + 1 == numberOfPoints) // If the current location is the last point.
  {
    if (loopClosed)
    {
      // Skip the repeated point.
      return 1;
    }
    return 0;
  }
  return currentLocation + 1;
}

//----------------------------------------------------------------------------
vtkIdType icrPlanarContourToClosedSurfaceConversion::GetPreviousLocation(vtkIdType currentLocation, int numberOfPoints, bool loopClosed)
{
  if (currentLocation == 0) // If the current location is the first point.
  {
    if (loopClosed)
    {
      // Loop is closed, return second to last point
      return numberOfPoints - 2;
    }
    // Return last point
    return numberOfPoints - 1;
  }
  return currentLocation - 1;
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::FixLines(vtkPolyData* oldLines, vtkPolyData* newLines)
{
  if (!oldLines)
  {
    vtkErrorMacro("FixLines: Invalid vtkPolyData!");
    return;
  }

  if (!newLines)
  {
    vtkErrorMacro("FixLines: Invalid vtkPolyData!");
    return;
  }

  vtkSmartPointer<vtkCellArray> lines = vtkSmartPointer<vtkCellArray>::New();
  lines->Initialize();

  for (vtkIdType lineId = 0; lineId < oldLines->GetNumberOfLines(); ++lineId)
  {
    vtkSmartPointer<vtkLine> oldLine = vtkSmartPointer<vtkLine>::New();
    oldLine->DeepCopy(oldLines->GetCell(lineId));

    // We identified an issue with vtkMarchingSquares that caused the some of the lines generated
    // to loop back on themselves by the third point. This check causes these contours to be ignored.
    //  When there is only one contour, it is not acceptable to throw it away.
    // TODO: This method is not working well and needs to be improved.
    if (oldLine->GetNumberOfPoints() <= 2)
    {
      continue;
    }
    else if (oldLine->GetPointId(0) == oldLine->GetPointId(2) && oldLine->GetNumberOfPoints() != 3)
    {

      if (oldLines->GetNumberOfLines() > 1)
      {
        continue;
      }

      vtkSmartPointer<vtkLine> fixedLine = vtkSmartPointer<vtkLine>::New();
      this->FixLine(oldLine, fixedLine);

      if (fixedLine->GetNumberOfPoints() > 1)
      {
        lines->InsertNextCell(fixedLine);
      }
    }
    else
    {
      if (oldLine->GetNumberOfPoints() > 1)
      {
        lines->InsertNextCell(oldLine);
      }
    }

  }

  newLines->SetPoints(oldLines->GetPoints());
  newLines->SetLines(lines);
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::FixLine(vtkLine* oldLine, vtkLine* newLine)
{

  if (!oldLine)
  {
    vtkErrorMacro("FixLine: Invalid vtkLine!");
    return;
  }

  if (!newLine)
  {
    vtkErrorMacro("FixLine: Invalid vtkLine!");
    return;
  }

  vtkSmartPointer<vtkIdList> oldIdList = oldLine->GetPointIds();
  vtkSmartPointer<vtkPoints> oldPoints = oldLine->GetPoints();

  vtkSmartPointer<vtkPoints> newPoints = newLine->GetPoints();
  newPoints->Initialize();

  vtkSmartPointer<vtkIdList> newIdList = newLine->GetPointIds();
  newIdList->Initialize();

  // Loop through the points in the original line, except the first and the last and add it to the new line
  for (int currentIndex = 1; currentIndex < oldIdList->GetNumberOfIds() - 1; ++currentIndex)
  {
    vtkIdType oldId = oldIdList->GetId(currentIndex);

    double point[3] = { 0,0,0 };
    oldPoints->GetPoint(oldId, point);

    // Add the point to the new line
    newPoints->InsertPoint(oldId, point);
    newIdList->InsertNextId(oldId);
  }
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::DecimateLines(vtkPolyData* inputPolyData, double decimationFactor)
{

  if (!inputPolyData)
  {
    vtkErrorMacro("DecimateLines: Invalid vtkPolyData!");
    return;
  }

  vtkSmartPointer<vtkCellArray> inputLines = inputPolyData->GetLines();
  vtkSmartPointer<vtkPoints> inputPoints = inputPolyData->GetPoints();

  vtkSmartPointer<vtkCellArray> outputLines = vtkSmartPointer<vtkCellArray>::New();

  vtkSmartPointer<vtkPriorityQueue> priorityQueue = vtkSmartPointer<vtkPriorityQueue>::New();

  // Loop through all of the lines
  for (vtkIdType inputLineId = 0; inputLineId < inputPolyData->GetNumberOfLines(); ++inputLineId)
  {

    vtkSmartPointer<vtkLine> outputLine = vtkSmartPointer<vtkLine>::New();
    outputLine->DeepCopy(inputPolyData->GetCell(inputLineId));

    vtkSmartPointer<vtkLine> inputLine = vtkSmartPointer<vtkLine>::New();
    inputLine->ShallowCopy(inputPolyData->GetCell(inputLineId));

    vtkSmartPointer<vtkIdList> outputLineIds = outputLine->GetPointIds();

    // If there are less than 2 points, then just copy the line
    if (outputLineIds->GetNumberOfIds() > 2)
    {
      //// Loop through the points in the current line
      for (int pointIndex = 0; pointIndex < outputLineIds->GetNumberOfIds(); ++pointIndex)
      {
        // Add the current point to the output line
        vtkIdType pointId = outputLineIds->GetId(pointIndex);

        // Calculate the error and add it to the priority queue
        priorityQueue->Insert(this->ComputeError(inputPoints, outputLineIds, pointIndex), pointId);
      }

      // While the priority queue is not empty, doesn't contain any errors that are less than the machine epsilon,
      // and while the ratio of the # output points / # input points is greater than the decimation factor
      while (priorityQueue->GetNumberOfItems() > 3 &&
        ((priorityQueue->GetPriority(priorityQueue->Peek()) < VTK_DBL_EPSILON) ||
        (1.0 * outputLineIds->GetNumberOfIds() / inputLine->GetNumberOfPoints() > decimationFactor)))
      {
        // Remove the point from the outputLineIds
        this->RemovePointDecimation(outputLineIds, priorityQueue->Pop());
      }

    }

    // Make sure the contour is closed
    if (outputLineIds->GetNumberOfIds() > 1)
    {
      if (outputLineIds->GetId(0) != outputLineIds->GetId(outputLineIds->GetNumberOfIds() - 1))
      {
        outputLineIds->InsertNextId(outputLineIds->GetId(0));
      }
    }

    // If there are no points, then the line doesn't need to be added
    if (outputLineIds->GetNumberOfIds() > 1)
    {
      outputLines->InsertNextCell(outputLineIds);
    }

  }

  // Set the output data
  vtkSmartPointer<vtkPolyData> outputPolyData = vtkSmartPointer<vtkPolyData>::New();
  outputPolyData->SetPoints(inputPoints);
  outputPolyData->SetLines(outputLines);
  inputPolyData->DeepCopy(outputPolyData);

}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::RemovePointDecimation(vtkIdList* originalIdList, vtkIdType pointId)
{

  if (!originalIdList)
  {
    vtkErrorMacro("RemovePointDecimation: Invalid vtkIdList!");
    return;
  }

  vtkSmartPointer<vtkIdList> idList = vtkSmartPointer<vtkIdList>::New();
  idList->Initialize();
  for (int i = 0; i < originalIdList->GetNumberOfIds(); ++i)
  {
    vtkIdType id = originalIdList->GetId(i);

    if (pointId != id)
    {
      idList->InsertNextId(id);
    }
  }
  originalIdList->DeepCopy(idList);

}

//----------------------------------------------------------------------------
double icrPlanarContourToClosedSurfaceConversion::ComputeError(vtkPoints* points, vtkIdList* lineIds, vtkIdType pointIndex)
{
  if (!points)
  {
    vtkErrorMacro("ComputeError: Invalid vtkPoints!");
    return 0.0;
  }

  if (!lineIds)
  {
    vtkErrorMacro("ComputeError: Invalid vtkIdList!");
    return 0.0;
  }

  bool isClosed = (lineIds->GetId(0) == lineIds->GetId(lineIds->GetNumberOfIds() - 1));

  vtkIdType currentId = lineIds->GetId(pointIndex);
  vtkIdType nextId = lineIds->GetId(this->GetNextLocation(pointIndex, lineIds->GetNumberOfIds(), isClosed));
  vtkIdType previousId = lineIds->GetId(this->GetPreviousLocation(pointIndex, lineIds->GetNumberOfIds(), isClosed));

  double currentPoint[3] = { 0,0,0 };
  points->GetPoint(currentId, currentPoint);

  double nextPoint[3] = { 0,0,0 };
  points->GetPoint(nextId, nextPoint);

  double previousPoint[3] = { 0,0,0 };
  points->GetPoint(previousId, previousPoint);

  // The the points are coincident, there is no line. Return 0.0
  if (vtkMath::Distance2BetweenPoints(previousPoint, nextPoint) == 0.0)
  {
    return 0.0;
  }
  else
  {
    // Return the distance from the current point to the line defined by the previous and next point
    return vtkLine::DistanceToLine(currentPoint, nextPoint, previousPoint);
  }
}

//----------------------------------------------------------------------------
// The importer uses float XYZ. When every fitted contour is exactly at a
// constant Z, centering produces a zero Z row and the fit's normal is axial.
// Require three well-separated non-collinear points to exclude ambiguous
// fits. All other cases, including any obliquity, retain the full SVD.
static bool hasAxialPlanes(vtkPolyData* contours)
{
  auto* xyz = contours->GetPoints();
  if (!xyz || xyz->GetDataType() != VTK_FLOAT) return false;
  const auto* points = static_cast<const float*>(xyz->GetVoidPointer(0));
  auto* lines = contours->GetLines();
  bool fitted = false;
  for (vtkIdType line = 0; line < lines->GetNumberOfCells(); ++line)
  {
    vtkIdType n;
    const vtkIdType* ids;
    lines->GetCellAtId(line, n, ids);
    if (n > 1 && ids[0] == ids[n - 1]) --n;
    if (n <= 6) continue; // Same minimum as the first normal estimation.
    // Summing this many equal Float32 samples is exact in Float64.
    if (n > 65536) return false;
    const auto* a = points + 3 * ids[0];
    double span = 0;
    for (int i = 1; i < n; ++i)
    {
      const auto* p = points + 3 * ids[i];
      if (p[2] != a[2]) return false;
      span = std::max(span, std::abs(double(p[0]) - a[0]));
      span = std::max(span, std::abs(double(p[1]) - a[1]));
    }
    const auto* b = points + 3 * ids[n / 3];
    const auto* c = points + 3 * ids[2 * n / 3];
    const double area = (double(b[0]) - a[0]) * (double(c[1]) - a[1])
                      - (double(b[1]) - a[1]) * (double(c[0]) - a[0]);
    if (!(std::abs(area) > span * span / 1024)) return false;
    fitted = true;
  }
  return fitted;
}

void icrPlanarContourToClosedSurfaceConversion::CalculateContourTransform(vtkPolyData* inputPolyData, vtkMatrix4x4* contourToRAS)
{
  if (hasAxialPlanes(inputPolyData))
  {
    contourToRAS->Identity();
    return;
  }
  double zVector[3] = { 0, 0, 1 };
  double meshNormal[3] = { 0, 0, 0 };

  // Calculate the normal vector for the surface mesh by iterating through all of the contours
  // Ignores small contours (less than 6 points) since the plane fitting is sometimes unreliable
  this->CalculateContourNormal(inputPolyData, meshNormal, 6);
  if (vtkMath::Norm(meshNormal) == 0.0)
  {
    // If the normal vector that was returned was zero (no contours with less than 6 points)
    // Run the calculation again with no restriction on the number of points used
    this->CalculateContourNormal(inputPolyData, meshNormal, 0);
  }

  double theta = std::acos(vtkMath::Dot(meshNormal, zVector)) * 180.0 / vtkMath::Pi();
  double axis[3] = { 0, 0, 0 };
  vtkMath::Cross(meshNormal, zVector, axis);

  vtkNew<vtkTransform> transform;
  transform->RotateWXYZ(theta, axis);
  contourToRAS->DeepCopy(transform->GetMatrix());
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::CalculateContourNormal(vtkPolyData* inputPolyData, double outputNormal[3], int minimumContourSize)
{
  vtkSmartPointer<vtkIdList> currentContour = vtkSmartPointer<vtkIdList>::New();

  double averageNormalSum[3] = { 0, 0, 0 };

  int numberOfSmallContours = 0;
  // The importer assigns consecutive ids to each ring and repeats the first
  // id at the end. Gather those points directly, in source order. Extracting
  // a cell through vtkExtractCells built a full-mesh id map for every ring.
  vtkNew<vtkPoints> ring;
  ring->SetDataType(inputPolyData->GetPoints()->GetDataType());
  inputPolyData->GetLines()->InitTraversal();
  while (inputPolyData->GetLines()->GetNextCell(currentContour))
  {
    double contourNormal[3] = { 0, 0, 0 };
    vtkIdType count = currentContour->GetNumberOfIds();
    if (count > 1 && currentContour->GetId(count - 1) == currentContour->GetId(0))
      --count;
    if (count > minimumContourSize)
    {
      ring->SetNumberOfPoints(count);
      for (vtkIdType i = 0; i < count; ++i)
      {
        double point[3];
        inputPolyData->GetPoint(currentContour->GetId(i), point);
        ring->SetPoint(i, point);
      }
      vtkNew<vtkPlane> plane;
      vtkAddonMathUtilities::FitPlaneToPoints(ring, plane);
      plane->GetNormal(contourNormal);
      // Ensure that the normal faces the same direction as the average normal
      if (vtkMath::Dot(contourNormal, averageNormalSum) < 0.0)
      {
        vtkMath::MultiplyScalar(contourNormal, -1.0);
      }
      vtkMath::Add(contourNormal, averageNormalSum, averageNormalSum);
    }
    else
    {
      ++numberOfSmallContours;
    }
  }

  // All contours had less than the minimum number of points.
  // Return before divide by 0 error
  if (numberOfSmallContours >= inputPolyData->GetNumberOfLines() || vtkMath::Norm(averageNormalSum) == 0.0)
  {
    return;
  }

  for (int i = 0; i < 3; ++i)
  {
    outputNormal[i] = averageNormalSum[i] / (inputPolyData->GetNumberOfLines() - numberOfSmallContours);
  }
  vtkMath::Normalize(outputNormal);

}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::SetConversionParameter(const std::string& name, const std::string& value, const std::string& description/*=""*/)
{
  this->ConversionParameters->SetValue(name, value);
  if (!description.empty())
    {
    this->ConversionParameters->SetDescription(name, description);
    }
}

//----------------------------------------------------------------------------
std::string icrPlanarContourToClosedSurfaceConversion::GetConversionParameter(const std::string& name)
{
  return this->ConversionParameters->GetValue(name);
}

//----------------------------------------------------------------------------
std::string icrPlanarContourToClosedSurfaceConversion::GetConversionParameterDescription(const std::string& name)
{
  return this->ConversionParameters->GetDescription(name);
}

//----------------------------------------------------------------------------
bool icrPlanarContourToClosedSurfaceConversion::HasConversionParameter(const std::string& name)
{
  return (this->ConversionParameters->GetIndexFromName(name) >= 0);
}

//----------------------------------------------------------------------------
void icrPlanarContourToClosedSurfaceConversion::setCallbackFunctions(ProgressFunc progressCB)
{
  this->updateProgress = progressCB;
}
