#pragma once

// Discrete flying edges specialized for one integer label. Match the point
// and triangle order of VTK revision dcc0ce36db, Filters/Core.
// Copyright (c) 1993-2015 Ken Martin, Will Schroeder, Bill Lorensen.
// All rights reserved. See THIRD_PARTY_NOTICES.txt for the VTK BSD license.
#include <vtkCellArray.h>
#include <vtkTypeInt32Array.h>
#include <climits>
#include <vtkImageData.h>
#include <vtkImageTransform.h>
#include <vtkMarchingCubesTriangleCases.h>
#include <vtkPoints.h>
#include <vtkPolyData.h>
#include <vtkSmartPointer.h>

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <vector>

namespace labelmap
{
// Each bit describes one sample, without quantizing any coordinate. A zero
// word after each row supplies the next bit at word boundaries.
class PackedEdges
{
  using Word = uint32_t;
  using Ids = std::array<vtkIdType, 3>;

  int nx, ny, nz, stride;
  std::vector<Word> values;

  const Word* row(int y, int z) const
  {
    return values.data() + (z * ny + y) * stride;
  }

  static Word right(const Word* p) { return (p[0] >> 1) | (p[1] << 31); }

  // Exclude padding and the last voxel from edges directed along x.
  Word valid(int word) const
  {
    const int remaining = nx - 1 - word * 32;
    return remaining >= 32 ? ~Word(0) : (Word(1) << remaining) - 1;
  }

  Word edges(int axis, int y, int z, const Word* p, int word) const
  {
    if (axis == 0) return (*p ^ right(p)) & valid(word);
    if (axis == 1) return y + 1 < ny ? *p ^ p[stride] : 0;
    return z + 1 < nz ? *p ^ p[stride * ny] : 0;
  }

  // Reserve two triangles per point (the typical closed surface), then
  // grow only if the mesh needs more. VTK builds the offsets in one pass.
  struct Faces
  {
    vtkNew<vtkTypeInt32Array> connectivity;
    vtkIdType size = 0;
    vtkIdType capacity;
    vtkTypeInt32* data;

    explicit Faces(vtkIdType points)
      : capacity(6 * points), data(connectivity->WritePointer(0, capacity))
    {
    }

    void append(vtkIdType a, vtkIdType b, vtkIdType c)
    {
      if (size == capacity)
      {
        capacity += 3 * std::max<vtkIdType>(32, capacity / 12);
        data = connectivity->WritePointer(0, capacity);
      }
      data[size++] = a;
      data[size++] = b;
      data[size++] = c;
    }
  };

  // Edges of the four x-aligned voxel rows surrounding a cell. Use the
  // installed VTK case table, including its winding and ambiguous cases.
  void triangles(int y, int z, const Ids* lower, const Ids* upper, Faces& faces) const
  {
    const Word* a = row(y, z);
    const Word* b = a + stride;
    const Word* c = a + stride * ny;
    const Word* d = c + stride;
    const auto* table = vtkMarchingCubesTriangleCases::GetCases();
    for (int w = 0; w < stride - 1; ++w)
    {
      const Word any = a[w] | b[w] | c[w] | d[w];
      const Word all = a[w] & b[w] & c[w] & d[w];
      const Word ar = right(a + w), br = right(b + w);
      const Word cr = right(c + w), dr = right(d + w);
      Word active = (any | ar | br | cr | dr) & ~(all & ar & br & cr & dr) & valid(w);
      while (active)
      {
        const int bit = __builtin_ctz(active);
        active &= active - 1;
        const int x = 32 * w + bit;
        const int index = ((a[w] >> bit) & 1) | (((ar >> bit) & 1) << 1) |
          (((br >> bit) & 1) << 2) | (((b[w] >> bit) & 1) << 3) |
          (((c[w] >> bit) & 1) << 4) | (((cr >> bit) & 1) << 5) |
          (((dr >> bit) & 1) << 6) | (((d[w] >> bit) & 1) << 7);
        const vtkIdType ids[12] = {
          lower[x][0], lower[x + 1][1], lower[x + nx][0], lower[x][1],
          upper[x][0], upper[x + 1][1], upper[x + nx][0], upper[x][1],
          lower[x][2], lower[x + 1][2], lower[x + nx][2], lower[x + nx + 1][2]
        };
        for (const int* t = table[index].edges; *t >= 0; t += 3)
          faces.append(ids[t[0]], ids[t[1]], ids[t[2]]);
      }
    }
  }

public:
  PackedEdges(int x, int y, int z)
    : nx(x), ny(y), nz(z), stride((nx + 31) / 32 + 1), values(stride * ny * nz)
  {
  }

  void fill(int first, int last, int y, int z)
  {
    Word* out = values.data() + (z * ny + y) * stride;
    const Word left = ~Word(0) << (first % 32);
    const Word right = ~Word(0) >> (31 - last % 32);
    if (first / 32 == last / 32)
      out[first / 32] |= left & right;
    else
    {
      out[first / 32] |= left;
      std::fill(out + first / 32 + 1, out + last / 32, ~Word(0));
      out[last / 32] |= right;
    }
  }

  vtkSmartPointer<vtkPolyData> extract(vtkImageData* image, const int lo[3]) const
  {
    // Allocate once. For each row VTK numbers all X crossings, then all Y,
    // then all Z. Only two planes of IDs are needed to emit the triangles.
    int64_t count = 0;
    for (int z = 0; z < nz; ++z)
      for (int y = 0; y < ny; ++y)
        for (int w = 0; w < stride - 1; ++w)
          for (int axis = 0; axis < 3; ++axis)
            count += __builtin_popcount(edges(axis, y, z, row(y, z) + w, w));

    auto mesh = vtkSmartPointer<vtkPolyData>::New();
    if (!count) return mesh;
    if (count > INT_MAX / 12) return nullptr;
    vtkNew<vtkPoints> points;
    points->SetNumberOfPoints(count);
    float* out = static_cast<float*>(points->GetVoidPointer(0));
    if (!out) return nullptr;
    vtkNew<vtkCellArray> cells;
    Faces faces(count);
    std::vector<Ids> previous(nx * ny), current(nx * ny);
    vtkIdType next = 0;
    for (int z = 0; z < nz; ++z)
    {
      for (int y = 0; y < ny; ++y)
      {
        Ids* ids = current.data() + y * nx;
        for (int axis = 0; axis < 3; ++axis)
          for (int w = 0; w < stride - 1; ++w)
          {
            Word active = edges(axis, y, z, row(y, z) + w, w);
            while (active)
            {
              const int x = 32 * w + __builtin_ctz(active);
              active &= active - 1;
              ids[x][axis] = next++;
              out[0] = lo[0] + x;
              out[1] = lo[1] + y;
              out[2] = lo[2] + z;
              out[axis] += 0.5f;
              out += 3;
            }
          }
        if (y && z)
          triangles(y - 1, z - 1, previous.data() + (y - 1) * nx, ids - nx, faces);
      }
      current.swap(previous);
    }
    faces.connectivity->SetNumberOfValues(faces.size);
    if (!cells->SetData(3, faces.connectivity)) return nullptr;
    mesh->SetPoints(points);
    mesh->SetPolys(cells);
    vtkImageTransform::TransformPointSet(image, mesh);
    return mesh;
  }
};
} // namespace labelmap
