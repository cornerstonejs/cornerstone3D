project(Converters)

cmake_minimum_required(VERSION 3.24.2)

# --------------------------------------------------------------------------
if(NOT VTK_FOUND)
  find_package(VTK REQUIRED)
endif()

if (NOT VTK_FOUND)
  message("${VTK_NOT_FOUND_MESSAGE}")
  return ()
endif ()

# --------------------------------------------------------------------------
# Sources
# --------------------------------------------------------------------------
set(Converters_SRCS
  Converters.h
  Converters.cpp
  ContourPath.h
  LabelmapSurface.h
  PackedEdges.h
  SliceCutter.h
  SmoothVertices.h
  TriangleStrips.h
  WindowedSinc.h
  # From PolySeg
  vtkBinaryLabelmapToClosedSurfaceConversionRule.h
  vtkBinaryLabelmapToClosedSurfaceConversionRule.cxx
  vtkOrientedImageDataResample.h
  vtkOrientedImageDataResample.cxx
  vtkOrientedImageData.h
  vtkOrientedImageData.cxx
  vtkSegment.h
  vtkSegment.cxx
  vtkSegmentationConverterFactory.h
  vtkSegmentationConverterFactory.cxx
  vtkSegmentationConverter.h
  vtkSegmentationConverter.cxx
  vtkSegmentation.h
  vtkSegmentation.cxx
  vtkSegmentationConverterRule.h
  vtkSegmentationConverterRule.cxx
  vtkSegmentationConversionParameters.h
  vtkSegmentationConversionParameters.cxx
  vtkCalculateOversamplingFactor.h
  vtkCalculateOversamplingFactor.cxx
  vtkClosedSurfaceToBinaryLabelmapConversionRule.cxx
  vtkClosedSurfaceToBinaryLabelmapConversionRule.h
  vtkFractionalLabelmapToClosedSurfaceConversionRule.cxx
  vtkFractionalLabelmapToClosedSurfaceConversionRule.h
  vtkClosedSurfaceToFractionalLabelmapConversionRule.cxx
  vtkClosedSurfaceToFractionalLabelmapConversionRule.h
  # From Slicer/vtkAddon
  vtkLoggingMacros.h
  vtkAddonMathUtilities.h
  vtkAddonMathUtilities.cxx
  # From SLicer-RT
  icrPlanarContourToClosedSurfaceConversion.cxx
  icrPlanarContourToClosedSurfaceConversion.h
  vtkPlanarContourToRibbonModelConversionRule.cxx
  vtkPlanarContourToRibbonModelConversionRule.h
  vtkRibbonModelToBinaryLabelmapConversionRule.cxx
  vtkRibbonModelToBinaryLabelmapConversionRule.h
)

# --------------------------------------------------------------------------
# The library
# --------------------------------------------------------------------------

set(Converters_LIBS ${VTK_LIBRARIES})

add_library(${PROJECT_NAME} STATIC ${Converters_SRCS})

target_link_libraries(${PROJECT_NAME} PUBLIC ${Converters_LIBS})

target_compile_options(${PROJECT_NAME} PUBLIC "-Wno-deprecated")

target_include_directories(${PROJECT_NAME} PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})

vtk_module_autoinit(
  TARGETS  ${PROJECT_NAME}
  MODULES  ${VTK_LIBRARIES}
)
