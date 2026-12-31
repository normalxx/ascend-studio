#pragma once
#include "llama.h"
#include "ggml-backend.h"
#include "state-budget.hpp"
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <memory>
#include <stdexcept>
#include <vector>

#ifdef ASCEND_DEVICE_STATE
#include "ggml-alloc.h"
#include "llama-io.h"
#include "llama-memory.h"

// A single sequence, in one context, on a single GPU. Only the compact
// bookkeeping is in host memory. No device handle can enter an SSD frame.
// Save exactly the slices selected by llama.cpp including rollback inputs.
// On restore require identical views and consume the entire header before
// copying a single tensor. The caller cold-starts if a check fails.
class ResidentState final : private llama_io_write_i, private llama_io_read_i {
    static constexpr size_t mib=1024*1024;
    struct Slice {
        ggml_tensor * tensor;
        size_t offset,length;
        bool same(ggml_tensor * t,size_t pos,size_t size) const {
            return tensor==t && offset==pos && length==size;
        }
    };
    std::vector<Slice> parts;
    std::vector<uint8_t> header;
    std::vector<ggml_tensor *> live,copy;
    std::unique_ptr<ggml_context,decltype(&ggml_free)> views{nullptr,ggml_free};
    std::unique_ptr<ggml_backend_buffer,decltype(&ggml_backend_buffer_free)> buffer{nullptr,ggml_backend_buffer_free};
    size_t cursor=0,index=0,total=0;
    bool reading=false,discarded=false,ready=false;
    llama_state_seq_flags flags=0;

    void write(const void * src,size_t size) override {
        if (size>mib-header.size()) throw std::runtime_error("state");
        if (!size) return;
        const auto * bytes=static_cast<const uint8_t *>(src);
        header.insert(header.end(),bytes,bytes+size);
    }
    void write_tensor(ggml_tensor * t,size_t offset,size_t size) override {
        if (!t || !t->buffer || !size || parts.size()>=2048 || size>256*mib-total ||
            offset>ggml_nbytes(t) || size>ggml_nbytes(t)-offset ||
            ggml_blck_size(t->type)!=1 || (size%ggml_type_size(t->type)) ||
            (offset%ggml_type_size(t->type))) throw std::runtime_error("layout");
        parts.push_back({t,offset,size});
        total+=size;
    }
    void read(void * dst,size_t size) override {
        if (size>header.size()-cursor) throw std::runtime_error("state");
        if (size) std::memcpy(dst,header.data()+cursor,size);
        cursor+=size;
    }
    void read_tensor(ggml_tensor * t,size_t offset,size_t size) override {
        if (index>=parts.size() || !parts[index].same(t,offset,size)) throw std::runtime_error("layout");
        ++index;
    }
    size_t n_bytes() override {return reading?cursor:header.size();}
    void discard() override {discarded=true;}

    bool allocate(ggml_backend_dev_t device,size_t cap) {
        auto type=ggml_backend_buffer_get_type(parts.front().tensor->buffer);
        if (ggml_backend_buft_is_host(type) || ggml_backend_buft_get_device(type)!=device) return false;
        views.reset(ggml_init({parts.size()*2*ggml_tensor_overhead(),nullptr,true}));
        if (!views) return false;
        live.clear(); copy.clear();
        for (const auto & part:parts) {
            if (ggml_backend_buffer_get_type(part.tensor->buffer)!=type) return false;
            const auto n=static_cast<int64_t>(part.length/ggml_type_size(part.tensor->type));
            live.push_back(ggml_view_1d(views.get(),part.tensor,n,part.offset));
            copy.push_back(ggml_new_tensor_1d(views.get(),part.tensor->type,n));
        }
        const size_t need=ggml_backend_alloc_ctx_tensors_from_buft_size(views.get(),type);
        if (!need || need>cap) return false;
        size_t free=0,capacity=0;
        ggml_backend_dev_memory(device,&free,&capacity);
        if (!StateBudget::can_add(capacity,free,need)) return false;
        buffer.reset(ggml_backend_alloc_ctx_tensors_from_buft(views.get(),type));
        return buffer && ggml_backend_buffer_get_size(buffer.get())<=cap;
    }
public:
    bool save(llama_context * ctx,ggml_backend_dev_t device,bool partial,size_t cap) {
        ready=false;
        flags=partial?LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY:0;
        if (!device || !cap || cap>256*mib) return false;
        try {
            llama_synchronize(ctx);
            reading=false;
            const auto old=std::move(parts);
            parts.clear(); header.clear(); total=0;
            llama_get_memory(ctx)->state_write(*this,0,flags);
            if (!total || header.empty() || header.size()>=cap || total>cap-header.size()) return false;
            if (!buffer) {
                if (!allocate(device,cap-header.size())) return false;
            } else {
                if (old.size()!=parts.size() || ggml_backend_buffer_get_size(buffer.get())>cap-header.size())
                    return false;
                for (size_t i=0;i<parts.size();++i) {
                    const auto & p=parts[i];
                    if (!old[i].same(p.tensor,p.offset,p.length)) return false;
                }
            }
            ggml_backend_tensor_copy_n(live.data(),copy.data(),copy.size());
            ready=true;
            return true;
        } catch (const std::exception &) {return false;}
    }
    bool restore(llama_context * ctx) {
        if (!ready) return false;
        try {
            llama_synchronize(ctx);
            cursor=index=0;
            reading=true;
            discarded=false;
            llama_get_memory(ctx)->state_read(*this,0,flags);
            if (discarded || cursor!=header.size() || index!=parts.size()) return false;
            ggml_backend_tensor_copy_n(copy.data(),live.data(),live.size());
            return true;
        } catch (const std::exception &) {return false;}
    }
};
#else
struct ResidentState {
    bool save(llama_context *,ggml_backend_dev_t,bool,size_t){ return false; }
    bool restore(llama_context *){ return false; }
};
#endif
