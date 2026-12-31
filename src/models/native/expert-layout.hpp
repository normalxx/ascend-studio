#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>

// Byte counts come from GGUF tensor descriptors. No routing decisions,
// quantization changes or lossy expert pruning take place in this planner.
struct ExpertLayout {
    static constexpr uint64_t mib = 1024 * 1024;
    static constexpr uint64_t limit = uint64_t(4) << 40;
    static constexpr int max_layers = 512;
    std::array<uint64_t,max_layers> experts{};
    uint64_t total=0, shared=0, embedding=0, hostInput=0;
    int groups=0;
    bool output=false, valid=true;

    // Only use names in this fixed vocabulary. Never compile a tensor name
    // from the model as a regular expression or use it as a path.
    static int layer(std::string_view name) {
        if (name.substr(0,4)!="blk.") return -1;
        size_t i=4;
        int index=0;
        while (i<name.size() && name[i]>='0' && name[i]<='9') {
            index=10*index+name[i++]-'0';
            if (index>=max_layers) return -1;
        }
        if (i==4 || (i>5 && name[4]=='0') || name.substr(i,5)!=".ffn_") return -1;
        const auto suffix=name.substr(i+5);
        for (const std::string_view field: {"up_exps.","down_exps.","gate_exps.","gate_up_exps."})
            if (suffix.substr(0,field.size())==field) return index;
        return -1;
    }

    void add(std::string_view name, uint64_t bytes) {
        if (!bytes || bytes>limit-total) { valid=false; return; }
        total+=bytes;
        if (name=="output.weight") output=true;
        if (name=="token_embd.weight") embedding=bytes;
        // The graph assigns per-layer token lookup to the input (CPU)
        // buffer, even at full GPU offload. Only the selected rows travel.
        if (name=="per_layer_token_embd.weight") hostInput+=bytes;
        const auto i=layer(name);
        if (i>=0) {
            if (!experts[i]) ++groups;
            experts[i]+=bytes;
        } else shared+=bytes;
    }

    struct Plan {
        uint64_t weights=0, cache=0;
        int host=0, gpu=0;
        std::string pattern;
        explicit operator bool() const {return host>0 && !pattern.empty();}
    };

    Plan fit(uint64_t budget, std::string_view mode) const {
        if (!valid || !groups || budget>=total || budget>limit ||
            (mode!="host" && mode!="resident" && mode!="cache")) return {};
        Plan p;
        // An independent output matrix leaves token lookup on the host.
        // Tied output embeddings may require a device copy.
        p.weights=shared-hostInput-(output?embedding:0);
        if (p.weights>budget) return {};
        if (mode=="cache") {
            p.cache=(budget-p.weights)/mib*mib;
            if (p.cache<256*mib) return {};
        }
        // Use a contiguous suffix of expert groups for static residency.
        // The first host group ends the run even when individual groups vary.
        bool pin=mode=="resident";
        std::string ids;
        for (int i=max_layers-1; i>=0; --i) {
            if (!experts[i]) continue;
            if (pin && experts[i]<=budget-p.weights) {
                p.weights+=experts[i];
                ++p.gpu;
            } else {
                pin=false;
                if (!ids.empty()) ids+='|';
                ids+=std::to_string(i);
                ++p.host;
            }
        }
        if (p.host) p.pattern="^blk\\.("+ids+")\\.ffn_(up|down|gate|gate_up)_exps\\.";
        return p;
    }
};
