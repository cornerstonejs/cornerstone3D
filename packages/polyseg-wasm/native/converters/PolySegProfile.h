#pragma once

// The separate benchmark build reports boundaries, never one event per voxel.
// Start a new stage with its name and return to unclassified work with "".
#ifdef POLYSEG_PROFILE
#include <emscripten.h>
#include <emscripten/heap.h>
#include <malloc.h>

inline void polySegProfileStage(const char* name)
{
    EM_ASM({
        if (Module['profileStage']) {
            Module['profileStage'](UTF8ToString($0), $1 >>> 0, $2 >>> 0);
        }
    }, name, mallinfo().uordblks, emscripten_get_heap_size());
}
#define POLYSEG_STAGE(label) polySegProfileStage(label)
#else
#define POLYSEG_STAGE(label) ((void)0)
#endif
