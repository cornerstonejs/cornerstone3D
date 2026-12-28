#pragma once

#include <vtkMath.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <memory>
#include <utility>
#include <vector>

// The Slicer contour stitcher minimizes the sum of squared distances subject to
// two nearest-point constraints. Preserve its point order and all three ties
// (first nearest, left constraint first, then left on equal scores).
namespace contour
{
using Point = std::array<double, 3>;
using Line = std::vector<Point>;

inline double distance(const Point& a, const Point& b)
{
  return vtkMath::Distance2BetweenPoints(a.data(), b.data());
}

// Match both contours in a single traversal. A box covers a contiguous
// range, with the largest current nearest distance of its points. A pair
// can be skipped only if neither side could improve, including ties.
template <int D>
class Search
{
  struct Box
  {
    std::array<double, D> lo, hi;
    int begin;
    int end;
    double worst;

    double lowerBound(const Box& other, double depth) const
    {
      double d = 0;
      for (int k = 0; k < D; ++k)
      {
        const double gap = std::max(0.0, std::max(lo[k] - other.hi[k], other.lo[k] - hi[k]));
        d += gap * gap;
      }
      return D == 2 ? d + depth : d;
    }
  };

  static constexpr int LeafSize = 6;
  const Line& points;
  const double depth;
  double distance(const Point& a, const Point& b) const
  {
    if (D == 3) return contour::distance(a, b);
    const double x = a[0] - b[0], y = a[1] - b[1];
    return x*x + y*y + depth;
  }

  std::vector<int> ids;
  std::unique_ptr<double[]> best;
  std::unique_ptr<Box[]> boxes;

  void combine(int node)
  {
    boxes[node].worst = std::max(boxes[2 * node].worst, boxes[2 * node + 1].worst);
  }

  void build(int node, int begin, int end)
  {
    Box& box = boxes[node];
    box.begin = begin;
    box.end = end;
    if (end - begin <= LeafSize)
    {
      for (int k = 0; k < D; ++k) box.lo[k] = box.hi[k] = points[begin][k];
      box.worst = best[begin];
      for (int i = begin + 1; i < end; ++i)
      {
        for (int k = 0; k < D; ++k)
        {
          box.lo[k] = std::min(box.lo[k], points[i][k]);
          box.hi[k] = std::max(box.hi[k], points[i][k]);
        }
        box.worst = std::max(box.worst, best[i]);
      }
      return;
    }
    const int mid = (begin + end) / 2;
    build(2 * node, begin, mid);
    build(2 * node + 1, mid, end);
    const Box& left = boxes[2 * node];
    const Box& right = boxes[2 * node + 1];
    for (int k = 0; k < D; ++k)
    {
      box.lo[k] = std::min(left.lo[k], right.lo[k]);
      box.hi[k] = std::max(left.hi[k], right.hi[k]);
    }
    combine(node);
  }

  void compare(Box& a, Search& other, Box& b)
  {
    double worst = 0;
    for (int i = a.begin; i < a.end; ++i)
    {
      double score = best[i];
      int id = ids[i];
      for (int j = b.begin; j < b.end; ++j)
      {
        const double d = distance(points[i], other.points[j]);
        if (d < score || (d == score && j < id))
        {
          score = d;
          id = j;
        }
        if (d < other.best[j] || (d == other.best[j] && i < other.ids[j]))
        {
          other.best[j] = d;
          other.ids[j] = i;
        }
      }
      best[i] = score;
      ids[i] = id;
      worst = std::max(worst, score);
    }
    a.worst = worst;
    b.worst = *std::max_element(other.best.get() + b.begin, other.best.get() + b.end);
  }

  void visit(int u, Search& other, int v)
  {
    Box& a = boxes[u];
    Box& b = other.boxes[v];
    if (a.lowerBound(b, depth) > std::max(a.worst, b.worst)) return;

    const bool splitA = a.end - a.begin > LeafSize;
    const bool splitB = b.end - b.begin > LeafSize;
    if (!splitA && !splitB)
    {
      compare(a, other, b);
      return;
    }

    // Try corresponding intervals first. This ordering helps concentric
    // rings, but also check both off-diagonal pairs for rotated seams.
    const int x = splitA ? 2 * u : u;
    const int y = splitB ? 2 * v : v;
    visit(x, other, y);
    if (splitA && splitB) visit(x + 1, other, y + 1);
    if (splitA) visit(x + 1, other, y);
    if (splitB) visit(x, other, y + 1);
    if (splitA) combine(u);
    if (splitB) other.combine(v);
  }

  Search(const Line& p, const Line& q, double dz2)
    : points(p), depth(dz2), ids(p.size()), best(new double[p.size()]), boxes(new Box[4 * (p.size() / LeafSize + 1)])
  {
    // Same-index pairs or a short forward walk seed the bound. Search is
    // independent of vertex density, direction, and the starting point.
    if (p.size() == q.size())
    {
      for (int i = 0; i < p.size(); ++i)
      {
        ids[i] = i;
        best[i] = distance(p[i], q[i]);
      }
      build(1, 0, p.size());
      return;
    }
    int index = 0;
    for (int i = 0; i < p.size(); ++i)
    {
      double score = distance(p[i], q[index]);
      for (int step = 0; step < 8; ++step)
      {
        const int next = index + 1 == q.size() ? 0 : index + 1;
        const double d = distance(p[i], q[next]);
        if (score < d) break;
        score = d;
        index = next;
      }
      ids[i] = index;
      best[i] = score;
    }
    build(1, 0, p.size());
  }

public:
  static std::pair<std::vector<int>, std::vector<int>> run(const Line& p, const Line& q, double dz2)
  {
    Search a(p, q, dz2), b(q, p, dz2);
    a.visit(1, b, 1);
    return {std::move(a.ids), std::move(b.ids)};
  }
};

struct Match
{
  static std::pair<std::vector<int>, std::vector<int>> run(const Line& p, const Line& q)
  {
    // For exactly planar rings the last squared difference is constant.
    // Keep adding it last, even for ties within a single ulp.
    auto flat = [](const Line& line) {
      for (const Point& v : line)
        if (v[2] != line.front()[2]) return false;
      return true;
    };
    if (flat(p) && flat(q))
    {
      const double dz = p.front()[2] - q.front()[2];
      return Search<2>::run(p, q, dz * dz);
    }
    return Search<3>::run(p, q, 0);
  }
};

class Path
{
  std::vector<size_t> offsets;
  std::vector<unsigned char> left;

public:
  const int start;

  Path(const Line& a, const Line& b, bool closed)
    : Path(a, b, closed, Match::run(a, b))
  {
  }

  bool stepLeft(int i, int j) const { return left[offsets[i] + j]; }

private:
  Path(const Line& a, const Line& b, bool closed,
       const std::pair<std::vector<int>, std::vector<int>>& matches)
    : start(matches.first[0])
  {
    const auto& nearestB = matches.first;
    const auto& nearestA = matches.second;
    const int n = a.size();
    const int m = b.size();

    // Row 0 and row 1 start at the same vertex. A closed contour repeats
    // the first vertex. For an open branch the original walk advances m-1
    // places on each subsequent row, so its offset moves back one vertex.
    std::vector<int> columns(2 * m);
    std::vector<int> offset(n, 0);
    for (int j = 0; j < 2 * m; ++j)
    {
      columns[j] = closed && m > 1
        ? (j == 0 ? start : 1 + (start + j - 1) % (m - 1))
        : (start + j) % m;
    }
    if (!closed)
    {
      for (int i = 2; i < n; ++i)
        offset[i] = (offset[i - 1] + m - 1) % m;
    }
    auto cost = [&](int i, int j) {
      return distance(a[i], b[j == 0 ? start : columns[offset[i] + j]]);
    };
    auto preferLeft = [&](int i, int j, double fromLeft, double fromAbove) {
      if (j == 0) return false;
      if (i == 0) return true;
      const int* col = columns.data() + offset[i];
      return i == nearestA[col[j - 1]] ||
        (col[j] != nearestB[i - 1] && fromLeft <= fromAbove);
    };

    // A forced up-step is a left boundary for every predecessor, and
    // a forced left-step at the right boundary narrows the preceding row.
    // Compute the dependency intervals backwards. For well-aligned rings
    // there are only three live cells per row and no cost bound is needed.
    struct Range { int lo, hi; };
    std::vector<Range> window(n, {0, m - 1});
    if (closed && m > 1)
    {
      int lo = m - 1, hi = m - 1;
      // Switch to the cost bound below if the intervals spread out.
      // The threshold selects an exact solver, never a truncation width.
      const size_t budget = 6 * (size_t(n) + m);
      size_t cells = 0;
      for (int i = n - 1; i >= 0; --i)
      {
        const int target = i ? nearestB[i - 1] : 0;
        // Invert the rotation of b. Index zero is only the seam. At
        // the crossing of two constraints the left step takes priority.
        int stop = target - start;
        if (stop <= 0) stop += m - 1;
        lo = target && stop > 0 && stop <= lo && nearestA[columns[stop - 1]] != i ? stop : 0;
        window[i] = { lo, hi };
        cells += hi - lo + 1;
        while (hi && nearestA[columns[hi - 1]] == i) --hi;
      }
      if (cells <= budget)
      {
        std::vector<double> scores(m);
        left.resize(cells);
        offsets.resize(n);
        size_t position = 0;
        for (int i = 0; i < n; ++i)
        {
          offsets[i] = position - window[i].lo;
          double previous = 0;
          for (int j = window[i].lo; j <= window[i].hi; ++j)
          {
            const bool useLeft = preferLeft(i, j, previous, scores[j]);
            left[position++] = useLeft;
            previous = (useLeft ? previous : scores[j]) + cost(i, j);
            scores[j] = previous;
          }
        }
        return;
      }
    }

    // Any legal path bounds the optimum. Walk backwards obeying the same
    // constraints, then sum forwards in the exact arithmetic order of the DP.
    // This is only an upper bound, never a fixed band or a simplified contour.
    std::vector<double> path;
    path.reserve(n + m);
    for (int i = n - 1, j = m - 1; i || j;)
    {
      path.push_back(cost(i, j));
      if (!i || (j && preferLeft(i, j, cost(i, j - 1), cost(i - 1, j))))
        --j;
      else
        --i;
    }
    double limit = cost(0, 0);
    for (auto it = path.rbegin(); it != path.rend(); ++it)
      limit += *it;

    // Costs are nonnegative. Once a prefix exceeds the bound no continuation
    // can win, even at a forced step. Keep a single score row and store only
    // the decisions visited between the two reachable boundaries.
    const double infinity = std::numeric_limits<double>::infinity();
    // A continuation must visit every remaining row and (on a closed loop)
    // every remaining column. Each move costs at least that vertex's nearest
    // distance. Round these lower bounds DOWN to multiples of one ulp of the
    // limit, allowing one more ulp for rounding each DP addition. For any
    // path that can win, the resulting sums are exact multiples <= limit.
    // Only the bounds are rounded. Scores and tie comparisons stay unchanged.
    const bool bounded = std::isfinite(limit);
    const double unit = bounded ? std::nextafter(limit, infinity) - limit : 1.0;
    auto minimum = [unit](double d) {
      return std::max(0.0, std::floor(d / unit) - 1.0) * unit;
    };
    std::vector<double> rowLimit(n, limit), remaining(m, 0);
    for (int i = n - 1; i > 0; --i)
      rowLimit[i - 1] = rowLimit[i] - minimum(distance(a[i], b[nearestB[i]]));
    if (closed)
    {
      for (int j = m - 1; j > 0; --j)
      {
        const int col = columns[j];
        remaining[j - 1] = remaining[j] + minimum(distance(b[col], a[nearestA[col]]));
      }
    }

    std::vector<double> scores(m, infinity);
    scores[0] = 0;
    int first = 0;
    int last = 0;
    offsets.reserve(n);
    left.reserve(static_cast<size_t>(n) * std::min(m, 64));
    for (int i = 0; i < n; ++i)
    {
      // Intersect both exact bounds. Even if a few rows span the
      // entire contour, most rows can still have a narrow window.
      first = std::max(first, window[i].lo);
      offsets.push_back(left.size() - first);
      int nextFirst = m;
      int nextLast = 0;
      double previous = infinity;
      for (int j = first; j <= window[i].hi; ++j)
      {
        const double above = j > last ? infinity : scores[j];
        const bool useLeft = preferLeft(i, j, previous, above);
        const double score = (useLeft ? previous : above) + cost(i, j);
        left.push_back(useLeft);
        if (!bounded || score <= rowLimit[i] - remaining[j])
        {
          nextFirst = std::min(nextFirst, j);
          nextLast = j;
          previous = score;
        }
        else
        {
          previous = infinity;
          if (j >= last) break;
        }
        scores[j] = previous;
      }
      first = nextFirst;
      last = nextLast;
    }
  }
};
} // namespace contour
