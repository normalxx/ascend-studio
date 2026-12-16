cmake_minimum_required(VERSION 3.24)
project(AscendMtp LANGUAGES CXX)
if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "The current MTP converter targets Windows x64 with MSVC")
endif()

set(ASCEND_CORE_ADAPTER "" CACHE PATH "Directory containing the matching Core MTP GGUF adapter")
set(GGML_INCLUDE_DIR "" CACHE PATH "Directory with matching ggml headers")
set(GGML_BASE_LIB "" CACHE FILEPATH "Matching ggml-base import library")
foreach(asset IN ITEMS
    "${ASCEND_CORE_ADAPTER}/infflow-mtp-gguf.cpp"
    "${ASCEND_CORE_ADAPTER}/infflow-mtp-gguf.h"
    "${GGML_INCLUDE_DIR}/ggml.h" "${GGML_BASE_LIB}")
  if(NOT EXISTS "${asset}")
    message(FATAL_ERROR "Missing runtime build input: ${asset}")
  endif()
endforeach()
add_executable(ascend-mtp mtp.cpp "${ASCEND_CORE_ADAPTER}/infflow-mtp-gguf.cpp")
target_include_directories(ascend-mtp PRIVATE "${ASCEND_CORE_ADAPTER}" "${GGML_INCLUDE_DIR}")
target_compile_features(ascend-mtp PRIVATE cxx_std_17)
target_compile_options(ascend-mtp PRIVATE /utf-8)
target_link_libraries(ascend-mtp PRIVATE "${GGML_BASE_LIB}")
