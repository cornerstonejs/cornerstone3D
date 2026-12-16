#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

# ICR PolySeg 0.4.0 used kitware/vtk-wasm:v9.2.6-2743-gdcc0ce36db-20230312.
image=kitware/vtk-wasm@sha256:384971be5bef2f224d259b40eb32433e94003cc360940bbffbcbb197ca6d4842
case "${1:-}" in
  "") output=src/generated; profile=OFF ;;
  --profile) output=build/profile; profile=ON ;;
  --verify) output=build/verify; profile=OFF ;;
  *) echo 'Usage: build-wasm.sh [--profile|--verify]' >&2; exit 2 ;;
esac
mkdir -p "$output"

docker run --rm --platform linux/amd64 --network none \
  --mount "type=bind,src=$PWD/native,dst=/polyseg/src,readonly" \
  --mount "type=bind,src=$PWD/$output,dst=/out" \
  -e "POLYSEG_PROFILE=$profile" -e "POLYSEG_MODE=${1:-}" \
  "$image" sh -ec '
    cmake -G Ninja -S /polyseg/src -B /polyseg/build \
      -DCMAKE_TOOLCHAIN_FILE="$CMAKE_TOOLCHAIN_FILE" \
      -DBUILD_SHARED_LIBS=OFF -DCMAKE_BUILD_TYPE=Release \
      -DVTK_DIR=/VTK-install/Release/lib/cmake/vtk -DOPTIMIZE=BEST \
      -DPOLYSEG_PROFILE="$POLYSEG_PROFILE"
    cmake --build /polyseg/build --parallel 4
    cp /polyseg/build/ICRPolySeg.js /polyseg/build/ICRPolySeg.wasm /out/
    if [ "$POLYSEG_MODE" = "--verify" ]; then
      cmake -S /polyseg/src -B /polyseg/build -DPOLYSEG_LIMITED_HEAP=ON
      cmake --build /polyseg/build --parallel 4
      cp /polyseg/build/ICRPolySeg.js /out/limited.mjs
      cp /polyseg/build/ICRPolySeg.wasm /out/limited.wasm
    fi
    chmod 644 /out/ICRPolySeg.js /out/ICRPolySeg.wasm
  '
if [ "${1:-}" = "--verify" ]; then
  cmp src/generated/ICRPolySeg.js "$output/ICRPolySeg.js"
  cmp src/generated/ICRPolySeg.wasm "$output/ICRPolySeg.wasm"
  node scripts/test-memory-limit.mjs
fi
