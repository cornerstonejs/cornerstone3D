/*==============================================================================

  Copyright (c) Laboratory for Percutaneous Surgery (PerkLab)
  Queen's University, Kingston, ON, Canada. All Rights Reserved.

  See https://opensource.org/licenses/BSD-2-Clause for details.

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.

  This file was originally developed by Csaba Pinter, PerkLab, Queen's University
  and was supported through the Applied Cancer Research Unit program of Cancer Care
  Ontario with funds provided by the Ontario Ministry of Health and Long-Term Care

==============================================================================*/

// SegmentationCore includes
#include "vtkClosedSurfaceToBinaryLabelmapConversionRule.h"
#include "vtkSegmentation.h"

#include "vtkOrientedImageData.h"
#include "vtkCalculateOversamplingFactor.h"

// VTK includes
#include <vtkObjectFactory.h>
#include <vtkVersion.h>
#include <vtkSmartPointer.h>
#include <vtkNew.h>
#include <vtkPolyData.h>
#include <vtkTransform.h>
#include <vtkTransformPolyDataFilter.h>
#include <vtkImageStencilData.h>
#include <vtkCellArray.h>
#include "PolySegProfile.h"
#include "SliceCutter.h"
#include "TriangleStrips.h"
#include <vtkPolyDataNormals.h>
#include <vtkStripper.h>
#include <vtkTriangleFilter.h>
#include <vtkPolyDataToImageStencil.h>

// STD includes
#include <sstream>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

int DEFAULT_LABEL_VALUE = 1;

namespace
{
// Index individual triangles, not whole strips. A strip can span most
// of the volume even though each triangle cuts only one or two planes.
// The connectivity arrays remain alive and immutable throughout the sweep.
using Triangles = std::vector<labelmap::CrossingTriangle>;
class TriangleSweep
{
  std::vector<Triangles> entering;
  Triangles active, next;

public:
  explicit TriangleSweep(int depth) : entering(depth) {}

  bool index(vtkPolyData* mesh, vtkCellArray* cells, bool strip, int z0, int z1)
  {
    if (!cells->GetNumberOfCells()) return true;
    if (cells->IsStorage64Bit()) return false;
    auto* points = mesh->GetPoints();
    const auto* xyz = points->GetDataType() == VTK_FLOAT
      ? static_cast<const float*>(points->GetVoidPointer(0)) : nullptr;
    const auto* starts = cells->GetOffsetsArray32()->GetPointer(0);
    const auto* vertices = cells->GetConnectivityArray32()->GetPointer(0);
    auto height = [&](int i) {
      return xyz ? double(xyz[3 * i + 2]) : mesh->GetPoint(i)[2];
    };
    for (vtkIdType cell = 0; cell < cells->GetNumberOfCells(); ++cell)
    {
      const int count = starts[cell + 1] - starts[cell];
      if (count < 3 || (!strip && count != 3)) return false;
      const auto* ids = vertices + starts[cell];
      double a = height(ids[0]), b = height(ids[1]);
      for (int k = 2; k < count; ++k)
      {
        const double c = height(ids[k]);
        // An edge crosses exactly the integer planes minZ <= z < maxZ.
        const double lo = std::min(a, std::min(b, c));
        const double hi = std::max(a, std::max(b, c));
        // Clip before converting the coordinates to integer indices.
        if (hi > z0 && lo <= z1 && hi > lo)
        {
          const int first = static_cast<int>(std::ceil(std::max(lo, double(z0))));
          const int end = static_cast<int>(std::ceil(std::min(hi, z1 + 1.0)));
          if (first < end)
            entering[first - z0].push_back({ ids + k - 2, end });
        }
        a = b;
        b = c;
      }
    }
    return true;
  }

  const Triangles& advance(int plane, int z)
  {
    // Each list is already in VTK order. Merge surviving triangles and
    // new arrivals by their location in the same connectivity array.
    auto& start = entering[plane];
    auto it = start.begin();
    next.clear();
    for (const auto& triangle : active)
    {
      if (triangle.end <= z) continue;
      while (it != start.end() && it->ids < triangle.ids) next.push_back(*it++);
      next.push_back(triangle);
    }
    next.insert(next.end(), it, start.end());
    active.swap(next);
    return active;
  }
};

void selectTriangles(const Triangles& selection, vtkCellArray* output)
{
  output->Reset();
  for (const auto& face : selection)
  {
    // An odd strip triangle reverses its line endpoints in VTK. Its
    // edge traversal, interpolated coordinates and neighbours stay the
    // same. Keep that traversal for the original loose-end repair too.
    const vtkIdType ids[] = { face.ids[0], face.ids[1], face.ids[2] };
    output->InsertNextCell(3, ids);
  }
  output->Modified();
}

void rasterize(vtkPolyData* mesh, vtkImageData* image)
{
  const int* extent = image->GetExtent();
  vtkNew<vtkPolyDataToImageStencil> stencil;
  stencil->SetOutputOrigin(image->GetOrigin());
  stencil->SetOutputSpacing(image->GetSpacing());

  // The image is already zero-filled unsigned char data. Write the foreground
  // runs directly instead of creating two more full volumes to apply a stencil
  // and cast its result back to unsigned char.
  auto write = [&](vtkImageStencilData* mask, int first, int last) {
    for (int z = first; z <= last; ++z)
    {
      for (int y = extent[2]; y <= extent[3]; ++y)
      {
        int x0, x1, iter = 0;
        while (mask->GetNextExtent(x0, x1, extent[0], extent[1], y, z, iter))
          std::memset(image->GetScalarPointer(x0, y, z), DEFAULT_LABEL_VALUE, x1 - x0 + 1);
      }
    }
  };

  auto apply = [&](vtkPolyData* input, int first, int last) {
    stencil->SetInputData(input);
    stencil->SetOutputWholeExtent(extent[0], extent[1], extent[2], extent[3], first, last);
    stencil->Update();
    write(stencil->GetOutput(), first, last);
  };

  if (extent[5] < extent[4]) return;
  const int depth = extent[5] - extent[4] + 1;
  TriangleSweep polySweep(depth), stripSweep(depth);
  if (depth < 3 || mesh->GetNumberOfLines() ||
      !polySweep.index(mesh, mesh->GetPolys(), false, extent[4], extent[5]) ||
      !stripSweep.index(mesh, mesh->GetStrips(), true, extent[4], extent[5]))
  {
    POLYSEG_STAGE("full stencil");
    apply(mesh, extent[4], extent[5]);
    return;
  }

  POLYSEG_STAGE("slice cutter");
  labelmap::SliceCutter cutter(mesh->GetNumberOfPoints(), extent, stencil->GetTolerance());
  vtkNew<vtkPolyData> slice;
  vtkNew<vtkCellArray> polys;
  vtkNew<vtkCellArray> strips;
  slice->SetPoints(mesh->GetPoints());
  slice->SetPolys(polys);
  slice->SetStrips(strips);
  for (int z = extent[4]; z <= extent[5]; ++z)
  {
    const auto& polygons = polySweep.advance(z - extent[4], z);
    const auto& stripIds = stripSweep.advance(z - extent[4], z);
    if (polygons.empty() && stripIds.empty())
      continue;
    auto* plane = static_cast<unsigned char*>(image->GetScalarPointer(extent[0], extent[2], z));
    if (cutter.fill(mesh, polygons, stripIds, z, plane, DEFAULT_LABEL_VALUE))
      continue;
    selectTriangles(polygons, polys);
    selectTriangles(stripIds, strips);
    slice->Modified();
    apply(slice, z, z);
  }
}
} // namespace

//----------------------------------------------------------------------------
vtkSegmentationConverterRuleNewMacro(vtkClosedSurfaceToBinaryLabelmapConversionRule);

//----------------------------------------------------------------------------
vtkClosedSurfaceToBinaryLabelmapConversionRule::vtkClosedSurfaceToBinaryLabelmapConversionRule()
  : UseOutputImageDataGeometry(false)
{
  this->ReplaceTargetRepresentation = true;

  // Reference image geometry parameter
  this->ConversionParameters[vtkSegmentationConverter::GetReferenceImageGeometryParameterName()] = std::make_pair("",
    "Image geometry description string determining the geometry of the labelmap that is created in course of conversion."
    " Can be copied from a volume, using the button.");
  // Oversampling factor parameter
  this->ConversionParameters[GetOversamplingFactorParameterName()] = std::make_pair("1",
    "Determines the oversampling of the reference image geometry. If it's a number, then all segments are oversampled"
    " with the same value (value of 1 means no oversampling). If it has the value \"A\", then automatic oversampling is calculated.");
  // Crop to reference geometry parameter
  this->ConversionParameters[GetCropToReferenceImageGeometryParameterName()] = std::make_pair("0",
    "Crop the model to the extent of reference geometry. 0 (default) = created labelmap will contain the entire model."
    " 1 = created labelmap extent will be within reference image extent.");
  // Collapse labelmaps parameter
  this->ConversionParameters[GetCollapseLabelmapsParameterName()] = std::make_pair("1",
    "Merge the labelmaps into as few shared labelmaps as possible"
    " 1 = created labelmaps will be shared if possible without overwriting each other.");
}

//----------------------------------------------------------------------------
vtkClosedSurfaceToBinaryLabelmapConversionRule::~vtkClosedSurfaceToBinaryLabelmapConversionRule()
= default;

//----------------------------------------------------------------------------
unsigned int vtkClosedSurfaceToBinaryLabelmapConversionRule::GetConversionCost(
  vtkDataObject* vtkNotUsed(sourceRepresentation)/*=nullptr*/,
  vtkDataObject* vtkNotUsed(targetRepresentation)/*=nullptr*/)
{
  // Rough input-independent guess (ms)
  return 500;
}

//----------------------------------------------------------------------------
vtkDataObject* vtkClosedSurfaceToBinaryLabelmapConversionRule::ConstructRepresentationObjectByRepresentation(std::string representationName)
{
  if ( !representationName.compare(this->GetSourceRepresentationName()) )
    {
    return (vtkDataObject*)vtkPolyData::New();
    }
  else if ( !representationName.compare(this->GetTargetRepresentationName()) )
    {
    return (vtkDataObject*)vtkOrientedImageData::New();
    }
  else
    {
    return nullptr;
    }
}

//----------------------------------------------------------------------------
vtkDataObject* vtkClosedSurfaceToBinaryLabelmapConversionRule::ConstructRepresentationObjectByClass(std::string className)
{
  if (!className.compare("vtkPolyData"))
    {
    return (vtkDataObject*)vtkPolyData::New();
    }
  else if (!className.compare("vtkOrientedImageData"))
    {
    return (vtkDataObject*)vtkOrientedImageData::New();
    }
  else
    {
    return nullptr;
    }
}

//----------------------------------------------------------------------------
bool vtkClosedSurfaceToBinaryLabelmapConversionRule::Convert(vtkSegment* segment)
{
  this->CreateTargetRepresentation(segment);

  // Check validity of source and target representation objects
  vtkPolyData* closedSurfacePolyData = vtkPolyData::SafeDownCast(segment->GetRepresentation(this->GetSourceRepresentationName()));
  if (!closedSurfacePolyData)
    {
    vtkErrorMacro("Convert: Source representation is not a poly data!");
    return false;
    }

  if (closedSurfacePolyData->GetNumberOfPoints() < 2 || closedSurfacePolyData->GetNumberOfCells() < 2)
    {
    vtkDebugMacro("Convert: Cannot create binary labelmap from surface with number of points: "
      << closedSurfacePolyData->GetNumberOfPoints() << " and number of cells: " << closedSurfacePolyData->GetNumberOfCells());
    return false;
    }

  vtkOrientedImageData* binaryLabelmap = vtkOrientedImageData::SafeDownCast(segment->GetRepresentation(this->GetTargetRepresentationName()));
  if (!binaryLabelmap)
    {
    vtkErrorMacro("Convert: Target representation is not an oriented image data!");
    return false;
    }

  // Setup output labelmap

  // Compute output labelmap geometry based on poly data, an reference image
  // geometry, and store the calculated geometry in output labelmap image data
  if (!this->UseOutputImageDataGeometry)
    {
    if (!this->CalculateOutputGeometry(closedSurfacePolyData, binaryLabelmap))
      {
      vtkErrorMacro("Convert: Failed to calculate output image geometry!");
      return false;
      }
    }

  // Allocate output image data
  binaryLabelmap->AllocateScalars(VTK_UNSIGNED_CHAR, 1);

  void* binaryLabelmapVoxelsPointer = binaryLabelmap->GetScalarPointerForExtent(binaryLabelmap->GetExtent());
  if (!binaryLabelmapVoxelsPointer)
    {
    vtkErrorMacro("Convert: Failed to allocate memory for output labelmap image!");
    return false;
    }
  else
    {
    // Set voxel values to 0
    int extent[6] = {0,-1,0,-1,0,-1};
    binaryLabelmap->GetExtent(extent);
    memset(binaryLabelmapVoxelsPointer, 0, ((extent[1]-extent[0]+1)*(extent[3]-extent[2]+1)*(extent[5]-extent[4]+1) *
      binaryLabelmap->GetScalarSize() * binaryLabelmap->GetNumberOfScalarComponents()));
    }

  // Perform conversion

  // Now the output labelmap image data contains the right geometry.
  // We need to apply inverse of geometry matrix to the input poly data so that we can perform
  // the conversion in IJK space, because the filters do not support oriented image data.
  vtkSmartPointer<vtkMatrix4x4> outputLabelmapImageToWorldMatrix = vtkSmartPointer<vtkMatrix4x4>::New();
  binaryLabelmap->GetImageToWorldMatrix(outputLabelmapImageToWorldMatrix);
  vtkSmartPointer<vtkTransform> inverseOutputLabelmapGeometryTransform = vtkSmartPointer<vtkTransform>::New();
  inverseOutputLabelmapGeometryTransform->SetMatrix(outputLabelmapImageToWorldMatrix);
  inverseOutputLabelmapGeometryTransform->Inverse();

  // Set geometry to identity for the volume so that we can perform the stencil operation in IJK space
  vtkSmartPointer<vtkMatrix4x4> identityMatrix = vtkSmartPointer<vtkMatrix4x4>::New();
  identityMatrix->Identity();
  binaryLabelmap->SetGeometryFromImageToWorldMatrix(identityMatrix);

  vtkSmartPointer<vtkTransformPolyDataFilter> transformPolyDataFilter =
    vtkSmartPointer<vtkTransformPolyDataFilter>::New();
  transformPolyDataFilter->SetInputData(closedSurfacePolyData);
  transformPolyDataFilter->SetTransform(inverseOutputLabelmapGeometryTransform);

  POLYSEG_STAGE("prepare triangles");
  transformPolyDataFilter->Update();
  vtkNew<vtkPolyData> strips;
  vtkNew<vtkPolyDataNormals> normalFilter;
  vtkNew<vtkStripper> stripper;
  if (!labelmap::TriangleStrips().build(transformPolyDataFilter->GetOutput(), strips,
        normalFilter->GetFeatureAngle(), stripper->GetMaximumLength()))
  {
    // Preserve VTK's general path for degenerate or non-triangle inputs.
    POLYSEG_STAGE("mesh normals");
    normalFilter->SetInputConnection(transformPolyDataFilter->GetOutputPort());
    normalFilter->ConsistencyOn();
    normalFilter->Update();
    POLYSEG_STAGE("triangle strips");
    vtkNew<vtkTriangleFilter> triangle;
    triangle->SetInputConnection(normalFilter->GetOutputPort());
    stripper->SetInputConnection(triangle->GetOutputPort());
    stripper->Update();
    strips->ShallowCopy(stripper->GetOutput());
  }
  POLYSEG_STAGE("stencil");
  rasterize(strips, binaryLabelmap);

  // Restore geometry of the labelmap that we set to identity before conversion
  // (so that we can perform the stencil operations in IJK space)
  binaryLabelmap->SetGeometryFromImageToWorldMatrix(outputLabelmapImageToWorldMatrix);

  // Set segment value to 1
  segment->SetLabelValue(DEFAULT_LABEL_VALUE);

  return true;
}

//----------------------------------------------------------------------------
bool vtkClosedSurfaceToBinaryLabelmapConversionRule::PostConvert(vtkSegmentation* segmentation)
{
  // The JS bindings convert one segment directly. The virtual hook still
  // pulls in vtkSegmentation's full merge/resampling pipeline if linked.
#ifndef __EMSCRIPTEN__
  int collapseLabelmaps = vtkVariant(this->ConversionParameters[GetCollapseLabelmapsParameterName()].first).ToInt();
  if (collapseLabelmaps > 0)
    {
    segmentation->CollapseBinaryLabelmaps(false);
    }
#endif
  return true;
}

//----------------------------------------------------------------------------
bool vtkClosedSurfaceToBinaryLabelmapConversionRule::CalculateOutputGeometry(vtkPolyData* closedSurfacePolyData, vtkOrientedImageData* geometryImageData)
{
  if (!closedSurfacePolyData)
    {
    vtkErrorMacro("CalculateOutputGeometry: Invalid input closed surface poly data!");
    return false;
    }
  if (!geometryImageData)
    {
    vtkErrorMacro("CalculateOutputGeometry: Invalid output geometry image Data!");
    return false;
    }

  // Get reference image geometry from parameters
  std::string geometryString = this->ConversionParameters[vtkSegmentationConverter::GetReferenceImageGeometryParameterName()].first;
  if (geometryString.empty() || !vtkSegmentationConverter::DeserializeImageGeometry(geometryString, geometryImageData))
    {
    geometryString = this->GetDefaultImageGeometryStringForPolyData(closedSurfacePolyData);
    vtkDebugMacro("CalculateOutputGeometry: No image geometry specified, default geometry is calculated (" << geometryString << ")");

    // If still not valid then return with error
    if (!vtkSegmentationConverter::DeserializeImageGeometry(geometryString, geometryImageData))
      {
      vtkErrorMacro("CalculateOutputGeometry: Failed to get reference image geometry");
      return false;
      }
    }

  // Return reference geometry if polydata is empty
  if (!closedSurfacePolyData->GetPoints())
    {
    return true;
    }

  // Get oversampling factor
  std::string oversamplingString = this->ConversionParameters[GetOversamplingFactorParameterName()].first;
  double oversamplingFactor = 1.0;
  if (!oversamplingString.compare("A"))
    {
    // Automatic oversampling factor is used
    vtkSmartPointer<vtkCalculateOversamplingFactor> oversamplingCalculator = vtkSmartPointer<vtkCalculateOversamplingFactor>::New();
    oversamplingCalculator->SetInputPolyData(closedSurfacePolyData);
    oversamplingCalculator->SetReferenceGeometryImageData(geometryImageData);
    if (oversamplingCalculator->CalculateOversamplingFactor())
      {
      oversamplingFactor = oversamplingCalculator->GetOutputOversamplingFactor();
      }
    else
      {
      vtkWarningMacro("CalculateOutputGeometry: Failed to automatically calculate oversampling factor! Using default value of 1");
      oversamplingFactor = 1.0;
      }
    }
  else
    {
    // Static oversampling factor
    std::stringstream ss;
    ss << oversamplingString;
    ss >> oversamplingFactor;
    if (ss.fail())
      {
      oversamplingFactor = 1.0;
      }
    }

  // Apply oversampling if needed
  vtkCalculateOversamplingFactor::ApplyOversamplingOnImageGeometry(geometryImageData, oversamplingFactor);

  int cropToReferenceImageGeometry = 0;
    {
    std::string cropToReferenceImageGeometryString = this->ConversionParameters[GetCropToReferenceImageGeometryParameterName()].first;
    std::stringstream ss;
    ss << cropToReferenceImageGeometryString;
    ss >> cropToReferenceImageGeometry;
    if (ss.fail())
      {
      cropToReferenceImageGeometry = 0;
      }
    }

  // We need to apply inverse of direction matrix to the input poly data
  // so that we can expand the image in its IJK directions
  vtkSmartPointer<vtkMatrix4x4> geometryImageToWorldMatrix = vtkSmartPointer<vtkMatrix4x4>::New();
  geometryImageData->GetImageToWorldMatrix(geometryImageToWorldMatrix);
  vtkSmartPointer<vtkTransform> inverseImageGeometryTransform = vtkSmartPointer<vtkTransform>::New();
  inverseImageGeometryTransform->SetMatrix(geometryImageToWorldMatrix);
  inverseImageGeometryTransform->Inverse();

  vtkSmartPointer<vtkTransformPolyDataFilter> transformPolyDataFilter =
    vtkSmartPointer<vtkTransformPolyDataFilter>::New();
  transformPolyDataFilter->SetInputData(closedSurfacePolyData);
  transformPolyDataFilter->SetTransform(inverseImageGeometryTransform);
  transformPolyDataFilter->Update();
  vtkPolyData* transformedClosedSurfacePolyData = transformPolyDataFilter->GetOutput();

  // Compute input closed surface poly data bounds
  double surfaceBounds[6] = { 0, 0, 0, 0, 0, 0 };
  transformedClosedSurfacePolyData->GetPoints()->GetBounds(surfaceBounds);

  // Expand floating point bounds to extent integers
  int surfaceExtent[6] = { 0, -1, 0, -1, 0, -1 };
  surfaceExtent[0] = (int)floor(surfaceBounds[0]);
  surfaceExtent[1] = (int)ceil(surfaceBounds[1]);
  surfaceExtent[2] = (int)floor(surfaceBounds[2]);
  surfaceExtent[3] = (int)ceil(surfaceBounds[3]);
  surfaceExtent[4] = (int)floor(surfaceBounds[4]);
  surfaceExtent[5] = (int)ceil(surfaceBounds[5]);

  if (cropToReferenceImageGeometry)
    {
    // Set effective extent to be maximum as large as the reference extent (less memory needed if the extent only covers the non-zero region)
    int referenceExtent[6] = { 0, -1, 0, -1, 0, -1 };
    geometryImageData->GetExtent(referenceExtent);
    if (surfaceExtent[0] > referenceExtent[0]) { referenceExtent[0] = surfaceExtent[0]; }
    if (surfaceExtent[1] < referenceExtent[1]) { referenceExtent[1] = surfaceExtent[1]; }
    if (surfaceExtent[2] > referenceExtent[2]) { referenceExtent[2] = surfaceExtent[2]; }
    if (surfaceExtent[3] < referenceExtent[3]) { referenceExtent[3] = surfaceExtent[3]; }
    if (surfaceExtent[4] > referenceExtent[4]) { referenceExtent[4] = surfaceExtent[4]; }
    if (surfaceExtent[5] < referenceExtent[5]) { referenceExtent[5] = surfaceExtent[5]; }
    geometryImageData->SetExtent(referenceExtent);
    }
  else
    {
    // Set effective extent to be just large enough to contain the full surface
    geometryImageData->SetExtent(surfaceExtent);
    }
  geometryImageData->AllocateScalars(geometryImageData->GetScalarType(), geometryImageData->GetNumberOfScalarComponents());

  return true;
}

//----------------------------------------------------------------------------
std::string vtkClosedSurfaceToBinaryLabelmapConversionRule::GetDefaultImageGeometryStringForPolyData(vtkPolyData* polyData)
{
  if (!polyData)
    {
    vtkErrorMacro("GetDefaultImageGeometryStringForPolyData: Invalid input poly data!");
    return "";
    }

  // Get poly data bounds
  double bounds[6] = {0,0,0,0,0,0};
  polyData->GetBounds(bounds);

  // Set origin
  vtkSmartPointer<vtkMatrix4x4> geometryMatrix = vtkSmartPointer<vtkMatrix4x4>::New();
  geometryMatrix->Identity(); // Default directions and scaling
  geometryMatrix->SetElement(0,3,bounds[0]);
  geometryMatrix->SetElement(1,3,bounds[2]);
  geometryMatrix->SetElement(2,3,bounds[4]);

  // set spacing to have an approxmately 250^3 volume
  // this size is not too large for average computing hardware yet
  // it is sufficiently detailed for many applications
  const double preferredVolumeSizeInVoxels = 250 * 250 * 250;
  double volumeSizeInMm3 = (bounds[1] - bounds[0]) * (bounds[3] - bounds[2]) * (bounds[5] - bounds[4]);
  double spacing = std::pow(volumeSizeInMm3 / preferredVolumeSizeInVoxels, 1 / 3.);
  geometryMatrix->SetElement(0, 0, spacing);
  geometryMatrix->SetElement(1, 1, spacing);
  geometryMatrix->SetElement(2, 2, spacing);

  // Set extent
  int extent[6] =
    {
    0, (int)((bounds[1] - bounds[0]) / spacing),
    0, (int)((bounds[3] - bounds[2]) / spacing),
    0, (int)((bounds[5] - bounds[4]) / spacing)
    };

  // Serialize geometry
  std::string serializedGeometry = vtkSegmentationConverter::SerializeImageGeometry(geometryMatrix, extent);
  this->ConversionParameters[vtkSegmentationConverter::GetReferenceImageGeometryParameterName()].first = serializedGeometry;
  return serializedGeometry;
}
