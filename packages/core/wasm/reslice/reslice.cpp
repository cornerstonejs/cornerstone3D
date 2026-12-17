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

// Load adjacent pairs [a0, a1] and [b0, b1] from the same row. Interleave
// them to interpolate a and b independently, one output per double lane.
template <bool Signed>
static inline Vector horizontal(const short *v, int a, int b, Vector wx) {
  Vector raw = wasm_v128_load32_lane(v + b, wasm_v128_load32_zero(v + a), 1);
  Vector left = widen<Signed>(wasm_i16x8_shuffle(raw, raw, 0, 2, 1, 3, 4, 5, 6, 7));
  Vector right = wasm_i32x4_shuffle(left, left, 2, 3, 0, 1);
  return mix(wasm_f64x2_convert_low_i32x4(left),
             wasm_f64x2_convert_low_i32x4(right), wx);
}

// Expand an individual source row at the required horizontal positions.
template <bool Signed>
static inline void expand(const short *v, Vector *values, const int *columns,
                           const Vector *weights, int width, int exact) {
  if (exact) {
    for (int x = 0; x < width; x += 2)
      values[x / 2] = pair<Signed>(v + x);
  } else {
    for (int x = 0; x < width; x += 2)
      values[x / 2] = horizontal<Signed>(v, columns[x], columns[x + 1],
                                          weights[x / 2]);
  }
}

extern "C" void row_i16x8(const short *v, Vector *values, const int *columns,
                           const Vector *weights, int width, int exact) {
  expand<true>(v, values, columns, weights, width, exact);
}
extern "C" void row_u16x8(const short *v, Vector *values, const int *columns,
                           const Vector *weights, int width, int exact) {
  expand<false>(v, values, columns, weights, width, exact);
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
  for (int x = 0; x < width; x += 2) {
    const int i = x / 2;
    Vector value = mix(mix(a[i], b[i], wy), mix(c[i], d[i], wy), wz);
    values[i] = combine(values[i], value, op);
  }
}

// A single cut also needs extrema before conversion. For an odd width
// the caller has duplicated the last sample in the padded lane.
static inline void single(const Vector *a, const Vector *b,
                          const Vector *c, const Vector *d,
                          Vector *values, int width, double y, double z) {
  Vector wy = wasm_f64x2_splat(y), wz = wasm_f64x2_splat(z);
  Vector lo = wasm_f64x2_splat(65536), hi = wasm_f64x2_splat(-65536);
  int n = (width + 1) / 2;
  for (int i = 0; i < n; ++i) {
    Vector value = mix(mix(a[i], b[i], wy), mix(c[i], d[i], wy), wz);
    values[i] = value;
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
                               int count, double weight) {
  const Vector w = wasm_f64x2_splat(weight);
  Vector lo = wasm_f64x2_splat(65536);
  Vector hi = wasm_f64x2_splat(-65536);
  for (int i = 0; i < count; i += 2) {
    const Vector value = mix(pair<Signed>(a + i), pair<Signed>(b + i), w);
    output[i / 2] = value;
    lo = wasm_f64x2_pmin(lo, value);
    hi = wasm_f64x2_pmax(hi, value);
  }
  output[count / 2] = lo;
  output[count / 2 + 1] = hi;
}

extern "C" void mix_i16x8(const short *a, const short *b, Vector *out,
                         int count, double w) {
  interpolate<true>(a, b, out, count, w);
}
extern "C" void mix_u16x8(const short *a, const short *b, Vector *out,
                         int count, double w) {
  interpolate<false>(a, b, out, count, w);
}
