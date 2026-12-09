cmake_minimum_required(VERSION 3.22.1)
project(transcribe_jni LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Force -O3 optimization + ARMv8.2-a dotprod/fp16 SIMD even in Android debug builds.
# Without this, AGP compiles ggml C kernels at -O0 (~30-60x slower on device).
string(REPLACE "-O0" "-O3" CMAKE_C_FLAGS_DEBUG "${CMAKE_C_FLAGS_DEBUG}")
string(REPLACE "-O0" "-O3" CMAKE_CXX_FLAGS_DEBUG "${CMAKE_CXX_FLAGS_DEBUG}")
set(CMAKE_C_FLAGS_DEBUG "${CMAKE_C_FLAGS_DEBUG} -O3 -DNDEBUG")
set(CMAKE_CXX_FLAGS_DEBUG "${CMAKE_CXX_FLAGS_DEBUG} -O3 -DNDEBUG")
set(CMAKE_C_FLAGS_RELEASE "${CMAKE_C_FLAGS_RELEASE} -O3 -DNDEBUG")
set(CMAKE_CXX_FLAGS_RELEASE "${CMAKE_CXX_FLAGS_RELEASE} -O3 -DNDEBUG")
add_compile_options(-O3)
if(ANDROID_ABI STREQUAL "arm64-v8a")
    add_compile_options(-march=armv8.2-a+dotprod+fp16)
endif()

# Static build of transcribe.cpp + ggml linked into a single libtranscribe_jni.so
set(TRANSCRIBE_BUILD_SHARED    OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TESTS     OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_EXAMPLES  OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TOOLS     OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_USE_OPENMP      OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_USE_SYSTEM_BLAS OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_VULKAN          OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_INSTALL         OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE                OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP                OFF CACHE BOOL "" FORCE)
# Keep GGML_LLAMAFILE disabled via a normal variable + CMP0077/CMP0126 NEW so
# transcribe.cpp's `set(GGML_LLAMAFILE ON CACHE BOOL "" FORCE)` cannot override it.
# On armv8.2-a+dotprod+fp16 (without i8mm), ggml's native ARM NEON dotprod kernels
# measured ~15-16% faster than llamafile tinyBLAS on Pixel 8a (Tensor G3).
set(CMAKE_POLICY_DEFAULT_CMP0077 NEW)
set(CMAKE_POLICY_DEFAULT_CMP0126 NEW)
set(GGML_LLAMAFILE OFF)

set(TRANSCRIBE_CPP_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../third_party/transcribe.cpp")
if(NOT EXISTS "${TRANSCRIBE_CPP_DIR}/CMakeLists.txt")
    message(FATAL_ERROR
        "third_party/transcribe.cpp not found at ${TRANSCRIBE_CPP_DIR}. "
        "Clone https://github.com/handy-computer/transcribe.cpp (tag v0.6.0) with submodules.")
endif()

# Expose transcribe.cpp headers when included as a CMake subdirectory
include_directories("${TRANSCRIBE_CPP_DIR}/include")

add_subdirectory("${TRANSCRIBE_CPP_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/transcribe_cpp")

add_library(transcribe_jni SHARED
    transcribe_jni.cpp
)

target_include_directories(transcribe_jni PRIVATE
    "${TRANSCRIBE_CPP_DIR}/include"
)

# ELF hardening flags
target_link_options(transcribe_jni PRIVATE
    "-Wl,-z,relro,-z,now"
    "-Wl,-z,noexecstack"
    "-Wl,-z,max-page-size=16384"
)

find_library(ANDROID_LOG_LIB log)

target_link_libraries(transcribe_jni PRIVATE
    transcribe
    ${ANDROID_LOG_LIB}
)
