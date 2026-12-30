#pragma once
// Text-only builds have no MTP context or image decoder. Reject requests for
// either capability up front. The common target/KV loop still runs unchanged.
struct TargetOnly {
    explicit TargetOnly(const std::atomic<bool> &) {}
    static constexpr int offered=0, accepted=0, rounds=0, failures=0;
    static constexpr std::array<int,4> used{};
    bool onDevice() const { return false; }
    int joins() const { return 0; }
    bool adapting() const { return false; }
    int depth() const { return 0; }
    bool start(llama_model *,llama_context_params,int,bool) { return false; }
    void clear() {}
    void begin(llama_context *,int,bool) {}
    void commit(llama_context *,const llama_token *,int,bool=false) {}
    void save() {}
    void flush(llama_context *) {}
    int propose(llama_token,int,llama_token *,const llama_vocab *) { return 0; }
    void observe(int,int) { throw std::runtime_error("metadata"); }
};

struct TextOnly {
    static constexpr bool engine=false, accelerator=false;
    static constexpr size_t free_mib=0, need_mib=0, limit=0;
    struct Input {
        static constexpr int w=0, h=0, patches=0, count=0;
        static constexpr bool uniform=false;
        llama_pos position=0;
    };
    void load(const nlohmann::json &,llama_model *,ggml_backend_dev_t,int) {
        throw std::runtime_error("projector");
    }
    void prepare(Input &,const nlohmann::json &,const std::vector<uint8_t> &,int) {
        throw std::runtime_error("image");
    }
    void evaluate(Input &,llama_context *) { throw std::runtime_error("image"); }
};
