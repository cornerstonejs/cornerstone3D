// The arrays and counts are supplied by sampleVolumeSimd.ts. No allocator,
// imports, atomics, relaxed SIMD instructions or fused multiply-adds.
#include <wasm_simd128.h>

using Vector = v128_t;

// Return the two lane-wise extrema in the first two vectors of scratch.
// JavaScript handles the remaining elements and the reduction across lanes.
#define RANGE(T)                                                            \
  extern "C" void range_##T(Vector *data, int count) {                       \
    Vector lo = data[0], hi = lo;                                           \
    for (int i = 1; i < count; ++i) {                                       \
      lo = wasm_##T##_min(lo, data[i]);                                     \
      hi = wasm_##T##_max(hi, data[i]);                                     \
    }                                                                       \
    data[0] = lo;                                                           \
    data[1] = hi;                                                           \
  }
RANGE(i16x8)
RANGE(u16x8)
RANGE(u8x16)
RANGE(f32x4)

// Project whole, contiguous layers. The two memory ranges never overlap.
#define PROJECT(T)                                                          \
  extern "C" void max_##T(Vector *dst, const Vector *src, int count) {       \
    for (int i = 0; i < count; ++i)                                         \
      dst[i] = wasm_##T##_max(dst[i], src[i]);                              \
  }                                                                         \
  extern "C" void min_##T(Vector *dst, const Vector *src, int count) {       \
    for (int i = 0; i < count; ++i)                                         \
      dst[i] = wasm_##T##_min(dst[i], src[i]);                              \
  }
PROJECT(i16x8)
PROJECT(u16x8)
PROJECT(u8x16)

static inline Vector mix(Vector a, Vector b, Vector weight) {
  const Vector keep = wasm_f64x2_sub(wasm_f64x2_splat(1), weight);
  return wasm_f64x2_add(wasm_f64x2_mul(a, keep), wasm_f64x2_mul(b, weight));
}

// The input samples are finite. A mean accumulates its sum in layer order,
// then the caller divides once by the number of contributing layers.
static inline Vector combine(Vector current, Vector next, int op) {
  if (op == 0) return wasm_f64x2_pmax(current, next);
  if (op == 1) return wasm_f64x2_pmin(current, next);
  return wasm_f64x2_add(current, next);
}

template <bool Signed> static inline Vector widen(Vector v) {
  return Signed ? wasm_i32x4_extend_low_i16x8(v) : wasm_u32x4_extend_low_u16x8(v);
}

template <bool Signed> static inline Vector pair(const short *v) {
  return wasm_f64x2_convert_low_i32x4(widen<Signed>(wasm_v128_load32_zero(v)));
}

// Each 32-bit lane holds a pair of adjacent pixels. Extract the two
// halves of both pairs without shuffling samples between lanes.
template <bool Signed>
static inline Vector horizontal(const short *v, int a, int b, Vector wx) {
  Vector raw = wasm_v128_load32_lane(v + b, wasm_v128_load32_zero(v + a), 1);
  const Vector left = Signed
      ? wasm_i32x4_shr(wasm_i32x4_shl(raw, 16), 16)
      : wasm_v128_and(raw, wasm_i32x4_splat(0xffff));
  const Vector right = Signed ? wasm_i32x4_shr(raw, 16) : wasm_u32x4_shr(raw, 16);
  return mix(wasm_f64x2_convert_low_i32x4(left),
             wasm_f64x2_convert_low_i32x4(right), wx);
}

// Expand an individual source row at the required horizontal positions.
template <bool Signed>
static inline void expand(const short *v, Vector *values, const int *columns,
                           const Vector *weights, int width, int exact) {
  if (exact) {
    // Widen four adjacent integers from one load, then convert each
    // half to doubles. Exact rows always end on a pair boundary.
    int x = 0;
    for (; x + 4 <= width; x += 4) {
      const Vector raw = widen<Signed>(wasm_v128_load64_zero(v + x));
      values[x / 2] = wasm_f64x2_convert_low_i32x4(raw);
      values[x / 2 + 1] =
          wasm_f64x2_convert_low_i32x4(wasm_i64x2_shuffle(raw, raw, 1, 1));
    }
    if (x < width) values[x / 2] = pair<Signed>(v + x);
  } else {
    for (int x = 0; x < width; x += 2)
      values[x / 2] = horizontal<Signed>(v, columns[x], columns[x + 1],
                                          weights[x / 2]);
  }
}

// After horizontal interpolation a flat border can be represented by
// one pair at each end. Compare bits, including the sign of zero. The
// two ends need not have the same value. Return pixels per side.
static inline int flatBorder(const Vector *values, int width) {
  const int n = (width + 1) / 2;
  const Vector left = wasm_i64x2_shuffle(values[0], values[0], 0, 0);
  const Vector right = wasm_i64x2_shuffle(values[n - 1], values[n - 1], 1, 1);
  int pairs = 0;
  for (; pairs < n / 2; ++pairs) {
    Vector a = wasm_v128_xor(values[pairs], left);
    Vector b = wasm_v128_xor(values[n - 1 - pairs], right);
    if (wasm_v128_any_true(wasm_v128_or(a, b))) break;
  }
  return pairs > 1 ? (pairs - 1) * 2 : 0;
}

// Return the number of redundant pixels at each edge or -1 if the
// scalar path must handle an exceptional input.
extern "C" int row_i16x8(const short *v, Vector *values, const int *columns,
                         const Vector *weights, int width, int exact, int,
                         int trim) {
  expand<true>(v, values, columns, weights, width, exact);
  return trim ? flatBorder(values, width) : 0;
}
extern "C" int row_u16x8(const short *v, Vector *values, const int *columns,
                         const Vector *weights, int width, int exact, int,
                         int trim) {
  expand<false>(v, values, columns, weights, width, exact);
  return trim ? flatBorder(values, width) : 0;
}

// A zero-weight NaN or infinity still affects interpolation. Signed zeros
// can change on a tie. Leave those rows to the scalar sampler.
static inline Vector exceptional(Vector raw) {
  Vector magnitude = wasm_v128_and(raw, wasm_i32x4_splat(0x7fffffff));
  Vector special = wasm_i32x4_ge(magnitude, wasm_i32x4_splat(0x7f800000));
  Vector minusZero = wasm_i32x4_eq(raw, wasm_i32x4_splat(0x80000000));
  return wasm_v128_or(special, minusZero);
}

extern "C" int row_f32x4(const float *v, Vector *values, const int *columns,
                         const Vector *weights, int width, int exact, int size,
                         int trim) {
  // Accumulate exception flags in SIMD lanes. For matching columns,
  // promote the same load to doubles before testing the row once.
  Vector invalid = wasm_i32x4_splat(0);
  int i = 0;
  if (exact) {
    for (; i + 4 <= size; i += 4) {
      const Vector raw = wasm_v128_load(v + i);
      invalid = wasm_v128_or(invalid, exceptional(raw));
      values[i / 2] = wasm_f64x2_promote_low_f32x4(raw);
      values[i / 2 + 1] =
          wasm_f64x2_promote_low_f32x4(wasm_i64x2_shuffle(raw, raw, 1, 1));
    }
    // An exact row has even width, so the tail is always a pair.
    if (i < size) {
      const Vector raw = wasm_v128_load64_zero(v + i);
      invalid = wasm_v128_or(invalid, exceptional(raw));
      values[i / 2] = wasm_f64x2_promote_low_f32x4(raw);
    }
    if (wasm_v128_any_true(invalid)) return -1;
    return trim ? flatBorder(values, width) : 0;
  }
  for (; i + 4 <= size; i += 4)
    invalid = wasm_v128_or(invalid, exceptional(wasm_v128_load(v + i)));
  for (; i < size; ++i)
    invalid = wasm_v128_or(invalid, exceptional(wasm_v128_load32_zero(v + i)));
  if (wasm_v128_any_true(invalid)) return -1;

  for (int x = 0; x < width; x += 2) {
    Vector raw = wasm_v128_load64_zero(v + columns[x]);
    raw = wasm_v128_load64_lane(v + columns[x + 1], raw, 1);
    Vector left = wasm_i32x4_shuffle(raw, raw, 0, 2, 0, 2);
    Vector right = wasm_i32x4_shuffle(raw, raw, 1, 3, 1, 3);
    values[x / 2] = mix(wasm_f64x2_promote_low_f32x4(left),
                         wasm_f64x2_promote_low_f32x4(right), weights[x / 2]);
  }
  return trim ? flatBorder(values, width) : 0;
}

// Four horizontally interpolated rows surrounding one (y, z) position.
struct Cell {
  const Vector *a, *b, *c, *d;

  Vector sample(int i, Vector y, Vector z) const {
    return mix(mix(a[i], b[i], y), mix(c[i], d[i], y), z);
  }

  Vector sample(int i, const double *weights) const {
    return sample(i, wasm_f64x2_splat(weights[0]), wasm_f64x2_splat(weights[1]));
  }
};

// A slab visits alternating sides of the focal plane. The next two
// positions often use the same two cells again with different weights.
// Read and write the accumulator once, reducing in the original order.
// The weights are in scratch memory disjoint from the output.
template <int op, bool repeat>
static inline void paired(Cell first, Cell second, Vector *__restrict values,
                          int width, const double *w) {
  const int n = (width + 1) / 2;
  for (int i = 0; i < n; ++i) {
    Vector v = combine(values[i], first.sample(i, w), op);
    v = combine(v, second.sample(i, w + 2), op);
    if (repeat) {
      v = combine(v, first.sample(i, w + 4), op);
      v = combine(v, second.sample(i, w + 6), op);
    }
    values[i] = v;
  }
}

template <int op>
static inline void pairs(Cell first, Cell second, Vector *values, int width,
                         const double *w, int repeat) {
  if (repeat) return paired<op, true>(first, second, values, width, w);
  return paired<op, false>(first, second, values, width, w);
}

extern "C" void projectPair(const Vector *a, const Vector *b, const Vector *c,
                            const Vector *d, const Vector *e, const Vector *f,
                            const Vector *g, const Vector *h, Vector *values,
                            int width, const double *w, int repeat, int op) {
  const Cell first{a, b, c, d}, second{e, f, g, h};
  if (op == 0) return pairs<0>(first, second, values, width, w, repeat);
  if (op == 1) return pairs<1>(first, second, values, width, w, repeat);
  return pairs<2>(first, second, values, width, w, repeat);
}

template <int op>
static inline void accumulate(const Vector *a, const Vector *b,
                              const Vector *c, const Vector *d,
                              Vector *values, int width, double y, double z) {
  Vector wy = wasm_f64x2_splat(y), wz = wasm_f64x2_splat(z);
  if (z == 0) {
    for (int x = 0; x < width; x += 2) {
      const int i = x / 2;
      values[i] = combine(values[i], mix(a[i], b[i], wy), op);
    }
    return;
  }
  const Cell cell{a, b, c, d};
  for (int x = 0; x < width; x += 2) {
    const int i = x / 2;
    Vector value = cell.sample(i, wy, wz);
    values[i] = combine(values[i], value, op);
  }
}

// The caller copies these pixels into a Float32Array. Convert each pair
// once here so that copy can move bytes. Keep the extrema in double lanes.
static inline void storeFloatPair(Vector *out, int index, Vector value) {
  wasm_v128_store64_lane(reinterpret_cast<float *>(out) + index,
                         wasm_f32x4_demote_f64x2_zero(value), 0);
}

// A single cut also needs extrema before conversion. For an odd width
// the caller has duplicated the last sample in the padded lane.
static inline void single(const Vector *a, const Vector *b,
                          const Vector *c, const Vector *d,
                          Vector *values, int width, double y, double z) {
  Vector wy = wasm_f64x2_splat(y), wz = wasm_f64x2_splat(z);
  Vector lo = wasm_f64x2_splat(__builtin_inf()), hi = wasm_f64x2_splat(-__builtin_inf());
  int n = (width + 1) / 2;
  const Cell cell{a, b, c, d};
  for (int i = 0; i < n; ++i) {
    Vector value = cell.sample(i, wy, wz);
    storeFloatPair(values, 2 * i, value);
    lo = wasm_f64x2_pmin(lo, value);
    hi = wasm_f64x2_pmax(hi, value);
  }
  values[n] = lo;
  values[n + 1] = hi;
}

// Operation codes match sampleVolumeRows.ts. Branch once per row.
extern "C" void project(const Vector *a, const Vector *b,
                        const Vector *c, const Vector *d,
                        Vector *values, int width, double y, double z, int op) {
  if (op == 3) return single(a, b, c, d, values, width, y, z);
  if (op == 0) return accumulate<0>(a, b, c, d, values, width, y, z);
  if (op == 1) return accumulate<1>(a, b, c, d, values, width, y, z);
  return accumulate<2>(a, b, c, d, values, width, y, z);
}

// Mix contiguous integer planes and report the extrema before converting
// the result to the destination pixel type.
template <bool Signed>
static inline void interpolate(const short *a, const short *b, Vector *output,
                               int count, double weight, int floatOutput) {
  const Vector w = wasm_f64x2_splat(weight);
  Vector lo = wasm_f64x2_splat(65536);
  Vector hi = wasm_f64x2_splat(-65536);
  for (int i = 0; i < count; i += 2) {
    const Vector value = mix(pair<Signed>(a + i), pair<Signed>(b + i), w);
    if (floatOutput)
      storeFloatPair(output, i, value);
    else
      output[i / 2] = value;
    lo = wasm_f64x2_pmin(lo, value);
    hi = wasm_f64x2_pmax(hi, value);
  }
  output[count / 2] = lo;
  output[count / 2 + 1] = hi;
}

extern "C" void mix_i16x8(const short *a, const short *b, Vector *out,
                         int count, double w, int floatOutput) {
  interpolate<true>(a, b, out, count, w, floatOutput);
}
extern "C" void mix_u16x8(const short *a, const short *b, Vector *out,
                         int count, double w, int floatOutput) {
  interpolate<false>(a, b, out, count, w, floatOutput);
}
