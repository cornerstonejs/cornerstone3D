#pragma once

// Specialization of VTK's vtkWindowedSincPolyDataFilter for the output of
// vtkDiscreteFlyingEdges3D. VTK revision dcc0ce36db, Filters/Core.
// Copyright (c) 1993-2015 Ken Martin, Will Schroeder, Bill Lorensen.
// All rights reserved. See THIRD_PARTY_NOTICES.txt for the VTK BSD license.
#include "SmoothVertices.h"
#include "SmoothSIMD.h"
#include <emscripten.h>
#include <vtkMath.h>
#include <vtkPolyData.h>
#include <vtkCellArray.h>
#include <vtkPoints.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>
#include <memory>
#include <climits>

namespace sinc
{
constexpr int iterations = 20;
constexpr double passBand = 0.01;
using Coefficients = std::array<double, iterations + 1>;

// VTK's Hamming-window coefficient search, evaluated once per module.
inline Coefficients coefficients()
{
  const double cutoff = 1.0 - passBand * 0.5;
  const double theta = std::acos(cutoff);
  Coefficients c{}, derivative{}, weight{};
  for (int i = 0; i <= iterations; ++i)
    weight[i] = 0.54 + 0.46 * std::cos(i * vtkMath::Pi() / (iterations + 1));

  double offset = 0;
  for (int n = 0; n < 500; ++n)
  {
    c[0] = weight[0] * (theta + offset) / vtkMath::Pi();
    for (int i = 1; i <= iterations; ++i)
      c[i] = 2 * weight[i] * std::sin(i * (theta + offset)) / (i * vtkMath::Pi());
    for (int i = iterations - 2; i >= 0; --i)
      derivative[i] = derivative[i + 2] + 2 * (i + 1) * c[i + 1];

    double value = c[0], slope = derivative[0];
    for (int i = 1; i <= iterations; ++i)
    {
      const double basis = i == 1 ? cutoff : std::cos(i * theta);
      value += c[i] * basis;
      slope += derivative[i] * basis;
    }
    if (std::abs(value - 1.0) < 1e-3)
      break;
    offset -= (value - 1.0) / slope;
  }
  return c;
}

// The same imported memory tracks growth across conversions. Compile at
// most once per instance. Older engines keep using the scalar implementation.
EM_JS(int, trySmoothSIMD, (const unsigned char* bytes, size_t length, int count,
  const int* offsets, const int* neighbors, const unsigned char* paired,
  void* current, void* previous, float* result, const double* c, int steps), {
  if (trySmoothSIMD.run === undefined) {
    const source = HEAPU8.subarray(bytes, bytes + length);
    try {
      const code = new WebAssembly.Module(source);
      const imports = { env: { memory: wasmMemory } };
      trySmoothSIMD.run = new WebAssembly.Instance(code, imports).exports.smoothVertices;
    } catch (error) {
      trySmoothSIMD.run = null;
    }
  }
  if (!trySmoothSIMD.run) return 0;
  trySmoothSIMD.run(count, offsets, neighbors, paired, current, previous, result, c, steps);
  return 1;
});

// Build triangle incidence lists once, then visit vertices in descending
// ID order. Writing from the end of each neighbour list reproduces VTK's
// ascending order without sorting a separate array at every vertex.
inline bool orderedStars(vtkCellArray* cells, int count, int* offsets, int* neighbors)
{
  const int triangles = cells->GetNumberOfCells();
  const auto* ids = cells->GetConnectivityArray32()->GetPointer(0);
  const auto* starts = cells->GetOffsetsArray32()->GetPointer(0);
  std::vector<int> incident(count + 1, 0);
  for (int t = 0; t < triangles; ++t)
  {
    const auto* face = ids + 3 * t;
    if (starts[t] != 3 * t || face[0] == face[1] || face[1] == face[2] || face[2] == face[0])
      return false;
    // Both sources of this mesh are internal discrete flying edges filters.
    for (int j = 0; j < 3; ++j)
      ++incident[face[j]];
  }
  for (int i = 1; i <= count; ++i)
    incident[i] += incident[i - 1];

  std::unique_ptr<int[]> faces(new int[3 * triangles]);
  for (int k = 0; k < 3 * triangles; k += 3)
    for (int j = 0; j < 3; ++j)
      faces[--incident[ids[k + j]]] = k;

  // Each incident triangle contributes the two other vertices.
  for (int i = 0; i < count; ++i) offsets[i] = 2 * incident[i + 1];
  offsets[count] = 2 * incident[count];
  for (int i = count - 1; i >= 0; --i)
  {
    for (int k = incident[i]; k < incident[i + 1]; ++k)
    {
      const auto* face = ids + faces[k];
      const int a = face[face[0] == i ? 1 : 0];
      const int b = face[face[2] == i ? 1 : 2];
      neighbors[--offsets[a]] = i;
      neighbors[--offsets[b]] = i;
    }
  }
  return true;
}

// Only triangles with float coordinates and no other attributes enter this
// path. Use the general VTK filter for unusual connectivity. Never modify
// the input until the whole mesh has passed these checks.
inline bool smooth(vtkPolyData* mesh)
{
  auto* points = mesh->GetPoints();
  auto* cells = mesh->GetPolys();
  const int count = points->GetNumberOfPoints();
  const int triangles = cells->GetNumberOfCells();
  if (points->GetDataType() != VTK_FLOAT || triangles != mesh->GetNumberOfCells() ||
      cells->IsStorage64Bit() || triangles > INT_MAX / 6 ||
      cells->GetNumberOfConnectivityIds() != 3 * triangles)
    return false;

  std::vector<int> offsets(count + 1);
  std::unique_ptr<int[]> neighbors(new int[6 * triangles]);
  if (!orderedStars(cells, count, offsets.data(), neighbors.get())) return false;

  // In a closed manifold each neighbour is present twice. The VTK filter
  // weights both occurrences. Store one id, add its quotient twice in order.
  const auto* input = static_cast<const float*>(points->GetVoidPointer(0));
  std::vector<unsigned char> paired(count, 1);
  const double edgeCosine = std::cos(vtkMath::RadiansFromDegrees(15.0));
  int write = 0;
  for (int i = 0; i < count; ++i)
  {
    const int first = offsets[i], end = offsets[i + 1];
    offsets[i] = write;
    if (end - first >= 255) return false;
    int boundary[2], singles = 0;
    bool complex = false;
    for (int pos = first; pos < end;)
    {
      const int id = neighbors[pos];
      int next = pos + 1;
      while (next < end && neighbors[next] == id) ++next;
      const int repetitions = next - pos;
      if (repetitions == 1)
      {
        if (singles < 2) boundary[singles] = id;
        ++singles;
      }
      else
      {
        if (repetitions & 1) return false;
        complex |= repetitions > 2;
        for (int j = 0; j < repetitions / 2; ++j)
          neighbors[write++] = id;
      }
      pos = next;
    }
    if (!singles) continue;

    // Boundary smoothing uses the two boundary neighbours only when the
    // angle is within the original edge threshold. Other vertices are fixed.
    write = offsets[i];
    if (singles != 2 || complex) continue;
    double in[3], out[3];
    for (int k = 0; k < 3; ++k)
    {
      in[k] = input[3*i+k] - input[3*boundary[0]+k];
      out[k] = input[3*boundary[1]+k] - input[3*i+k];
    }
    vtkMath::Normalize(in);
    vtkMath::Normalize(out);
    if (vtkMath::Dot(in, out) >= edgeCosine)
    {
      paired[i] = 0;
      neighbors[write++] = boundary[0];
      neighbors[write++] = boundary[1];
    }
  }
  offsets[count] = write;

  const double length = mesh->GetLength();
  if (!(length > 0)) return false;
  double center[3];
  mesh->GetCenter(center);
  static const Coefficients c = coefficients();
  std::unique_ptr<Vector[]> current(new Vector[count]), previous(new Vector[count]);
  auto* result = static_cast<float*>(points->GetVoidPointer(0));
  for (int i = 0; i < count; ++i)
    for (int k = 0; k < 3; ++k)
      current[i][k] = (input[3*i+k] - center[k]) / length;

  if (!trySmoothSIMD(smoothKernel, sizeof(smoothKernel), count, offsets.data(), neighbors.get(),
                     paired.data(), current.get(), previous.get(), result, c.data(), iterations))
  {
    smoothVertices(count, offsets.data(), neighbors.get(), paired.data(),
                   current.get(), previous.get(), result, c.data(), iterations);
  }
  for (int i = 0; i < count; ++i)
    for (int k = 0; k < 3; ++k)
      result[3*i+k] = result[3*i+k] * length + center[k];
  points->Modified();
  return true;
}
} // namespace sinc
