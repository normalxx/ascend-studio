# Limit to the exact implementation where single-token recurrent updates
# cannot themselves become pending. Leave the checkout and all other device
# workers unchanged. Both sides must match before either edit is applied.
option(ASCEND_DIRECT_REPLAY "Read pending state in place during scalar CUDA decode" ON)
if(ASCEND_DIRECT_REPLAY AND ASCEND_BACKEND STREQUAL "cuda")
  set(model_src "${ASCEND_GRAPH_SOURCE}/src/models/delta-net-base.cpp")
  set(kernel_src "${ASCEND_GRAPH_SOURCE}/ggml/src/ggml-cuda/gated_delta_net.cu")
  set(slot_src "${ASCEND_GRAPH_SOURCE}/src/llama-memory-recurrent.cpp")
  set(fusion_src "${ASCEND_GRAPH_SOURCE}/ggml/src/ggml-cuda/fusion.cu")
  foreach(unit model kernel slot fusion)
    if(NOT EXISTS "${${unit}_src}")
      message(STATUS "Keep standard recurrent replay for the supplied source layout")
      return()
    endif()
    file(SHA256 "${${unit}_src}" ${unit}_hash)
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${${unit}_src}")
  endforeach()
  if(model_hash STREQUAL "7e870cb233ea776adbdcd34b90a67767675ef104bca8686ddd1e94de084f73de"
     AND slot_hash STREQUAL "1d09ad79b257cd8e3f4de9fc82d518fa45181aca68b55900f3124dc0499f5611"
     AND fusion_hash STREQUAL "366cfeb3e9f69b15c8586f61d292ee66a3aca3040f561ecdf152207f929e90ab"
     AND kernel_hash STREQUAL "d6c45f123f381d0f5158f1e3204543a699dc2c35d5ca35b3522c3afe6d4da35d")
    function(ascend_replace_unit target unit out data)
      get_target_property(files ${target} SOURCES)
      list(LENGTH files before)
      list(FIND files "${unit}" position)
      list(REMOVE_ITEM files "${unit}")
      list(LENGTH files after)
      math(EXPR expected "${before} - 1")
      if(NOT expected EQUAL after)
        message(FATAL_ERROR "Unexpected source layout for ${target}")
      endif()
      file(CONFIGURE OUTPUT "${out}" CONTENT "${data}" @ONLY)
      list(INSERT files ${position} "${out}")
      set_property(TARGET ${target} PROPERTY SOURCES "${files}")
    endfunction()
    file(READ "${model_src}" model_code)
    set(hook "    const auto gather = [&](ggml_tensor * rows, ggml_tensor * c) {")
    string(REPLACE "${hook}" [=[
    // A scalar batch always commits. It consumes the previous batch's
    // pending values, but cannot be rewound and has no pending output.
    // With one physical slot the gathered rows are identical to these
    // contiguous views. Keep rep_n live after a partially accepted batch.
    static const bool enabled = []() {
        const char * mode = std::getenv("ASCEND_GRAPH_REPLAY");
        return !mode || std::string(mode) != "copy";
    }();
    const bool direct = enabled && model.arch == LLM_ARCH_QWEN35 && n_seq_tokens == 1 &&
        cparams.n_seq_max == 1 && n_seqs == 1 && kv_head == 0 &&
        spk->ne[1] == 1 && spv->ne[1] == 1 && spgb->ne[1] == 1 &&
        spk->type == GGML_TYPE_F32 && spv->type == GGML_TYPE_F32 && spgb->type == GGML_TYPE_F32;
    if (direct) ascend_direct_graph.store(true, std::memory_order_relaxed);
    const auto gather = [&](ggml_tensor * rows, ggml_tensor * c) {
        if (direct) return c;]=] model_code "${model_code}")
    string(REPLACE "    store_inputs();" "    if (!direct) store_inputs();" model_code "${model_code}")
    string(REPLACE "#include \"models.h\"" "#include <cstdlib>\n#include \"models/models.h\"" model_code "${model_code}")
    set(model_code "#include <atomic>\nstatic std::atomic<bool> ascend_direct_graph{false};\nextern \"C\" bool ascend_uses_direct_graph() { return ascend_direct_graph.load(); }\n${model_code}")
    file(READ "${kernel_src}" kernel_code)
    # The prologue math is unchanged. No pending stores are required for
    # a committed scalar step. Keep all the existing fusion and alias checks.
    string(REPLACE "return cache.in_dst[0] != nullptr;"
      [=[const auto * pk = dst->src[6];
        return cache.in_dst[0] != nullptr ||
             (v->ne[2] == 1 && v->ne[3] == 1 && ggml_get_op_params_i32(dst, 2) == 0 &&
              pk->op == GGML_OP_RESHAPE && pk->src[0] && pk->src[0]->op == GGML_OP_NONE);]=]
      kernel_code "${kernel_code}")
    string(REPLACE "#include \"gated" "#include \"ggml-cuda/gated" kernel_code "${kernel_code}")
    target_compile_definitions(ascend-graph PRIVATE ASCEND_DIRECT_REPLAY)
    ascend_replace_unit(llama "${model_src}" "${CMAKE_CURRENT_BINARY_DIR}/ascend-replay.cpp" "${model_code}")
    ascend_replace_unit(ggml-cuda "${kernel_src}" "${CMAKE_CURRENT_BINARY_DIR}/ascend-replay.cu" "${kernel_code}")
  else()
    message(STATUS "Keep standard recurrent replay for the supplied source revision")
  endif()
endif()
