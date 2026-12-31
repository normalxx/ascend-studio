# Only use the in-process memory visitors with the reviewed tensor layout.
# Other builds keep the public sequence serialization API.
option(ASCEND_DEVICE_STATE "Keep hot recurrent state on its current device" ON)
if(NOT ASCEND_DEVICE_STATE OR NOT ASCEND_BACKEND MATCHES "^(cuda|vulkan)$")
  return()
endif()
set(state_sources
  "llama-io.h=cc5bd88ceeb9c859384d1cece26fce2ed73bcf16eb6a5fa4b571dfa2c06613fe"
  "llama-memory.h=d6c1e4cab3d916fd0ddbabdb950117b74284c88f370a868fc6eef5f7bbb48126"
  "llama-memory-recurrent.cpp=1d09ad79b257cd8e3f4de9fc82d518fa45181aca68b55900f3124dc0499f5611"
  "llama-memory-hybrid.cpp=4fffe696d7a1474542073229bb0679636baea76e5f155a369517491b93ca6c96"
  "llama-kv-cache.cpp=ff558c34f1812601b81b1b14d2b4f617ff993aabd0fc73ec358bdb5c6f67f500")
foreach(item IN LISTS state_sources)
  string(REPLACE "=" ";" pair "${item}")
  list(GET pair 0 file)
  list(GET pair 1 expected)
  set(input "${ASCEND_GRAPH_SOURCE}/src/${file}")
  if(NOT EXISTS "${input}")
    return()
  endif()
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${input}")
  file(SHA256 "${input}" actual)
  if(NOT actual STREQUAL expected)
    message(STATUS "Use host checkpoints for unreviewed ${file}")
    return()
  endif()
endforeach()
target_include_directories(ascend-graph PRIVATE "${ASCEND_GRAPH_SOURCE}/src")
target_compile_definitions(ascend-graph PRIVATE ASCEND_DEVICE_STATE)
