// Ascend Studio's local GGUF worker. The parent owns all network and tool access.
#include "llama.h"
#include "continuation.hpp"
#include "expert-reader.hpp"
#include "cpu-team.hpp"
#include "prefix-bank.hpp"
#include "active-checkpoint.hpp"
#ifdef ASCEND_HIP_STRIX
#include "hip-strix.hpp"
#include "text-only.hpp"
using EmbeddedHead = TargetOnly;
using ImageEncoder = TextOnly;
#else
#include "embedded-head.hpp"
#include "image-encoder.hpp"
#endif
#ifdef ASCEND_DIRECT_REPLAY
extern "C" bool ascend_uses_direct_graph();
#else
static bool ascend_uses_direct_graph(){return false;}
#endif
#ifdef ASCEND_GRAPH_OPENCL
#include "opencl-memory.hpp"
#endif
#include <utility>
#include "ggml-backend.h"
#include "nlohmann/json.hpp"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
// This worker owns the entire process. Configure the dispatch once,
// before creating any inference or CPU threads.
static int row_span=-1;
#ifdef ASCEND_EXPERT_ROWS
extern "C" void ascend_schedule_rows(int);
extern "C" unsigned ascend_completed_rows();
static void configure_rows() {
    const auto p=std::getenv("ASCEND_GRAPH_ROWS");
    if (std::getenv("GGML_CPU_TILED_MM_FORCE"))return;
    if (!p || std::strcmp(p,"auto")==0)row_span=0;
    else for(int i=16;i<=1024;i*=2)if(std::to_string(i)==p)row_span=i;
    ascend_schedule_rows(row_span);
}
#else
static unsigned ascend_completed_rows(){ return 0; }
#endif

#ifdef ASCEND_GRAPH_OPENVINO
extern "C" unsigned studio_ov_completed();
extern "C" const char * studio_ov_target();
#endif

static constexpr size_t snapshot_limit = 192 * 1024 * 1024;

using json = nlohmann::json;
using clock_type = std::chrono::steady_clock;
static constexpr const char * backend = ASCEND_BACKEND;
static std::atomic<bool> stopped{false};
static bool trace_tokens=false;
static void emit(const json & message) {
    std::cout << message.dump(-1, ' ', false, json::error_handler_t::replace) << '\n' << std::flush;
}

static std::atomic<int> offloaded{0}, cache_mib{0};
static void log_line(ggml_log_level, const char * text, void *) {
    // GGUF metadata values can also appear in the log. Only accept
    // status lines from the loader / the cache allocator.
    const std::string_view line(text);
    if (line.substr(0,24)=="load_tensors: offloaded ") {
        const char * mark=text+14;
        int count = 0;
        if (std::sscanf(mark, "offloaded %d/", &count) == 1) offloaded.store(count);
    }
    const char * mark=std::strstr(text,"MoE cache size =");
    if (mark && line.substr(0,5)=="impl:") {
        double size = 0;
        if (std::sscanf(mark, "MoE cache size = %lf", &size) == 1 && size>0 && size<4194304)
            cache_mib.store(int(size+0.5));
    }
    std::fputs(text, stderr);
}

static const bool cpu_only = std::string(backend) == "cpu";

static bool matches_registry(const std::string & name) {
    const std::string id(backend);
    if (cpu_only) return name == "CPU";
    if (id == "metal") return name == "MTL" || name == "Metal";
    if (id == "cuda") return name == "CUDA";
    if (id == "hip") return name == "ROCm";
    if (id == "sycl") return name == "SYCL";
    if (id == "musa") return name == "MUSA";
    if (id == "cann") return name == "CANN";
    if (id == "openvino") return name == "OPENVINO";
    if (id == "opencl") return name == "OpenCL";
    return id == "vulkan" && name == "Vulkan";
}

static std::vector<ggml_backend_dev_t> adapters() {
    std::vector<ggml_backend_dev_t> out;
#ifdef ASCEND_HIP_STRIX
    if (!ascend_hip_compatible()) return out;
#endif
    for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
        auto dev = ggml_backend_dev_get(i);
        const auto kind = ggml_backend_dev_type(dev);
        if (cpu_only ? kind != GGML_BACKEND_DEVICE_TYPE_CPU :
            (kind != GGML_BACKEND_DEVICE_TYPE_GPU && kind != GGML_BACKEND_DEVICE_TYPE_IGPU)) continue;
        const std::string name = ggml_backend_reg_name(ggml_backend_dev_backend_reg(dev));
        if (matches_registry(name))
            out.push_back(dev);
    }
    return out;
}

// GGML registers all OpenVINO devices together. The selected device is
// a process property, not the ordinal of a graph in another process.
// Resolve its ID and verify the plugin selection inside the child.
struct Adapter {
    std::string name;
    std::string description;
    bool selected;
};

static Adapter identity(ggml_backend_dev_t dev) {
    const std::string label=ggml_backend_dev_description(dev);
    if (std::string(backend)!="openvino") return {ggml_backend_dev_name(dev),label,true};
    constexpr auto prefix="GGML_OPENVINO_DEVICE=";
    const auto end=label.find(' ');
    const auto divider=label.find(" - ");
    if (label.find(prefix)!=0 || end==std::string::npos || divider==std::string::npos)
        throw std::runtime_error("device");
    const auto kind=label.substr(std::strlen(prefix),end-std::strlen(prefix));
    const auto marker=label.substr(end,divider-end);
    if (kind.empty() || (marker!="" && marker!=" (selected)"))
        throw std::runtime_error("device");
    return {"OV"+kind,"OpenVINO "+kind+" - "+label.substr(divider+3),marker==" (selected)"};
}

static json describe(ggml_backend_dev_t dev) {
    size_t available = 0, total = 0;
    ggml_backend_dev_memory(dev, &available, &total);
    bool shared = ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_IGPU;
#ifdef ASCEND_GRAPH_OPENCL
    shared = shared || opencl_unified_memory(ggml_backend_dev_description(dev));
#endif
    const auto id=identity(dev);
    if (std::string(backend)=="openvino")shared=true;
    return {{"name", id.name}, {"description", id.description},
#ifdef ASCEND_HIP_STRIX
            {"hip_profile","gfx1151"}, {"wave_size",32},
#endif
            {"total", total}, {"free", available},
            {"integrated", shared}};
}

static std::string hex(const std::string & str) {
    static constexpr char digits[] = "0123456789abcdef";
    std::string result;
    result.reserve(str.size() * 2);
    for (unsigned char b : str) {
        result += digits[b >> 4];
        result += digits[b & 15];
    }
    return result;
}

static std::string piece(const llama_vocab * vocab, llama_token token) {
    std::string buffer(128, '\0');
    int n = llama_token_to_piece(vocab, token, buffer.data(), int(buffer.size()), 0, true);
    if (n < 0) {
        buffer.resize(-n);
        n = llama_token_to_piece(vocab, token, buffer.data(), int(buffer.size()), 0, true);
    }
    if (n < 0) throw std::runtime_error("piece");
    buffer.resize(n);
    return buffer;
}

struct Graph {
    ExpertLayout::Plan partition;
    std::array<llama_model_tensor_buft_override,2> overrides{};

    std::unique_ptr<llama_model, decltype(&llama_model_free)> model{nullptr, llama_model_free};
    using Sampler = std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)>;
    // The context borrows this chain. Destroy the context before its sampler.
    CpuTeam team;
    Sampler greedy{nullptr, llama_sampler_free};
    std::unique_ptr<llama_context, decltype(&llama_free)> ctx{nullptr, llama_free};
    EmbeddedHead head{stopped};
    ImageEncoder projector;
    const llama_vocab * vocab = nullptr;
    int context = 0;
    // True only after a complete HIP wipe, never after restoring a prefix.
    bool clean_start = false;
    int lookahead = 0;
    bool qwen = false, gemma4 = false, reusable = false, hybrid = false;
    ActiveCheckpoint snapshot;
    // One extra recurrent checkpoint at an existing prefill batch edge.
    // Attention rows before the edge are still live in the same context.
    std::unique_ptr<ActiveCheckpoint> anchor;
    size_t host_anchor() const {
        return anchor && !anchor->on_device ? anchor->logical : 0;
    }
    int anchor_position=0;
    struct Frame {
        size_t charge=0;
        std::vector<uint8_t> bytes;
        std::unique_ptr<ResidentState> resident;
        std::vector<llama_token> prefix;
        Frame()=default;
        explicit Frame(size_t n):charge(n) {}
        size_t size() const {return charge;}
    };
    PrefixQueue<Frame> bank;
    Frame retained;
    bool reparked=false;
    int cache_point = 0;
    int checkpoint = 0;
    std::string scope;
    std::vector<llama_token> previous;
    ggml_backend_dev_t devices[2] = {nullptr, nullptr};

    static Sampler new_greedy() {
        Sampler chain(llama_sampler_chain_init(llama_sampler_chain_default_params()), llama_sampler_free);
        if (!chain) throw std::runtime_error("sampler");
        auto * pick=llama_sampler_init_greedy();
        if (!pick) throw std::runtime_error("sampler");
        llama_sampler_chain_add(chain.get(),pick);
        return chain;
    }

    bool device_sampling() const {
        const char * setting = std::getenv("ASCEND_GRAPH_SAMPLING");
        if (setting && *setting) return std::strcmp(setting, "backend") == 0;
#ifdef ASCEND_HIP_STRIX
        return true;
#else
        // A separate Vulkan reduction cost more than the transfer in the paired fixtures.
        return std::strcmp(backend, "cuda") == 0 && offloaded.load() > llama_model_n_layer(model.get());
#endif
    }

    void select_sampling(bool deterministic) {
        const bool enable = deterministic && !cpu_only && device_sampling();
        if (enable == bool(greedy)) return;
        if (!enable) {
            if (!llama_set_sampler(ctx.get(), 0, nullptr)) throw std::runtime_error("sampler");
            greedy.reset();
            return;
        }
        // A chain can be initialized only once. Keep it across greedy requests,
        // detach on a switch to stochastic sampling, and rebuild on reentry.
        auto chain = new_greedy();
        if (llama_set_sampler(ctx.get(), 0, chain.get())) greedy = std::move(chain);
    }

    void start(const json & init) {
        const auto list = adapters();
        for (auto device : list) {
            const auto id=identity(device);
            if (id.name==init.at("device") && id.selected)devices[0] = device;
        }
        if (!devices[0] || init.at("backend") != backend) throw std::runtime_error("device");
        context = init.at("context").get<int>();
        if (context < 2048 || context > (std::strcmp(backend,"hip")==0 ? 262144 : 131072)) throw std::runtime_error("context");
        auto mp = llama_model_default_params();
        // The CPU is already a default execution device. Supply an empty GPU list.
        mp.devices = cpu_only ? devices + 1 : devices;
        mp.split_mode = LLAMA_SPLIT_MODE_NONE;
        mp.main_gpu = 0;
        mp.n_gpu_layers = init.at("layers").get<int>();
        if (std::string(backend)=="openvino" && mp.n_gpu_layers!=-1) throw std::runtime_error("offload");
        if (cpu_only ? mp.n_gpu_layers != 0 : mp.n_gpu_layers == 0 || mp.n_gpu_layers < -1) throw std::runtime_error("device");
        auto path = init.at("path").get<std::string>();
#ifdef ASCEND_HIP_STRIX
        strix::validate_request(init,devices[0],path,context);
#endif
        std::string layout = "layers";
        int offered_head=0;
        bool adaptive=false;
        if (!cpu_only && mp.n_gpu_layers>0 && init.contains("expert")) {
            const auto & request=init.at("expert");
            const auto budget=request.at("budgetMiB").get<int64_t>();
            size_t free_bytes=0, total_bytes=0;
            ggml_backend_dev_memory(devices[0],&free_bytes,&total_bytes);
            if (budget>0 && budget<int64_t(free_bytes/ExpertLayout::mib)) {
                const auto mode=request.at("mode").get<std::string>();
                const int shards=request.at("shards").get<int>();
                if (init.contains("head") && std::strcmp(backend,"cuda")==0 && mode=="resident") {
                    const auto & offer=init.at("head");
                    const int depth=offer.value("depth",0);
                    const int extra=offer.value("overheadMiB",0);
                    if (depth>=1 && depth<=4 && depth<=init.value("lookahead",0) &&
                        extra>=256 && extra<budget && context<=32768) {
                        partition=read_expert_plan(path,shards,uint64_t(budget-extra)*ExpertLayout::mib,mode,true);
                        if (partition) {
                            mp.load_mtp=true;
                            offered_head=depth;
                            adaptive=offer.value("adaptive",false);
                        }
                    }
                }
                if (!partition)
                    partition=read_expert_plan(path,shards,uint64_t(budget)*ExpertLayout::mib,mode);
                if (partition) {
                    layout=mode;
                    overrides[0]={partition.pattern.c_str(),ggml_backend_cpu_buffer_type()};
                    mp.tensor_buft_overrides=overrides.data();
                    mp.n_gpu_layers=-1;
                    mp.load_mode=LLAMA_LOAD_MODE_MMAP;
                }
            }
        }
        model.reset(llama_model_load_from_file(path.c_str(), mp));
        if (!model) throw std::runtime_error("load");
        if (cpu_only ? offloaded.load() != 0 : !offloaded.load()) throw std::runtime_error("offload");
        vocab = llama_model_get_vocab(model.get());
        char arch[96] = {};
        if (!vocab || llama_model_meta_val_str(model.get(), "general.architecture", arch, sizeof(arch)) <= 0)
            throw std::runtime_error("metadata");
        qwen = std::string(arch).rfind("qwen", 0) == 0;
        const auto tmpl = llama_model_chat_template(model.get(), nullptr);
        if (!qwen && !tmpl) throw std::runtime_error("template");
        // The pinned native chat formatter recognizes earlier Gemma releases
        // only. Match the tokenizer contract as well as the architecture.
        gemma4 = std::strcmp(arch,"gemma4")==0 && tmpl && std::strstr(tmpl,"<|turn>") &&
            std::strstr(tmpl,"<turn|>") && std::strstr(tmpl,"<|channel>thought") &&
            std::strstr(tmpl,"<channel|>") && llama_vocab_get_add_bos(vocab);
        const auto trained = llama_model_n_ctx_train(model.get());
        if (trained > 0 && context > trained) throw std::runtime_error("context");
        auto cp = llama_context_default_params();
#ifdef ASCEND_HIP_STRIX
        strix::validate_model(model.get(),arch,offloaded.load());
#else
        if (partition.cache) {
            cp.moe_cache_size=partition.cache;
            cp.moe_cache_cpu_share=std::clamp(init.at("expert").value("share",0.0f),0.0f,1.0f);
        }
#endif
        cp.n_ctx = context;
        cp.n_seq_max = 1;
        cp.offload_kqv = !cpu_only;
#ifdef ASCEND_HIP_STRIX
        if (device_sampling()) greedy = new_greedy();
        llama_sampler_seq_config chain{0,greedy.get()};
        strix::tune(cp,chain);
#else
        cp.n_batch = 512;
        cp.n_ubatch = 256;
#endif
        const int cores=std::max(1,int(std::thread::hardware_concurrency()));
        const int requested=init.value("threads",0);
        cp.n_threads=cp.n_threads_batch=requested>=1 && requested<=std::min(32,cores) ?
            requested : std::clamp(cores/2,1,12);
        cp.abort_callback = [](void *) -> bool { return stopped.load(); };
        const int depth = init.value("lookahead",0);
        if (depth >= 2 && depth <= ContinuationIndex::maximum &&
            (mp.n_gpu_layers<=0) && llama_model_is_hybrid(model.get()) &&
            (std::strcmp(arch,"qwen35")==0 || std::strcmp(arch,"qwen35moe")==0 ||
             std::strcmp(arch,"qwen4exp")==0)) {
            lookahead = depth;
            cp.n_rs_seq = depth;
            cp.n_outputs_max_per_seq = depth+1;
            cp.n_outputs_max = depth+1;
        }
        ctx.reset(llama_init_from_model(model.get(), cp));
        if (lookahead && (!ctx || int(llama_n_rs_seq(ctx.get())) < lookahead)) {
            ctx.reset();
            lookahead = 0;
            cp.n_rs_seq = 0;
            cp.n_outputs_max_per_seq = 1;
            cp.n_outputs_max = 0;
            ctx.reset(llama_init_from_model(model.get(), cp));
        }
        if (!ctx || int(llama_n_ctx_seq(ctx.get())) < context) throw std::runtime_error("allocate");
#ifdef ASCEND_HIP_STRIX
        if (!llama_get_memory(ctx.get())) throw std::runtime_error("allocate");
        strix::warm(ctx.get(),greedy.get());
        clean_start = true;
#endif
        if (partition.cache && !cache_mib.load()) throw std::runtime_error("offload");
        if (offered_head && (std::strcmp(arch,"qwen4exp")!=0 || lookahead<offered_head ||
            !head.start(model.get(),cp,offered_head,adaptive))) throw std::runtime_error("allocate");
        const int poll=init.value("pool",-1);
        if (init.contains("projector")) {
            if (!qwen || std::strcmp(arch,"qwen35") || head.depth()) throw std::runtime_error("projector");
            projector.load(init.at("projector"),model.get(),devices[0],cp.n_threads);
        }
        const bool attached=poll>=0 && team.start(ctx.get(),cp.n_threads,poll);
        hybrid = llama_model_is_hybrid(model.get()) && std::string(arch).rfind("qwen",0) == 0;
        reusable = std::string(backend)!="openvino" && llama_get_memory(ctx.get()) && (hybrid ||
            (!llama_model_is_recurrent(model.get()) && !llama_model_is_hybrid(model.get())));
        snapshot.configure(devices[0],backend,reusable && hybrid && !projector.engine &&
            !std::strcmp(arch,"qwen35"),offloaded.load()>llama_model_n_layer(model.get()));
        emit({{"type","ready"}, {"device", describe(devices[0])}, {"backend",backend},
#ifdef ASCEND_HIP_STRIX
              {"hip_profile","gfx1151"}, {"allocated_ctx",llama_n_ctx_seq(ctx.get())},
              {"batch",llama_n_batch(ctx.get())},
              {"ubatch",llama_n_ubatch(ctx.get())}, {"gpu_greedy",bool(greedy)},
              {"hip_reduction",ascend_hip_dispatched()},
#endif
              {"architecture",arch}, {"offloaded",offloaded.load()}, {"context",context},
              {"expert",{{"mode",layout},{"hostGroups",partition.host},{"deviceGroups",partition.gpu},
                  {"requestedCacheMiB",partition.cache/ExpertLayout::mib},
                  {"cacheMiB",cache_mib.load()},{"weightsMiB",partition.weights/ExpertLayout::mib}}},
              {"rowSpan",row_span},{"threads",cp.n_threads}, {"pool",attached?poll:-1},
              {"vision",bool(projector.engine)}, {"vision_gpu",projector.accelerator},
              {"vision_free_mib",projector.free_mib},{"vision_need_mib",projector.need_mib},
              {"mtpDepth",head.depth()}, {"adaptive",head.adapting()}, {"prefix",reusable}, {"device_state",snapshot.device!=nullptr}, {"rewind",snapshot.rewind},{"agent_bank",true}, {"lookahead",lookahead}, {"snapshot_v1",reusable}, {"protocol",1}});
    }

    // Tokenize template delimiters as control tokens. User content, including
    // literal control-token examples, is always tokenized as plain text.
    std::vector<llama_token> encode(const json & request,int & first_span) const {
        std::string text;
        json spans;
        if (qwen) {
            text = request.at("text").get<std::string>();
            spans = request.at("plain");
        } else if (gemma4) {
            // llama_tokenize adds the single BOS. Only these fixed delimiters
            // are special tokens. Every message stays literal, even examples
            // which contain Gemma turn delimiters or tool responses.
            for (const auto & turn : request.at("turns")) {
                const auto & role = turn.at("role").get_ref<const std::string &>();
                const auto & content = turn.at("content").get_ref<const std::string &>();
                if (role != "user" && role != "assistant" && role != "system")
                    throw std::runtime_error("template");
                text += "<|turn>";
                text += role == "assistant" ? "model" : role;
                text += '\n';
                const auto start = text.size();
                text += content;
                spans.push_back({start,text.size()});
                text += "<turn|>\n";
            }
            text += "<|turn>model\n<|channel>thought\n<channel|>";
        } else {
            const auto & turns = request.at("turns");
            std::vector<llama_chat_message> chat;
            // Apply the model template to *markers*, never to untrusted user
            // text. Substitute afterwards, even when a turn matches a delimiter.
            std::vector<std::string> markers;
            markers.reserve(turns.size());
            for (const auto & turn : turns) {
                markers.push_back("ASCEND_TURN_" + std::to_string(markers.size()) + "_END");
                chat.push_back({turn.at("role").get_ref<const std::string &>().c_str(),markers.back().c_str()});
            }
            const auto tmpl = llama_model_chat_template(model.get(), nullptr);
            const auto render = [&]() {
                return llama_chat_apply_template(tmpl, chat.data(), chat.size(), true, text.data(), int(text.size()));
            };
            text.resize(4096);
            int n = render();
            if (n >= int(text.size()) && n < 8*1024*1024) { text.resize(n + 1); n = render(); }
            if (n <= 0 || n >= int(text.size())) throw std::runtime_error("template");
            text.resize(n);
            size_t pos = 0;
            for (size_t i=0; i<turns.size(); ++i) {
                const auto & value = turns.at(i).at("content").get_ref<const std::string &>();
                const auto start = text.find(markers[i], pos);
                if (start == std::string::npos) throw std::runtime_error("template");
                text.replace(start, markers[i].size(), value);
                pos = start + value.size();
                spans.push_back({start,pos});
            }
        }
        if (text.empty() || text.size() > 8 * 1024 * 1024) throw std::runtime_error("context");
        std::vector<llama_token> result(context);
        int used = 0;
        size_t pos = 0;
        auto append = [&](size_t end, bool parse) {
            if (end == pos) return;
            if (end < pos || end > text.size()) throw std::runtime_error("span");
            int room = context - used;
            if (room < 1) throw std::runtime_error("context");
            const bool first = pos == 0;
            const auto offset = used;
            const int n = llama_tokenize(vocab, text.data() + pos, int(end-pos),
                                          result.data()+offset, room, first, parse);
            if (n < 0 || n > room) throw std::runtime_error("context");
            used += n;
            pos = end;
        };
        for (const auto & range : spans) {
            append(range.at(0).get<size_t>(),true);
            append(range.at(1).get<size_t>(),false);
            if (!first_span) first_span=used;
        }
        append(text.size(),true);
        result.resize(used);
        if (result.empty()) throw std::runtime_error("context");
        return result;
    }

    // Hybrid Qwen stores a recurrent state in addition to attention KV. A
    // single checkpoint before the last prompt token supports exact repeats
    // and continuations. Do not seek a recurrent state to an arbitrary offset.
    void save_recurrent(int position) {
        checkpoint=snapshot.save(ctx.get())?position:0;
    }

    int restore_recurrent(int match) {
        if (match == int(previous.size())) return match;
        if (!checkpoint || match < checkpoint) return 0;
        return snapshot.restore(ctx.get())?checkpoint:0;
    }

    void clear() {
        head.clear();
        cache_point = 0;
        checkpoint = 0;
        snapshot.clear();
        anchor_position=0;
        anchor.reset();
        retained=Frame{};
        scope.clear();
        previous.clear();
        if (auto memory = llama_get_memory(ctx.get())) llama_memory_clear(memory,true);
    }

    // Snapshot the exact sequence before its final prompt token, including the
    // attention cache and recurrent/indexer state. Never trust a partial prefix.
    int restore_prefix(const std::vector<uint8_t> & data, const std::vector<llama_token> & prompt) {
        uint32_t n = 0;
        if (data.size() <= sizeof(n)) return 0;
        std::memcpy(&n, data.data(), sizeof(n));
        if (!n || n >= prompt.size()) return 0;
        const size_t offset = sizeof(n) + sizeof(llama_token) * n;
        if (offset >= data.size() ||
            std::memcmp(data.data()+sizeof(n), prompt.data(), offset-sizeof(n)) != 0) return 0;
        try {
            const size_t bytes = data.size()-offset;
            if (llama_state_seq_set_data(ctx.get(),data.data()+offset,bytes,0) == bytes &&
                llama_memory_seq_pos_max(llama_get_memory(ctx.get()),0) == int(n)-1) return int(n);
        } catch (const std::exception &) {}
        clear();
        return 0;
    }

    size_t prefix_size(uint32_t n) {
        const size_t offset = sizeof(n)+size_t(n)*sizeof(llama_token);
        if (!n || offset>=snapshot_limit) return 0;
        const size_t bytes = llama_state_seq_get_size(ctx.get(),0);
        if (!bytes || bytes>snapshot_limit-offset) return 0;
        return offset+bytes;
    }

    bool save_prefix(std::vector<uint8_t> & data,const std::vector<llama_token> & prompt,uint32_t n) {
        const size_t offset = sizeof(n)+size_t(n)*sizeof(llama_token);
        if (n>prompt.size() || data.size()<=offset || stopped ||
            llama_memory_seq_pos_max(llama_get_memory(ctx.get()),0)!=int(n)-1) return false;
        const size_t bytes = data.size()-offset;
        std::memcpy(data.data(), &n, sizeof(n));
        std::memcpy(data.data()+sizeof(n), prompt.data(), offset-sizeof(n));
        return llama_state_seq_get_data(ctx.get(),data.data()+offset,bytes,0)==bytes;
    }

    void park(size_t in_flight) {
        const int n=cache_point;
        if (n<256 || n>=int(previous.size()) || stopped) return;
        // Only a validated, successfully consumed prefix can return to
        // the bank. Keep it in the same byte budget as the inactive frames.
        if (retained.resident && retained.prefix.size()==size_t(n) &&
            std::equal(retained.prefix.begin(),retained.prefix.end(),previous.begin())) {
            bank.put(scope,retained.size(),in_flight,[&](Frame & f){
                f=std::move(retained);
                reparked=true;
                return true;
            });
            return;
        }
        retained=Frame{};
        if (hybrid && (checkpoint!=n || restore_recurrent(n)!=n)) return;
        if (!llama_memory_seq_rm(llama_get_memory(ctx.get()),0,n,-1)) return;
        const size_t bytes=prefix_size(n);
        if (!bytes) return;
        // The cap includes the incoming frame and alignment slack. Fall
        // back to the standard host serializer on low VRAM or mixed layout.
        const size_t charge=bytes+(snapshot.clients?ActiveCheckpoint::mib:0);
        bank.put(scope,charge,in_flight,[&](Frame & frame){
            if (snapshot.clients && snapshot.on_device && !stopped &&
                llama_memory_seq_pos_max(llama_get_memory(ctx.get()),0)==n-1) {
                auto saved=std::make_unique<ResidentState>();
                if (saved->save(ctx.get(),snapshot.device,false,charge-n*sizeof(llama_token))) {
                    frame.prefix.assign(previous.begin(),previous.begin()+n);
                    frame.resident=std::move(saved);
                    return true;
                }
            }
            frame.bytes.resize(bytes);
            return save_prefix(frame.bytes,previous,n);
        });
    }

    int resume(const Frame & frame,const std::vector<llama_token> & prompt) {
        if (!frame.resident) return restore_prefix(frame.bytes,prompt);
        const size_t n=frame.prefix.size();
        if (!n || n>=prompt.size() || !std::equal(frame.prefix.begin(),frame.prefix.end(),prompt.begin())) return 0;
        if (frame.resident->restore(ctx.get()) &&
            llama_memory_seq_pos_max(llama_get_memory(ctx.get()),0)==int(n)-1) return int(n);
        clear();
        return 0;
    }

    void send_checkpoint(int id, const std::vector<llama_token> & prompt, uint32_t n) {
        // Only the parent sees the binary frame. It owns storage, encryption and quotas.
        std::vector<uint8_t> data(prefix_size(n));
        if (!save_prefix(data,prompt,n)) return;
        emit({{"type","checkpoint"},{"id",id},{"size",data.size()}});
        std::cout.write(reinterpret_cast<const char *>(data.data()),std::streamsize(data.size()));
        std::cout.flush();
    }

    void generate(const json & req, int id, const std::vector<uint8_t> & disk) {
        const unsigned row_start=ascend_completed_rows();
        using millis = std::chrono::duration<double,std::milli>;
        const bool visual=req.contains("image");
        ImageEncoder::Input image;
        int first_span=0;
        std::vector<llama_token> tokens;
        if (visual) {
            if (req.contains("restore_bytes") || !req.value("scope",std::string()).empty() ||
                req.value("allow_lookup",false)) throw std::runtime_error("image");
            projector.prepare(image,req,disk,context);
        } else tokens=encode(req,first_span);
        const int count=visual ? image.count : int(tokens.size());
        if (req.at("type") == "count") {
            json message={{"type","count"}, {"id",id}, {"tokens",count}};
            if (trace_tokens && !visual) message["ids"]=tokens;
            emit(message);
            return;
        }
        // A generation budget is a ceiling. Preserve every input token and
        // report length if generation consumes the remaining window.
        const int limit = std::min(req.at("max").get<int>(),context-count);
        if (limit < 1) throw std::runtime_error("context");
        const auto begin = clock_type::now();
        CpuTeam::Idle idle{team};
        const float temp = req.at("temperature").get<float>();
        select_sampling(!visual && temp <= 0);
        const auto next = req.value("scope", std::string());
        // Never carry a bank across the public/Studio boundary. Desktop
        // sessions with disk snapshots keep their separate trusted path.
        const bool client=next.rfind("client-",0)==0;
        const bool agent=next.rfind("agent-",0)==0 && !req.contains("checkpoint_min");
        const int mib=reusable && (client||agent)
            ? std::clamp(req.value(client?"client_mib":"agent_mib",0),0,256) : 0;
        const bool same_space=scope.rfind(client?"client-":"agent-",0)==0;
        bool trimmed=false;
        if (snapshot.device && (snapshot.slot || anchor || retained.size() || bank.size())) {
            size_t free=0,total=0;
            ggml_backend_dev_memory(snapshot.device,&free,&total);
            if (StateBudget::trim(total,free)) {
                // Drop only optional copies. The active sequence itself is
                // still valid for exact continuation. Otherwise recompute.
                trimmed=bank.remove_if([](const Frame & f){return bool(f.resident);});
                if (retained.resident) {
                    retained=Frame{};
                    trimmed=true;
                }
                if (anchor && anchor->on_device) {
                    anchor.reset();
                    anchor_position=0;
                    trimmed=true;
                }
                if (snapshot.on_device) {
                    checkpoint=0;
                    snapshot.clear();
                    trimmed=true;
                }
                snapshot.slot.reset();
            }
        }
        reparked=false;
        if (!same_space)bank.set_limit(0);
        const size_t capacity=size_t(mib)*1024*1024;
        // A host rewind belongs to the same RAM budget. Release it before
        // switching scopes or shrinking the bank, never borrow a disk grant.
        if (anchor && (scope!=next || req.contains("checkpoint_min") || host_anchor()>capacity)) {
            anchor.reset();
            anchor_position=0;
        }
        const size_t available=capacity-host_anchor();
        if (!same_space || bank.size()+retained.size()>available)retained=Frame{};
        bank.set_limit(available);
        Frame parked;
        if (mib && scope!=next) {
            parked=bank.take(next);
            if (same_space) {
                try {park(parked.size());} catch (const std::exception &) {}
            }
        }
        int keep = 0, anchor_hit=0;
        if (reusable && !next.empty() && scope == next) {
            // The last input token has to be decoded again to obtain its logits.
            while (keep < count-1 && keep < int(previous.size()) && tokens[keep] == previous[keep]) ++keep;
            if (hybrid && keep) {
                if (anchor && anchor_position>0 && keep>=anchor_position &&
                    keep!=int(previous.size()) && (!checkpoint || keep<checkpoint))
                    keep=anchor_hit=anchor->restore(ctx.get())?anchor_position:0;
                else keep=restore_recurrent(keep);
            }
            if (keep && !llama_memory_seq_rm(llama_get_memory(ctx.get()),0,keep,-1)) keep = 0;
        }
        // Consume the flag before any disk restore, inference or cancellation.
        // A warm-up or an unkeyed completion already zeroed the entire cache.
        const bool clean=std::exchange(clean_start,false);
        if (!keep) {
            anchor_hit=0;
            if (!clean) clear();
        }
        const int restored = reusable && !next.empty() && !keep && !disk.empty()
            ? restore_prefix(disk,tokens) : 0;
        const int memory_hit = !keep && !restored && parked.size()
            ? resume(parked,tokens) : 0;
        const int resident_hit=parked.resident ? memory_hit : 0;
        const bool retain=resident_hit && resident_hit==count-1;
        if (!retain)parked=Frame{};
        if (retained.resident && retained.prefix.size()!=size_t(count-1))retained=Frame{};
        keep += restored+memory_hit;
        const int width = temp <= 0 && req.value("allow_lookup",false) ? lookahead : 0;
        // Prefix checkpoints on disk contain the target state only.
        head.begin(ctx.get(),keep,width>0 && !restored && !memory_hit && limit>1);
        const auto threshold = req.value("checkpoint_min",0);
        const bool saving = reusable && !next.empty() && threshold>0 && count>threshold;
        auto decode = [&](llama_token * data, int size) {
            if (stopped) throw std::runtime_error("cancel");
            auto batch=llama_batch_get_one(data,size);
            if (visual) {
                if (size!=1) throw std::runtime_error("image");
                batch.pos=&image.position;
            }
            const auto code=llama_decode(ctx.get(),batch);
            if (visual) ++image.position;
            if (code != 0)
                throw std::runtime_error(stopped ? "cancel" : "decode");
            head.commit(ctx.get(),data,size);
        };
#ifdef ASCEND_GRAPH_OPENVINO
        const unsigned inference_begin=studio_ov_completed();
#endif
        const int boundary = (saving || (hybrid && reusable && !next.empty() && count>1)) ? count-1 : count;
        if (visual) {
            if (stopped) throw std::runtime_error("cancel");
            projector.evaluate(image,ctx.get());
        } else {
            // Save one possible rewind without changing the prefill split.
            // Prefer the system/tool region. For one long user document
            // retain a full batch before the final editable suffix.
            const int chunk=int(llama_n_batch(ctx.get()));
            int edge=0;
            if (!keep && !anchor && snapshot.rewind && !next.empty() &&
                !req.contains("checkpoint_min") && boundary>=(snapshot.device?640:1152)) {
                const int target=first_span>=chunk?std::min(boundary-128,first_span):boundary-128;
                edge=(target/chunk)*chunk;
            }
            for (int pos = keep; pos < boundary; pos += chunk) {
                decode(tokens.data()+pos, std::min(chunk, boundary-pos));
                if (edge && pos+chunk==edge && !stopped &&
                    llama_memory_seq_pos_max(llama_get_memory(ctx.get()),0)==edge-1) {
                    auto saved=std::make_unique<ActiveCheckpoint>();
                    saved->device=snapshot.device;
                    // If the device cannot hold another checkpoint, the
                    // active long prefix takes priority over the oldest
                    // parked frame. Account for the incoming turn too.
                    const auto live=retained.size()+parked.size();
                    const size_t room=capacity>live?capacity-live:0;
                    if (saved->save(ctx.get(),std::min(room,128*ActiveCheckpoint::mib),
                        [&](size_t bytes){bank.set_limit(room-bytes);})) {
                        anchor=std::move(saved);
                        anchor_position=edge;
                    }
                }
            }
        }
        if (boundary < count) {
            if (hybrid && (keep < boundary || checkpoint != boundary)) {
                save_recurrent(boundary);
                head.save();
            }
            if (saving && !stopped && (keep < boundary || (!restored && !req.value("persisted",false)))) {
                try { send_checkpoint(id,tokens,boundary); } catch (const std::exception &) {}
            }
            decode(tokens.data()+boundary,1);
        }

        std::unique_ptr<llama_sampler,decltype(&llama_sampler_free)> sampler(
            llama_sampler_chain_init(llama_sampler_chain_default_params()), llama_sampler_free);
        if (temp <= 0) llama_sampler_chain_add(sampler.get(),llama_sampler_init_greedy());
        else {
            llama_sampler_chain_add(sampler.get(),llama_sampler_init_top_k(req.at("top_k").get<int>()));
            llama_sampler_chain_add(sampler.get(),llama_sampler_init_top_p(req.at("top_p").get<float>(),1));
            llama_sampler_chain_add(sampler.get(),llama_sampler_init_temp(temp));
            llama_sampler_chain_add(sampler.get(),llama_sampler_init_dist(req.value("seed",LLAMA_DEFAULT_SEED)));
        }
        llama_synchronize(ctx.get());
#ifdef ASCEND_GRAPH_OPENVINO
        if (studio_ov_completed()==inference_begin)throw std::runtime_error("offload");
#endif
        const auto filled = clock_type::now();
        int generated = 0, device_samples = 0;
        ContinuationIndex draft;
        auto pick = [&](int i) {
            auto token = greedy ? llama_get_sampled_token_ith(ctx.get(), i) : LLAMA_TOKEN_NULL;
            const bool on_device = token != LLAMA_TOKEN_NULL;
            if (!on_device) token = llama_sampler_sample(sampler.get(), ctx.get(), i);
            return std::make_pair(token,on_device);
        };
        auto publish = [&](const std::pair<llama_token,bool> & prediction) {
            if (stopped) throw std::runtime_error("cancel");
            device_samples += prediction.second;
            ++generated;
            json token={{"type","token"}, {"id",id}, {"hex",hex(piece(vocab,prediction.first))}};
            if (trace_tokens) token["token_id"]=prediction.first;
            emit(token);
        };
        auto prediction = pick(-1);
        while (generated < limit && !stopped && !llama_vocab_is_eog(vocab,prediction.first)) {
            publish(prediction);
            if (generated == limit) break;
            tokens.push_back(prediction.first);

            // Decode the selected token and any candidate continuation together.
            // Reserve one final token so every accepted guess has a successor.
            std::array<llama_token,ContinuationIndex::maximum+1> feed{};
            feed[0] = prediction.first;
            const int room=std::min(width,limit-generated-1);
            const int matches=width?draft.propose(tokens,room,feed.data()+1):0;
            if (matches || room<=0) head.flush(ctx.get());
            const int n=matches?matches:head.propose(prediction.first,room,feed.data()+1,vocab);
            if (!n) {
                decode(feed.data(),1);
                prediction = pick(-1);
                continue;
            }
            auto batch = llama_batch_get_one(feed.data(),n+1);
            std::array<int8_t,ContinuationIndex::maximum+1> output{};
            output.fill(1);
            batch.logits = output.data();
            if (llama_decode(ctx.get(),batch) != 0) throw std::runtime_error(stopped ? "cancel" : "decode");
            int kept = 0;
            for (;;) {
                prediction = pick(kept);
                if (kept == n || prediction.first != feed[kept+1] || llama_vocab_is_eog(vocab,prediction.first)) break;
                publish(prediction);
                tokens.push_back(prediction.first);
                ++kept;
            }
            if (matches) draft.observe(n,kept,int(tokens.size()));
            else head.observe(n,kept);
            head.commit(ctx.get(),feed.data(),kept+1,!matches);
            if (kept < n && !llama_memory_seq_rm(llama_get_memory(ctx.get()),0,int(tokens.size()),-1)) {
                // Never continue using state containing a rejected token.
                ++draft.resets;
                anchor_hit=0;
                clear();
                for (int pos = 0; pos < int(tokens.size()); pos += 512)
                    decode(tokens.data()+pos,std::min(512,int(tokens.size())-pos));
                prediction = pick(-1);
            }
        }
        if (stopped) throw std::runtime_error("cancel");
        if (reusable && !next.empty()) {
            head.flush(ctx.get());
            if (retain && !draft.resets) retained=std::move(parked);
            cache_point=mib ? count-1 : 0;
            scope = next;
            previous = std::move(tokens);
        } else {
            clear();
            snapshot.slot.reset();
            clean_start = std::strcmp(backend,"hip")==0;
        }
        const double pre = millis(filled-begin).count();
        const double gen = millis(clock_type::now()-filled).count();
        emit({{"type","done"}, {"id",id}, {"reason", generated == limit ? "length" : "stop"},
              {"timings", {{"prompt_n",count},{"cache_n",keep},{"disk_n",restored},{"memory_n",memory_hit},{"predicted_n",generated},{"backend_sampled_n",device_samples},
                           {"image_n",image.patches},{"image_width",image.w},{"image_height",image.h},{"image_uniform",image.uniform},
                           {"checkpoint_device",snapshot.on_device},{"device_cache_n",resident_hit},
                           {"state_trimmed",trimmed},{"reparked",reparked},{"anchor_n",anchor_hit},{"anchor_position",anchor_position},
                           {"anchor_device",anchor && anchor->on_device},
                           {"anchor_mib",anchor?(anchor->logical+ActiveCheckpoint::mib-1)/ActiveCheckpoint::mib:0},
                           {"checkpoint_mib",(snapshot.logical+ActiveCheckpoint::mib-1)/ActiveCheckpoint::mib},
                           {"expert_row_ops",ascend_completed_rows()-row_start},
                           {"direct_replay_graph",ascend_uses_direct_graph()},
                           {"mtp_rounds",head.rounds},{"mtp_fused",head.joins()},{"mtp_failures",head.failures},{"mtp_device_rows",head.onDevice()},
                           {"mtp_widths",head.used},{"mtp_offered",head.offered},{"mtp_accepted",head.accepted},
#ifdef ASCEND_GRAPH_OPENVINO
                           {"openvino_calls",studio_ov_completed()-inference_begin},
                           {"openvino_device",studio_ov_target()},
#endif
                           {"lookup_max",width},{"lookup_peak",draft.longest},{"lookup_trials",draft.trials},{"lookup_resets",draft.resets},
                           {"lookup_offered",draft.proposed},{"lookup_accepted",draft.accepted},
                           {"prompt_ms",pre},{"predicted_ms",gen},
                           {"prompt_per_second",pre > 0 ? 1000*(count-keep)/pre : 0.0},
                           {"predicted_per_second",gen > 0 ? 1000*generated/gen : 0.0}}}});
    }
};

static int serve(bool probe) {
    if (probe) {
        auto devices = json::array();
        for (auto dev : adapters()) devices.push_back(describe(dev));
        emit({{"type","devices"}, {"backend",backend}, {"protocol",1}, {"devices",devices}});
        return 0;
    }
    std::string line;
    if (!std::getline(std::cin,line)) return 1;
    auto init=json::parse(line);
    auto owner=std::make_unique<Graph>();
    for (;;) try {
        owner->start(init);
        break;
    } catch (const std::runtime_error & error) {
        // Release the entire failed placement before one ordinary layer
        // attempt. Preserve the selected backend, adapter and context.
        const std::string why=error.what();
        if (!owner->partition || (why!="allocate" && why!="offload" && why!="load")) throw;
        owner.reset();
        offloaded=0;
        cache_mib=0;
        if (init.erase("head")) {
            std::fputs("Embedded MTP unavailable, retrying target only\n",stderr);
        } else {
            init.erase("expert");
            init.erase("lookahead");
            std::fputs("Expert placement unavailable, retrying ordinary layers\n",stderr);
        }
        owner=std::make_unique<Graph>();
    }
    auto & graph=*owner;
    std::thread task;
    int active = 0;
    while (std::getline(std::cin,line)) {
        const auto msg = json::parse(line, nullptr, false);
        if (!msg.is_object() || !msg.contains("id") || !msg.at("id").is_number_integer()) break;
        const int id = msg.at("id").get<int>();
        if (msg.contains("type") && msg["type"] == "stop") {
            if (active == id) stopped = true;
            continue;
        }
        if (task.joinable()) task.join();
        active = id;
        stopped = false;
        const auto bytes = msg.contains("image") ? msg.at("image").at("size").get<size_t>()
            : msg.value("restore_bytes",size_t(0));
        if (msg.contains("image") && (bytes>ImageEncoder::limit || msg.contains("restore_bytes"))) break;
        if (bytes > snapshot_limit) break;
        std::vector<uint8_t> disk(bytes);
        if (bytes && !std::cin.read(reinterpret_cast<char *>(disk.data()),std::streamsize(bytes))) break;
        task = std::thread([&,id,msg,disk=std::move(disk)] {
            try {
                graph.generate(msg,id,disk);
            } catch (const std::exception & e) {
                graph.clear();
                emit({{"type","error"}, {"id",id}, {"error",e.what()}});
            }
        });
    }
    stopped = true;
    if (task.joinable()) task.join();
    return 0;
}

int main(int argc, char ** argv) {
#ifdef ASCEND_EXPERT_ROWS
    configure_rows();
#endif
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::cin.tie(nullptr);
#ifdef ASCEND_OPENCL_INTEL
    // The pinned desktop kernels support Intel. The default ICD can be a
    // different vendor, which would leave a hybrid PC with no usable device.
    // Never overwrite an explicit platform or device selection.
    if (!std::getenv("GGML_OPENCL_PLATFORM") && !std::getenv("GGML_OPENCL_DEVICE")) {
#ifdef _WIN32
        _putenv_s("GGML_OPENCL_PLATFORM", "Intel");
#else
        setenv("GGML_OPENCL_PLATFORM", "Intel", 0);
#endif
    }
#endif
    llama_log_set(log_line,nullptr);
#ifndef ASCEND_HIP_STRIX
    mtmd_log_set(log_line,nullptr);
#endif
    // Only the offline hardware harness requests IDs. Never enabled by HTTP.
    trace_tokens = argc == 2 && std::string(argv[1]) == "--trace-tokens";
    llama_backend_init();
    int code = 1;
    try {
        code = serve(argc == 2 && std::string(argv[1]) == "--probe");
    } catch (const std::exception & e) {
        emit({{"type","error"}, {"error",e.what()}});
    }
    llama_backend_free();
    return code;
}
