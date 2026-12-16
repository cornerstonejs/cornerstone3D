cmake_minimum_required(VERSION 3.24.2)
project(ICRPolySeg)

# -----------------------------------------------------------------------------
# EMSCRIPTEN only
# -----------------------------------------------------------------------------

if (NOT EMSCRIPTEN)
  message("This needs to run inside an Emscripten build environment")
  return ()
endif ()

# -----------------------------------------------------------------------------
# Handle VTK dependency
# -----------------------------------------------------------------------------

# Register only conversion modules. Global VTK autoinit also references
# rendering backends that are absent from a headless WebAssembly library.
find_package(VTK REQUIRED COMPONENTS
  CommonCore CommonDataModel CommonExecutionModel
  FiltersCore FiltersGeneral FiltersModeling ImagingStencil
)

if (NOT VTK_FOUND)
  message("${VTK_NOT_FOUND_MESSAGE}")
  return ()
endif ()

# -----------------------------------------------------------------------------
# WebAssembly build options
# - https://emscripten.org/docs/tools_reference/emcc.html#emcc-g3
#	- https://github.com/emscripten-core/emscripten/blob/main/src/settings.js
# -----------------------------------------------------------------------------

set(emscripten_link_options)
list(APPEND emscripten_link_options
  "-lembind"
  "-g0"
  "SHELL:-s EXPORT_NAME=ICRPolySegApp"
  "SHELL:-s ALLOW_MEMORY_GROWTH=1"
  # A failed allocation must unwind to the worker. Never return address 0 to VTK.
  "SHELL:-s ABORTING_MALLOC=1"
  "SHELL:-s MODULARIZE=1"
  "SHELL:-s USE_PTHREADS=0"
  "SHELL:-s WASM=1"
  "SHELL:-s EMULATE_FUNCTION_POINTER_CASTS=0"
  "SHELL:-s ERROR_ON_UNDEFINED_SYMBOLS=1"
  "SHELL:-s FILESYSTEM=0"
  "SHELL:-s EXPORT_ES6=1"
  "SHELL:-s USE_ES6_IMPORT_META=0"
  "SHELL:-s ENVIRONMENT=web"
  "SHELL:-s ASSERTIONS=0"
  "SHELL:-s DISABLE_EXCEPTION_CATCHING=1"
)

# -----------------------------------------------------------------------------
# Build options
# -----------------------------------------------------------------------------

set(OPTIMIZE "BEST" CACHE STRING "Emscripten optimization")
set_property(CACHE OPTIMIZE PROPERTY
  STRINGS
    NO_OPTIMIZATION       # -O0
    LITTLE                # -O1
    MORE                  # -O2
    BEST                  # -O3
    SMALL                 # -Os
    SMALLEST              # -Oz
    SMALLEST_WITH_CLOSURE # -Oz --closure 1
)

if(OPTIMIZE STREQUAL "NO_OPTIMIZATION")
  list(APPEND emscripten_link_options
    "-O0"
  )
elseif(OPTIMIZE STREQUAL "LITTLE")
  list(APPEND emscripten_link_options
    "-O1"
  )
elseif(OPTIMIZE STREQUAL "MORE")
  list(APPEND emscripten_link_options
    "-O2"
  )
elseif(OPTIMIZE STREQUAL "BEST")
  list(APPEND emscripten_link_options
    "-O3"
  )
elseif(OPTIMIZE STREQUAL "SMALL")
  list(APPEND emscripten_link_options
    "-Os"
  )
elseif(OPTIMIZE STREQUAL "SMALLEST")
  list(APPEND emscripten_link_options
    "-Oz"
  )
elseif(OPTIMIZE STREQUAL "SMALLEST_WITH_CLOSURE")
  list(APPEND emscripten_link_options
    "-Oz"
    "SHELL:--closure 1"
  )
endif()

# -----------------------------------------------------------------------------
# Converters library adapted from PolySeg
# -----------------------------------------------------------------------------
add_subdirectory(converters)

# -----------------------------------------------------------------------------
# Headers and sources
# -----------------------------------------------------------------------------
set(ICRPolySeg_SRCS
	ICRPolySeg.cxx
)

# -----------------------------------------------------------------------------
# Build the WebAssembly module
# -----------------------------------------------------------------------------

add_executable(ICRPolySeg ${ICRPolySeg_SRCS})

# The main module must continue to validate on browsers without WASM SIMD.
# Build only the numeric loop a second time. Embed it in the main WASM so
# there is no extra asset to publish, configure or fetch.
get_filename_component(emscripten_bin "${CMAKE_CXX_COMPILER}" DIRECTORY)
find_program(wasm_ld wasm-ld HINTS "${emscripten_bin}/../bin" REQUIRED)
find_program(wasm_dis wasm-dis HINTS "${emscripten_bin}/../bin" REQUIRED)
set(kernel "${CMAKE_CURRENT_SOURCE_DIR}/converters/SmoothVertices.h")
add_custom_command(
  OUTPUT SmoothSIMD.h
  COMMAND "${CMAKE_CXX_COMPILER}" -x c++ -O3 -msimd128 -ffp-contract=off
          -Wno-pragma-once-outside-header -c "${kernel}" -o SmoothSIMD.o
  COMMAND "${wasm_ld}" --no-entry --import-memory --export=smoothVertices
          -z stack-size=0 --strip-all SmoothSIMD.o -o SmoothSIMD.wasm
  COMMAND "${wasm_dis}" SmoothSIMD.wasm -o SmoothSIMD.wat
  COMMAND "${CMAKE_COMMAND}" -P "${CMAKE_CURRENT_SOURCE_DIR}/EmbedSIMD.cmake"
  DEPENDS "${kernel}" EmbedSIMD.cmake
  VERBATIM
)
target_sources(ICRPolySeg PRIVATE SmoothSIMD.h)
target_include_directories(ICRPolySeg PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")

# Cornerstone benchmark build only. Keep the release ABI unchanged.
option(POLYSEG_PROFILE "Report native stage timing and heap samples" OFF)
if(POLYSEG_PROFILE)
  target_compile_definitions(ICRPolySeg PRIVATE POLYSEG_PROFILE)
  target_compile_definitions(Converters PRIVATE POLYSEG_PROFILE)
endif()

target_link_libraries(ICRPolySeg PRIVATE Converters)

target_compile_options(ICRPolySeg PUBLIC "-Wno-deprecated")

# Optimize across converter translation units, retaining the pinned VTK
# and system libraries. Keep IEEE rounding at each geometric operation.
if(OPTIMIZE STREQUAL "BEST")
  target_compile_options(Converters PRIVATE -flto -ffp-contract=off)
  target_compile_options(ICRPolySeg PRIVATE -flto -ffp-contract=off)
  target_link_options(ICRPolySeg PRIVATE "-Wl,--lto-O3")
endif()

target_link_options(ICRPolySeg PUBLIC ${emscripten_link_options})

# Re-link the same objects with a small heap for the allocation failure test.
if(POLYSEG_LIMITED_HEAP)
  target_link_options(ICRPolySeg PRIVATE "SHELL:-s MAXIMUM_MEMORY=33554432")
endif()

# -----------------------------------------------------------------------------
# VTK modules initialization
# VTK autoinit subsystem: https://vtk.org/doc/nightly/html/group__module.html#gaa19497c3d949b3a93eaa13ed6df5d416
# -----------------------------------------------------------------------------

vtk_module_autoinit(
  TARGETS  ICRPolySeg
  MODULES  ${VTK_LIBRARIES}
)
