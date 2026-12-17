#pragma once

#include <vtkImageStencilData.h>
#include <algorithm>
#include <cstdint>
#include <vector>

namespace contour
{
// Binary specialization of VTK dcc0ce36db's vtkImageDilateErode3D with
// DilateValue 0 and ErodeValue 1. The 5 x 5 x 1 ellipsoid has radius 2.5,
// so it includes every pixel except the four corners. As in VTK, ignore
// neighbours outside the image (one bits in the padding).
inline void erodeCap(vtkImageStencilData* mask, int width, int height, unsigned char* image)
{
  using Word = uint64_t;
  constexpr Word ones = ~Word(0);
  const int columns = (width + 63) / 64;
  const int pitch = columns + 2;
  const Word tail = ones >> ((64 - width % 64) % 64);
  std::vector<Word> current(size_t(height + 4) * pitch, ones), next(current);
  size_t count = 0;
  for (int y = 0; y < height; ++y)
  {
    Word* row = current.data() + (y + 2) * pitch + 1;
    std::fill(row, row + columns, 0);
    row[columns - 1] = ~tail;
    int first, last, iter = 0;
    while (mask->GetNextExtent(first, last, 0, width - 1, y, 0, iter))
    {
      for (int x = first; x <= last;)
      {
        const int n = std::min(last - x + 1, 64 - x % 64);
        row[x / 64] |= (ones >> (64 - n)) << (x % 64);
        x += n;
      }
      count += last - first + 1;
    }
  }

  // A pixel survives if its 3x5 and 5x3 rectangles both survive.
  // Keep the original stopping rule, including odd initial areas.
  const size_t target = count / 2;
  while (count > target)
  {
    size_t remaining = 0;
    for (int y = 0; y < height; ++y)
    {
      const int start = (y + 2) * pitch + 1;
      for (int x = 0; x < columns; ++x)
      {
        const Word* p = current.data() + start + x;
        auto three = [pitch](const Word* q) { return q[-pitch] & *q & q[pitch]; };
        const Word a = three(p - 1), b = three(p), c = three(p + 1);
        const Word l = a & p[-2 * pitch - 1] & p[2 * pitch - 1];
        const Word m = b & p[-2 * pitch] & p[2 * pitch];
        const Word r = c & p[-2 * pitch + 1] & p[2 * pitch + 1];
        const Word result = m & ((m << 1) | (l >> 63)) & ((m >> 1) | (r << 63))
                              & ((b << 2) | (a >> 62)) & ((b >> 2) | (c << 62));
        const Word valid = x + 1 == columns ? tail : ones;
        next[start + x] = result | ~valid;
        remaining += __builtin_popcountll(result & valid);
      }
    }
    if (remaining == count) break;
    current.swap(next);
    count = remaining;
  }

  for (int y = 0; y < height; ++y)
    for (int x = 0; x < columns; ++x)
    {
      Word bits = current[(y + 2) * pitch + 1 + x];
      if (x + 1 == columns) bits &= tail;
      for (; bits; bits &= bits - 1)
        image[y * width + x * 64 + __builtin_ctzll(bits)] = 1;
    }
}
} // namespace contour
