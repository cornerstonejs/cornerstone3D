#pragma once

#include "PackedEdges.h"
#include <vtkAppendPolyData.h>
#include <vtkDiscreteFlyingEdges3D.h>
#include <vtkImageData.h>
#include <vtkPolyData.h>
#include <vtkSmartPointer.h>

#include <algorithm>
#include <climits>
#include <cstdint>
#include <cstring>
#include <vector>

namespace labelmap
{
inline vtkSmartPointer<vtkPolyData> extract(vtkImageData* image, const std::vector<int>& labels)
{
  vtkNew<vtkDiscreteFlyingEdges3D> filter;
  filter->SetInputData(image);
  filter->ComputeGradientsOff();
  filter->ComputeNormalsOff();
  filter->ComputeScalarsOff();
  for (size_t i = 0; i < labels.size(); ++i)
    filter->SetValue(i, labels[i]);
  filter->Update();
  return filter->GetOutput();
}

struct Label
{
  struct Run { int first, last, y, z; };
  std::vector<Run> runs;
  int lo[3] = { INT_MAX, INT_MAX, INT_MAX };
  int hi[3] = { -1, -1, -1 };

  void add(int first, int last, int y, int z)
  {
    runs.push_back({ first, last, y, z });
    lo[0] = std::min(lo[0], first);
    hi[0] = std::max(hi[0], last);
    lo[1] = std::min(lo[1], y);
    hi[1] = std::max(hi[1], y);
    lo[2] = std::min(lo[2], z);
    hi[2] = z;
  }

  vtkSmartPointer<vtkPolyData> surface(vtkImageData* image) const
  {
    // A one-voxel halo contains every cell that can intersect this label.
    // Coordinates remain in the full volume's absolute IJK frame.
    int first[3], size[3];
    for (int k = 0; k < 3; ++k)
    {
      first[k] = std::max(0, lo[k] - 1);
      size[k] = std::min(image->GetDimensions()[k], hi[k] + 2) - first[k];
    }
    // The rolling point IDs are dense in XY. A very wide, shallow image
    // can cost more here than the VTK implementation. Bound scratch space.
    if (size_t(size[0]) * size[1] > (1u << 23) ||
        size_t((size[0] + 31) / 32 + 1) * size[1] * size[2] > (1u << 26))
      return nullptr;
    PackedEdges block(size[0], size[1], size[2]);
    for (const Run& run : runs)
      block.fill(run.first - first[0], run.last - first[0], run.y - first[1], run.z - first[2]);
    return block.extract(image, first);
  }
};

// Read whole rows through a reusable slab. A padded 512^3 volume no longer
// requires a second 128 MiB image in WASM to find a small segment. Collect
// all requested labels in the same pass. For extremely fragmented masks,
// stop growing the run list and fall back to the dense VTK converter.
template <typename T, typename Read>
vtkSmartPointer<vtkPolyData> fromRuns(vtkImageData* image, const std::vector<int>& labels, Read read)
{
  const int* dims = image->GetDimensions();
  if (labels.empty() || *std::min_element(dims, dims + 3) < 2)
    return nullptr;

  const int width = dims[0], rows = dims[1] * dims[2];
  const int chunk = std::min(rows, std::max(1, int((1 << 20) / sizeof(T)) / width));
  std::vector<T> slab(chunk * width);
  // A single high-valued label should not create thousands of empty run
  // lists. Keep an indexed lookup, with storage only for requested labels.
  std::vector<Label*> segments(*std::max_element(labels.begin(), labels.end()) + 1);
  std::vector<Label> requested;
  requested.reserve(std::min(labels.size(), segments.size()));
  for (int label : labels)
  {
    if (segments[label]) continue;
    requested.emplace_back();
    segments[label] = &requested.back();
  }
  const bool background = segments[0] != nullptr;
  size_t budget = std::max<size_t>(65536, image->GetNumberOfPoints() / sizeof(Label::Run));
  constexpr int block = sizeof(uint64_t) / sizeof(T);
  for (int base = 0; base < rows; base += chunk)
  {
    const int count = std::min(chunk, rows - base);
    read(slab.data(), size_t(base) * width, size_t(count) * width);
    for (int i = 0; i < count; ++i)
    {
      const T* row = slab.data() + i * width;
      int x = 0;
      while (x < width)
      {
        // Most medical masks are padded. Test 64 bytes at once using
        // unaligned loads, retaining exact run ends in mixed blocks.
        while (!background && x + 8 * block <= width)
        {
          uint64_t bits[8];
          std::memcpy(bits, row + x, sizeof(bits));
          if (bits[0] | bits[1] | bits[2] | bits[3] |
              bits[4] | bits[5] | bits[6] | bits[7]) break;
          x += 8 * block;
        }
        if (x == width) break;
        if (!background && x + block <= width)
        {
          uint64_t word;
          std::memcpy(&word, row + x, sizeof(word));
          if (!word)
          {
            x += block;
            continue;
          }
        }

        const int first = x;
        const T value = row[x++];
        if (x + block <= width && row[x] == value)
        {
          // Long foreground runs need only one comparison per word.
          const uint64_t pattern = sizeof(T) == 1 ? 0x0101010101010101ull :
                                   sizeof(T) == 2 ? 0x0001000100010001ull : 0x0000000100000001ull;
          const uint64_t repeated = pattern * static_cast<uint32_t>(value);
          do
          {
            uint64_t word;
            std::memcpy(&word, row + x, sizeof(word));
            if (word != repeated) break;
            x += block;
          } while (x + block <= width);
        }
        while (x < width && row[x] == value) ++x;
        if (size_t(value) < segments.size() && segments[value])
        {
          if (!budget) return nullptr;
          --budget;
          segments[value]->add(first, x - 1, (base + i) % dims[1], (base + i) / dims[1]);
        }
      }
    }
  }

  // VTK emits levels in request order (including duplicates), then smooths
  // all points together using a single normalization. Preserve both rules.
  vtkSmartPointer<vtkAppendPolyData> append;
  vtkSmartPointer<vtkPolyData> result;
  for (int label : labels)
  {
    const Label& segment = *segments[label];
    if (segment.runs.empty()) continue;
    auto part = segment.surface(image);
    if (!part) return nullptr;
    if (!part->GetNumberOfPolys()) continue;
    if (!result)
    {
      result = part;
      continue;
    }
    if (!append)
    {
      append = vtkSmartPointer<vtkAppendPolyData>::New();
      append->AddInputData(result);
    }
    append->AddInputData(part);
  }
  if (!result) return vtkSmartPointer<vtkPolyData>::New();
  if (!append) return result;
  append->Update();
  return append->GetOutput();
}
} // namespace labelmap
