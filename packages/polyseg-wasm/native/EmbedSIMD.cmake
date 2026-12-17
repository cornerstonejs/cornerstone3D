# The optional kernel borrows the main module's memory. Require it to use
# only caller-provided buffers and local registers. A data segment or an
# independent stack would overwrite the main module's data.
file(READ SmoothSIMD.wat code)
if(code MATCHES "[(](data |global[.]get |global[.]set )")
  message(FATAL_ERROR "The PolySeg SIMD kernel must be data- and stack-free")
endif()
file(READ SmoothSIMD.wasm hex HEX)
string(REGEX REPLACE "(..)" "0x\\1," bytes "${hex}")
file(WRITE SmoothSIMD.h "static const unsigned char smoothKernel[] = {${bytes}};\n")
