#include <emscripten.h>
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <vtkPolyData.h>
#include <vtkCellArray.h>
#include <vtkPoints.h>

#include <vtkPointData.h>
#include "vtkImageData.h"
#include <vtkWindowedSincPolyDataFilter.h>
#include "LabelmapSurface.h"
#include "WindowedSinc.h"

#include <Converters.h>
#include "PolySegProfile.h" // Cornerstone benchmark instrumentation

namespace ems = emscripten;

struct ICRPolyData
{
    ems::val points = ems::val::undefined();
    ems::val polys = ems::val::undefined();
};

struct ICRImageData
{
    ems::val data = ems::val::undefined();
    ems::val dimensions = ems::val::undefined();
    ems::val spacing = ems::val::undefined();
    ems::val direction = ems::val::undefined();
    ems::val origin = ems::val::undefined();
};

EM_JS(void, console_log_int, (const char *msg, int x), {
    console.log(UTF8ToString(msg), x);
});

int main()
{
    return 0;
}

// Trigger update progress event
// message: used for debugging
void updateProgressInternal(std::string message, int percentageFinished)
{
    #ifdef DEBUG
        console_log_int(message.c_str(), percentageFinished);
    #else
    // At the JS side, glue instance['updateProgress'] to a local method
        EM_ASM({
            if (Module.updateProgress)
            {
                Module.updateProgress($0);
            }
        }, percentageFinished);
    #endif
}

template <typename T>
ems::val dataPointerToTypedArray(T dataPointer, vtkIdType dataSize, std::string viewType)
{
    // Create a typed array view of the source data
    ems::val srcView{ems::typed_memory_view(dataSize, dataPointer)};
    // Create a new typed array to store the output
    POLYSEG_STAGE("allocate JS output");
    auto resultView = ems::val::global(viewType.c_str()).new_(dataSize);
    // Copy data from source to result
    POLYSEG_STAGE("copy to JS");
    resultView.call<void>("set", srcView);
    POLYSEG_STAGE("");

    return resultView;
}

// All mesh outputs own their buffers. Materialize the legacy [3,a,b,c]
// layout directly in JS, without expanding the whole connectivity array
// into a second VTK buffer in the WASM heap.
ICRPolyData exportMesh(vtkPolyData* mesh)
{
    ICRPolyData result;
    if (!mesh || !mesh->GetPoints())
        return result;

    auto* points = static_cast<float*>(mesh->GetPoints()->GetVoidPointer(0));
    result.points = dataPointerToTypedArray(points, 3 * mesh->GetNumberOfPoints(), "Float32Array");

    vtkCellArray* cells = mesh->GetPolys();
    vtkDataArray* ids = cells->GetConnectivityArray();
    const vtkIdType count = cells->GetNumberOfCells();
    if (ids->GetDataTypeSize() == 4 && cells->GetNumberOfConnectivityIds() == 3 * count)
    {
        POLYSEG_STAGE("allocate JS output");
        result.polys = ems::val::global("Uint32Array").new_(4 * count);
        POLYSEG_STAGE("copy to JS");
        EM_ASM({
            const out = Emval.toValue($0);
            let src = $1 >>> 2;
            for (let i = 0; i < out.length; i += 4) {
                out[i] = 3;
                out[i + 1] = HEAPU32[src++];
                out[i + 2] = HEAPU32[src++];
                out[i + 3] = HEAPU32[src++];
            }
        }, result.polys.as_handle(), ids->GetVoidPointer(0));
        POLYSEG_STAGE("");
    }
    else
    {
        auto* data = cells->GetData();
        result.polys = dataPointerToTypedArray(static_cast<vtkIdType*>(data->GetVoidPointer(0)),
                                                data->GetNumberOfValues(), "Uint32Array");
    }
    return result;
}

ICRImageData exportLabelmap(vtkOrientedImageData* image)
{
    ICRImageData result;
    if (!image)
        return result;
    result.dimensions = dataPointerToTypedArray(image->GetDimensions(), 3, "Int32Array");
    if (auto* scalars = image->GetPointData()->GetScalars())
        result.data = dataPointerToTypedArray(static_cast<unsigned char*>(scalars->GetVoidPointer(0)),
                                              image->GetNumberOfPoints(), "Uint8Array");
    double direction[3][3];
    image->GetDirections(direction);
    result.spacing = dataPointerToTypedArray(image->GetSpacing(), 3, "Float32Array");
    result.direction = dataPointerToTypedArray(&direction[0][0], 9, "Float32Array");
    result.origin = dataPointerToTypedArray(image->GetOrigin(), 3, "Float32Array");
    return result;
}

ICRPolyData convertContourRoiToSurface(ems::val const &flatPointsArray, ems::val const &numPointsArray)
{
    ICRPolyData icrPolyData;

    try
    {
        POLYSEG_STAGE("JS to WASM");
        std::vector<float> inputPoints = ems::convertJSArrayToNumberVector<float>(flatPointsArray);
        std::vector<int> inputNumPoints = ems::convertJSArrayToNumberVector<int>(numPointsArray);

        POLYSEG_STAGE("");
        Converters converters = Converters();
        vtkSmartPointer<vtkPolyData> closedSurface =
            converters.convertContourRoiToSurface(inputPoints, inputNumPoints, updateProgressInternal);

        icrPolyData = exportMesh(closedSurface);
    }
    catch (const std::exception &e)
    {
        // std::cerr << e.what() << '\n';
    }

    return icrPolyData;
}

ICRPolyData convertContourRoiToRibbon(ems::val const &flatPointsArray, ems::val const &numPointsArray)
{
    ICRPolyData icrPolyData;

    try
    {
        POLYSEG_STAGE("JS to WASM");
        std::vector<float> inputPoints = ems::convertJSArrayToNumberVector<float>(flatPointsArray);
        std::vector<int> inputNumPoints = ems::convertJSArrayToNumberVector<int>(numPointsArray);

        POLYSEG_STAGE("");
        Converters converters = Converters();
        vtkSmartPointer<vtkPolyData> ribbonPolyData =
            converters.convertContourRoiToRibbon(inputPoints, inputNumPoints, updateProgressInternal);

        icrPolyData = exportMesh(ribbonPolyData);
    }
    catch (const std::exception &e)
    {
        // std::cerr << e.what() << '\n';
    }

    return icrPolyData;
}

ICRImageData convertRibbonToLabelmap(ems::val const &points, ems::val const &polys, ems::val const &dimensions, ems::val const &spacing, ems::val const &direction, ems::val const &origin)
{
    ICRImageData icrImageData;

    try
    {
        POLYSEG_STAGE("JS to WASM");
        std::vector<float> inputPoints = ems::convertJSArrayToNumberVector<float>(points);
        std::vector<int> inputPolys = ems::convertJSArrayToNumberVector<int>(polys);

        // The original ABI accepts a grid but derives its own output geometry.
        POLYSEG_STAGE("");
        Converters converters = Converters();
        vtkSmartPointer<vtkOrientedImageData> labelMap =
            converters.convertRibbonInfoToLabelmap(inputPoints, inputPolys, updateProgressInternal);

        icrImageData = exportLabelmap(labelMap);
    }
    catch (const std::exception &e)
    {
        // std::cerr << e.what() << '\n';
    }

    return icrImageData;
}

ICRImageData convertContourRoiToLabelmap(ems::val const &flatPointsArray, ems::val const &numPointsArray)
{
    ICRImageData icrImageData;

    try
    {
        POLYSEG_STAGE("JS to WASM");
        std::vector<float> inputPoints = ems::convertJSArrayToNumberVector<float>(flatPointsArray);
        std::vector<int> inputNumPoints = ems::convertJSArrayToNumberVector<int>(numPointsArray);

        POLYSEG_STAGE("");
        Converters converters = Converters();
        vtkSmartPointer<vtkOrientedImageData> labelMap =
            converters.convertContourRoiToLabelmap(inputPoints, inputNumPoints, updateProgressInternal);

        icrImageData = exportLabelmap(labelMap);
    }
    catch (const std::exception &e)
    {
        // std::cerr << e.what() << '\n';
    }

    return icrImageData;
}

ICRImageData convertSurfaceToLabelmap(ems::val const &points, ems::val const &polys, ems::val const &dimensions, ems::val const &spacing, ems::val const &direction, ems::val const &origin)
{
    ICRImageData icrImageData;

    try
    {
        POLYSEG_STAGE("JS to WASM");
        std::vector<float> inputPoints = ems::convertJSArrayToNumberVector<float>(points);
        std::vector<int> inputPolys = ems::convertJSArrayToNumberVector<int>(polys);

        // The original ABI accepts a grid but derives its own output geometry.
        POLYSEG_STAGE("");
        Converters converters = Converters();
        vtkSmartPointer<vtkOrientedImageData> labelMap =
            converters.convertSurfaceInfoToLabelmap(inputPoints, inputPolys, updateProgressInternal);

        icrImageData = exportLabelmap(labelMap);
    }
    catch (const std::exception &e)
    {
        // std::cerr << e.what() << '\n';
    }

    return icrImageData;
}

template <typename T>
vtkSmartPointer<vtkPolyData> extractLabels(vtkImageData* image, const std::vector<int>& labels,
                                           const ems::val& samples)
{
    auto read = [&](T* output, size_t start, size_t length) {
        auto slice = samples.call<ems::val>("subarray", start, start + length);
        ems::val(ems::typed_memory_view(length, output)).call<void>("set", slice);
    };
    return labelmap::fromRuns<T>(image, labels, read);
}

ICRPolyData convertLabelmapToSurface(ems::val const &data, ems::val const &dimensions, ems::val const &spacing, ems::val const &direction, ems::val const &origin, ems::val const &isovalues)
{
    updateProgressInternal("Create vtkPolyData object from points", 15);
    ICRPolyData icrPolyData;
    updateProgressInternal("Create vtkPolyData object from points", 5);

    try
    {
        POLYSEG_STAGE("JS to WASM");
        std::vector<int> imageDataDimensions = ems::convertJSArrayToNumberVector<int>(dimensions);
        std::vector<float> imageDataSpacing = ems::convertJSArrayToNumberVector<float>(spacing);
        std::vector<float> imageDataOrigin = ems::convertJSArrayToNumberVector<float>(origin);
        std::vector<int> isoValues = ems::convertJSArrayToNumberVector<int>(isovalues);

        if (imageDataDimensions.size() < 3 || imageDataOrigin.size() < 3 || imageDataSpacing.size() < 3 ||
            imageDataDimensions[0] < 1 || imageDataDimensions[1] < 1 || imageDataDimensions[2] < 1)
            return icrPolyData;
        // Validate products before handing extents to 32-bit VTK. Avoid
        // accepting a truncated buffer after a dimension product wraps.
        size_t count = 1;
        for (int d = 0; d < 3; ++d)
        {
            if (count > INT_MAX / imageDataDimensions[d])
                return icrPolyData;
            count *= imageDataDimensions[d];
        }
        POLYSEG_STAGE("allocate VTK image");
        updateProgressInternal("", 2);
        vtkNew<vtkImageData> imageData;
        imageData->SetExtent(0, imageDataDimensions[0] - 1, 0, imageDataDimensions[1] - 1, 0, imageDataDimensions[2] - 1);
        imageData->SetOrigin(imageDataOrigin[0], imageDataOrigin[1], imageDataOrigin[2]);
        imageData->SetSpacing(imageDataSpacing[0], imageDataSpacing[1], imageDataSpacing[2]);
        const size_t length = data["length"].as<size_t>();
        if (length < count)
            return icrPolyData;
        // The original converter consumes exactly the first dimensions' worth
        // of voxels, including when a caller supplies a larger backing array.
        const auto samples = length == count ? data :
            data["subarray"].typeOf().as<std::string>() == "function" ? data.call<ems::val>("subarray", 0, count) :
            ems::val::global("Array")["prototype"]["slice"].call<ems::val>("call", data, 0, count);
        vtkSmartPointer<vtkPolyData> processingResult;
        POLYSEG_STAGE("flying edges");
        updateProgressInternal("", 5);
        // The ICR ABI first casts samples to Int32. Uint8 and Uint16 inputs
        // can be read directly. Other typed arrays use the same cast on each
        // slab. Compare the original requested integers without narrowing.
        const auto range = std::minmax_element(isoValues.begin(), isoValues.end());
        if (!isoValues.empty() && *range.first >= 0 && *range.second <= 65535 &&
            samples["subarray"].typeOf().as<std::string>() == "function")
        {
            if (samples.instanceof(ems::val::global("Uint8Array")) ||
                samples.instanceof(ems::val::global("Uint8ClampedArray")))
                processingResult = extractLabels<unsigned char>(imageData, isoValues, samples);
            else if (samples.instanceof(ems::val::global("Uint16Array")))
                processingResult = extractLabels<unsigned short>(imageData, isoValues, samples);
            else
                processingResult = extractLabels<int>(imageData, isoValues, samples);
        }

        if (!processingResult)
        {
            // Keep the general VTK path for array-like inputs, uncommon label
            // ranges, degenerate dimensions and extremely fragmented masks.
            POLYSEG_STAGE("copy to VTK");
            if (count > SIZE_MAX / sizeof(int))
                return icrPolyData;
            imageData->AllocateScalars(VTK_INT, 1);
            auto* buffer = static_cast<int*>(imageData->GetScalarPointer());
            ems::val(ems::typed_memory_view(count, buffer)).call<void>("set", samples);
            POLYSEG_STAGE("flying edges");
            processingResult = labelmap::extract(imageData, isoValues);
        }
        POLYSEG_STAGE("");
        if (processingResult->GetNumberOfPolys() == 0)
        {
            return icrPolyData;
        }
        updateProgressInternal("", 10);

        POLYSEG_STAGE("smooth mesh");
        if (!sinc::smooth(processingResult))
        {
            // The general VTK path remains available for uncommon topology.
            vtkSmartPointer<vtkWindowedSincPolyDataFilter> smoother = vtkSmartPointer<vtkWindowedSincPolyDataFilter>::New();
            smoother->SetInputData(processingResult);
            smoother->SetNumberOfIterations(sinc::iterations);
            smoother->SetPassBand(sinc::passBand);
            smoother->BoundarySmoothingOff();
            smoother->FeatureEdgeSmoothingOff();
            smoother->NonManifoldSmoothingOn();
            smoother->NormalizeCoordinatesOn();
            smoother->Update();
            processingResult = smoother->GetOutput();
        }
        POLYSEG_STAGE("");

        icrPolyData = exportMesh(processingResult);
    }

    catch (const std::exception &e)
    {
        // std::cerr << e.what() << '\n';
    }
    return icrPolyData;
}

EMSCRIPTEN_BINDINGS(ICRPolySegApp)
{
    ems::function("convertContourRoiToSurface", &convertContourRoiToSurface);
    ems::function("convertContourRoiToLabelmap", &convertContourRoiToLabelmap);
    ems::function("convertLabelmapToSurface", &convertLabelmapToSurface);
    ems::function("convertSurfaceToLabelmap", &convertSurfaceToLabelmap);
    ems::function("convertContourRoiToRibbon", &convertContourRoiToRibbon);
    ems::function("convertRibbonToLabelmap", &convertRibbonToLabelmap);

    ems::value_object<ICRPolyData>("ICRPolyData")
        .field("points", &ICRPolyData::points)
        .field("polys", &ICRPolyData::polys);

    ems::value_object<ICRImageData>("ICRImageData")
        .field("data", &ICRImageData::data)
        .field("dimensions", &ICRImageData::dimensions)
        .field("spacing", &ICRImageData::spacing)
        .field("direction", &ICRImageData::direction)
        .field("origin", &ICRImageData::origin);
}
