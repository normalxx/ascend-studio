#pragma once

#include "llama.h"
#include "ggml-cpu.h"

// One thread team per target context. In a split graph, rebuilding the
// team at every CPU dispatch adds latency to each routed expert layer.
// The context borrows this object until after its final synchronization.
class CpuTeam {
    using Destroy=decltype(&ggml_threadpool_free);
    using Pause=decltype(&ggml_threadpool_pause);
    ggml_threadpool_t pool=nullptr;
    Destroy destroy=nullptr;
    Pause pause=nullptr;

public:
    CpuTeam()=default;
    CpuTeam(const CpuTeam &)=delete;
    CpuTeam & operator=(const CpuTeam &)=delete;
    ~CpuTeam() {if(pool)destroy(pool);}

    bool start(llama_context * ctx,int count,int poll) {
        if (pool || count<2 || poll<0 || poll>100) return false;
        const auto cpu=ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
        if (!cpu) return false;
        const auto backend=ggml_backend_dev_backend_reg(cpu);
        if (!backend) return false;
        const auto get=[&](const char * name){return ggml_backend_reg_get_proc_address(backend,name);};
        const auto make=reinterpret_cast<decltype(&ggml_threadpool_new)>(get("ggml_threadpool_new"));
        destroy=reinterpret_cast<Destroy>(get("ggml_threadpool_free"));
        pause=reinterpret_cast<Pause>(get("ggml_threadpool_pause"));
        if (!make || !destroy || !pause || !get("ggml_backend_cpu_set_threadpool"))return false;
        auto params=ggml_threadpool_params_default(count);
        params.poll=poll;
        params.paused=true;
        pool=make(&params);
        if (!pool)return false;
        llama_attach_threadpool(ctx,pool,nullptr);
        return true;
    }

    struct Idle {
        CpuTeam & team;
        ~Idle() {if (team.pool)team.pause(team.pool);}
    };
};
