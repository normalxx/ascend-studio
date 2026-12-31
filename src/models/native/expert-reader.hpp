#pragma once
#include "expert-layout.hpp"
#include "llama.h"
#include "gguf.h"
#include <memory>
#include <vector>

// Only read the tensor catalog. llama.cpp still validates the weights,
// shard geometry and offsets when opening the model for inference.
inline ExpertLayout::Plan read_expert_plan(const std::string & path, int shards,
                                           uint64_t budget, const std::string & mode, bool nextn=false) {
    if (!budget || path.empty() || path.size()>32768 || shards<1 || shards>128) return {};
    std::vector<char> prefix(path.size()+32);
    std::vector<char> part(path.size()+32);
    if (shards>1 && llama_split_prefix(prefix.data(),prefix.size(),path.c_str(),0,shards)<=0) return {};
    ExpertLayout layout;
    std::string unused;
    unsigned present=0;
    for (int i=0; i<shards; ++i) {
        if (i && llama_split_path(part.data(),part.size(),prefix.data(),i,shards)<=0) return {};
        gguf_init_params options{true,nullptr};
        std::unique_ptr<gguf_context,decltype(&gguf_free)> gguf(
            gguf_init_from_file(i?part.data():path.c_str(),options),gguf_free);
        if (!gguf) return {};
        // The last block is an optional next-token head in these GGUFs.
        // The ordinary graph does not load it. Apply first-shard metadata
        // to every shard, including tensors split across files.
        if (i==0) {
            const auto key=gguf_find_key(gguf.get(),"general.architecture");
            if (key>=0 && gguf_get_kv_type(gguf.get(),key)==GGUF_TYPE_STRING) {
                const std::string arch=gguf_get_val_str(gguf.get(),key);
                if (arch=="qwen4exp" || arch=="qwen35moe") {
                    const auto u32=[&](const char * suffix) -> uint32_t {
                        const auto k=gguf_find_key(gguf.get(),(arch+suffix).c_str());
                        if (k<0 || gguf_get_kv_type(gguf.get(),k)!=GGUF_TYPE_UINT32) return 0;
                        return gguf_get_val_u32(gguf.get(),k);
                    };
                    const auto n=u32(".block_count");
                    if (n>1 && n<=ExpertLayout::max_layers && u32(".nextn_predict_layers")==1)
                        unused="blk."+std::to_string(n-1)+".";
                }
            }
        }
        const auto count=gguf_get_n_tensors(gguf.get());
        if (count<=0 || count>1000000) return {};
        for (int64_t j=0; j<count; ++j) {
            const auto name=gguf_get_tensor_name(gguf.get(),j);
            if (!name) return {};
            if (!unused.empty() && std::string_view(name).rfind(unused,0)==0) {
                if (nextn) {
                    // Reserve the entire draft layer on the GPU. It is not
                    // an extra routed group in the ordinary decoder.
                    layout.add("head",gguf_get_tensor_size(gguf.get(),j));
                    const auto field=std::string_view(name).substr(unused.size());
                    if (field=="nextn.eh_proj.weight")      present|=1;
                    if (field=="nextn.enorm.weight")        present|=2;
                    if (field=="nextn.hnorm.weight")        present|=4;
                    if (field=="nextn.hc_head_norm.weight") present|=8;
                }
                continue;
            }
            layout.add(name,gguf_get_tensor_size(gguf.get(),j));
        }
        if (!layout.valid) return {};
    }
    if (nextn && (present!=15 || unused!="blk.40.")) return {};
    return layout.fit(budget,mode);
}
