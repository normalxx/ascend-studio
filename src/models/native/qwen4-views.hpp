// Included by the pinned file loader after it has checked shard counts and file ranges.
// The generic graph consumes two matrices where some GGUFs store concatenated rows.
// Only tensor descriptors change. File index, quantization, byte order and data stay intact.
#pragma once
#include <stdexcept>

static void ascend_qwen4_views(llama_model_loader & ml) {
    if (ml.arch_name != "qwen4exp" || ml.files.empty()) return;
    const auto dimension = [&](llm_kv key) -> int64_t {
        uint32_t n = 0;
        ml.get_key(key, n);
        if (!n || n > (1u << 20)) throw std::runtime_error("Invalid Qwen4 projection dimension");
        return n;
    };
    const auto blocks = dimension(LLM_KV_BLOCK_COUNT);
    uint32_t drafts = 0;
    ml.get_key(LLM_KV_NEXTN_PREDICT_LAYERS, drafts, false);
    if (blocks > LLAMA_MAX_LAYERS || blocks <= drafts) throw std::runtime_error("Expected a Qwen4 base model");
    const auto embd = dimension(LLM_KV_EMBEDDING_LENGTH);
    const auto streams = dimension(LLM_KV_HYPER_CONNECTION_COUNT);
    const auto rank = dimension(LLM_KV_HYPER_CONNECTION_LOW_RANK);
    const auto state = dimension(LLM_KV_SSM_STATE_SIZE);
    const auto heads = dimension(LLM_KV_SSM_TIME_STEP_RANK);
    const auto groups = dimension(LLM_KV_SSM_GROUP_COUNT);
    const auto layers = blocks - drafts;
    // The Studio graph uses the base stack. Do not count a trailing prediction head
    // as a regular transformer layer or allocate memory for its unused tensors.
    auto & weights = ml.weights_map;
    for (int i = int(layers); i < blocks; ++i) {
        const auto prefix = "blk." + std::to_string(i) + ".";
        for (auto it = weights.begin(); it != weights.end();) {
            if (it->first.compare(0, prefix.size(), prefix) == 0) it = weights.erase(it);
            else ++it;
        }
    }
    ggml_init_params params = {size_t(layers) * 8 * ggml_tensor_overhead(), nullptr, true};
    ggml_context_ptr ctx(ggml_init(params));
    if (!ctx) throw std::runtime_error("Cannot allocate Qwen4 tensor descriptors");
    for (int i = 0; i < layers; ++i) {
        const auto prefix = "blk." + std::to_string(i) + ".";
        const auto split = [&](const char * packed, const char * first, const char * second,
                               int64_t width, int64_t rows_a, int64_t rows_b) {
            const auto src = weights.find(prefix + packed + ".weight");
            if (src == weights.end()) return;
            auto part = src->second;
            const auto * original = part.tensor;
            const auto a = prefix + first + ".weight";
            const auto b = prefix + second + ".weight";
            if (weights.count(a) || weights.count(b) || !ggml_is_matrix(original) ||
                original->ne[0] != width || original->ne[1] != rows_a + rows_b ||
                !ggml_is_contiguous(original)) {
                throw std::runtime_error("Inconsistent Qwen4 projection " + src->first);
            }
            auto * left = ggml_new_tensor_2d(ctx.get(), original->type, width, rows_a);
            auto * right = ggml_new_tensor_2d(ctx.get(), original->type, width, rows_b);
            const auto total = ggml_nbytes(original);
            const auto offset = ggml_nbytes(left);
            if (offset >= total || total - offset != ggml_nbytes(right)) {
                throw std::runtime_error("Invalid Qwen4 byte range");
            }
            part.tensor = ggml_set_name(left, a.c_str());
            weights.emplace(a, part);
            part.tensor = ggml_set_name(right, b.c_str());
            part.offs += offset;
            weights.emplace(b, part);
            weights.erase(src);
        };
        split("hc_attn_down_inject", "hc_attn_down", "hc_attn_inject", embd * streams, rank, streams);
        split("hc_ffn_down_inject", "hc_ffn_down", "hc_ffn_inject", embd * streams, rank, streams);
        split("ssm_beta_alpha", "ssm_beta", "ssm_alpha", embd, heads, heads);
        split("attn_qkv_gate", "attn_qkv", "attn_gate", embd, (2 * groups + heads) * state, heads * state);
    }
    ml.contexts.emplace_back(std::move(ctx));
}
