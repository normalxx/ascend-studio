#pragma once
#include "resident-state.hpp"
#include <functional>

struct ActiveCheckpoint {
    static constexpr size_t mib=1024*1024;
    static constexpr auto partial=LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY;
    ggml_backend_dev_t device=nullptr;
    std::unique_ptr<ResidentState> slot;
    size_t logical=0;
    std::vector<uint8_t> data;
    bool on_device=false,clients=false,rewind=false;

    void configure(ggml_backend_dev_t dev,const char * backend,bool eligible,bool offloaded) {
        const auto * setting=std::getenv("ASCEND_GRAPH_CHECKPOINT");
        rewind=eligible && (!setting || !std::strcmp(setting,"auto") ||
                            !std::strcmp(setting,"device") || !std::strcmp(setting,"ram"));
#ifdef ASCEND_DEVICE_STATE
        if (eligible && offloaded && dev &&
            (!setting || !std::strcmp(setting,"auto") || !std::strcmp(setting,"device") ||
             !std::strcmp(setting,"active")) &&
            (!std::strcmp(backend,"cuda") || !std::strcmp(backend,"vulkan")) &&
            ggml_backend_dev_type(dev)==GGML_BACKEND_DEVICE_TYPE_GPU) {
            device=dev;
            clients=!setting || std::strcmp(setting,"active");
        }
#else
        (void)dev; (void)backend; (void)offloaded;
#endif
    }
    void clear() {
        data.clear();
        logical=0;
        on_device=false;
    }
    bool save(llama_context * ctx,size_t host_cap=256*mib,
              const std::function<void(size_t)> & reserve_host={}) {
        clear();
        const size_t size=llama_state_seq_get_size_ext(ctx,0,partial);
        if (!size || size>256*mib) return false;
        if (device && size<=128*mib) {
            if (!slot)slot=std::make_unique<ResidentState>();
            if (slot->save(ctx,device,true,128*mib)) {
                logical=size;
                on_device=true;
                return true;
            }
            slot.reset();
        }
        if (size>host_cap) return false;
        if (reserve_host)reserve_host(size);
        data.resize(size);
        if (llama_state_seq_get_data_ext(ctx,data.data(),size,0,partial)!=size) {
            clear();
            return false;
        }
        logical=size;
        return true;
    }
    bool restore(llama_context * ctx) const {
        if (on_device) return slot && slot->restore(ctx);
        return !data.empty() && llama_state_seq_set_data_ext(ctx,data.data(),data.size(),0,partial)==data.size();
    }
};
