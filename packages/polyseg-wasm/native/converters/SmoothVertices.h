#pragma once

// The 20-step recurrence from VTK's vtkWindowedSincPolyDataFilter. Compile
// this same loop for scalar WASM and for a tiny optional SIMD module. It must
// stay allocation-free, with no static data or stack accesses in the latter.
// VTK dcc0ce36db, Copyright (c) 1993-2015 Ken Martin, Will Schroeder,
// Bill Lorensen. All rights reserved. See THIRD_PARTY_NOTICES.txt.
#include <array>

namespace sinc
{
using Vector = std::array<float, 3>;

template <int copies>
inline void accumulate(const Vector& p, const Vector* current,
                       const int* ids, int count, double delta[3])
{
  const double degree = copies * count;
  for (int j = 0; j < count; ++j)
  {
    const Vector& q = current[ids[j]];
    for (int k = 0; k < 3; ++k)
    {
      const double term = (p[k] - q[k]) / degree;
      delta[k] += term;
      if (copies == 2) delta[k] += term;
    }
  }
}

// Preserve float differences, double sums, duplicate additions, and all
// rounding back to float. Only the current iterate is read by neighbours.
#ifdef __wasm_simd128__
extern "C"
#else
inline
#endif
void smoothVertices(int count, const int* offsets, const int* neighbors,
                    const unsigned char* paired, Vector* current, Vector* previous,
                    float* result, const double* c, int iterations)
{
  for (int step = 1; step <= iterations; ++step)
  {
    for (int i = 0; i < count; ++i)
    {
      const Vector& p = current[i];
      const int begin = offsets[i], end = offsets[i + 1];
      double delta[3] = {};
      const int* ids = neighbors + begin;
      if (!paired[i])
        accumulate<1>(p, current, ids, 2, delta);
#ifndef __wasm_simd128__
      // The scalar path benefits from unrolling the common valence.
      else if (end - begin == 6)
        accumulate<2>(p, current, ids, 6, delta);
#endif
      else
        accumulate<2>(p, current, ids, end - begin, delta);
      for (int k = 0; k < 3; ++k)
      {
        const double value = step == 1 ? p[k] - 0.5 * delta[k]
          : p[k] - previous[i][k] + p[k] - delta[k];
        previous[i][k] = value;
        result[3*i+k] = (step == 1 ? c[0] * p[k] : result[3*i+k]) + c[step] * value;
      }
    }
    Vector* tmp = current;
    current = previous;
    previous = tmp;
  }
}
} // namespace sinc
