#pragma once

// Triangle-only specialization of vtkPolyDataNormals and vtkStripper,
// VTK revision dcc0ce36db. The rasterizer needs split vertex identities
// and strip order, but does not consume normals or other point attributes.
// Copyright (c) 1993-2015 Ken Martin, Will Schroeder, Bill Lorensen.
// All rights reserved. See THIRD_PARTY_NOTICES.txt for the VTK BSD license.
#include <vtkCellArray.h>
#include <vtkMath.h>
#include <vtkPoints.h>
#include <vtkPolyData.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace labelmap
{
using Normal = std::array<float, 3>;

// vtkPolygon::ComputeNormal for three float points uses a float cross
// product, normalizes in double, then stores the cell normal as float.
inline Normal normal(const float* xyz, int a, int b, int c)
{
  float u[3], v[3], cross[3];
  vtkMath::Subtract(xyz + 3*b, xyz + 3*a, u);
  vtkMath::Subtract(xyz + 3*c, xyz + 3*a, v);
  vtkMath::Cross(u, v, cross);
  double result[3] = { cross[0], cross[1], cross[2] };
  vtkMath::Normalize(result);
  return { float(result[0]), float(result[1]), float(result[2]) };
}

class TriangleStrips
{
  struct Face
  {
    int id[3];
    // Each entry describes the edge starting at this corner. -1 is a
    // boundary. Smaller negative values identify a non-manifold fan.
    int adjacent[3] = { -1, -1, -1 };

    int corner(int vertex) const
    {
      return id[0] == vertex ? 0 : id[1] == vertex ? 1 : id[2] == vertex ? 2 : -1;
    }

    void reverse()
    {
      std::swap(id[0], id[2]);
      std::swap(adjacent[0], adjacent[1]);
    }
  };

  std::vector<Face> faces;
  bool consistent = true;
  std::vector<std::vector<int>> fans;

  // Group incidences of each undirected edge in input order. A temporary
  // linked list per lower vertex keeps the common two-face case contiguous.
  bool connect(vtkCellArray* cells, int count)
  {
    if (cells->IsStorage64Bit()) return false;
    const auto* starts = cells->GetOffsetsArray32()->GetPointer(0);
    const auto* corners = cells->GetConnectivityArray32()->GetPointer(0);
    std::vector<int> head(count, -1), next(3 * faces.size());
    for (int f = int(faces.size()) - 1; f >= 0; --f)
    {
      if (starts[f+1] - starts[f] != 3) return false;
      const auto* ids = corners + starts[f];
      for (int i = 0; i < 3; ++i)
      {
        const int a = ids[i], b = ids[(i + 1) % 3];
        if (a == b || a < 0 || a >= count || b < 0 || b >= count) return false;
        faces[f].id[i] = a;
        int& start = head[std::min(a, b)];
        next[3*f+i] = start;
        start = 3*f+i;
      }
    }

    // The previous lower endpoint acts as a generation number. This
    // avoids traversing every incidence a second time to clear the table.
    struct Edge { int lower, corner; };
    std::vector<Edge> first(count, { -1, -1 });
    for (int lower = 0; lower < count; ++lower)
    {
      for (int k = head[lower]; k >= 0; k = next[k])
      {
        Face& face = faces[k / 3];
        const int upper = std::max(face.id[k%3], face.id[(k+1)%3]);
        if (first[upper].lower != lower)
        {
          first[upper] = { lower, k };
          continue;
        }
        const int prev = first[upper].corner;
        int& neighbor = faces[prev / 3].adjacent[prev % 3];
        if (neighbor == -1)
        {
          if (faces[prev / 3].id[prev % 3] == face.id[k % 3]) consistent = false;
          neighbor = k / 3;
          face.adjacent[k%3] = prev / 3;
          continue;
        }
        if (neighbor >= 0)
        {
          Face& second = faces[neighbor];
          const int index = second.corner(upper);
          consistent = false;
          const int e = second.id[(index + 1) % 3] == lower ? index : (index + 2) % 3;
          fans.push_back({ prev / 3, neighbor });
          neighbor = -1 - int(fans.size());
          second.adjacent[e] = neighbor;
        }
        fans[-2 - neighbor].push_back(k / 3);
        face.adjacent[k%3] = neighbor;
      }
    }
    return true;
  }

  // Same ordered breadth-first traversal as VTK's ConsistencyOn.
  void orient()
  {
    std::vector<unsigned char> seen(faces.size());
    std::vector<int> queue;
    queue.reserve(faces.size());
    for (int seed = 0; seed < faces.size(); ++seed)
    {
      if (seen[seed]) continue;
      queue.clear();
      queue.push_back(seed);
      seen[seed] = 1;
      for (size_t j = 0; j < queue.size(); ++j)
      {
        const Face& face = faces[queue[j]];
        for (int e = 0; e < 3; ++e)
        {
          auto visit = [&](int f) {
            if (seen[f]) return;
            seen[f] = 1;
            Face& other = faces[f];
            const int k = other.corner(face.id[(e+1)%3]);
            if (other.id[(k+1)%3] != face.id[e]) other.reverse();
            queue.push_back(f);
          };
          const int neighbor = face.adjacent[e];
          if (neighbor >= 0) visit(neighbor);
          else if (neighbor < -1)
            for (int f : fans[-2-neighbor]) visit(f);
        }
      }
    }
  }

  // Union the corners connected by smooth two-face edges. As in VTK, a
  // boundary or non-manifold edge never joins two smoothing regions.
  void split(vtkPoints* input, vtkPoints* output, double cosine)
  {
    const auto* xyz = static_cast<const float*>(input->GetVoidPointer(0));
    std::vector<Normal> normals;
    normals.reserve(faces.size());
    for (const Face& face : faces)
      normals.push_back(normal(xyz, face.id[0], face.id[1], face.id[2]));

    std::vector<int> parent(3 * faces.size());
    for (int i = 0; i < parent.size(); ++i) parent[i] = i;
    auto root = [&](int i) {
      while (parent[i] != i)
      {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    for (int f = 0; f < faces.size(); ++f)
      for (int e = 0; e < 3; ++e)
      {
        const int g = faces[f].adjacent[e];
        if (g <= f || !(vtkMath::Dot(normals[f].data(), normals[g].data()) > cosine))
          continue;
        for (int k : { e, (e + 1) % 3 })
        {
          const int a = root(3*f+k);
          const int b = root(3*g + faces[g].corner(faces[f].id[k]));
          parent[std::max(a, b)] = std::min(a, b);
        }
      }

    // The cutter compares IDs for equality only. Every connected region
    // gets one ID. Its earliest corner is the root and is visited first.
    output->DeepCopy(input);
    std::vector<unsigned char> assigned(input->GetNumberOfPoints());
    for (int i = 0; i < parent.size(); ++i)
    {
      int& id = faces[i / 3].id[i % 3];
      if (parent[i] != i)
      {
        // Parents always precede their children and already hold the
        // final ID for their region. No second root search is necessary.
        const int r = parent[i];
        id = faces[r / 3].id[r % 3];
      }
      else if (assigned[id]) id = output->InsertNextPoint(input->GetPoint(id));
      else assigned[id] = 1;
    }
  }

  // Keep the original first-neighbor rule, even on a non-manifold edge.
  int across(const Face& face, int e, int current) const
  {
    const int neighbor = face.adjacent[e];
    auto shared = [&](int g) {
      return faces[g].corner(face.id[e]) >= 0 &&
             faces[g].corner(face.id[(e+1)%3]) >= 0;
    };
    if (neighbor >= 0 && shared(neighbor)) return neighbor;
    if (neighbor < -1)
      for (int f : fans[-2-neighbor])
        if (f != current && shared(f)) return f;
    return -1;
  }

  void emit(vtkCellArray* strips, int maxLength)
  {
    std::vector<unsigned char> seen(faces.size());
    std::vector<vtkIdType> ids(maxLength + 2);
    for (int f = 0; f < faces.size(); ++f)
    {
      if (seen[f]) continue;
      seen[f] = 1;
      const Face& face = faces[f];
      int e = 0, next = -1;
      for (; e < 3; ++e)
      {
        next = across(face, e, f);
        if (next >= 0 && !seen[next]) break;
      }
      if (e == 3)
      {
        const vtkIdType cell[] = { face.id[0], face.id[1], face.id[2] };
        strips->InsertNextCell(3, cell);
        continue;
      }

      ids[0] = face.id[(e+2)%3];
      ids[1] = face.id[e];
      ids[2] = face.id[(e+1)%3];
      int n = 3;
      while (next >= 0 && !seen[next] && n < maxLength + 2)
      {
        seen[next] = 1;
        const Face& other = faces[next];
        const int last = other.corner(ids[n - 1]);
        const int tip = 3 - last - other.corner(ids[n - 2]);
        ids[n++] = other.id[tip];
        next = across(other, (tip + 1) % 3 == last ? tip : last, next);
      }
      strips->InsertNextCell(n, ids.data());
    }
  }

public:
  bool build(vtkPolyData* mesh, vtkPolyData* result, double angle, int maxLength)
  {
    if (!mesh->GetPoints() || mesh->GetPoints()->GetDataType() != VTK_FLOAT ||
        mesh->GetNumberOfPolys() != mesh->GetNumberOfCells() || !mesh->GetNumberOfPolys())
      return false;
    faces.resize(mesh->GetNumberOfPolys());
    if (!connect(mesh->GetPolys(), mesh->GetNumberOfPoints())) return false;
    // Already oppositely directed at every two-face edge, with no
    // non-manifold fans, means VTK's traversal cannot flip any face.
    if (!consistent) orient();
    vtkNew<vtkPoints> points;
    split(mesh->GetPoints(), points, std::cos(vtkMath::RadiansFromDegrees(angle)));
    vtkNew<vtkCellArray> strips;
    strips->Use32BitStorage();
    if (!strips->AllocateExact(faces.size(), 3 * faces.size())) return false;
    emit(strips, maxLength);
    result->SetPoints(points);
    result->SetStrips(strips);
    return true;
  }
};
} // namespace labelmap
