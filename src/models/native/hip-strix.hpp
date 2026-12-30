#pragma once
#include "llama.h"
#include "ggml-backend.h"
#include "nlohmann/json.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cstring>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <vector>

extern "C" bool ascend_hip_compatible();
extern "C" bool ascend_hip_dispatched();

namespace strix {
// The companion only accepts one fully resident text model. Recheck the
// device and its current budget after the parent probe, before allocating.
inline void validate_request(const nlohmann::json & init, ggml_backend_dev_t dev,
                             const std::string & path, int context) {
    if (!ascend_hip_compatible() || init.at("device") != "ROCm0" ||
        init.at("layers") != -1 || init.value("lookahead",0) ||
        init.contains("expert") || init.contains("head") || init.contains("projector"))
        throw std::runtime_error("device");
    size_t avail = 0, total = 0;
    ggml_backend_dev_memory(dev, &avail, &total);
    const auto limit = std::min(avail, total);
    const auto bytes = std::filesystem::file_size(std::filesystem::u8path(path));
    const auto allocated = (uint64_t(context) + 255) / 256 * 256;
    const auto reserve = std::max<uint64_t>(2ULL << 30, limit / 10) + allocated * 20480 + (128ULL << 20);
    if (limit <= reserve || bytes > limit - reserve) throw std::runtime_error("allocate");
}

inline void validate_model(const llama_model * model, const char * arch, int layers) {
    auto matches = [&](const char * key, const char * expected) {
        char value[32] = {};
        return llama_model_meta_val_str(model, key, value, sizeof(value)) > 0 &&
            std::strcmp(value, expected) == 0;
    };
    if (std::strcmp(arch, "qwen35moe") || llama_model_n_layer(model) != 40 ||
        llama_model_n_embd(model) != 2048 || llama_model_n_layer_nextn(model) != 0 ||
        llama_vocab_n_tokens(llama_model_get_vocab(model)) != 248320 ||
        !matches("qwen35moe.expert_count","256") || !matches("qwen35moe.expert_used_count","8") ||
        !matches("general.file_type","15")) throw std::runtime_error("metadata");
    if (layers != 41) throw std::runtime_error("offload");
}

inline void tune(llama_context_params & cp, llama_sampler_seq_config & chain) {
    cp.n_batch = std::min(cp.n_ctx, 4096u);
    cp.n_ubatch = 1024;
    cp.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
    cp.type_k = cp.type_v = GGML_TYPE_F16;
    cp.kv_unified = cp.op_offload = cp.offload_kqv = true;
    cp.no_perf = false;
    if (chain.sampler) {
        cp.samplers = &chain;
        cp.n_samplers = 1;
    }
}

// Run real kernels before advertising readiness. A bad offload, unsupported
// sampling graph or allocation failure can still fall back at startup.
inline void warm(llama_context * ctx, llama_sampler * sampler) {
    llama_token dummy[] = {1, 2};
    for (int n : {2, 1}) {
        if (llama_decode(ctx, llama_batch_get_one(dummy, n)) != 0)
            throw std::runtime_error("allocate");
        llama_synchronize(ctx);
        if (sampler && llama_get_sampled_token_ith(ctx, -1) == LLAMA_TOKEN_NULL)
            throw std::runtime_error("sampler");
    }
    if (sampler) llama_sampler_reset(sampler);
    llama_memory_clear(llama_get_memory(ctx), true);
    llama_synchronize(ctx);
    llama_perf_context_reset(ctx);
}
} // namespace strix
