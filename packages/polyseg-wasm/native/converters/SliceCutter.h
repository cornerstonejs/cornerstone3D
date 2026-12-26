#pragma once

// Fast path for closed slice contours. Interpolation and the coincidence
// rule follow vtkPolyDataToImageStencil, VTK revision dcc0ce36db.
// Copyright (c) 1993-2015 Ken Martin, Will Schroeder, Bill Lorensen.
// All rights reserved. See THIRD_PARTY_NOTICES.txt for the VTK BSD license.
#include <vtkCellArray.h>
#include "SliceRaster.h"
#include <vtkPolyData.h>

#include <array>
#include <vector>

namespace labelmap
{
struct CrossingTriangle
{
  const vtkTypeInt32* ids;
  int end;
};

// Key a cut by the vertex above the slice and then by its other endpoint.
// Mesh valences are small. This avoids constructing a tree, points, and
// temporary line cells per slice. Keep VTK's tolerances.
class SliceCutter
{
  struct Edge
  {
    std::array<double, 2> xy;
    vtkIdType above;
    vtkIdType below;
    int next;
    int degree;
    int neighbor;
  };

  std::vector<int> head;
  std::vector<Edge> cuts;
  std::vector<int> loose;
  SliceRaster raster;

  template <typename T>
  int intersect(const T* points, vtkIdType above, vtkIdType below, double z)
  {
    for (int i = head[above]; i >= 0; i = cuts[i].next)
      if (cuts[i].below == below) return i;

    const T* a = points + 3 * above;
    const T* b = points + 3 * below;
    const double v0 = a[2] - z, v1 = b[2] - z;
    // Match the sequence in VTK exactly, including rounding through the
    // input point type when it stores each intersection.
    const double s = 1.0 - v0 / (v0 - v1);
    const double t = 1.0 - s;
    const int index = cuts.size();
    cuts.push_back({ { static_cast<T>(s * a[0] + t * b[0]),
                       static_cast<T>(s * a[1] + t * b[1]) },
                     above, below, head[above], 0, -1 });
    head[above] = index;
    return index;
  }

  template <typename T>
  void addTriangles(const T* points, const std::vector<CrossingTriangle>& triangles, double z)
  {
    for (const auto& triangle : triangles)
    {
      const auto* ids = triangle.ids;
      const int a = ids[0], b = ids[1], c = ids[2];
      const bool ha = points[3*a+2] > z, hb = points[3*b+2] > z, hc = points[3*c+2] > z;
      // Visit crossed edges in VTK order (CA, AB, BC). Segment
      // direction does not affect neighbour counts or scanline spans.
      int ends[2];
      auto edge = [&](int u, int v, bool high) {
        return high ? intersect(points, u, v, z) : intersect(points, v, u, z);
      };
      if (ha == hb)
      {
        ends[0] = edge(c, a, hc);
        ends[1] = edge(b, c, hb);
      }
      else if (ha == hc)
      {
        ends[0] = edge(a, b, ha);
        ends[1] = edge(b, c, hb);
      }
      else
      {
        ends[0] = edge(c, a, hc);
        ends[1] = edge(a, b, ha);
      }
      if (ends[0] == ends[1]) continue;
      Edge& p = cuts[ends[0]];
      Edge& q = cuts[ends[1]];
      ++p.degree;
      ++q.degree;
      p.neighbor = ends[1];
      q.neighbor = ends[0];
      raster.line(p.xy.data(), q.xy.data());
    }
  }

  bool closed()
  {
    bool branched = false;
    loose.clear();
    for (int i = 0; i < static_cast<int>(cuts.size()); ++i)
    {
      if (cuts[i].degree == 1) loose.push_back(i);
      if (cuts[i].degree > 2) branched = true;
    }
    if (loose.empty()) return true;

    // At a normal split VTK can duplicate both vertices of a shared edge.
    // It pairs coincident ends in encounter order without adding a line.
    // Leave spur removal and every nontrivial repair to the original cutter.
    if (branched || loose.size() > 512) return false;
    for (size_t i = 0; i < loose.size(); ++i)
    {
      if (loose[i] < 0) continue;
      const Edge& p = cuts[loose[i]];
      size_t j = i + 1;
      while (j < loose.size() &&
             (loose[j] < 0 || loose[j] == p.neighbor || cuts[loose[j]].xy != p.xy))
        ++j;
      if (j == loose.size()) return false;
      loose[j] = -1;
    }
    return true;
  }

public:
  SliceCutter(vtkIdType pointCount, const int* extent, double tolerance)
    : head(pointCount, -1), raster(extent, tolerance)
  {
  }

  bool fill(vtkPolyData* mesh, const std::vector<CrossingTriangle>& polygons,
            const std::vector<CrossingTriangle>& strips, int z, unsigned char* plane, unsigned char label)
  {
    for (const Edge& edge : cuts) head[edge.above] = -1;
    cuts.clear();
    raster.reset();
    vtkPoints* points = mesh->GetPoints();
    if (points->GetDataType() == VTK_FLOAT)
    {
      const auto* coords = static_cast<const float*>(points->GetVoidPointer(0));
      addTriangles(coords, polygons, z);
      addTriangles(coords, strips, z);
    }
    else if (points->GetDataType() == VTK_DOUBLE)
    {
      const auto* coords = static_cast<const double*>(points->GetVoidPointer(0));
      addTriangles(coords, polygons, z);
      addTriangles(coords, strips, z);
    }
    else return false;

    if (!closed()) return false;
    raster.fill(plane, label);
    return true;
  }
};
} // namespace labelmap
