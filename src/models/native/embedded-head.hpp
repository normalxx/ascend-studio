#pragma once

#include "llama.h"
#include "draft-depth.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cstdlib>
#include <memory>
#include <vector>

// One embedded, independently cached next-token block. A draft has no
// authority over the output stream. Its candidates use the same verifier
// as suffix lookup. Only the target's hidden rows are committed here.
class EmbeddedHead {
    using Context = std::unique_ptr<llama_context,decltype(&llama_free)>;
    using Batch = std::unique_ptr<llama_batch_ext,decltype(&llama_batch_ext_free)>;
    using Sampler = std::unique_ptr<llama_sampler,decltype(&llama_sampler_free)>;
    Sampler sampler{nullptr,llama_sampler_free};
    Context ctx{nullptr,llama_free};
    Batch batch{nullptr,llama_batch_ext_free};
    std::vector<float> state,checkpoint;
    int position=0,saved=-1;
    int width=0;
    bool adaptive=false;
    DraftDepth policy;
    bool active=false,device=false,gpuRows=false,firstReady=false;
    int rowSlot=0;
    bool fused=false;
    std::array<llama_token,4> pending{};
    int verified=0;
    int fusedBatches=0;
    const std::atomic<bool> & stop;

    bool trim(int offset) {
        auto memory=llama_get_memory(ctx.get());
        if (!memory || offset<0) return false;
        if (llama_memory_seq_pos_max(memory,0)>=offset &&
            !llama_memory_seq_rm(memory,0,offset,-1)) return false;
        return llama_memory_seq_pos_max(memory,0)==offset-1;
    }

    bool append(llama_token id,llama_pos pos,const float * hidden,bool output,int row=-1) {
        const int i=llama_batch_ext_add_token(batch.get(),0,id);
        return i>=0 && llama_batch_ext_set_pos(batch.get(),i,&pos) &&
            (row>=0 ? llama_batch_ext_set_embd_state_row(batch.get(),i,row)
                    : hidden && llama_batch_ext_set_embd_state(batch.get(),i,{hidden,1,state.size()})) &&
            llama_batch_ext_set_output_logits(batch.get(),i,output);
    }

    bool run() {
        return !stop.load() && llama_process(ctx.get(),LLAMA_PROCESS_TYPE_DECODE,batch.get())==0;
    }
    void disable() {
        active=false;
        verified=0;
        ++failures;
    }

public:
    bool onDevice() const {return gpuRows;}
    int offered=0,accepted=0,rounds=0,failures=0;
    std::array<int,4> used{};
    bool adapting() const {return adaptive;}
    void observe(int n,int kept) {
        accepted+=kept;
        if(adaptive)policy.observe(n,kept);
    }
    explicit EmbeddedHead(const std::atomic<bool> & cancel):stop(cancel){}

    bool start(llama_model * model,llama_context_params params,int depth,bool adapt) {
        if (depth<1 || depth>4 || llama_model_n_layer_nextn(model)!=1) return false;
        const int d=llama_model_n_embd_out(model);
        if (d<=0 || d>65536) return false;
        params.ctx_type=LLAMA_CONTEXT_TYPE_MTP;
        params.n_rs_seq=0;
        // Do not reserve full vocabulary outputs for 256 draft positions.
        // The logical batch still accepts the complete target prefill.
        params.n_ubatch=std::min<uint32_t>(64,params.n_ubatch);
        params.n_outputs_max=0;
        params.n_outputs_max_per_seq=1;
        params.moe_cache_size=0;
        params.moe_cache_cpu_share=0;
        ctx.reset(llama_init_from_model(model,params));
        if (!ctx || !llama_get_memory(ctx.get()) || llama_get_ctx_other(ctx.get())) return false;
        batch.reset(llama_batch_ext_init(ctx.get()));
        if (!batch) return false;
        state.resize(d);
        sampler.reset(llama_sampler_chain_init(llama_sampler_chain_default_params()));
        llama_sampler_chain_add(sampler.get(),llama_sampler_init_greedy());
        device=llama_set_sampler(ctx.get(),0,sampler.get());
        if (!device) sampler.reset(llama_sampler_init_greedy());
        llama_set_embeddings_nextn(ctx.get(),true,true);
        width=depth;
        adaptive=adapt && depth==4;
        fused=std::getenv("ASCEND_GRAPH_FUSE_OFF")==nullptr;
        return true;
    }

    int joins() const {return fusedBatches;}
    int depth() const {return width;}
    bool enabled() const {return active;}
    void clear() {
        if (!ctx) return;
        firstReady=false;
        verified=0;
        if (active || position) llama_memory_clear(llama_get_memory(ctx.get()),true);
        active=false;
        saved=-1;
        position=0;
        checkpoint.clear();
        std::fill(state.begin(),state.end(),0.0f);
    }

    void begin(llama_context * target,int keep,bool enable) {
        offered=accepted=rounds=failures=fusedBatches=0;
        policy={};
        used={};
        if (!width) return;
        if (!enable || (keep && (!active || (keep!=position && keep!=saved)))) {
            clear();
        } else if (!keep) {
            if (position || active) clear();
            active=true;
        } else if (!trim(keep)) {
            clear();
        } else if (keep!=position) {
            state=checkpoint;
            position=keep;
        }
        firstReady=false;
        if (!active && gpuRows) {
            llama_set_ctx_state_src(ctx.get(),nullptr);
            gpuRows=false;
        }
        llama_set_embeddings_nextn(target,active,false);
        if (active && !gpuRows) {
            rowSlot=int(llama_n_batch(target));
            gpuRows=llama_set_embeddings_nextn_dev(target,true) && llama_set_ctx_state_src(ctx.get(),target);
            if (!gpuRows) {
                llama_set_ctx_state_src(ctx.get(),nullptr);
                llama_set_embeddings_nextn_dev(target,false);
            }
        }
    }

    void save() {
        if (!active) return;
        checkpoint=state;
        saved=position;
    }

    // Match draft KV to the accepted part of the last teacher batch.
    // Input token i is paired with the hidden state of token i-1.
    void commit(llama_context * target,const llama_token * ids,int n,bool defer=false) {
        if (!active || n<=0) return;
        // The first draft step already consumed the correct target token
        // with the exact previous target state. Future guesses used draft
        // hidden rows, so replace those entries even when their IDs matched.
        const int start=firstReady ? 1 : 0;
        firstReady=false;
        if (n>int(llama_n_batch(target)) || !trim(position+start)) {disable();return;}
        // Keep teacher rows live on the device across the next draft step.
        // Only the first draft KV entry was built from a teacher state.
        if (defer && fused && gpuRows && start==1 && n<=int(pending.size())+1) {
            std::copy_n(ids+1,n-1,pending.begin());
            ++position;
            verified=n;
            return;
        }
        const float * rows=gpuRows?nullptr:llama_get_embeddings_nextn(target);
        if (!gpuRows && !rows) {disable();return;}
        if (start<n) {
            if (gpuRows && !start && !llama_set_embeddings_nextn_rows(target,rowSlot,1,state.data())) {
                disable();return;
            }
            llama_batch_ext_clear(batch.get());
            for (int i=start;i<n;++i) {
                const int row=gpuRows ? (i?i-1:rowSlot) : -1;
                const float * h=rows && i ? rows+(i-1)*state.size() : state.data();
                if (!append(ids[i],position+i,h,false,row)) {disable();return;}
            }
            if (!run()) {disable();return;}
        }
        if (gpuRows) {
            if (!llama_get_embeddings_nextn_rows(target,n-1,1,state.data())) {disable();return;}
        } else std::copy_n(rows+(n-1)*state.size(),state.size(),state.data());
        position+=n;
    }

    // Replay only teacher-verified IDs. With an additional query token,
    // this is one dispatch and no host readback of the teacher's hidden row.
    bool consume(bool query,llama_token first=0) {
        const int n=verified-1;
        llama_batch_ext_clear(batch.get());
        for(int j=0;j<n;++j)
            if (!append(pending[j],position+j,nullptr,false,j))return false;
        if (query && !append(first,position+n,nullptr,true,n))return false;
        if ((n || query) && !run())return false;
        position+=n;
        if(query)++fusedBatches;
        verified=0;
        return true;
    }
    void flush(llama_context * target) {
        if (!verified)return;
        const int row=verified-1;
        if (!consume(false) || !llama_get_embeddings_nextn_rows(target,row,1,state.data()))disable();
    }

    int propose(llama_token first,int room,llama_token * out,const llama_vocab * vocab) {
        if (!active || room<=0 || stop.load()) return 0;
        if (!trim(position)) {disable();return 0;}
        llama_token id=first;
        const float * h=state.data();
        int count=0;
        const int limit=adaptive?policy.limit(room):std::min(width,room);
        for (int i=0;i<limit;++i) {
            if (verified) {
                if (!consume(true,id)) {disable();return 0;}
            } else {
                llama_batch_ext_clear(batch.get());
                if (!append(id,position+i,h,true) || !run()) {disable();return 0;}
            }
            firstReady=true;
            id=device?llama_get_sampled_token_ith(ctx.get(),-1):llama_sampler_sample(sampler.get(),ctx.get(),-1);
            if (id==LLAMA_TOKEN_NULL) {disable();return 0;}
            if (llama_vocab_is_eog(vocab,id)) break;
            out[count++]=id;
            h=llama_get_embeddings_nextn_ith(ctx.get(),-1);
            if (!h) {disable();return 0;}
        }
        offered+=count;
        if (count) {++rounds; ++used[count-1];}
        return count;
    }
};
