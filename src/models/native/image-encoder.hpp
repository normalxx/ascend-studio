#pragma once
#include "mtmd.h"
#include "mtmd-helper.h"
#include "wuffs/wuffs-image.h"
#include "nlohmann/json.hpp"
#include <algorithm>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

// A single static raster in a user message. No image path or remote URL is
// ever passed to mtmd. Text and media are separate parts, so literal marker
// strings in untrusted content cannot become control tokens or images.
struct ImageEncoder {
    mtmd::context_ptr engine;
    bool accelerator = false;
    size_t free_mib=0, need_mib=0;
    static constexpr size_t mib=1024*1024;
    static constexpr size_t reserve_mib=384;
    static constexpr size_t limit = 5*1024*1024;

    void load(const nlohmann::json & config, llama_model * model, ggml_backend_dev_t device, int threads) {
        auto options = mtmd_context_params_default();
        options.use_gpu = accelerator = config.at("gpu").get<bool>();
        options.device = accelerator ? device : nullptr;
        options.print_timings = false;
        options.warmup = false;
        options.n_threads = threads;
        options.image_min_tokens = 16;
        options.image_max_tokens = 1024;
        const auto & path=config.at("path").get_ref<const std::string &>();
        // Probe after the main context is resident. A GGUF can include a
        // large input embedding kept in host RAM. Charging it to VRAM again
        // can unnecessarily force a slow host projector on a small GPU.
        if (accelerator && config.value("measure",false)) {
            const auto forecast=mtmd_get_memory_usage(path.c_str(),options);
            const auto found=forecast.backend_mem_usage.find(device);
            size_t available=0,total=0;
            ggml_backend_dev_memory(device,&available,&total);
            free_mib=std::min(available,total)/mib;
            if (found!=forecast.backend_mem_usage.end() && found->second>0) {
                const size_t minimum=config.at("size").get<size_t>();
                need_mib=(std::max(minimum,found->second)-1)/mib+1+reserve_mib;
            }
            if (!need_mib || free_mib<need_mib) {
                if (!config.value("allow_cpu",false)) throw std::runtime_error("projector");
                options.use_gpu=accelerator=false;
                options.device=nullptr;
            }
        }
        engine.reset(mtmd_init_from_file(path.c_str(),model,options));
        if (!engine || !mtmd_support_vision(engine.get()) || !mtmd_decode_use_mrope(engine.get()))
            throw std::runtime_error("projector");
    }

    struct Input {
        mtmd::input_chunks_ptr chunks;
        int w=0, h=0, count=0;
        bool uniform=false;
        size_t patches=0;
        llama_pos position=0;
    };

    void prepare(Input & out, const nlohmann::json & req, const std::vector<uint8_t> & bytes, int context) {
        const auto & cfg=req.at("image");
        if (!engine || bytes.empty() || bytes.size()>limit ||
            !wuffs_image_info_from_memory(bytes.data(),bytes.size(),&out.w,&out.h) ||
            out.w<16 || out.h<16 || out.w>4096 || out.h>4096 ||
            out.w*out.h>3*1024*1024 || std::max(out.w,out.h)>16*std::min(out.w,out.h) ||
            cfg.at("w")!=out.w || cfg.at("h")!=out.h)
            throw std::runtime_error("image");
        int x=0,y=0;
        std::unique_ptr<unsigned char,decltype(&wuffs_image_free)> pixels(
            wuffs_image_load_rgb_from_memory(bytes.data(),bytes.size(),&x,&y),wuffs_image_free);
        if (!pixels || x!=out.w || y!=out.h) throw std::runtime_error("image");
        // A failed compositor can supply a perfectly valid solid rectangle.
        // Report this using the already decoded raster, never a PNG-size guess.
        const auto * rgb=pixels.get();
        out.uniform=std::equal(rgb+3,rgb+size_t(x)*y*3,rgb);
        mtmd::bitmap_ptr bitmap(mtmd_bitmap_init(x,y,pixels.get()));
        if (!bitmap) throw std::runtime_error("image");

        const auto & text=req.at("text").get_ref<const std::string &>();
        const auto & spans=req.at("plain");
        const size_t offset=cfg.at("offset").get<size_t>();
        if (text.empty() || text.size()>8*1024*1024 || !offset || offset>=text.size() ||
            !spans.is_array() || spans.size()>8192) throw std::runtime_error("span");
        std::vector<mtmd_input_text> strings;
        std::vector<mtmd_input_part> parts;
        strings.reserve(2*spans.size()+2);
        size_t pos=0;
        auto segment=[&](size_t end,bool special) {
            if (end<=pos) return;
            strings.push_back({text.data()+pos,end-pos,false,special});
            parts.push_back({&strings.back(),nullptr});
            pos=end;
        };
        auto append=[&](size_t end,bool special) {
            if (end<pos || end>text.size()) throw std::runtime_error("span");
            if (pos<offset && offset<=end) {
                segment(offset,special);
                parts.push_back({nullptr,bitmap.get()});
            }
            segment(end,special);
        };
        for (const auto & span:spans) {
            append(span.at(0).get<size_t>(),true);
            append(span.at(1).get<size_t>(),false);
        }
        append(text.size(),true);

        std::vector<const mtmd_input_part *> input;
        for (const auto & part:parts) input.push_back(&part);
        out.chunks.reset(mtmd_input_chunks_init());
        if (!out.chunks || mtmd_tokenize_from_parts(engine.get(),out.chunks.get(),input.data(),input.size(),true))
            throw std::runtime_error("image");
        const auto total=mtmd_helper_get_n_tokens(out.chunks.get());
        if (!total || total>size_t(context)) throw std::runtime_error("context");
        out.count=int(total);
        for (size_t i=0;i<mtmd_input_chunks_size(out.chunks.get());++i) {
            const auto * chunk=mtmd_input_chunks_get(out.chunks.get(),i);
            if (mtmd_input_chunk_get_type(chunk)==MTMD_INPUT_CHUNK_TYPE_IMAGE)
                out.patches+=mtmd_input_chunk_get_n_tokens(chunk);
        }
        if (!out.patches || out.patches>1024 || out.patches>=total) throw std::runtime_error("image");
    }

    void evaluate(Input & input, llama_context * ctx) {
        if (mtmd_helper_eval_chunks(engine.get(),ctx,input.chunks.get(),0,0,256,true,&input.position) ||
            input.position<=0 || input.position>input.count)
            throw std::runtime_error("image");
        input.chunks.reset();
    }
};
