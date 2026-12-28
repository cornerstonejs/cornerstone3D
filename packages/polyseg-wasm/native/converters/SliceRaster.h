#pragma once

// vtkImageStencilRaster specialized for a single, contiguous byte plane.
// VTK revision dcc0ce36db, Imaging/Core/vtkImageStencilData.cxx.
// Copyright (c) 1993-2015 Ken Martin, Will Schroeder, Bill Lorensen.
// All rights reserved. See THIRD_PARTY_NOTICES.txt for the VTK BSD license.
#include <vtkMath.h>
#include <algorithm>
#include <array>
#include <cstring>
#include <vector>

namespace labelmap
{
class SliceRaster
{
  struct Row
  {
    std::vector<double> primary;
    std::vector<double> secondary;
    bool split = false;

    void append(double x, int pattern)
    {
      if (pattern < 0)
      {
        primary.push_back(x);
        if (split) secondary.push_back(x);
        return;
      }
      if (!split)
      {
        secondary = primary;
        split = true;
      }
      (pattern ? secondary : primary).push_back(x);
    }
  };

  const int x0, x1, y0, y1;
  const double tolerance;
  std::vector<Row> rows;
  int first, last;

  void paint(std::vector<double>& spans, unsigned char* out, unsigned char label)
  {
    if (spans.size() < 2) return;
    if (spans.size() == 2)
    {
      if (spans[0] > spans[1]) std::swap(spans[0], spans[1]);
    }
    else
      std::sort(spans.begin(), spans.end());
    for (size_t i = 1; i < spans.size(); i += 2)
    {
      const double left = spans[i-1] - tolerance;
      const double right = spans[i] + tolerance;
      if (right < x0 || left >= x1) continue;
      const int begin = left < x0 ? x0 : vtkMath::Floor(left) + 1;
      const int end = right >= x1 ? x1 : vtkMath::Floor(right);
      if (begin <= end) std::memset(out + (begin - x0), label, end + 1 - begin);
    }
  }

public:
  SliceRaster(const int* extent, double tol)
    : x0(extent[0]), x1(extent[1]), y0(extent[2]), y1(extent[3]), tolerance(tol),
      rows(y1 - y0 + 1), first(y1), last(y0 - 1)
  {
  }

  void reset()
  {
    for (int y = first; y <= last; ++y)
    {
      Row& row = rows[y - y0];
      row.primary.clear();
      row.secondary.clear();
      row.split = false;
    }
    first = y1;
    last = y0 - 1;
  }

  void line(const double* a, const double* b)
  {
    if (a[1] > b[1]) std::swap(a, b);
    if (a[1] == b[1]) return;
    const double slope = (b[0] - a[0]) / (b[1] - a[1]);
    const double lo = std::min(a[0], b[0]), hi = std::max(a[0], b[0]);
    auto begin = [&](double y) {
      return y < y0 ? y0 : y >= y1 ? y1 + 1 : vtkMath::Floor(y) + 1;
    };
    auto end = [&](double y) {
      return y < y0 ? y0 - 1 : y >= y1 ? y1 : vtkMath::Floor(y);
    };
    const int start[] = { begin(a[1] - tolerance), begin(a[1] + tolerance) };
    const int stop[] = { end(b[1] - tolerance), end(b[1] + tolerance) };
    // VTK rasterizes y +/- tolerance, with the same starting x whenever
    // the integer intervals agree. Store those crossings once. When the
    // intervals differ, retain both original sequences of additions.
    const bool same = start[0] == start[1] && stop[0] == stop[1];
    for (int k = 0; k < (same ? 1 : 2); ++k)
    {
      if (start[k] > stop[k]) continue;
      first = std::min(first, start[k]);
      last = std::max(last, stop[k]);
      double delta = (start[k] - a[1]) * slope;
      for (int y = start[k]; y <= stop[k]; ++y)
      {
        const double x = std::max(lo, std::min(hi, a[0] + delta));
        delta += slope;
        rows[y - y0].append(x, same ? -1 : k);
      }
    }
  }

  void fill(unsigned char* plane, unsigned char label)
  {
    for (int y = first; y <= last; ++y)
    {
      Row& row = rows[y - y0];
      auto* out = plane + (y - y0) * (x1 - x0 + 1);
      // Both patterns write the same foreground value, so the union
      // needs neither a merge nor an intermediate stencil volume.
      paint(row.primary, out, label);
      if (row.split) paint(row.secondary, out, label);
    }
  }
};
} // namespace labelmap
