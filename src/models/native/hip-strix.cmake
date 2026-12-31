target_compile_definitions(ascend-graph PRIVATE ASCEND_HIP_STRIX)
set_target_properties(ascend-graph PROPERTIES OUTPUT_NAME ascend-graph-gfx1151)
install(FILES "${ASCEND_GRAPH_SOURCE}/LICENSE" DESTINATION . RENAME strix-LICENSE.txt COMPONENT StudioGraph)
install(FILES "${ASCEND_GRAPH_SOURCE}/licenses/LICENSE-jsonhpp" DESTINATION . RENAME strix-json-LICENSE.txt COMPONENT StudioGraph)

# Explicit, hardware-only test target. Never installed with the worker.
add_executable(ascend-hip-selector EXCLUDE_FROM_ALL
  "${CMAKE_CURRENT_LIST_DIR}/../../../tests/native/hip-selector.cpp")
target_compile_features(ascend-hip-selector PRIVATE cxx_std_17)
target_link_libraries(ascend-hip-selector PRIVATE ggml-hip ggml)
